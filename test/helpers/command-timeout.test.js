// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { compactTimeoutSeconds, executeWithCommandTimeout, CompactWaitTimeout } from '../../dist/command-timeout.js'

function clock(t) {
  const timers = new Map()
  let id = 0
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { timers.set(++id, { fn, ms }); return id })
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id))
  return {
    timers,
    fire() {
      const [key, timer] = timers.entries().next().value
      timers.delete(key)
      timer.fn()
    },
  }
}

function pendingCommand(outcome) {
  const signals = []
  const agent = { id: 's' }
  const commands = {
    execute(owner, text, attachments, signal) {
      assert.equal(owner, agent)
      assert.match(text.trim(), /^\//)
      assert.deepEqual(attachments, [])
      signals.push(signal)
      return new Promise((resolve, reject) => {
        const finish = () => outcome ? resolve(outcome()) : reject(signal.reason)
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      })
    },
  }
  return { commands, agent, signals }
}

test('validates integer seconds and uses the default and timer-safe upper bound', () => {
  assert.equal(compactTimeoutSeconds(), 300)
  for (const value of [0, 1, 900, 2147483]) assert.equal(compactTimeoutSeconds(value), value)
  for (const value of [-1, 1.5, 2147484, NaN, Infinity, '300']) {
    assert.throws(() => compactTimeoutSeconds(value), RangeError)
  }
})

test('compact cancellation preserves the timeout reason unless the result succeeded', async t => {
  const c = clock(t)
  for (const [seconds, outcome] of [[undefined], [2147483], [1, () => ({ result: { kind: 'error' } })], [2, () => undefined], [3, () => ({})]]) {
    const p = pendingCommand(outcome)
    const work = executeWithCommandTimeout(p.commands, p.agent, '  /COMPACT Keep recent  ', seconds, new AbortController().signal)
    assert.equal([...c.timers.values()][0].ms, (seconds ?? 300) * 1000)
    c.fire()
    await assert.rejects(work, error => error instanceof CompactWaitTimeout && error.name === 'CompactWaitTimeout' && /实际压缩结果需/.test(error.message))
    assert.equal(p.signals.length, 1)
    assert.equal(c.timers.size, 0)
  }
  const success = { result: { kind: 'success' } }
  const p = pendingCommand(() => success)
  const work = executeWithCommandTimeout(p.commands, p.agent, '/compact', 1, new AbortController().signal)
  c.fire()
  assert.equal(await work, success)
})

test('lifecycle stop cancels waits with and without a timer, including pre-abort', async t => {
  const c = clock(t)
  for (const seconds of [0, 1]) {
    const lifecycle = new AbortController()
    const p = pendingCommand()
    const work = executeWithCommandTimeout(p.commands, p.agent, '/compact', seconds, lifecycle.signal)
    assert.equal(c.timers.size, seconds)
    lifecycle.abort(new Error('stopped'))
    assert.equal(c.timers.size, 0)
    await assert.rejects(work, /stopped/)
    await assert.rejects(executeWithCommandTimeout(p.commands, p.agent, '/compact', seconds, lifecycle.signal), /stopped/)
    assert.ok(p.signals.every(signal => signal.aborted))
  }
})

test('ordinary commands retain a 120 second timeout and successful waits detach listeners', async t => {
  const c = clock(t)
  const p = pendingCommand()
  const work = executeWithCommandTimeout(p.commands, p.agent, '/compactly', 0, new AbortController().signal)
  assert.equal([...c.timers.values()][0].ms, 120000)
  c.fire()
  await assert.rejects(work, { name: 'TimeoutError' })
  const lifecycle = new AbortController()
  let signal
  const commands = { execute(_agent, _text, _args, current) { signal = current; return { result: { kind: 'error' } } } }
  assert.deepEqual(await executeWithCommandTimeout(commands, p.agent, '/other', -1, lifecycle.signal), { result: { kind: 'error' } })
  assert.equal(c.timers.size, 0)
  lifecycle.abort()
  assert.equal(signal.aborted, false)
})
