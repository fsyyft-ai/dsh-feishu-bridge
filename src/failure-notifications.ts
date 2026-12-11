/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { failureCard } from './failure-card.js'
import { canRetryFailure, retryFailure } from './failure-retry.js'
import { record, type BridgeContext } from './bridge/host.js'
import type { QuestionSubscription } from './questions/types.js'
import { refreshNavigation, replyNavigation, sendQuestionCard, sendQuestionPrivate, type FeishuAction, type FeishuClient } from './feishu.js'

type Input = Parameters<typeof failureCard>[0]
type Route = QuestionSubscription
type Notice = {
  input: Input, route: Route, session: WeakRef<object>, seq: number, turn: number,
  client: FeishuClient, messageId?: string, busy?: boolean, claimed?: boolean,
}

/** A notification belongs to one live failed turn and one destination, never to the current chat binding. */
export function createFailureNotifications(deps: {
  host: BridgeContext, signal: AbortSignal, client(): FeishuClient | undefined,
  routes(id: string): Route[], metadata(session: object, id: string): Pick<Input, 'title' | 'model' | 'workspace'>,
  background(work: Promise<unknown>): void, warn(code: string): void,
  navigate(route: Route, messageId: string, models: boolean, valid: () => boolean): Promise<string | undefined | void>,
  feedback(messageId: string, text: string): Promise<unknown>,
}) {
  const active = new Map<string, Notice>()
  const results = new WeakMap<object, { notice: Notice, partial?: string }>()
  const retrying = new Set<string>()
  const current = (n: Notice) => active.get(n.input.token) === n && deps.client() === n.client
  const matches = (a: Route, b: Route) => a.chatType === b.chatType && (a.chatType === 'group' ? a.chatId === b.chatId : a.openId === b.openId)
  const eligible = (n: Notice, openId?: string) => current(n) && deps.routes(n.route.sessionId).some(r =>
    matches(n.route, r) && (!openId || r.openId === openId))

  function close(n: Notice, status: string) {
    active.delete(n.input.token)
    n.input.status = status
    if (n.messageId && deps.client() === n.client) {
      const id = n.messageId
      deps.background(setImmediate().then(async () => {
        if (deps.client() === n.client) await refreshNavigation(n.client, id, failureCard(n.input))
      }).catch(() => deps.warn('FAILURE_CARD_UPDATE_FAILED')))
    }
  }

  function resume(id: string, turn: number) {
    for (const n of active.values()) if (n.route.sessionId === id && n.turn < turn) close(n, '会话已开始新一轮执行。')
  }

  async function send(n: Notice, reply?: { messageId: string, requestId: string }) {
    const session = n.session.deref()
    n.input.retryable = !!session && canRetryFailure(deps.host, session, n.seq)
    const card = failureCard(n.input)
    const receipt = await (reply ? replyNavigation(n.client, reply.messageId, card, reply.requestId)
      : n.route.chatType === 'group' ? sendQuestionCard(n.client, n.route.chatId, card, n.input.token)
        : sendQuestionPrivate(n.client, n.route.openId, card, n.input.token))
    n.messageId = receipt.data?.message_id
    if (!n.messageId) active.delete(n.input.token)
    else if (n.input.status) close(n, n.input.status)
    return receipt
  }

  function observe(session: object, id: string, turn: number, seq: number, time: number, reason: unknown) {
    const client = deps.client()
    if (!client || record(reason)?.kind !== 'error' || record(record(session)?.header)?.origin === 'subagent') return
    const routes = deps.routes(id)
    if (!routes.length) return
    const meta = deps.metadata(session, id)
    const error = record(record(reason)?.error)
    const safe = { error: { code: error?.code, status: error?.status } }
    const destinations = new Set<string>()
    for (const route of routes) {
      const key = route.chatType === 'group' ? `group:${route.chatId}` : `private:${route.openId}`
      if (destinations.has(key)) continue
      destinations.add(key)
      const input = { ...meta, title: meta.title || route.sessionTitle || id, time, reason: safe, token: randomUUID() }
      const n: Notice = { input, client, route, turn, seq, session: new WeakRef(session) }
      if (active.size >= 512) active.delete(active.keys().next().value!)
      active.set(input.token, n)
      // finishOwned claims matching destinations synchronously before the first await.
      deps.background(setImmediate().then(async () => {
        if (!n.claimed && eligible(n)) await send(n)
      }).catch(() => { active.delete(input.token); deps.warn('FAILURE_CARD_SEND_FAILED') }))
    }
  }

  function claim(result: { sessionId: string, turn?: number, chatId: string }, partial?: string) {
    for (const n of active.values()) {
      if (n.route.sessionId !== result.sessionId || n.turn !== result.turn || n.route.chatId !== result.chatId || n.claimed) continue
      n.claimed = true
      // The card renders its own reason. Keep the complete failure text in the outbox for fallback and replay.
      results.set(result, { notice: n, partial })
      return
    }
  }

  function reply(result: { messageId: string, requestId: string, footerText?: string, previousTurnLabel?: boolean }, body: string, previous: string) {
    const match = results.get(result)
    if (!match || !eligible(match.notice) || match.notice.messageId || Buffer.byteLength(JSON.stringify(body)) > 7900) return
    const { notice: n, partial } = match
    n.input.result = [result.previousTurnLabel && previous, partial].filter(Boolean).join('\n\n')
    n.input.footer = result.footerText
    return send(n, result).then(receipt => [receipt])
  }

  function action(event: FeishuAction) {
    const { failureToken: token, failureAction: op } = event.value
    const n = typeof token === 'string' ? active.get(token) : undefined
    const id = n?.route.sessionId
    const session = n?.session.deref()
    if (!n || !id || !session || !event.openId || !event.messageId || n.messageId !== event.messageId || n.busy ||
      n.route.chatId !== event.chatId || (event.chatType && event.chatType !== n.route.chatType) || !eligible(n, event.openId) ||
      !['switch', 'model', 'ignore', 'retry'].includes(String(op)) ||
      (op === 'retry' && (!n.input.retryable || retrying.has(id) || !canRetryFailure(deps.host, session, n.seq)))) {
      return { toast: { type: 'error', content: '这条异常通知已失效或无权操作。' } }
    }
    n.busy = true
    if (op === 'retry') retrying.add(id)
    const valid = () => eligible(n, event.openId)
    deps.background(setImmediate().then(async () => {
      if (!valid()) return
      if (op === 'ignore') return close(n, '已忽略本次异常。')
      if (op === 'retry') {
        const accepted = await retryFailure(deps.host, session, n.seq, deps.signal)
        if (accepted) {
          for (const peer of active.values()) if (peer.route.sessionId === id && peer.turn === n.turn) close(peer, '已重新发起执行。')
        } else if (valid()) await deps.feedback(event.messageId, '当前无法重试，请在 DSH 查看会话状态。')
        return
      }
      const error = await deps.navigate({ ...n.route, openId: event.openId }, event.messageId, op === 'model', valid)
      if (error && valid()) await deps.feedback(event.messageId, error)
    }).catch(async () => {
      if (valid()) await deps.feedback(event.messageId, '异常卡操作失败，请在 DSH 查看会话。')
    }).finally(() => {
      n.busy = false
      if (op === 'retry') retrying.delete(id)
    }))
    return { toast: { type: 'success', content: '操作已提交。' } }
  }
  return { observe, resume, claim, reply, action, clear: () => active.clear() }
}
