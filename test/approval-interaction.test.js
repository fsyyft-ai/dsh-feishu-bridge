// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createApprovalInteraction } from '../dist/approval-interaction.js'

function setup(options = {}) {
  const sent = []
  const patches = []
  const failures = []
  const calls = []
  const original = new AbortController()
  const req = { agent: { id: 'session' }, toolName: 'tool', signal: original.signal }
  const owner = { openId: 'owner', eligible: () => true, onActive: () => calls.push('active') }
  const native = Promise.withResolvers()
  const interaction = createApprovalInteraction({
    deliver: async (request, recipient, token, signal) => {
      assert.equal(request, req)
      assert.equal(recipient, owner)
      sent.push({ token, signal })
      return { messageId: 'card', chatId: 'direct' }
    },
    patch: async (request, recipient, receipt, state) => {
      assert.equal(request, req)
      assert.equal(recipient, owner)
      assert.equal(receipt.messageId, 'card')
      patches.push(state)
    },
    report: (error, phase) => failures.push({ error, phase }),
    ...options,
  })
  const next = () => {
    calls.push(req.signal)
    return native.promise
  }
  const action = (override = {}) => interaction.action({
    token: sent[0]?.token, decision: 'allow', openId: 'owner', messageId: 'card', chatId: 'direct', chatType: 'p2p', ...override,
  })
  return { interaction, sent, patches, failures, calls, original, req, owner, native, next, action }
}

test('Feishu grants once, aborts the losing DSH route and defers patch until after ACK', async () => {
  const { interaction, sent, patches, calls, original, req, owner, native, next, action } = setup()
  const result = interaction.request(req, next, owner)
  assert.equal(calls[0], 'active')
  const signal = calls[1]
  assert.notEqual(signal, original.signal)
  signal.addEventListener('abort', () => native.resolve('cancelled'))
  await interaction.idle()
  assert.equal(sent.length, 1)
  assert.equal(action(), 'accepted')
  assert.equal(action({ decision: 'reject' }), 'expired')
  assert.deepEqual(patches, [])
  assert.equal(signal.aborted, true)
  assert.equal(original.signal.aborted, false)
  assert.equal(await result, 'allowed-once')
  await interaction.idle()
  assert.equal(req.signal, original.signal)
  assert.deepEqual(patches, [{ status: 'decided', source: 'feishu', decision: 'allowed-once' }])
})

test('missing DSH answerer leaves the Feishu card usable and removes the temporary signal', async () => {
  const { interaction, patches, req, owner, native, next, action } = setup()
  delete req.signal
  const result = interaction.request(req, next, owner)
  native.resolve('unavailable')
  await interaction.idle()
  assert.equal(Object.hasOwn(req, 'signal'), false)
  assert.equal(action({ decision: 'reject' }), 'accepted')
  assert.equal(await result, 'rejected')
  await interaction.idle()
  assert.deepEqual(patches, [{ status: 'decided', source: 'feishu', decision: 'rejected' }])
})

test('DSH rejection decides the request, removes the buttons and rejects later clicks', async () => {
  const { interaction, sent, patches, calls, original, req, owner, native, next, action } = setup()
  const result = interaction.request(req, next, owner)
  await interaction.idle()
  native.resolve('rejected')
  assert.equal(await result, 'rejected')
  assert.equal(action(), 'expired')
  assert.equal(calls[1].aborted, false)
  assert.equal(sent[0].signal.aborted, true)
  assert.equal(req.signal, original.signal)
  await interaction.idle()
  assert.deepEqual(patches, [{ status: 'decided', source: 'dsh', decision: 'rejected' }])
})

test('late delivery receipt is still patched when DSH grants before it arrives', async () => {
  const receipt = Promise.withResolvers()
  const deliveryStarted = Promise.withResolvers()
  const { interaction, patches, req, owner, native, next, action } = setup({
    deliver: async (request, recipient, token) => {
      deliveryStarted.resolve(token)
      return receipt.promise
    },
  })
  const result = interaction.request(req, next, owner)
  const token = await deliveryStarted.promise
  assert.equal(action({ token }), 'expired')
  native.resolve('allowed-once')
  assert.equal(await result, 'allowed-once')
  receipt.resolve({ messageId: 'card', chatId: 'direct' })
  await interaction.idle()
  assert.equal(action({ token }), 'expired')
  assert.deepEqual(patches, [{ status: 'decided', source: 'dsh', decision: 'allowed-once' }])
})

test('requires the assigned operator, direct chat and actual card receipt', async () => {
  const { interaction, req, owner, native, next, action } = setup()
  const result = interaction.request(req, next, owner)
  await interaction.idle()
  for (const wrong of [{ openId: 'someone-else' }, { chatId: 'other' }, { chatId: undefined },
    { messageId: 'other' }, { messageId: undefined }, { chatType: 'group' }, { decision: 'always' }]) {
    assert.equal(action(wrong), 'forbidden')
  }
  assert.equal(action({ token: 'unknown' }), 'expired')
  assert.equal(action({ chatType: undefined }), 'accepted')
  native.resolve('cancelled')
  assert.equal(await result, 'allowed-once')
  await interaction.idle()
})

test('separate requests have distinct tokens and handle receipts without a chat ID', async () => {
  const tokens = []
  const interaction = createApprovalInteraction({
    deliver: async (req, owner, token) => {
      tokens.push(token)
      return { messageId: req.callId }
    },
    patch: async () => {},
  })
  const req = { agent: { id: 'session' }, toolName: 'tool' }
  const owner = { openId: 'owner', eligible: () => true }
  const first = interaction.request({ ...req, callId: 'first' }, async () => 'unavailable', owner)
  const second = interaction.request({ ...req, callId: 'second' }, async () => 'unavailable', owner)
  await interaction.idle()
  assert.equal(tokens.length, 2)
  assert.notEqual(tokens[0], tokens[1])
  const action = { token: tokens[0], decision: 'allow', openId: 'owner', messageId: 'second' }
  assert.equal(interaction.action(action), 'forbidden')
  assert.equal(interaction.action({ ...action, messageId: 'first' }), 'accepted')
  interaction.invalidate((matchedOwner, req) => matchedOwner === owner && req.callId === 'second')
  assert.equal(await first, 'allowed-once')
  assert.equal(await second, 'unavailable')
  await interaction.idle()
})

test('delivery error or unusable receipt leaves the DSH route pending', async () => {
  const deliveryError = new Error('send failed')
  for (const deliver of [async () => { throw deliveryError }, async () => ({ messageId: '' })]) {
    const { interaction, patches, calls, failures, req, owner, native, next } = setup({ deliver })
    const result = interaction.request(req, next, owner)
    let resolved = false
    void result.then(() => { resolved = true })
    await interaction.idle()
    assert.equal(resolved, false)
    assert.equal(calls[1].aborted, false)
    assert.equal(failures.length, 1)
    assert.equal(failures[0].phase, 'deliver')
    assert.deepEqual(patches, [])
    native.resolve('allowed-once')
    assert.equal(await result, 'allowed-once')
  }
})

test('on bridge stop or eligibility change, expire the card and preserve the DSH route', async () => {
  for (const stop of [true, false]) {
    const { interaction, sent, patches, calls, req, owner, native, next, action } = setup()
    let eligible = true
    owner.eligible = () => eligible
    const result = interaction.request(req, next, owner)
    await interaction.idle()
    interaction.invalidate(() => false)
    assert.equal(sent[0].signal.aborted, false)
    if (stop) interaction.invalidate()
    else eligible = false
    assert.equal(action(), 'expired')
    await interaction.idle()
    assert.equal(calls[1].aborted, false)
    assert.deepEqual(patches, [{ status: 'expired' }])
    native.resolve('rejected')
    assert.equal(await result, 'rejected')
  }
})

test('Host abort and native cancellation expire the card', async () => {
  for (const hostAborts of [true, false]) {
    const { interaction, patches, original, calls, req, owner, native, next, action } = setup()
    const result = interaction.request(req, next, owner)
    await interaction.idle()
    if (hostAborts) {
      original.abort()
      assert.equal(calls[1].aborted, true)
      assert.equal(action(), 'expired')
    } else native.resolve('cancelled')
    assert.equal(await result, 'cancelled')
    assert.equal(action(), 'expired')
    await interaction.idle()
    assert.deepEqual(patches, [{ status: 'expired' }])
    native.resolve('cancelled')
  }
})

test('does not take over an unowned, ineligible, aborted or incompatible Host request', async () => {
  const { interaction, sent, calls, original, req, owner, native, next } = setup()
  native.resolve('rejected')
  assert.equal(await interaction.request(req, next), 'rejected')
  owner.eligible = () => false
  assert.equal(await interaction.request(req, next, owner), 'rejected')
  owner.eligible = () => true
  assert.equal(await interaction.request(Object.freeze({ ...req }), next, owner), 'rejected')
  assert.equal(await interaction.request(Object.create({ signal: original.signal }), next, owner), 'rejected')
  assert.equal(await interaction.request(Object.preventExtensions({}), next, owner), 'rejected')
  const proxy = new Proxy(req, { getOwnPropertyDescriptor() { throw new Error('cannot inspect') } })
  assert.equal(await interaction.request(proxy, next, owner), 'rejected')
  original.abort()
  assert.equal(await interaction.request(req, next, owner), 'cancelled')
  assert.deepEqual(calls, Array(6).fill(original.signal))
  assert.deepEqual(sent, [])
})

test('does not send after owner already invalidated or Host already cancelled the request', async () => {
  for (const cancellation of ['host', 'eligibility']) {
    const { interaction, sent, original, req, owner, native, next } = setup()
    let eligible = true
    owner.eligible = () => eligible
    const result = interaction.request(req, next, owner)
    if (cancellation === 'host') original.abort()
    else eligible = false
    native.resolve('unavailable')
    assert.equal(await result, cancellation === 'host' ? 'cancelled' : 'unavailable')
    await interaction.idle()
    assert.deepEqual(sent, [])
  }
})

test('contains failed downstream handlers and reports failed patches without changing the winner', async () => {
  const patchError = new Error('patch failed')
  const { interaction, failures, req, owner, action } = setup({ patch: async () => { throw patchError } })
  const result = interaction.request(req, () => { throw new Error('desktop unavailable') }, owner)
  await interaction.idle()
  assert.equal(action(), 'accepted')
  assert.equal(await result, 'allowed-once')
  await interaction.idle()
  assert.deepEqual(failures, [{ error: patchError, phase: 'patch' }])
})

test('ignores delivery rejection after invalidation and leaves a replaced signal alone', async () => {
  const inFlight = Promise.withResolvers()
  const { interaction, failures, req, owner, native, next } = setup({ deliver: () => inFlight.promise })
  const result = interaction.request(req, next, owner)
  await setImmediate()
  interaction.invalidate()
  inFlight.reject(new Error('delivery aborted'))
  const replacement = new AbortController().signal
  req.signal = replacement
  native.resolve('allowed-once')
  assert.equal(await result, 'allowed-once')
  await interaction.idle()
  assert.equal(req.signal, replacement)
  assert.deepEqual(failures, [])
})
