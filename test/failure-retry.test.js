// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'

import { canRetryFailure, retryFailure } from '../dist/failure-retry.js'

function fixture() {
  const session = { id: 'original' }
  const agent = { session, status: 'idle' }
  const calls = []
  const signal = new AbortController().signal
  const services = {
    agents: { get: id => id === session.id ? agent : undefined },
    sessionProjections: {
      snapshot(subject, keys) {
        assert.equal(subject, session)
        assert.deepEqual(keys, ['conversationContinuation'])
        return { values: { conversationContinuation: 42 } }
      },
    },
  }
  const ctx = {
    get: name => services[name],
    sessionController: {
      async prompt(request, inputSignal) {
        calls.push({ request, inputSignal })
        return { accepted: true }
      },
    },
  }
  return { ctx, session, agent, services, calls, signal }
}

test('[FAILURE-09] continues the exact failed session via an empty queue prompt without replaying user input', async () => {
  const { ctx, session, signal, calls } = fixture()
  assert.equal(canRetryFailure(ctx, session, 42), true)
  assert.equal(await retryFailure(ctx, session, 42, signal), true)
  assert.equal(calls.length, 1)
  const [{ request, inputSignal }] = calls
  assert.equal(inputSignal, signal)
  assert.match(request.requestId, /^[\da-f-]{36}$/)
  assert.deepEqual(request, { sessionId: 'original', requestId: request.requestId, content: [], mode: 'queue', clientTimeZone: 'Asia/Shanghai' })
})

test('[FAILURE-09] rejects stale or unavailable continuation projections before admission', async () => {
  for (const snapshot of [
    () => ({ values: { conversationContinuation: 43 } }),
    () => ({ values: { conversationContinuation: null } }),
    () => ({ values: { conversationContinuation: 42 }, error: new Error('projection failed') }),
    () => ({}), () => undefined, () => { throw new Error('unavailable') },
  ]) {
    const { ctx, session, services, signal, calls } = fixture()
    assert.equal(canRetryFailure(ctx, session, 42), true)
    services.sessionProjections.snapshot = snapshot
    assert.equal(canRetryFailure(ctx, session, 42), false)
    assert.equal(await retryFailure(ctx, session, 42, signal), false)
    assert.deepEqual(calls, [])
  }
  const { ctx, session, services } = fixture()
  for (const seq of [-1, 1.5]) {
    services.sessionProjections.snapshot = () => ({ values: { conversationContinuation: seq } })
    assert.equal(canRetryFailure(ctx, session, seq), false)
  }
  delete services.sessionProjections
  assert.equal(canRetryFailure(ctx, session, 42), false)
})

test('[FAILURE-09] skips changed sessions, active work, missing services and cancelled callbacks', async () => {
  for (const change of [
    f => { f.agent.session = { ...f.session } },
    f => { f.agent.status = 'running' },
    f => { delete f.session.id },
    f => { delete f.services.agents },
    f => { delete f.ctx.sessionController },
    f => { f.signal = AbortSignal.abort() },
  ]) {
    const f = fixture()
    change(f)
    assert.equal(await retryFailure(f.ctx, f.session, 42, f.signal), false)
    assert.deepEqual(f.calls, [])
  }
})

test('[FAILURE-09] requires a positive admission receipt and never falls back to a text prompt', async () => {
  for (const respond of [() => undefined, () => ({ accepted: false }), () => { throw new Error('session/agent-busy') }]) {
    const { ctx, session, signal, calls } = fixture()
    ctx.sessionController.prompt = request => { calls.push(request.content); return respond() }
    assert.equal(await retryFailure(ctx, session, 42, signal), false)
    assert.deepEqual(calls, [[]])
  }
})
