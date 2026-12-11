// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface ApprovalRequest {
  readonly agent: { readonly id: string }
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  readonly signal?: AbortSignal
}

export interface ApprovalOwner {
  readonly openId: string
  readonly eligible: () => boolean
  readonly onActive?: () => void
  readonly title?: string
}

export interface ApprovalCardReceipt {
  readonly messageId: string
  readonly chatId?: string
}

export type ApprovalCardState =
  | { status: 'pending'; token: string }
  | { status: 'decided'; source: 'feishu' | 'dsh'; decision: 'allowed-once' | 'rejected' }
  | { status: 'expired' }

type ClosedCardState = Exclude<ApprovalCardState, { status: 'pending' }>

export interface ApprovalCardAction {
  readonly token: string
  readonly decision: 'allow' | 'reject'
  readonly openId: string
  readonly messageId?: string
  readonly chatId?: string
  readonly chatType?: string
}

interface ApprovalInteractionOptions<Owner extends ApprovalOwner> {
  deliver: (req: ApprovalRequest, owner: Owner, token: string, signal: AbortSignal) => Promise<ApprovalCardReceipt>
  patch: (req: ApprovalRequest, owner: Owner, receipt: ApprovalCardReceipt, state: ClosedCardState) => Promise<unknown>
  report?: (error: unknown, phase: 'deliver' | 'patch') => void
}

interface PendingCard<Owner extends ApprovalOwner> {
  req: ApprovalRequest
  owner: Owner
  receipt?: ApprovalCardReceipt
  decide: (decision: 'allowed-once' | 'rejected') => void
  expire: () => void
}

/** Give the delegated answerer a cancellable signal while preserving the signal captured by the Host. */
function borrowSignal(req: ApprovalRequest, signal: AbortSignal): (() => void) | undefined {
  let descriptor: PropertyDescriptor | undefined
  try {
    descriptor = Object.getOwnPropertyDescriptor(req, 'signal')
    if (descriptor ? !descriptor.writable : 'signal' in req) return
    if (!Reflect.defineProperty(req, 'signal', { ...(descriptor ?? { configurable: true, writable: true }), value: signal })) return
  } catch {
    return
  }
  return () => {
    if (req.signal !== signal) return
    if (descriptor) Reflect.defineProperty(req, 'signal', descriptor)
    else Reflect.deleteProperty(req, 'signal')
  }
}

/** Coordinate the Feishu card and DSH answerer for each pending Host approval request. */
export function createApprovalInteraction<Owner extends ApprovalOwner>(options: ApprovalInteractionOptions<Owner>) {
  const pending = new Map<string, PendingCard<Owner>>()
  const background = new Set<Promise<void>>()

  function track(task: Promise<void>) {
    const done = task.finally(() => background.delete(done))
    background.add(done)
  }

  async function request(req: ApprovalRequest, next: () => Promise<ApprovalOutcome>, candidate?: Owner): Promise<ApprovalOutcome> {
    if (!candidate?.openId || !candidate.eligible()) return next()
    const owner = candidate
    const original = req.signal
    if (original?.aborted) return 'cancelled'

    const downstream = new AbortController()
    const signal = original ? AbortSignal.any([original, downstream.signal]) : downstream.signal
    const restoreSignal = borrowSignal(req, signal)
    if (!restoreSignal) return next()

    const delivery = new AbortController()
    const token = randomUUID()
    const result = Promise.withResolvers<ApprovalOutcome>()
    let nativeOutcome: ApprovalOutcome | undefined
    let closed: ClosedCardState | undefined

    const card: PendingCard<Owner> = {
      req,
      owner,
      decide: decision => {
        finish(decision, { status: 'decided', source: 'feishu', decision })
        downstream.abort()
      },
      expire: () => {
        closeCard({ status: 'expired' })
        if (nativeOutcome !== undefined) finish(nativeOutcome, { status: 'expired' })
      },
    }

    function patch(receipt: ApprovalCardReceipt, state: ClosedCardState) {
      // Let the SDK finish acknowledging the callback before updating the message.
      track(setImmediate().then(() => options.patch(req, owner, receipt, state)).then(
        () => undefined,
        error => options.report?.(error, 'patch'),
      ))
    }

    function closeCard(state: ClosedCardState) {
      if (closed) return
      closed = state
      pending.delete(token)
      delivery.abort()
      if (card.receipt) patch(card.receipt, state)
    }

    function finish(outcome: ApprovalOutcome, state: ClosedCardState) {
      closeCard(state)
      original?.removeEventListener('abort', onAbort)
      result.resolve(outcome)
    }

    function onAbort() {
      finish('cancelled', { status: 'expired' })
    }

    pending.set(token, card)
    original?.addEventListener('abort', onAbort, { once: true })
    owner.onActive?.()

    const delegated = (async () => next())()
    const settleNative = (outcome: ApprovalOutcome) => {
      restoreSignal()
      nativeOutcome = outcome
      if (outcome === 'allowed-once' || outcome === 'rejected') {
        finish(outcome, { status: 'decided', source: 'dsh', decision: outcome })
      } else if (outcome === 'cancelled' || closed) {
        finish(outcome, { status: 'expired' })
      }
    }
    void delegated.then(settleNative, () => settleNative('unavailable'))

    track(Promise.resolve().then(async () => {
      if (closed) return
      if (!owner.eligible()) {
        card.expire()
        return
      }
      try {
        const receipt = await options.deliver(req, owner, token, delivery.signal)
        if (!receipt.messageId) throw new Error('Approval card delivery did not return a message ID')
        card.receipt = receipt
        if (closed) patch(receipt, closed)
      } catch (error) {
        if (closed) return
        card.expire()
        options.report?.(error, 'deliver')
      }
    }))

    return result.promise
  }

  function action(event: ApprovalCardAction): 'accepted' | 'expired' | 'forbidden' {
    const card = pending.get(event.token)
    if (!card?.receipt) return 'expired'
    if (event.openId !== card.owner.openId || event.messageId !== card.receipt.messageId ||
      (card.receipt.chatId !== undefined && event.chatId !== card.receipt.chatId) ||
      (event.chatType !== undefined && event.chatType !== 'p2p') ||
      (event.decision !== 'allow' && event.decision !== 'reject')) return 'forbidden'
    if (!card.owner.eligible()) {
      card.expire()
      return 'expired'
    }
    card.decide(event.decision === 'allow' ? 'allowed-once' : 'rejected')
    return 'accepted'
  }

  function invalidate(matches?: (owner: Owner, req: ApprovalRequest) => boolean) {
    for (const card of pending.values()) {
      if (!matches || matches(card.owner, card.req)) card.expire()
    }
  }

  async function idle() {
    while (background.size) await Promise.all(background)
  }

  return { request, action, invalidate, idle }
}
