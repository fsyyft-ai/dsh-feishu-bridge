// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { createReactionStates } from '../../dist/reaction-state.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture() {
  const visible = new Map(), calls = [], reports = []
  let gate, failDelete = 0, serial = 0
  const states = createReactionStates({
    async add(id, emoji) {
      calls.push(['add', id, emoji])
      if (gate?.emoji === emoji) await gate.wait.promise
      const receipt = String(++serial)
      visible.set(receipt, emoji)
      assert.equal(visible.size, 1)
      return receipt
    },
    async remove(id, receipt) {
      calls.push(['delete', id, visible.get(receipt)])
      if (failDelete-- > 0) throw Error('secret=must-not-leak')
      visible.delete(receipt)
    },
    report: report => reports.push(report),
  })
  return { states, visible, calls, reports, hold(emoji) { const wait = Promise.withResolvers(); gate = { emoji, wait }; return wait.resolve }, fail(count) { failDelete = count } }
}

test('late admission cannot regress processing or completed state while receipt creation is pending', async () => {
  for (const slow of ['Get', 'OnIt']) {
    const f = fixture(), release = f.hold(slow)
    f.states.set('m', 'ack', 'Get')
    f.states.set('m', 'ack', 'Get')
    if (slow === 'OnIt') await f.states.idle()
    f.states.set('m', 'processing', 'OnIt')
    await tick()
    f.states.set('m', 'done', 'Done')
    assert.equal(f.states.set('m', 'ack', 'Get'), undefined)
    release()
    await f.states.idle()
    assert.deepEqual([...f.visible.values()], ['Done'])
    assert.deepEqual(f.calls.at(-2), ['delete', 'm', slow])
    f.states.set('m', 'done', 'Done')
    await f.states.idle()
    assert.equal(f.calls.filter(([operation, , emoji]) => operation === 'add' && emoji === 'Done').length, 1)
  }
})

test('retains the receipt through three deletion failures, then retries and clears it', async () => {
  const f = fixture()
  f.states.set('m', 'ack')
  f.states.set('m', 'processing', 'OnIt')
  await f.states.idle()
  f.fail(3)
  await f.states.set('m', 'done', 'Done')
  assert.deepEqual([...f.visible.values()], ['OnIt'])
  assert.deepEqual(f.reports, [1, 2, 3].map(attempt => ({ messageId: 'm', reason: 'REACTION_DELETE_FAILED', attempt })))
  await f.states.set('m', 'done', 'Done')
  assert.deepEqual([...f.visible.values()], ['Done'])
  await f.states.clear('m')
  assert.equal(f.visible.size, 0)
})

test('revoke and stop clear delayed receipts, with stop releasing idle immediately', async () => {
  for (const stop of [false, true]) {
    const f = fixture(), release = f.hold('Get')
    const work = f.states.set('m', 'ack', 'Get')
    const idle = f.states.idle()
    if (stop) { f.states.stop(); await idle }
    else f.states.clear('m', true)
    assert.equal(f.states.set('m', 'done', 'Done'), undefined)
    release()
    await work
    await idle
    await f.states.idle()
    assert.deepEqual(f.calls, [['add', 'm', 'Get'], ['delete', 'm', 'Get']])
    assert.equal(f.visible.size, 0)
  }
})

test('reports sanitized create failures and handles missing receipts', async () => {
  const reports = []
  const states = createReactionStates({
    add(_id, emoji) { if (emoji === 'broken') throw Error('secret'); return undefined },
    remove() { assert.fail('no receipt') },
    report: row => reports.push(row),
  })
  await states.set('m', 'ack', 'missing')
  await states.set('m', 'processing', 'broken')
  assert.deepEqual(reports, [{ messageId: 'm', reason: 'REACTION_CREATE_NO_RECEIPT' }, { messageId: 'm', reason: 'REACTION_CREATE_FAILED' }])
  const silent = createReactionStates({ add() {}, remove() {} })
  await silent.set('m', 'ack', 'no-receipt')
})
