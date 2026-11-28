// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeAction, sendQuestionCard, sendQuestionPrivate, sendStartupPrivate, stopSending } from '../dist/feishu.js'

const card = { schema: '2.0', body: { elements: [{ tag: 'markdown', element_id: 'status', content: '待答' }] } }
const receipt = { code: 0, data: { message_id: 'om_question' } }

function fakeTransport({ flat = false, response = receipt } = {}) {
  const requests = []
  const im = {
    message: {
      async create(request) { requests.push(request); return response },
      reply() { assert.fail('notification must use message.create') },
    },
  }
  return { client: { im: flat ? im : { v1: im } }, requests }
}

function assertRequest(request, type, id, uuid) {
  assert.deepEqual(request, {
    params: { receive_id_type: type },
    data: { receive_id: id, msg_type: 'interactive', content: JSON.stringify(card), uuid },
  })
}

test('sends startup and private question cards by open_id and group question cards by chat_id', async () => {
  for (const flat of [true, false]) {
    const { client, requests } = fakeTransport({ flat })
    assert.equal(await sendStartupPrivate(client, 'ou_person', card, 'startup-uuid'), receipt)
    assert.equal(await sendQuestionPrivate(client, 'ou_person', card, 'private-uuid'), receipt)
    assert.equal(await sendQuestionCard(client, 'oc_group', card, 'group-uuid'), receipt)
    assert.equal(requests.length, 3)
    assertRequest(requests[0], 'open_id', 'ou_person', 'startup-uuid')
    assertRequest(requests[1], 'open_id', 'ou_person', 'private-uuid')
    assertRequest(requests[2], 'chat_id', 'oc_group', 'group-uuid')
  }
})

test('question helpers generate default UUIDs and reject stopped connections or invalid requests', async () => {
  const { client, requests } = fakeTransport()
  await sendQuestionPrivate(client, 'ou_person', card)
  await sendQuestionCard(client, 'oc_group', card)
  const uuids = requests.map(request => request.data.uuid)
  for (const uuid of uuids) assert.match(uuid, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/)
  assert.notEqual(uuids[0], uuids[1])

  await assert.rejects(sendStartupPrivate(client, 'oc_group', card, 'uuid'), /INVALID_OPEN_ID/)
  await assert.rejects(sendQuestionPrivate(client, 'ou_bad id', card, 'uuid'), /INVALID_OPEN_ID/)
  const invalidCard = { body: { elements: [{ element_id: 'same' }, { element_id: 'same' }] } }
  await assert.rejects(sendQuestionCard(client, 'oc_group', invalidCard, 'uuid'), { code: 'DUPLICATE_ELEMENT_ID' })
  stopSending(client)
  await assert.rejects(sendQuestionCard(client, 'oc_group', card, 'uuid'), /连接已停止/)
  assert.equal(requests.length, 2)

  const rejected = fakeTransport({ response: { code: 230001, msg: 'rejected' } })
  await assert.rejects(sendQuestionCard(rejected.client, 'oc_group', card, 'uuid'), { code: 230001 })
})

test('normalizes form values separately from button payload, identity, and routing', () => {
  const inherited = { q6_custom: 'inherited' }
  const form = Object.assign(Object.create(inherited), {
    constructor: 'unsafe',
    q0_choice: ['0', 1, 'x'.repeat(201)],
    q0_custom: '好'.repeat(8002),
    q1_choice: '2',
    q2_custom: { malformed: true },
    spoof: 'ignored',
  })
  Object.defineProperty(form, '__proto__', { value: 'unsafe', enumerable: true })
  const normalized = normalizeAction({ event: {
    operator: { open_id: 'ou_person' }, open_chat_id: 'oc_outer', open_message_id: 'om_outer', chat_type: 'group',
    context: { open_chat_id: 'oc_private', open_message_id: 'om_card', chat_type: 'p2p' },
    action: { value: { action: 'questionSubmit', token: 'token', chatType: 'group', openId: 'ou_spoof' }, form_value: form },
  } })
  assert.deepEqual(normalized, {
    openId: 'ou_person', chatId: 'oc_private', messageId: 'om_card', sourceMessageId: 'om_card', chatType: 'p2p',
    value: { action: 'questionSubmit', token: 'token', chatType: 'group', openId: 'ou_spoof' },
    formValue: { q0_choice: ['0', null, 'x'.repeat(200)], q0_custom: '好'.repeat(8001), q1_choice: '2' },
  })
  assert.equal(normalizeAction({ chat_type: 'group' }).chatType, 'group')
  assert.equal(normalizeAction({ context: { chat_type: 'unexpected' }, action: { value: { chatType: 'p2p' } } }).chatType, undefined)
})

test('keeps absent callback fields optional and bounds oversized forms without hiding overflow', () => {
  for (const form_value of [undefined, null, 'invalid', []]) {
    const action = normalizeAction({ action: { form_value } })
    assert.equal(Object.hasOwn(action, 'formValue'), false)
    assert.equal(Object.hasOwn(action, 'chatType'), false)
  }
  assert.deepEqual(normalizeAction({ action: { form_value: {} } }).formValue, {})

  const form_value = Object.fromEntries(Array.from({ length: 41 }, (_, index) => [`q${index}_choice`, '0']))
  form_value.q0_choice = Array(102).fill('0')
  const { formValue } = normalizeAction({ action: { form_value } })
  assert.equal(Object.keys(formValue).length, 40)
  assert.equal(Object.hasOwn(formValue, 'q40_choice'), false)
  assert.equal(formValue.q0_choice.length, 101)
})
