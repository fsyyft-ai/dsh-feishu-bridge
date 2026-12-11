// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@larksuiteoapi/node-sdk'

import { closeApprovalCard, normalizeAction, sendApprovalNotice, sendQuestionCard, sendQuestionPrivate, sendStartupPrivate, stopSending } from '../dist/feishu.js'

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

test('startup, question and approval notifications shorten only their displayed text', async () => {
  const { client, requests } = fakeTransport()
  const root = '/System/Volumes/Data/data'
  const original = `工作区 ${root}/document/development/team`
  const notification = { body: { elements: [{ tag: 'markdown', content: original }] } }
  await sendStartupPrivate(client, 'ou_person', notification, 'startup')
  await sendQuestionPrivate(client, 'ou_person', notification, 'private')
  await sendQuestionCard(client, 'oc_group', notification, 'group')
  await sendApprovalNotice(client, 'ou_person', original, { uuid: 'approval', signal: new AbortController().signal })
  assert.deepEqual(requests.map(({ data }) => data.uuid), ['startup', 'private', 'group', 'approval'])
  assert.deepEqual(requests.slice(0, 3).map(({ data }) => JSON.parse(data.content).body.elements[0].content), Array(3).fill('工作区 /development/team'))
  assert.equal(JSON.parse(requests[3].data.content).text, '工作区 /development/team')
  assert.equal(notification.body.elements[0].content, original)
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

test('approval notices reject invalid open IDs before calling the transport', async () => {
  const { client, requests } = fakeTransport()
  await assert.rejects(sendApprovalNotice(client, 'oc_group', '审批通知'), /INVALID_OPEN_ID/)
  assert.deepEqual(requests, [])
})

test('approval notices pass the UUID and abort signal through the real SDK to its HTTP adapter', async () => {
  const started = Promise.withResolvers()
  const fixtureCredential = 'approval-fixture'
  const client = new Client({
    appId: 'test-app', appSecret: fixtureCredential,
    logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} },
    httpInstance: {
      async post(url) {
        assert.match(url, /\/tenant_access_token\/internal$/)
        return { code: 0, ['tenant_access_token']: 'approval-fixture', expire: 7200 }
      },
      request(request) {
        if (!request.signal) return Promise.resolve(receipt)
        started.resolve(request)
        return new Promise((resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        })
      },
    },
  })
  const controller = new AbortController()
  const result = sendApprovalNotice(client, 'ou_person', '审批通知', { uuid: 'approval-uuid', signal: controller.signal })
  const { headers, ...request } = await Promise.race([started.promise, result])
  assert.equal(headers.Authorization, 'Bearer approval-fixture')
  assert.deepEqual(request, {
    method: 'POST', url: 'https://open.feishu.cn/open-apis/im/v1/messages', signal: controller.signal,
    params: { receive_id_type: 'open_id' },
    data: { receive_id: 'ou_person', msg_type: 'text', content: '{"text":"审批通知"}', uuid: 'approval-uuid' },
  })
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(await sendApprovalNotice(client, 'ou_person', '审批通知'), receipt)
})

test('approval notices retain the generated UUID for legacy calls and skip stopped clients and aborted calls', async () => {
  const { client, requests } = fakeTransport()
  assert.equal(await sendApprovalNotice(client, 'ou_person', '审批通知'), receipt)
  assert.match(requests[0].data.uuid, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/)
  const controller = new AbortController()
  const options = { uuid: 'approval-uuid', signal: controller.signal }
  assert.equal(await sendApprovalNotice(client, 'ou_person', '审批通知', options), receipt)
  assert.equal(requests[1].data.uuid, options.uuid)
  controller.abort()
  await assert.rejects(sendApprovalNotice(client, 'ou_person', '审批通知', options), { name: 'AbortError' })
  stopSending(client)
  await assert.rejects(sendApprovalNotice(client, 'ou_person', '审批通知'), /连接已停止/)
  assert.equal(requests.length, 2)
})

test('terminal approval updates keep the original message and may finish after the socket stops', async () => {
  const requests = []
  const client = { request: async request => { requests.push(request); return receipt } }
  stopSending(client)
  assert.equal(await closeApprovalCard(client, 'om_approval', card), receipt)
  const [{ signal, ...request }] = requests
  assert.ok(signal instanceof AbortSignal)
  assert.deepEqual(request, {
    method: 'PATCH', url: 'open-apis/im/v1/messages/om_approval', data: { content: JSON.stringify(card) },
  })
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
