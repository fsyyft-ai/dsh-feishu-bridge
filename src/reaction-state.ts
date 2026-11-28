// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

interface ReactionState<Receipt> {
  desired: string
  current?: { emoji: string; receipt: Receipt }
  running?: Promise<void>
  phase: string
  revoked: boolean
  revision: number
}

interface ReactionReport {
  messageId: string
  reason: 'REACTION_DELETE_FAILED' | 'REACTION_CREATE_NO_RECEIPT' | 'REACTION_CREATE_FAILED'
  attempt?: number
}

// Receipts are runtime-only and may reference the transport that created them.
export function createReactionStates<Receipt>({ add, remove, report = () => {} }: {
  add(messageId: string, emoji: string): Receipt | undefined | Promise<Receipt | undefined>
  remove(messageId: string, receipt: Receipt): unknown
  report?(event: ReactionReport): void
}) {
  const states = new Map<string, ReactionState<Receipt>>()
  let stopped = false
  const stopping = Promise.withResolvers<void>()

  function stateFor(messageId: string): ReactionState<Receipt> {
    let state = states.get(messageId)
    if (!state) {
      state = { desired: '', phase: 'new', revoked: false, revision: 0 }
      states.set(messageId, state)
    }
    return state
  }

  function pump(messageId: string, state: ReactionState<Receipt>): Promise<void> {
    if (state.running) return state.running
    let processedRevision = state.revision
    state.running = (async () => {
      // Consume an unresolved create receipt before starting another create.
      while (true) {
        processedRevision = state.revision
        const desired = stopped || state.revoked ? '' : state.desired
        if (state.current && state.current.emoji !== desired) {
          let removed = false
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              await remove(messageId, state.current.receipt)
              removed = true
              break
            } catch {
              report({ messageId, reason: 'REACTION_DELETE_FAILED', attempt })
            }
          }
          if (!removed) return // Retain the receipt for a later transition.
          state.current = undefined
          continue
        }
        if (state.current || !desired) return
        try {
          const receipt = await add(messageId, desired)
          if (!receipt) {
            report({ messageId, reason: 'REACTION_CREATE_NO_RECEIPT' })
            return
          }
          state.current = { emoji: desired, receipt }
        } catch {
          report({ messageId, reason: 'REACTION_CREATE_FAILED' })
          return
        }
      }
    })().finally(() => {
      state.running = undefined
      // A same-tick transition may arrive after a synchronous no-op.
      if (processedRevision !== state.revision) pump(messageId, state)
    })
    return state.running
  }

  return {
    set(messageId: string, phase: string, emoji?: string) {
      const state = stateFor(messageId)
      if (stopped || state.revoked) return
      if (phase === 'ack' && state.phase !== 'new' && state.phase !== 'ack') return
      state.phase = phase
      state.revision++
      state.desired = emoji || ''
      return pump(messageId, state)
    },
    clear(messageId: string, revoke = false) {
      const state = stateFor(messageId)
      state.phase = 'cleared'
      state.revision++
      state.desired = ''
      state.revoked ||= revoke
      return pump(messageId, state)
    },
    stop() {
      stopped = true
      for (const [id, state] of states) {
        state.revision++
        state.desired = ''
        pump(id, state)
      }
      stopping.resolve()
    },
    async idle() {
      while (!stopped) {
        const work = [...states.values()].map(state => state.running).filter(Boolean)
        if (!work.length) return
        await Promise.race([Promise.all(work), stopping.promise])
      }
    },
  }
}
