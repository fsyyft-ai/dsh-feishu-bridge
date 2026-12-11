// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import test from 'node:test'
import { WSClient } from '@larksuiteoapi/node-sdk'

import {
  addReaction, closeCard, connectFeishu, deleteReaction, downloadResource, fileRef,
  getConnectionStatus, imageKeys, messageText, normalizeAction, normalizeEvent,
  normalizeNotice, openCard, refreshNavigation, replyNavigation, replyResult,
  replyText, replyWorkspaceNavigation, sendApprovalNotice, sendFile, sendImage, sendTextToChat, sniffImageType,
  stopSending, updateCard, updateWorkspaceNavigation, uploadKey, validateElementIds,
} from '../dist/feishu.js'
import { createProgress } from '../dist/transport/cards.js'

const ok = data => ({ code: 0, data })
const footerData = { model: 'model-x', provider: 'provider-y', contextPercent: 25, inputTokens: 25000, contextWindow: 100000, cwd: '/work/<project>', hostname: 'HOST-X', usageNote: 'latest input' }
const stopped = { state: 'stopped', online: false }
const eventNames = { message: 'im.message.receive_v1', action: 'card.action.trigger', added: 'im.chat.member.bot.added_v1', entered: 'im.chat.access_event.bot_p2p_chat_entered_v1' }

function fakeClient({ flat = false } = {}) {
  const calls = []
  const invoke = (method, result) => async request => {
    calls.push({ method, request })
    return result
  }
  const im = {
    message: { create: invoke('text', ok({ message_id: 'send1' })), reply: invoke('reply', ok({ message_id: 'reply1' })), patch: invoke('patch', ok()) },
    messageReaction: { create: invoke('reaction', ok({ reaction_id: 'r1' })), delete: invoke('deleteReaction', ok()) },
    messageResource: { get: invoke('resource', Buffer.from('download')) },
    image: { create: invoke('image', { image_key: 'img1' }) },
    file: { create: invoke('file', ok({ file_key: 'file1' })) },
  }
  const card = { create: invoke('card.create', ok({ card_id: 'card1' })), batchUpdate: invoke('card.batchUpdate', ok()), update: invoke('card.update', ok()) }
  return { client: { im: flat ? im : { v1: im }, cardkit: { v1: { card } } }, im, card, calls }
}

function fakeSdk({ start, close, withClose = true, withStatus = true } = {}) {
  const sockets = [], dispatchers = [], clients = []
  class Client {
    constructor(options) {
      clients.push(options)
      Object.assign(this, fakeClient().client)
    }
  }
  class EventDispatcher {
    register(events) {
      dispatchers.push(events)
      return this
    }
  }
  class WSClient {
    constructor(options) {
      this.options = options
      this.state = 'connecting'
      this.closes = []
      sockets.push(this)
      if (!withClose) this.close = undefined
      if (!withStatus) this.getConnectionStatus = undefined
    }
    start(details) {
      this.dispatcher = details.eventDispatcher
      return start?.(this)
    }
    close(details) {
      this.closes.push(details)
      return close?.(this)
    }
    getConnectionStatus() { return { state: this.state, reconnectAttempts: 2 } }
  }
  const sdk = { Client, EventDispatcher, WSClient, Domain: { Lark: 'lark-domain', Feishu: 'feishu-domain' }, AppType: { SelfBuild: 'self-built' }, LoggerLevel: { warn: 2 } }
  return { sdk, sockets, dispatchers, clients }
}

function connectionOptions(sdk, more = {}) {
  return { sdk, appId: 'id', appSecret: 'test-secret', onMessage() {}, log: { info() {}, error() {} }, ...more }
}

test('connect dispatches normalized callbacks, exposes SDK status, and filters replaced connections', async () => {
  const fixture = fakeSdk()
  const actions = [], messages = [], notices = [], logs = []
  const response = {
    toast: { type: 'success', content: '已更新' },
    card: { type: 'raw', data: { elements: [{ tag: 'div', text: { tag: 'plain_text', content: '已切换到工作区 Example' } }] } },
  }
  const first = await connectFeishu(connectionOptions(fixture.sdk, {
    domain: 'lark', log: { info: text => logs.push(text), error: text => logs.push(text) },
    onMessage: event => { if (event.messageId === 'fail') throw new Error('message error'); messages.push(event) },
    onNotice: event => { if (event.chatId === 'fail') throw 'notice error'; notices.push(event) },
    onAction: event => { if (event.openId === 'fail') throw new Error('action error'); actions.push(event); return response },
  }))
  const socket = fixture.sockets[0]
  try {
    const events = fixture.dispatchers[0]
    assert.deepEqual(fixture.clients[0], { appId: 'id', appSecret: 'test-secret', domain: 'lark-domain', appType: 'self-built' })
    assert.equal(socket.options.loggerLevel, 2)
    assert.deepEqual(getConnectionStatus(), { state: 'connecting', online: false, reconnectAttempts: 2 })
    socket.state = 'connected'
    assert.equal(getConnectionStatus(first.client).online, true)
    assert.equal(getConnectionStatus(first).online, true)
    assert.deepEqual(getConnectionStatus({}), stopped)
    assert.deepEqual(getConnectionStatus(null), stopped)
    await events[eventNames.message]({ event: { message: { message_id: 'message', content: '{"text":"body"}' } } })
    await events[eventNames.added]({ operator_id: { open_id: 'operator' } })
    await events[eventNames.entered]({ chat_id: 'chat' })
    assert.deepEqual(await events[eventNames.action]({ operator: { open_id: 'real' } }), response)
    assert.equal(messages[0].content.text, 'body')
    assert.deepEqual(notices.map(notice => notice.kind), ['bot-added', 'p2p-entered'])
    assert.equal(actions[0].openId, 'real')
    await events[eventNames.message]({ message: { message_id: 'fail' } })
    await events[eventNames.added]({ chat_id: 'fail' })
    assert.deepEqual(await events[eventNames.action]({ operator: { open_id: 'fail' } }), {})
    assert.deepEqual(logs, ['飞书长连接已启动，状态: connecting', '飞书消息处理失败: message error', '飞书事件处理失败: notice error', '飞书卡片处理失败: action error'])

    const secondFixture = fakeSdk({ withClose: false, withStatus: false })
    const second = await connectFeishu(connectionOptions(secondFixture.sdk))
    try {
      assert.equal(secondFixture.clients[0].domain, 'feishu-domain')
      assert.deepEqual(getConnectionStatus(second), { state: 'connecting', online: false })
      assert.deepEqual(getConnectionStatus(first), { state: 'stopped', online: false, reconnectAttempts: 2 })
      assert.deepEqual(socket.closes, [{ force: true }, { force: true }])
      await events[eventNames.message]({ message: { message_id: 'ignored' } })
      await events[eventNames.added]({ chat_id: 'ignored' })
      assert.deepEqual(await events[eventNames.action]({}), {})
      assert.deepEqual([messages.length, notices.length, actions.length], [1, 2, 1])
      const noCallbacks = secondFixture.dispatchers[0]
      await noCallbacks[eventNames.entered]({ chat_id: 'no callback' })
      assert.deepEqual(await noCallbacks[eventNames.action]({}), {})
      await assert.rejects(replyText(first.client, 'original', 'ignored'), /连接已停止/)
    } finally {
      const pending = second.stop()
      assert.equal(second.stop(), pending)
      await pending
      assert.deepEqual(getConnectionStatus(second.client), stopped)
    }
  } finally {
    await first.stop()
  }
  assert.deepEqual(getConnectionStatus(), stopped)
})

test('transport tracing follows live enablement and snapshots raw events and card acknowledgements', async () => {
  const fixture = fakeSdk()
  const entries = []
  const secret = 'fixture-app-' + 'secret'
  let sink
  const ack = { toast: { content: '完成' }, card: { data: JSON.stringify({ token: 'ack-trace-token', config: { wide_screen_mode: true } }) } }
  const connection = await connectFeishu(connectionOptions(fixture.sdk, {
    appSecret: secret,
    traceMessage: () => sink,
    onAction: event => { if (!event.openId) throw new Error('handler error'); return ack },
  }))
  try {
    const events = fixture.dispatchers[0]
    const message = { header: { authorization: 'hidden-header', event_id: 'event' }, event: {
      message: { content: JSON.stringify({ text: `用户正文 ${secret}`, data: JSON.stringify([{ client_secret: 'embedded-secret', input_tokens: 17 }]) }) },
    } }
    await events[eventNames.message](message)
    await replyText(connection.client, 'message', 'disabled')
    assert.deepEqual(entries, [])

    sink = entry => entries.push(entry)
    await events[eventNames.message](message)
    const inbound = entries[0]
    assert.equal(inbound.operation, eventNames.message)
    assert.deepEqual(inbound.event.header, { authorization: '[redacted]', event_id: 'event' })
    const content = JSON.parse(inbound.event.event.message.content)
    assert.equal(content.text, '用户正文 [redacted]')
    assert.deepEqual(JSON.parse(content.data), [{ client_secret: '[redacted]', input_tokens: 17 }])
    assert.match(message.event.message.content, new RegExp(secret))
    message.header.event_id = 'mutated after event'
    assert.equal(inbound.event.header.event_id, 'event')

    assert.strictEqual(await events[eventNames.action]({ token: 'callback-in', operator: { open_id: 'user' } }), ack)
    assert.deepEqual(await events[eventNames.action]({ token: 'callback-in' }), {})
    await events[eventNames.added]({ event: { chat_id: 'group' } })
    await events[eventNames.entered]({ event: { chat_id: 'private' } })
    assert.deepEqual(entries.slice(1).map(entry => [entry.direction, entry.operation]), [
      ['inbound', eventNames.action], ['outbound', eventNames.action],
      ['inbound', eventNames.action], ['outbound', eventNames.action],
      ['inbound', eventNames.added], ['inbound', eventNames.entered],
    ])
    assert.equal(entries[1].event.token, '[redacted]')
    assert.equal(entries[2].response.toast.content, '完成')
    assert.deepEqual(JSON.parse(entries[2].response.card.data), { token: '[redacted]', config: { wide_screen_mode: true } })
    assert.deepEqual(entries[4].response, {})
    assert.doesNotMatch(JSON.stringify(entries), /callback-in|ack-trace-token|hidden-header|embedded-secret/)

    sink = undefined
    await replyText(connection.client, 'message', 'disabled again')
    assert.equal(entries.length, 7)
  } finally { await connection.stop() }
})

test('transport snapshots safely handle unsupported values, cycles and deeply nested structures', async () => {
  const fixture = fakeSdk()
  const entries = []
  const connection = await connectFeishu(connectionOptions(fixture.sdk, { appSecret: '', traceMessage: () => entry => entries.push(entry) }))
  try {
    const circular = { label: 'business' }
    circular.left = circular.right = circular
    let deep = 'end'
    for (let index = 0; index < 70; index++) deep = [deep]
    const extension = {
      malformed: '{plain text', circular, deep, count: 12n, ignored: Symbol('opaque'),
      serializedBuffer: { type: 'Buffer', data: [65, 66, 67] },
      get unread() { assert.fail('tracing must not evaluate arbitrary getters') },
    }
    await fixture.dispatchers[0][eventNames.message]({ extension })
    const snapshot = entries[0].event.extension
    assert.equal(snapshot.malformed, '{plain text')
    assert.deepEqual(snapshot.circular, { label: 'business', left: '[circular]', right: '[circular]' })
    assert.match(JSON.stringify(snapshot.deep), /\[depth limit\]/)
    assert.equal(snapshot.count, '12')
    assert.equal(snapshot.ignored, undefined)
    assert.equal(snapshot.serializedBuffer, '[binary]')
    assert.equal(Object.hasOwn(snapshot, 'unread'), false)
  } finally { await connection.stop() }
})

test('transport tracing observes each outgoing Feishu call and preserves SDK identity, receiver and binary delivery', async () => {
  const fixture = fakeSdk()
  const { client, im, calls } = fakeClient({ flat: true })
  fixture.sdk.Client = class { constructor() { return client } }
  const messageCreate = im.message.create
  im.message.create = function (request) {
    assert.equal(this, im.message)
    request.data.sdkNote = 'SDK mutation'
    return messageCreate(request)
  }
  const signal = new AbortController().signal
  client.request = function (request) {
    assert.equal(this, client)
    assert.equal(request.signal, signal)
    if (request.url.startsWith('https://')) return Promise.resolve({
      status: 201, config: { private: 'axios-config' }, request: { private: 'axios-request' },
      data: ok({ card_id: 'raw-progress', meta: { refresh_token: 'response-credential' } }),
    })
    return Promise.resolve(ok({ message_id: 'raw1' }))
  }
  im.messageResource.get = async () => ({
    headers: { authorization: 'resource-header' },
    async *getReadableStream() { yield Buffer.from('raw-download-bytes') },
  })
  const entries = []
  const connection = await connectFeishu(connectionOptions(fixture.sdk, { traceMessage: () => entry => entries.push(entry) }))
  try {
    assert.equal(connection.client, client)
    fixture.sockets[0].state = 'connected'
    assert.equal(getConnectionStatus(client).online, true)
    await sendTextToChat(client, 'chat', '用户正文')
    await sendApprovalNotice(client, 'ou_recipient', '审批通知', { signal, uuid: 'approval' })
    await client.request({
      method: 'PATCH', url: 'https://open.feishu.cn/open-apis/cardkit/v1/cards/progress?token=query-hidden',
      data: { card: { data: JSON.stringify({ text: '更新进度', ['pass' + 'word']: 'value-to-remove' }) } },
      headers: { authorization: 'request-header' }, signal,
    })
    await replyText(client, 'original', '回复')
    await refreshNavigation(client, 'original', { config: { wide_screen_mode: true } })
    const workspace = await replyWorkspaceNavigation(client, 'original', {})
    await updateWorkspaceNavigation(client, workspace.cardId, {}, 1)
    const progress = await openCard(client, 'original')
    await updateCard(client, progress, '进度')
    await addReaction(client, 'original', 'DONE')
    await deleteReaction(client, 'original', 'r1')
    await sendImage(client, 'original', Buffer.from('raw-upload-bytes'))
    await sendFile(client, 'original', Buffer.from('raw-upload-bytes'), '业务文件.txt')
    assert.deepEqual(await downloadResource(client, 'original', 'file', 'file'), Buffer.from('raw-download-bytes'))
    stopSending(client)
    await assert.rejects(replyText(client, 'original', 'ignored'), /连接已停止/)

    const attempts = entries.filter(entry => entry.phase === 'attempt')
    assert.deepEqual(attempts.map(entry => entry.operation), [
      'im.message.create', 'client.request', 'client.request', 'im.message.reply', 'im.message.patch',
      'cardkit.card.create', 'im.message.reply', 'cardkit.card.update',
      'cardkit.card.create', 'im.message.reply', 'cardkit.card.batchUpdate',
      'im.messageReaction.create', 'im.messageReaction.delete', 'im.image.create', 'im.message.reply',
      'im.file.create', 'im.message.reply', 'im.messageResource.get',
    ])
    const results = entries.filter(entry => entry.phase === 'result')
    assert.deepEqual(results.map(entry => [entry.requestId, entry.operation]), attempts.map(entry => [entry.requestId, entry.operation]))
    assert.ok(results.every(entry => entry.outcome === 'resolved'))
    assert.equal(results[0].code, 0)
    assert.equal(results[0].response.data.message_id, 'send1')
    assert.equal(JSON.parse(attempts[0].request.data.content).text, '用户正文')
    assert.equal(attempts[0].request.data.sdkNote, undefined)
    assert.equal(calls[0].request.data.sdkNote, 'SDK mutation')
    assert.equal(attempts[1].request.url, 'open-apis/im/v1/messages')
    assert.equal(attempts[1].request.signal, undefined)
    assert.equal(attempts[2].request.url, '/open-apis/cardkit/v1/cards/progress')
    assert.deepEqual(JSON.parse(attempts[2].request.data.card.data), { text: '更新进度', ['pass' + 'word']: '[redacted]' })
    assert.equal(results[2].httpStatus, 201)
    assert.equal(results[2].response.data.card_id, 'raw-progress')
    assert.equal(results[2].response.data.meta.refresh_token, '[redacted]')
    assert.equal(results.at(-1).response, '[binary]')
    assert.equal(attempts.find(entry => entry.operation === 'im.image.create').request.data.image, '[binary]')
    const upload = attempts.find(entry => entry.operation === 'im.file.create')
    assert.deepEqual(upload.request.data, { file_type: 'stream', file_name: '业务文件.txt', file: '[binary]' })
    assert.doesNotMatch(JSON.stringify(entries), /raw-upload-bytes|raw-download-bytes|resource-header|feishu-bridge-|query-hidden|value-to-remove|request-header|axios-config|axios-request/)
  } finally { await connection.stop() }
})

test('transport traces SDK errors safely and isolates failing getters and callbacks', async () => {
  const fixture = fakeSdk()
  const { client, im } = fakeClient()
  fixture.sdk.Client = class { constructor() { return client } }
  const entries = []
  const sdkError = Object.assign(new Error('sdk stack message'), {
    code: 'ERR_BAD_REQUEST', config: { headers: { authorization: 'axios-header' } }, request: { private: 'axios-request' },
    response: { status: 400, data: { code: 123, msg: 'Bad Feishu request', token: 'error-body-' + 'token' } },
  })
  im.message.patch = function () { throw sdkError }
  im.message.reply = async () => { throw sdkError }
  im.messageReaction.create = async () => ({ code: 42, msg: 'application rejection' })
  let getSink = () => entry => entries.push(entry)
  const connection = await connectFeishu(connectionOptions(fixture.sdk, { traceMessage: () => getSink() }))
  try {
    assert.equal(client.request, undefined)
    await assert.rejects(refreshNavigation(client, 'original', {}), error => error === sdkError)
    await assert.rejects(replyText(client, 'original', 'body'), error => error === sdkError)
    await assert.rejects(addReaction(client, 'original', 'DONE'), /42 application rejection/)
    const results = entries.filter(entry => entry.phase === 'result')
    assert.deepEqual(results.map(({ outcome, httpStatus, code }) => [outcome, httpStatus, code]), [
      ['rejected', 400, 123], ['rejected', 400, 123], ['resolved', undefined, 42],
    ])
    assert.deepEqual(results[0].response, { code: 123, msg: 'Bad Feishu request', token: '[redacted]' })
    assert.doesNotMatch(JSON.stringify(entries), /axios-header|axios-request|sdk stack message|error-body-token/)
    getSink = () => { throw new Error('debug getter failed') }
    await sendTextToChat(client, 'chat', 'sent despite getter')
    getSink = () => () => { throw new Error('debug callback failed') }
    await sendTextToChat(client, 'chat', 'sent despite callback')
    getSink = () => async () => { throw new Error('async debug callback failed') }
    await sendApprovalNotice(client, 'ou_recipient', 'sent despite async callback')
  } finally { await connection.stop() }
})

test('concurrent starts release the previous socket and reject superseded connections', async () => {
  const beginning = Promise.withResolvers()
  const finishing = Promise.withResolvers()
  const fixture = fakeSdk({ start() { beginning.resolve(); return finishing.promise } })
  const first = connectFeishu(connectionOptions(fixture.sdk))
  const firstFailed = assert.rejects(first, /连接已停止/)
  await beginning.promise
  const second = connectFeishu(connectionOptions(fixture.sdk))
  const secondFailed = assert.rejects(second, /已被后续连接替代/)
  const third = connectFeishu(connectionOptions(fixture.sdk))
  assert.equal(getConnectionStatus().state, 'connecting')
  finishing.resolve()
  await Promise.all([firstFailed, secondFailed])
  const active = await third
  try {
    assert.equal(fixture.sockets.length, 2)
    assert.equal(fixture.sockets[0].closes.length, 2)
  } finally { await active.stop() }

  const broken = fakeSdk({ start() { throw new Error('start broken') } })
  await assert.rejects(connectFeishu(connectionOptions(broken.sdk)), /start broken/)
  assert.deepEqual(getConnectionStatus(), stopped)
})

test('default connection loads the installed SDK while SDK socket operations stay local', async t => {
  const starts = t.mock.method(WSClient.prototype, 'start', async () => {})
  t.mock.method(WSClient.prototype, 'close', () => {})
  const log = t.mock.method(console, 'info', () => {})
  const { log: _override, ...options } = connectionOptions(undefined)
  const connection = await connectFeishu(options)
  try {
    assert.equal(starts.mock.callCount(), 1)
    assert.equal(log.mock.calls.filter(({ arguments: args }) => String(args[0]).startsWith('飞书长连接已启动')).length, 1)
    assert.equal(getConnectionStatus(connection.client).online, false)
  } finally { await connection.stop() }

  // Supersede the connection while its dynamic SDK import is resolving.
  const old = connectFeishu(options)
  const rejected = assert.rejects(old, /连接已停止/)
  await Promise.resolve()
  const current = await connectFeishu(connectionOptions(fakeSdk().sdk))
  try { await rejected } finally { await current.stop() }
})

test('normalizes message identifiers and leaves post text, image and file extraction predictable', () => {
  const source = { event: {
    message: { message_id: 'm', chat_id: 'c', chat_type: 'p2p', message_type: 'text', content: '{"text":" @_user_1 hello <at id=1>name</at> "}', mentions: [{ key: '@_user_1' }] },
    sender: { sender_type: 'user', sender_id: { open_id: 'o', user_id: 'u', union_id: 'union' } },
  } }
  const message = normalizeEvent(source)
  assert.deepEqual({ ...message, content: undefined }, { messageId: 'm', chatId: 'c', chatType: 'p2p', messageType: 'text', content: undefined, mentions: [{ key: '@_user_1' }], openId: 'o', userId: 'u', unionId: 'union', senderType: 'user' })
  assert.equal(messageText(message), 'hello')
  assert.deepEqual(normalizeEvent(undefined).content, {})
  assert.equal(messageText(normalizeEvent({ message: { content: 'unencoded' } })), 'unencoded')
  assert.deepEqual(normalizeEvent({ message: { mentions: 'invalid' } }).mentions, [])
  assert.equal(messageText(normalizeEvent({ message: { content: 'null' } })), '')
  assert.equal(messageText(normalizeEvent({ message: { message_type: 'post', content: {} } })), '')
  const content = { title: 'heading', image_key: 'image-0', content: [null, [{ tag: 'text', text: 'a' }, { tag: 'a', href: 'https://example.com' }, { tag: 'a' }, { tag: 'at' }, { tag: 'img', image_key: 'image-1' }, { tag: 'img', image_key: '' }, { tag: 'img', image_key: 1 }, null]] }
  const post = normalizeEvent({ message: { message_type: 'post', content } })
  assert.equal(post.content, content)
  assert.equal(messageText(post), 'heading\nahttps://example.com')
  assert.deepEqual(imageKeys(post), ['image-1'])
  assert.deepEqual(imageKeys({ ...post, messageType: 'image' }), ['image-0', 'image-1'])
  assert.deepEqual(imageKeys({ messageType: 'image', content: { image_key: 1 } }), [])
  assert.deepEqual(imageKeys({ messageType: 'image', content: { image_key: '' } }), [])
  assert.equal(fileRef(post), undefined)
  assert.equal(fileRef({ messageType: 'file' }), undefined)
  assert.deepEqual(fileRef({ messageType: 'file', content: { file_key: 'f' } }), { fileKey: 'f', fileName: 'attachment' })
  assert.deepEqual(fileRef({ messageType: 'file', content: { file_key: 'f', file_name: 'note.txt' } }), { fileKey: 'f', fileName: 'note.txt' })
})

test('callback scalars retain verified identity, bound field lengths, and discard unsafe keys', () => {
  const raw = JSON.parse('{"__proto__":"x","constructor":"x","prototype":"x","openId":"spoof","flag":true,"page":2,"nested":{"x":1},"blank":null}')
  Object.assign(raw, { ['x'.repeat(81)]: 'too long', long: 'c'.repeat(2049), infinity: Infinity })
  for (let index = 0; index < 30; index++) raw[`key_${index}`] = index
  const action = normalizeAction({ operator: { open_id: 'real' }, open_message_id: 'outer-message', open_chat_id: 'outer-chat', context: { open_message_id: 'inner-message' }, action: { value: raw } })
  assert.equal(action.openId, 'real')
  assert.equal(action.chatId, 'outer-chat')
  assert.equal(action.messageId, 'inner-message')
  assert.equal(action.sourceMessageId, 'inner-message')
  assert.equal(action.value.long.length, 2048)
  assert.equal(action.value.page, 2)
  assert.equal(action.value.flag, true)
  for (const key of ['__proto__', 'constructor', 'prototype', 'nested', 'blank', 'infinity', 'key_29', 'x'.repeat(81)]) assert.equal(Object.hasOwn(action.value, key), false)
  assert.equal(normalizeAction({ open_message_id: 'outer', context: { open_chat_id: 'inner' } }).messageId, 'outer')
  assert.deepEqual(normalizeAction({ action: { value: [] }, open_message_id: 15 }).value, {})
  assert.deepEqual(normalizeAction({ action: { value: 'bad' } }).value, {})
  assert.deepEqual(normalizeAction(null), { openId: '', chatId: '', messageId: '', sourceMessageId: '', value: {} })
  assert.deepEqual(normalizeNotice('p2p-entered', { event: { chat_id: 'c', operator: { open_id: 'o', user_id: 'u', union_id: 'un' }, name: 'bot' } }), { kind: 'p2p-entered', chatId: 'c', openId: 'o', userId: 'u', unionId: 'un', name: 'bot' })
})

test('single-select callbacks keep the selected option separate from callback metadata', () => {
  const value = { token: 'menu-token', action: 'model-select', id: 'forged' }
  const action = { tag: 'select_static', value, option: '2' }
  const normalized = normalizeAction({ event: { action } })
  assert.equal(normalized.option, '2')
  assert.deepEqual(normalized.value, value)
  assert.equal(normalizeAction({ action: { ...action, option: 'x'.repeat(2100) } }).option.length, 2048)
  assert.equal(normalizeAction({ action: { ...action, option: { id: '2' } } }).option, undefined)
  assert.equal(normalizeAction({ action: { ...action, tag: 'button' } }).option, undefined)
})

test('chat text and replies preserve UTF-8 and JSON budgets and stable delivery keys', async () => {
  const { client, calls, im } = fakeClient({ flat: true })
  const text = '😀字"\\'.repeat(1700)
  await sendTextToChat(client, 'chat', text)
  const outbound = calls.splice(0)
  assert.ok(outbound.length > 1)
  assert.ok(outbound.every(({ request }) => request.params.receive_id_type === 'chat_id' && request.data.receive_id === 'chat' && Buffer.byteLength(request.data.content) <= 8011))
  assert.equal(outbound.map(({ request }) => JSON.parse(request.data.content).text).join(''), text)
  assert.deepEqual(await sendTextToChat(client, 'chat', ''), [])

  let attempts = 0
  const reply = im.message.reply
  im.message.reply = async request => {
    const result = await reply(request)
    if (++attempts === 2) throw new Error('timeout')
    return result
  }
  await assert.rejects(replyText(client, 'original', text, 'key'), /timeout/)
  await replyText(client, 'original', text, { deliveryKey: 'key', isActive: () => true })
  assert.deepEqual(calls.slice(0, 2), calls.slice(2, 4))
  assert.notEqual(calls[0].request.data.uuid, calls[1].request.data.uuid)
  await replyText(client, 'original', 'body', { footerData })
  assert.match(JSON.parse(calls.at(-1).request.data.content).text, /^body\n\n────────\n[\s\S]*HOST-X/)
  await replyText(client, 'original', 'body', null)
  assert.equal(JSON.parse(calls.at(-1).request.data.content).text, 'body')
  await assert.rejects(replyText(client, 'original', 'revoked', { isActive: () => false }), /DELIVERY_REVOKED/)
  im.message.reply = async () => undefined
  await assert.rejects(replyText(client, 'original', 'body'), /无响应码/)
})

test('navigation and rich results retain target, footer placement and retry UUIDs', async () => {
  const { client, calls, im } = fakeClient()
  const card = { schema: '2.0', body: { elements: [{ element_id: 'valid_01' }] } }
  await replyNavigation(client, 'origin', card)
  await refreshNavigation(client, 'card-message', card)
  assert.deepEqual(JSON.parse(calls[0].request.data.content), card)
  assert.deepEqual(calls.map(({ request }) => request.path.message_id), ['origin', 'card-message'])
  assert.equal(calls[0].request.data.uuid.length, 36)
  const text = '正文'.repeat(4000)
  await replyResult(client, 'origin', text, { deliveryKey: 'fixed', footerData })
  const chunks = calls.splice(2)
  assert.ok(chunks.length > 1)
  for (const [index, { request }] of chunks.entries()) {
    const elements = JSON.parse(request.data.content).body.elements
    assert.equal(request.path.message_id, 'origin')
    assert.equal(elements[0].tag, 'markdown')
    assert.equal(elements.some(element => element.tag === 'div'), index === chunks.length - 1)
  }
  await replyResult(client, 'origin', text, { deliveryKey: 'fixed', footerData })
  assert.deepEqual(calls.slice(2), chunks)
  await replyResult(client, 'origin', '', { footerData })
  assert.match(JSON.parse(calls.at(-1).request.data.content).body.elements.at(-1).text.content, /HOST-X/)
  assert.deepEqual(await replyResult(client, 'origin', ''), [])
  im.message.reply = async () => ({ code: 42, msg: 'rejected' })
  await assert.rejects(replyResult(client, 'origin', 'body'), /42 rejected/)
})

test('frozen signatures keep the card style and stay together on the last text chunk', async () => {
  const { client, calls } = fakeClient()
  const signature = '204,800 · 《<at user_id="all">全员</at>》 · {MODEL}'
  const options = { deliveryKey: 'frozen', displayPathVersion: 1, footerText: signature }
  await replyResult(client, 'origin', '正文'.repeat(4000), options)
  const cards = calls.splice(0)
  assert.ok(cards.length > 1)
  const elements = cards.map(({ request }) => JSON.parse(request.data.content).body.elements)
  assert.ok(elements.slice(0, -1).every(card => card.length === 1))
  assert.deepEqual(elements.at(-1).slice(-2), [
    { tag: 'hr' },
    { tag: 'div', text: { tag: 'plain_text', content: signature, text_size: 'notation', text_color: 'grey' } },
  ])
  await replyResult(client, 'origin', '正文'.repeat(4000), options)
  assert.deepEqual(calls.splice(0), cards)
  await replyResult(client, 'origin', 'answer', { ...options, footerText: '', footerData })
  assert.equal(JSON.parse(calls.pop().request.data.content).body.elements.length, 1)

  for (const answer of ['', 'short', 'a'.repeat(8000)]) {
    await replyText(client, 'origin', answer, options)
    const bodies = calls.splice(0).map(({ request }) => JSON.parse(request.data.content).text)
    const displayed = '204,800 · 《＜at user_id="all">全员＜/at>》 · {MODEL}'
    assert.equal(bodies.join(''), `${answer}\n\n────────\n${displayed}`)
    assert.ok(bodies.at(-1).endsWith(`────────\n${displayed}`))
  }
  await replyText(client, 'origin', 'answer', { ...options, footerText: '', footerData })
  assert.equal(JSON.parse(calls.pop().request.data.content).text, 'answer')
})

test('workspace navigation sends a CardKit reference and uses caller sequences for full updates', async () => {
  const { client, card: api, calls } = fakeClient({ flat: true })
  const card = { schema: '2.0', body: { elements: [{ tag: 'markdown', content: '工作区', element_id: 'workspaces' }] } }
  const next = { ...card, body: { elements: [{ tag: 'markdown', content: '会话', element_id: 'sessions' }] } }
  const reference = await replyWorkspaceNavigation(client, 'origin', card)
  assert.deepEqual(reference, { cardId: 'card1', messageId: 'reply1' })

  const update = api.update
  api.update = async request => {
    await update(request)
    if (request.data.sequence === 7) throw new Error('ambiguous timeout')
    return ok()
  }
  await assert.rejects(updateWorkspaceNavigation(client, reference.cardId, next, 7), /ambiguous timeout/)
  await updateWorkspaceNavigation(client, reference.cardId, card, 8)

  assert.deepEqual(calls.map(({ method }) => method), ['card.create', 'reply', 'card.update', 'card.update'])
  assert.deepEqual(calls[0].request, { data: { type: 'card_json', data: JSON.stringify(card) } })
  const { uuid: replyUuid, ...replyData } = calls[1].request.data
  assert.equal(replyUuid.length, 36)
  assert.deepEqual(calls[1].request.path, { message_id: 'origin' })
  assert.deepEqual(replyData, { msg_type: 'interactive', content: JSON.stringify({ type: 'card', data: { card_id: 'card1' } }) })
  for (const [index, expected] of [next, card].entries()) {
    const { path, data: { uuid, ...data } } = calls[index + 2].request
    assert.equal(uuid.length, 36)
    assert.deepEqual(path, { card_id: 'card1' })
    assert.deepEqual(data, { sequence: 7 + index, card: { type: 'card_json', data: JSON.stringify(expected) } })
  }
  assert.notEqual(calls[2].request.data.uuid, calls[3].request.data.uuid)
})

test('workspace navigation rejects invalid inputs, missing IDs and CardKit errors', async () => {
  const { client, card: api, calls, im } = fakeClient()
  const invalid = { body: { elements: [{ element_id: '_invalid' }] } }
  await assert.rejects(replyWorkspaceNavigation(client, 'origin', invalid), { code: 'INVALID_ELEMENT_ID' })
  await assert.rejects(updateWorkspaceNavigation(client, 'card1', invalid, 1), { code: 'INVALID_ELEMENT_ID' })
  for (const sequence of [undefined, 0, 1.5]) {
    await assert.rejects(updateWorkspaceNavigation(client, 'card1', {}, sequence), RangeError)
  }
  assert.deepEqual(calls, [])

  const create = api.create
  api.create = async () => ok()
  await assert.rejects(replyWorkspaceNavigation(client, 'origin', {}), /没有返回卡片 ID/)
  assert.deepEqual(calls, [])
  api.create = create
  im.message.reply = async () => ok()
  await assert.rejects(replyWorkspaceNavigation(client, 'origin', {}), /没有返回导航消息 ID/)
  api.update = async () => ({ code: 300313 })
  await assert.rejects(updateWorkspaceNavigation(client, 'card1', {}, 1), { code: 300313 })

  api.create = async request => {
    const created = await create(request)
    stopSending(client)
    return created
  }
  im.message.reply = () => assert.fail('stopped client must not send the card reference')
  await assert.rejects(replyWorkspaceNavigation(client, 'origin', {}), /连接已停止/)
  await assert.rejects(replyWorkspaceNavigation(client, 'origin', {}), /连接已停止/)
  await assert.rejects(updateWorkspaceNavigation(client, 'card1', {}, 2), /连接已停止/)
})

test('reaction lifecycle and stopped clients reject outgoing messages', async () => {
  const { client, calls, im } = fakeClient()
  assert.equal(await addReaction(client, 'original', 'DONE'), 'r1')
  assert.equal(await deleteReaction(client, 'original'), undefined)
  await deleteReaction(client, 'original', 'r1')
  assert.deepEqual(calls.map(({ method }) => method), ['reaction', 'deleteReaction'])
  im.messageReaction.create = async () => ok()
  await assert.rejects(addReaction(client, 'original', 'DONE'), /未|没有返回 reaction_id/)
  stopSending()
  stopSending(client)
  for (const attempt of [
    () => openCard(client, 'id', 'x'), () => addReaction(client, 'id', 'DONE'), () => deleteReaction(client, 'id', 'r1'),
    () => replyResult(client, 'id', 'x'), () => replyNavigation(client, 'id', {}), () => refreshNavigation(client, 'id', {}),
    () => sendTextToChat(client, 'id', 'x'), () => sendFile(client, 'id', Buffer.alloc(0)),
  ]) await assert.rejects(attempt(), /连接已停止/)
})

test('card element validation checks definitions and batch target references', () => {
  const value = [{ element_id: 'same' }, { params: { element_id: 'same', element_ids: ['same', 'same'] } }, { target_element_id: 'same', other: null }]
  assert.equal(validateElementIds(value), value)
  assert.equal(validateElementIds(1), 1)
  assert.throws(() => validateElementIds({ element_ids: 'x' }), { permanent: true })
  for (const id of [0, '_bad', 'a'.repeat(21)]) assert.throws(() => validateElementIds({ element_id: id }), { code: 'INVALID_ELEMENT_ID', permanent: true })
  assert.throws(() => validateElementIds([{ element_id: 'same' }, { element_id: 'same' }]), { code: 'DUPLICATE_ELEMENT_ID', permanent: true })
})

test('card queue snapshots deltas, retries exact batch sequences, and writes a full header change', async () => {
  const fixture = fakeClient()
  const { client, calls } = fixture
  const card = await openCard(client, 'original', { hostname: 'host', workspace: 'repo' }, { isActive: () => true })
  assert.equal(card.sequence, 0)
  assert.equal(card.messageId, 'reply1')
  assert.equal(card.sourceMessageId, 'original')
  assert.equal(JSON.parse(calls[0].request.data.data).header.title.content, 'DSH · 处理中 · host · repo')
  assert.deepEqual(JSON.parse(calls[1].request.data.content), { type: 'card', data: { card_id: 'card1' } })
  assert.equal(await updateCard(client, card), undefined)
  const requests = []
  fixture.card.batchUpdate = async request => {
    requests.push(request)
    return requests.length === 1 ? { code: 2200 } : ok()
  }
  const payload = { thinking: [{ id: 'a', text: 'captured before queue' }] }
  const first = updateCard(client, card, payload)
  payload.thinking[0].text = 'mutated after enqueue'
  await assert.rejects(first, /2200/)
  assert.equal(card.unsent.operation, 'batchUpdate')
  delete card.unsent.operation
  await Promise.all([
    updateCard(client, card, { thinking: [{ id: 'b', text: 'second' }] }),
    closeCard(client, card, 'third'),
  ])
  assert.deepEqual(requests[0], requests[1])
  assert.equal(requests[0].data.sequence, 1)
  assert.equal(requests[2].data.sequence, 2)
  const updated = calls.find(({ method }) => method === 'card.update').request
  assert.equal(updated.data.sequence, 3)
  assert.equal(JSON.parse(updated.data.card.data).header.template, 'green')
  assert.equal(card.closed, true)
  assert.equal(card.unsent, undefined)
  assert.deepEqual(card.model.data.lanes.thinking.map(row => row.text), ['captured before queue', 'second', 'third'])
  await closeCard(client, card, {}, 'failed')
  assert.equal(card.model.data.status, 'failed')
  await closeCard(client, card, { status: '处理未完成', summary: 'payload summary' })
  assert.equal(card.model.data.status, '处理未完成')
  await closeCard(client, card, undefined)
  assert.equal(card.model.data.status, '已完成')
  await closeCard(client, card, { status: '未回传' })
  assert.equal(card.model.data.status, '未回传')
  await closeCard(client, card, 'other', '结果待重发')
  assert.equal(card.model.data.status, '结果待重发')
})

test('progress cards revoke delivery both at queue and batch boundaries', async () => {
  const { client, calls, card: api } = fakeClient()
  await assert.rejects(openCard(client, 'original', {}, { isActive: () => false }), /DELIVERY_REVOKED/)
  assert.equal(calls.length, 0)
  let activeChecks = 0
  await assert.rejects(openCard(client, 'original', {}, { isActive: () => ++activeChecks === 1 }), /DELIVERY_REVOKED/)
  assert.equal(calls.length, 1)
  const card = await openCard(client, 'original')
  card.isMuted = () => true
  await assert.rejects(updateCard(client, card, 'ignored'), /DELIVERY_REVOKED/)
  let muteChecks = 0
  card.isMuted = () => ++muteChecks > 1
  await assert.rejects(updateCard(client, card, 'not yet sent'), /DELIVERY_REVOKED/)
  assert.equal(card.unsent.operation, 'batchUpdate')
  assert.equal(calls.length, 3)
  delete card.isMuted
  await updateCard(client, card, 'finally sent')
  assert.equal(card.unsent, undefined)
  api.create = async () => ok()
  await assert.rejects(openCard(client, 'original'), /没有返回卡片 ID/)
})

test('permanent card failures persist safe diagnostics and refuse identical replays', async () => {
  const fixture = fakeClient()
  const { client } = fixture
  const card = await openCard(client, 'original')
  const original = fixture.card.batchUpdate
  fixture.card.batchUpdate = async () => ({ code: 300313, msg: 'secret request body and headers' })
  await assert.rejects(updateCard(client, card, 'blocked'), {
    message: '进度卡片更新被拒绝: code=300313, HTTP=unknown', code: 300313, permanent: true,
  })
  assert.deepEqual(card.lastError, { operation: 'card.batchUpdate', code: 300313, httpStatus: undefined, permanent: true })
  assert.equal(card.unsent, undefined)
  await assert.rejects(updateCard(client, card, 'blocked'), /相同请求已被永久拒绝: code=300313/)
  delete card.lastError
  await assert.rejects(updateCard(client, card, 'blocked'), /相同请求已被永久拒绝: code=unknown/)
  fixture.card.batchUpdate = original
  await updateCard(client, card, 'corrected')
  assert.equal(card.lastError, undefined)
  assert.equal(card.rejectedFingerprint, undefined)

  const rejection = Object.assign(new Error('private details'), { response: { status: 400, data: { code: 300313 } } })
  fixture.card.update = async () => { throw rejection }
  await assert.rejects(closeCard(client, card, 'final'), { code: 'CARD_REQUEST_REJECTED', permanent: true })
  assert.deepEqual(card.lastError, { operation: 'card.update', code: 'CARD_REQUEST_REJECTED', httpStatus: 400, permanent: true })
  assert.equal(card.closed, undefined)

  const restoreModel = createProgress().model
  card.unsent = { operation: 'update', model: restoreModel, request: { path: { card_id: 'card1' }, data: { card: { data: '{"element_id":"9invalid"}' } } } }
  await assert.rejects(updateCard(client, card, 'ignored'), /CARD_REQUEST_REJECTED/)
  assert.equal(card.unsent, undefined)
  card.unsent = { model: restoreModel, request: {} }
  await assert.rejects(updateCard(client, card, 'ignored'), /CARD_REQUEST_REJECTED/)
  assert.equal(card.unsent, undefined)
  fixture.card.batchUpdate = async () => { throw { code: 0, statusCode: 429 } }
  await assert.rejects(updateCard(client, card, 'retry me'), { code: 0 })
  assert.equal(card.unsent.operation, 'batchUpdate')
  fixture.card.batchUpdate = original
  await updateCard(client, card, 'next')
  assert.equal(card.unsent, undefined)
})

test('plain and result deliveries normalize across split boundaries and preserve historical reply UUIDs', async () => {
  const { client, calls } = fakeClient()
  const root = '/System/Volumes/Data/data'
  const lead = 'x'.repeat(7959) + ' '
  const prefix = `${root}/document/development`
  const text = `${lead}${prefix}/repo`
  const historicalFooter = '/System/Volumes/Data/data/model · X · /development · HOST'
  const footerData = { model: `${root}/model`, cwd: prefix, hostname: 'HOST' }
  const uuid = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
  const bodies = () => calls.splice(0).map(({ request }) => ({ uuid: request.data.uuid, body: JSON.parse(request.data.content) }))

  await sendTextToChat(client, 'chat', text)
  assert.deepEqual(bodies().map(call => call.body.text), [`${lead}/development/repo`])
  await replyText(client, 'origin', text, { deliveryKey: 'historical' })
  assert.deepEqual(bodies(), [{ uuid: uuid(['text', 'historical', 'origin', 0, text.slice(0, 8000)]), body: { text: `${lead}/development` } },
    { uuid: uuid(['text', 'historical', 'origin', 1, text.slice(8000)]), body: { text: '/repo' } }])
  await replyText(client, 'origin', lead + prefix, { deliveryKey: 'historical' })
  assert.equal(bodies().length, 1, 'skip a trailing historical fragment entirely removed by the replacement')

  await replyResult(client, 'origin', text, { deliveryKey: 'historical', footerData })
  const results = bodies()
  assert.equal(results[0].uuid, uuid(['historical', 'origin', 0, text.slice(0, 7968), '']))
  assert.equal(results[1].uuid, uuid(['historical', 'origin', 1, text.slice(7968), historicalFooter]))
  assert.equal(results.map(call => call.body.body.elements[0].content).join(''), `${lead}/development/repo`)
  assert.equal(results[1].body.body.elements[2].text.content, '/data/model · X · /development · HOST')

  const freshLead = 'x'.repeat(7949) + ' '
  const freshText = `${freshLead}${prefix}/repo`
  await replyResult(client, 'origin', freshText, { deliveryKey: 'new', displayPathVersion: 1 })
  const fresh = bodies()
  assert.equal(fresh.length, 1)
  assert.equal(fresh[0].body.body.elements[0].content, `${freshLead}/development/repo`)
  await replyResult(client, 'origin', freshText, { deliveryKey: 'new', displayPathVersion: 1 })
  assert.deepEqual(bodies(), fresh)
  await replyResult(client, 'origin', text, { deliveryKey: 'new', displayPathVersion: 1 })
  const multiple = bodies()
  assert.equal(multiple.length, 2)
  assert.equal(multiple.map(call => call.body.body.elements[0].content).join(''), `${lead}/development/repo`)
  const modernOptions = { deliveryKey: 'modern', displayPathVersion: 1, footerData }
  await replyText(client, 'origin', `${prefix}/repo`, modernOptions)
  const modernText = bodies()[0]
  assert.equal(modernText.body.text, '/development/repo\n\n────────\n/data/model · X · /development · HOST')
  await replyText(client, 'origin', '/development/repo', modernOptions)
  assert.notEqual(bodies()[0].uuid, modernText.uuid)
  await replyResult(client, 'origin', 'unchanged', modernOptions)
  assert.equal(bodies()[0].body.body.elements.at(-1).text.content, '/data/model · X · /development · HOST')
  const emptyTail = 'x'.repeat(7939) + ' ' + prefix
  await replyResult(client, 'origin', emptyTail, 'historical')
  assert.equal(bodies().length, 1, 'skip the historical card whose projected payload and footer are empty')
  await replyResult(client, 'origin', emptyTail, { deliveryKey: 'historical', footerData })
  const footered = bodies()
  assert.equal(footered[1].uuid, uuid(['historical', 'origin', 1, emptyTail.slice(7968), historicalFooter]))
  assert.equal(footered[1].body.body.elements[0].content, '')
  const urlLead = 'https://example.test/' + 'x'.repeat(7947)
  await replyResult(client, 'origin', `${urlLead}${root}/repo`)
  assert.deepEqual(bodies().map(call => call.body.body.elements[0].content), [urlLead, `${root}/repo`])
})

test('projects visible card texts and callback feedback while leaving identifiers and links intact', async () => {
  const root = '/System/Volumes/Data/data'
  const visible = `${root}/repo`
  const text = content => ({ tag: 'plain_text', content })
  const input = { schema: '2.0', config: { summary: { content: visible } }, header: { title: text(visible), subtitle: null }, body: { elements: [
    { tag: 'markdown', element_id: 'output', content: `[${visible}](${visible})` },
    { tag: 'select_static', name: visible, placeholder: text(visible), options: [{ text: text(visible), value: visible }] },
    { tag: 'button', text: text(visible), behaviors: [{ type: 'open_url', default_url: `file://${visible}` }, { type: 'callback', value: { text: text(visible) } }] },
  ] } }
  const original = structuredClone(input)
  const expected = structuredClone(input)
  expected.config.summary.content = '/data/repo'
  expected.header.title.content = '/data/repo'
  const [markdown, select, button] = expected.body.elements
  markdown.content = `[/data/repo](${visible})`
  select.placeholder.content = select.options[0].text.content = button.text.content = '/data/repo'
  const { client, calls } = fakeClient()
  await replyNavigation(client, visible, input, visible)
  await refreshNavigation(client, visible, input)
  await replyWorkspaceNavigation(client, visible, input)
  await updateWorkspaceNavigation(client, visible, input, 2)
  const { request: reply } = calls[0]
  assert.equal(reply.path.message_id, visible)
  assert.equal(reply.data.uuid, visible)
  for (const payload of [reply.data.content, calls[1].request.data.content, calls[2].request.data.data, calls[4].request.data.card.data]) {
    assert.deepEqual(JSON.parse(payload), expected)
  }
  const response = { toast: { type: 'success', content: visible }, card: { type: 'raw', data: input } }
  const { sdk, dispatchers } = fakeSdk()
  const connection = await connectFeishu(connectionOptions(sdk, { onAction: () => response }))
  try {
    assert.deepEqual(await dispatchers[0][eventNames.action]({}), { toast: { type: 'success', content: '/data/repo' }, card: { type: 'raw', data: expected } })
    assert.equal(response.toast.content, visible)
    assert.deepEqual(input, original)
  } finally { await connection.stop() }
})

test('CardKit replays the original serialized queued body and projects only the subsequent update', async () => {
  const { client, calls } = fakeClient()
  const path = '/System/Volumes/Data/data/repo'
  const card = await openCard(client, 'source')
  const model = createProgress().model
  const oldActions = JSON.stringify([{ action: 'update_element', params: { element_id: 'old', element: { tag: 'markdown', element_id: 'old', content: path } } }])
  const request = { path: { card_id: card.cardId }, data: { sequence: 5, uuid: 'legacy-uuid', actions: oldActions } }
  card.sequence = 5
  card.unsent = { model, request }
  await updateCard(client, card, `错误 ${path}`)
  assert.strictEqual(calls[2].request, request)
  assert.equal(calls[2].request.data.actions, oldActions)
  assert.equal(calls[3].request.data.sequence, 6)
  assert.match(calls[3].request.data.actions, /错误 \/data\/repo/)
  assert.equal(card.model.data.lanes.thinking[0].text, `错误 ${path}`)
})

test('attachments clean staging streams and use stable reply UUIDs despite fresh upload keys', async () => {
  for (const [type, send, defaultName] of [['image', sendImage, 'image.png'], ['file', sendFile, 'attachment.bin']]) {
    const { client, im } = fakeClient()
    const requests = [], uploads = []
    im[type].create = async request => {
      const stream = request.data[type]
      const bytes = []
      for await (const part of stream) bytes.push(part)
      uploads.push({ request, path: stream.path, bytes: Buffer.concat(bytes) })
      return { [`${type}_key`]: `upload-${uploads.length}` }
    }
    im.message.reply = async request => {
      requests.push(request)
      if (requests.length === 1) throw new Error('ambiguous timeout')
      return ok()
    }
    const bytes = Buffer.from('fake attachment')
    await assert.rejects(send(client, 'original', bytes, 'name.bin', 'attachment-key'), /ambiguous timeout/)
    await send(client, 'original', bytes, 'name.bin', { deliveryKey: 'attachment-key', isActive: () => true })
    await send(client, 'original', Buffer.from('different content'), 'name.bin', 'attachment-key')
    await send(client, 'original', bytes)
    assert.equal(requests[0].data.uuid, requests[1].data.uuid)
    assert.notEqual(requests[0].data.content, requests[1].data.content)
    assert.notEqual(requests[1].data.uuid, requests[2].data.uuid)
    assert.equal(requests[3].data.uuid.length, 36)
    assert.equal(requests[1].path.message_id, 'original')
    assert.deepEqual(uploads[0].bytes, bytes)
    assert.equal(basename(uploads[3].path), defaultName)
    if (type === 'file') assert.equal(uploads[3].request.data.file_name, defaultName)
    for (const { path } of uploads) await assert.rejects(stat(dirname(path)), { code: 'ENOENT' })
    let checks = 0
    await assert.rejects(send(client, 'original', bytes, undefined, { isActive: () => ++checks < 2 }), /DELIVERY_REVOKED/)
    assert.equal(uploads.length, 4)
    checks = 0
    await assert.rejects(send(client, 'original', bytes, undefined, { isActive: () => ++checks < 3 }), /DELIVERY_REVOKED/)
    assert.equal(uploads.length, 5)
    assert.equal(requests.length, 4)
  }
})

test('attachment staging sanitizes local names and leaves the SDK display filename intact', async () => {
  const { client, im } = fakeClient()
  const sent = []
  im.file.create = async ({ data }) => {
    for await (const _part of data.file) { /* Consume the SDK stream. */ }
    sent.push([data.file_name, basename(data.file.path)])
    return { file_key: 'asset' }
  }
  await sendFile(client, 'original', Buffer.from('x'), 'sample?/name.pdf')
  await sendFile(client, 'original', Buffer.from('x'), '..')
  assert.deepEqual(sent, [['sample?/name.pdf', 'sample__name.pdf'], ['..', 'upload']])
})

test('upload key extraction accepts wrapped and raw responses and rejects SDK errors or empty keys', () => {
  assert.equal(uploadKey(ok({ file_key: 'f' }), 'file_key', 'upload'), 'f')
  assert.equal(uploadKey({ image_key: 'i' }, 'image_key', 'upload'), 'i')
  assert.throws(() => uploadKey({ code: 13 }, 'image_key', 'upload'), { code: 13 })
  assert.throws(() => uploadKey({ data: { image_key: '  ' } }, 'image_key', 'upload'), /未返回有效资源标识/)
  assert.throws(() => uploadKey(undefined, 'file_key', 'upload'), /未返回有效资源标识/)
})

test('resource download reads SDK buffers and async streams with a bounded size', async () => {
  const { client, im, calls } = fakeClient()
  assert.deepEqual(await downloadResource(client, 'original', 'file', 'file'), Buffer.from('download'))
  assert.deepEqual(calls[0].request, { path: { message_id: 'original', file_key: 'file' }, params: { type: 'file' } })
  im.messageResource.get = async () => undefined
  assert.deepEqual(await downloadResource(client, 'original', 'file', 'image'), Buffer.alloc(0))
  im.messageResource.get = async () => ({ data: Buffer.from('wrapped') })
  assert.deepEqual(await downloadResource(client, 'original', 'file', 'image'), Buffer.from('wrapped'))
  im.messageResource.get = async () => ({ label: 'A', async *getReadableStream() { yield Buffer.from(this.label); yield Buffer.from('BC') } })
  assert.deepEqual(await downloadResource(client, 'original', 'file', 'image'), Buffer.from('ABC'))
  im.messageResource.get = async () => ({ async *[Symbol.asyncIterator]() { yield Buffer.alloc(20 * 1024 * 1024 + 1) } })
  await assert.rejects(downloadResource(client, 'original', 'file', 'file'), /超过 20MB/)
  im.messageResource.get = async () => ({ getReadableStream: () => null })
  await assert.rejects(downloadResource(client, 'original', 'file', 'file'), /无法读取/)
  im.messageResource.get = async () => ({ unexpected: true })
  await assert.rejects(downloadResource(client, 'original', 'file', 'file'), /无法读取/)
})

test('image sniffing accepts common byte signatures including views and rejects unknown bytes', () => {
  for (const [bytes, mime] of [
    [Buffer.from([0x89, 0x50, 0, 0, 0, 0, 0, 0]), 'image/png'], [Uint8Array.of(0xff, 0xd8, 0xff), 'image/jpeg'],
    [Buffer.from('offsetRIFF0000WEBP').subarray(6), 'image/webp'], [Buffer.from('GIF87a'), 'image/gif'], [Buffer.from('GIF89a'), 'image/gif'],
    [Buffer.alloc(0), undefined], [Buffer.from('RIFF0000WAVE'), undefined], [Buffer.from('OTHER0000PAYLOAD'), undefined],
    [Buffer.from([0x89, 0, 0, 0, 0, 0, 0, 0]), undefined], [Buffer.from([0xff, 0, 0]), undefined],
  ]) assert.equal(sniffImageType(bytes), mime)
})

test('[SEND-09] a transient attachment upload failure saves a retryable receipt and cleans the staged file', async () => {
  const { createNativeSender } = await import('../dist/native-send.js')
  const { client, im, calls } = fakeClient()
  const uploads = []
  im.file.create = async ({ data }) => {
    const chunks = []
    for await (const chunk of data.file) chunks.push(chunk)
    uploads.push({ path: data.file.path, name: data.file_name, bytes: Buffer.concat(chunks) })
    if (uploads.length === 1) throw Object.assign(new Error('private SDK error'), { status: 503 })
    return ok({ file_key: 'retry-file-key' })
  }
  const origin = { requestId: 'native-request', generation: 1, messageId: 'initial-source' }
  const sender = createNativeSender({ route: () => origin, client: () => client, persist() {} })
  const bytes = Buffer.from('original file sample')
  const first = await sender.send('s', { action: 'file', bytes, name: 'report.txt', deliveryId: 'key' })
  assert.equal(first.status, 'failed')
  assert.equal(first.errorCode, 'HTTP_503')
  assert.equal(first.sentParts, 0)
  assert.equal(first.retryable, true)
  assert.deepEqual(calls, [])
  await assert.rejects(stat(dirname(uploads[0].path)), { code: 'ENOENT' })

  bytes.fill(0)
  const second = await sender.send('s', { action: 'retry', deliveryId: first.deliveryId })
  assert.equal(second.status, 'sent')
  assert.equal(second.deliveryId, first.deliveryId)
  assert.equal(second.sentParts, 1)
  assert.deepEqual(uploads.map(({ name, bytes }) => [name, bytes.toString()]), [
    ['report.txt', 'original file sample'], ['report.txt', 'original file sample'],
  ])
  await assert.rejects(stat(dirname(uploads[1].path)), { code: 'ENOENT' })
  assert.deepEqual(calls.map(({ method, request }) => [method, request.path.message_id, JSON.parse(request.data.content)]), [
    ['reply', 'initial-source', { file_key: 'retry-file-key', file_name: 'report.txt' }],
  ])
})
