// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerSendTool } from '../../dist/send-tool.js'

const cap = 20 * 1024 * 1024
const activeOrigin = { available: true, originToken: 'trusted-origin', deliveries: [] }
const file = { action: 'file', file_path: 'report.pdf' }
const message = { action: 'message', text: 'hello' }

function fixture(options = {}) {
  const calls = [], controller = new AbortController()
  const target = { targetKey: 'opaque' }
  const cwd = '/scope'
  let tool, statusCount = 0
  function step(name) {
    calls.push(name)
    if (name === options.abortAt) controller.abort()
  }
  const disposer = () => {}
  const ctx = {
    tools: { register(definition) { tool = definition; return disposer } },
    workingDirectory: { ensure(owner, signal) {
      step('cwd'); assert.equal(owner, exec.agent); assert.equal(signal, exec.signal); return cwd
    } },
    fs: {
      resolve(path, opts) { step('resolve'); assert.equal(path, options.path ?? file.file_path); assert.deepEqual(opts, { cwd, signal: exec.signal }); return target },
      stat(file, signal) { step('stat'); assert.equal(file, target); assert.equal(signal, exec.signal); return 'info' in options ? options.info : { type: 'file', size: 8 } },
      readBytes(file, signal, capArg) {
        step('read'); assert.equal(file, target); assert.equal(signal, exec.signal); assert.equal(capArg, options.cap ?? cap)
        if (options.error) throw options.error
        return options.bytes ?? Buffer.from('89504e470d0a1a0a', 'hex')
      },
    },
  }
  // The Agent context is not the tool owner's Cordis injection scope.
  const agentCtx = {
    get fs() { throw new Error('cannot get property "fs" without inject') },
    get workingDirectory() { throw new Error('cannot get property "workingDirectory" without inject') },
  }
  const exec = { agent: { session: { id: 'trusted-session' }, ctx: agentCtx }, signal: controller.signal, callId: 'call-42' }
  const bridge = {
    nativeSendStatus(id, args, signal) {
      step(`status${++statusCount}`)
      assert.equal(id, exec.agent.session.id); assert.equal(signal, exec.signal)
      return options.status ? options.status(statusCount, args) : activeOrigin
    },
    nativeSend(id, args, signal, callId) {
      step('send')
      assert.equal(id, exec.agent.session.id); assert.equal(signal, exec.signal); assert.equal(callId, exec.callId)
      options.onSend?.(args)
      return 'result' in options ? options.result : { deliveryId: 'receipt', action: args.action, status: 'sent' }
    },
  }
  assert.equal(registerSendTool(ctx, bridge), disposer)
  return { tool, exec, ctx, calls, controller, run: args => tool.execute(args, exec) }
}

test('registers the exclusive tool with canonical output and trusted execution identity', async () => {
  const f = fixture({ onSend(args) { assert.deepEqual(args, { action: 'message', text: 'hello', deliveryId: 'my-id' }) } })
  assert.equal(f.tool.name, 'feishu_send')
  assert.deepEqual(f.tool.parameters.required, ['action'])
  assert.deepEqual(f.tool.parameters.properties.action.enum, ['message', 'file', 'image', 'status', 'retry'])
  assert.equal(f.tool.parameters.additionalProperties, false)
  assert.equal(f.tool.isConcurrencySafe, undefined)
  assert.match(f.tool.description, /explicitly authorized/)
  assert.deepEqual(f.tool.output.render({}, { status: 'sent' }), [{ type: 'text', text: '{"status":"sent"}' }])
  assert.equal((await f.run({ ...message, deliveryId: 'my-id' })).status, 'sent')
  await fixture({ onSend(args) { assert.deepEqual(args, { action: 'retry', deliveryId: 'retry-id' }) } }).run({ action: 'retry', deliveryId: 'retry-id' })
  await fixture({ status(_n, args) { assert.deepEqual(args, { deliveryId: 'inspect' }); return { status: 'failed' } } }).run({ action: 'status', deliveryId: 'inspect' })
  assert.deepEqual(await fixture().run({ action: 'status' }), { available: true, deliveries: [] })
})

test('validates model arguments and trusted session before invoking the bridge', async () => {
  const f = fixture()
  for (const [args, code] of [
    [null, 'INVALID_ARGUMENT'], [1, 'INVALID_ARGUMENT'], [[], 'INVALID_ARGUMENT'], [{ ...message, sessionId: 'other' }, 'INVALID_ARGUMENT'],
    [{}, 'INVALID_ACTION'], [{ action: 'other' }, 'INVALID_ACTION'], [{ action: 'message' }, 'TEXT_REQUIRED'],
    [{ ...message, text: '  ' }, 'TEXT_REQUIRED'], [{ ...message, text: 'x'.repeat(1024 * 1024 + 1) }, 'TEXT_TOO_LARGE'],
    [{ ...message, file_path: 'other' }, 'INVALID_ARGUMENT'], [{ action: 'status', text: 'hello' }, 'INVALID_ARGUMENT'],
    [{ action: 'retry' }, 'DELIVERY_ID_REQUIRED'], ...[3, ' ', 'x'.repeat(257)].map(deliveryId => [{ ...message, deliveryId }, 'INVALID_DELIVERY_ID']),
    [{ ...file, action: 'image', idempotencyKey: 'custom-key' }, 'INVALID_ARGUMENT'],
    ...[3, ' ', 'x'.repeat(32769), 'bad\0path'].map(file_path => [{ ...file, file_path }, 'INVALID_FILE_PATH']),
    ...['dir/', '.', '..', 'x'.repeat(256)].map(file_path => [{ ...file, file_path }, 'INVALID_FILE_NAME']),
  ]) await assert.rejects(f.run(args), { message: code })
  for (const exec of [undefined, {}, { agent: {} }, { agent: { session: { id: ' ' } } }, { agent: { session: { id: 's' } } }]) {
    await assert.rejects(f.tool.execute(message, exec), { message: 'AGENT_SESSION_REQUIRED' })
  }
  await assert.rejects(f.tool.execute(message, { agent: f.exec.agent }), { message: 'EXECUTION_ABORTED' })
  f.controller.abort()
  await assert.rejects(f.run(message), { message: 'EXECUTION_ABORTED' })
  assert.deepEqual(f.calls, [])
})

test('uses the owning plugin filesystem with the execution agent directory and verified origin', async () => {
  for (const path of ['C:\\docs\\report.pdf', '/tmp/report.pdf', 'folder\\sub/report.pdf']) {
    const f = fixture({ path, info: { type: 'file' }, onSend(args) {
      assert.deepEqual(args, { action: 'file', originToken: activeOrigin.originToken, bytes: Buffer.from('89504e470d0a1a0a', 'hex'), name: 'report.pdf' })
    } })
    assert.equal((await f.run({ ...file, file_path: path })).status, 'sent')
    assert.deepEqual(f.calls, ['status1', 'cwd', 'resolve', 'stat', 'status2', 'read', 'status3', 'send'])
  }
  for (const status of [undefined, { available: false }, { available: true, originToken: 3 }, { available: true, originToken: '' }]) {
    const f = fixture({ status: () => status })
    await assert.rejects(f.run(file), { message: 'NO_ACTIVE_FEISHU_ORIGIN' })
    assert.deepEqual(f.calls, ['status1'])
  }
  for (const key of ['fs', 'workingDirectory']) {
    const f = fixture(); delete f.ctx[key]
    await assert.rejects(f.run(file), { message: 'SCOPED_FILESYSTEM_REQUIRED' })
  }
  const missingEnsure = fixture(); missingEnsure.ctx.workingDirectory = {}
  await assert.rejects(missingEnsure.run(file), { message: 'SCOPED_FILESYSTEM_REQUIRED' })
  const denial = new Error('FS_PERMISSION_DENIED')
  await assert.rejects(fixture({ error: denial }).run(file), denial)
})

test('stat and actual read gate file type, validity and size before sending', async () => {
  for (const info of [undefined, { type: 'directory' }]) {
    await assert.rejects(fixture({ info }).run(file), { message: 'FILE_NOT_REGULAR' })
  }
  for (const size of [Infinity, -1, cap + 1]) {
    const f = fixture({ info: { type: 'file', size } })
    await assert.rejects(f.run(file), { message: 'FILE_SIZE_INVALID' })
    assert.ok(!f.calls.includes('read'))
  }
  for (const bytes of ['bytes', new Uint8Array(), new Uint8Array(cap + 1)]) {
    await assert.rejects(fixture({ bytes }).run(file), { message: 'FILE_SIZE_INVALID' })
  }
})

test('image signatures accept PNG, JPEG, GIF and WebP with the separate image cap', async () => {
  const image = { ...file, action: 'image' }
  const cap = 10_000_000
  for (const bytes of [Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('ffd8ff', 'hex'), ...['GIF87a', 'GIF89a', 'RIFF0000WEBP'].map(s => Buffer.from(s))]) {
    const f = fixture({ bytes, cap, onSend(args) {
      assert.deepEqual(args, { action: 'image', deliveryId: 'custom-key', originToken: activeOrigin.originToken, bytes, name: 'report.pdf' })
    } })
    assert.deepEqual(await f.run({ ...image, deliveryId: 'custom-key' }), { deliveryId: 'receipt', action: 'image', status: 'sent' })
  }
  for (const bytes of ['x', 'xxxxxx', 'RIFF0000_AAA', 'RIFF0000W_AA', 'RIFF0000WE_A', 'RIFF0000WEB_', 'not an image']) {
    await assert.rejects(fixture({ bytes: Buffer.from(bytes), cap }).run(image), { message: 'IMAGE_FORMAT_INVALID' })
  }
  const bytes = new Uint8Array(cap + 1)
  await assert.rejects(fixture({ bytes, cap }).run(image), { message: 'FILE_SIZE_INVALID' })
})

test('rechecks origin and cancellation across each scoped await', async () => {
  for (const stage of [2, 3]) {
    for (const revoked of [undefined, { available: false }, { available: true, originToken: 'changed' }]) {
      const f = fixture({ status: n => n === stage ? revoked : activeOrigin })
      await assert.rejects(f.run(file), { message: 'DELIVERY_REVOKED' })
      assert.ok(!f.calls.includes('send'))
      if (stage === 2) assert.ok(!f.calls.includes('read'))
    }
  }
  for (const abortAt of ['status1', 'cwd', 'resolve', 'stat', 'status2', 'read', 'status3', 'send']) {
    await assert.rejects(fixture({ abortAt }).run(file), { message: 'EXECUTION_ABORTED' })
  }
  await assert.rejects(fixture({ abortAt: 'status1' }).run({ action: 'status' }), { message: 'EXECUTION_ABORTED' })
})

test('limits receipts and strips secrets, invalid fields, and arbitrary byte payloads', async () => {
  const row = { deliveryId: 'x'.repeat(400), status: 'failed', errorCode: 'UPLOAD_FAILED', bytes: new Uint8Array([1]), sentParts: -1, totalParts: Infinity, retryable: true, secret: 'SECRET' }
  const view = await fixture({ status: () => ({ ...activeOrigin, deliveries: Array(32).fill(row) }) }).run({ action: 'status' })
  assert.deepEqual(view, { available: true, deliveries: Array(30).fill({ deliveryId: 'x'.repeat(256), status: 'failed', errorCode: 'UPLOAD_FAILED', retryable: true }), truncated: true })
  assert.deepEqual(await fixture({ result: { deliveries: [null, 12, { bytes: 8 }], available: 0 } }).run(message), { deliveries: [{}, {}, { bytes: 8 }] })
  assert.deepEqual(await fixture({ result: undefined }).run(message), {})
})

test('[SEND-03] rejects model-supplied recipients and counts text in UTF-8 bytes at the registered tool entry', async () => {
  const f = fixture()
  for (const key of ['chatId', 'sessionId', 'messageId', 'openId', 'originToken']) {
    await assert.rejects(f.run({ ...message, [key]: 'external-target' }), { message: 'INVALID_ARGUMENT' })
  }
  const boundary = '🙂'.repeat(262144)
  await assert.rejects(f.run({ ...message, text: boundary + '!' }), { message: 'TEXT_TOO_LARGE' })
  assert.deepEqual(f.calls, [])
  assert.equal((await f.run({ ...message, text: boundary })).status, 'sent')
  assert.deepEqual(f.calls, ['send'])
})
