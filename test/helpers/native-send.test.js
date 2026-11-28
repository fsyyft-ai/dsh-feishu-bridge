// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativeSender } from '../../dist/native-send.js'

const session = 's'
const message = { action: 'message', text: 'hello' }
const bytes = Uint8Array.of(1, 2, 3)
const file = { action: 'file', bytes }
const origin = { requestId: 'origin', generation: 1, messageId: 'incoming' }

function fixture() {
  const replies = [], uploads = [], snapshots = []
  const f = { active: origin, now: 0, replies, uploads, snapshots }
  const ok = data => ({ code: 0, data })
  async function upload({ data }) {
    const chunks = []
    for await (const chunk of data.file ?? data.image) chunks.push(chunk)
    uploads.push({ data, bytes: Buffer.concat(chunks) })
    await f.onUpload?.()
    return ok({ file_key: 'file', image_key: 'image' })
  }
  const client = { im: { file: { create: upload }, image: { create: upload }, message: {
    async reply(request) {
      replies.push(request)
      await f.onReply?.(request)
      return ok({ message_id: 'reply' })
    },
  } } }
  const sender = createNativeSender({
    route: id => id === session ? f.active : undefined,
    client: () => f.noClient ? undefined : client,
    now: () => f.now,
    persist() { snapshots.push(sender.snapshot()); return f.onPersist?.() },
  })
  return Object.assign(f, sender, {
    run: (args, key, signal) => sender.send(session, args, signal, key),
    inspect: deliveryId => sender.status(session, { deliveryId }),
    retry: deliveryId => sender.send(session, { action: 'retry', deliveryId }),
  })
}

test('uses a trusted origin and rejects invalid arguments, keys, payloads and aborts', async () => {
  const f = fixture()
  const abort = AbortSignal.abort()
  const broken = [
    [{ ...message, chatId: 'arbitrary' }, 'key', 'INVALID_ARGUMENT'], [undefined, 'key', 'INVALID_ACTION'],
    [message, undefined, 'DELIVERY_KEY_REQUIRED'], [message, '', 'DELIVERY_KEY_REQUIRED'], [message, 'x'.repeat(257), 'DELIVERY_KEY_REQUIRED'],
    [{ action: 'message' }, 'key', 'TEXT_REQUIRED'], [{ ...message, text: ' ' }, 'key', 'TEXT_REQUIRED'],
    [{ ...message, text: 'a'.repeat(1024 * 1024 + 1) }, 'key', 'TEXT_TOO_LARGE'],
    [{ action: 'file' }, 'key', 'VALIDATED_BYTES_REQUIRED'], [{ ...file, bytes: new Uint8Array() }, 'key', 'FILE_SIZE_INVALID'],
    [{ ...file, bytes: new Uint8Array(20 * 1024 * 1024 + 1) }, 'key', 'FILE_SIZE_INVALID'],
    [{ ...file, action: 'image', bytes: new Uint8Array(10_000_001) }, 'key', 'IMAGE_SIZE_INVALID'],
    [{ ...file, name: 'bad\0name' }, 'key', 'FILE_NAME_INVALID'], [{ ...file, name: 'x'.repeat(256) }, 'key', 'FILE_NAME_INVALID'],
    [{ action: 'retry' }, undefined, 'DELIVERY_NOT_FOUND'], [{ ...message, originToken: 'stale' }, 'key', 'DELIVERY_REVOKED'],
  ]
  for (const [args, key, code] of broken) await assert.rejects(f.run(args, key), { message: code })
  await assert.rejects(f.run(message, 'key', abort), { message: 'EXECUTION_ABORTED' })
  assert.throws(() => f.status(session, {}, abort), { message: 'EXECUTION_ABORTED' })
  assert.throws(() => f.inspect('missing'), { message: 'DELIVERY_NOT_FOUND' })
  f.active = undefined
  assert.deepEqual(f.status(session), { available: false, originToken: undefined, deliveries: [] })
  await assert.rejects(f.run(message, 'key'), { message: 'NO_ACTIVE_FEISHU_ORIGIN' })
  assert.deepEqual(f.replies, [])
})

test('resumes partial Unicode text with provider idempotency and coalesces concurrent calls', async () => {
  const f = fixture()
  const text = '🚀'.repeat(4001) + '"\n'
  const args = { ...message, text, deliveryId: 'explicit', originToken: f.status(session).originToken }
  f.onReply = () => { if (f.replies.length === 2) throw Error('secret') }
  const initial = f.run(args, 'ignored')
  const concurrent = f.run(args)
  const idle = f.idle()
  const [partial, duplicate] = await Promise.all([initial, concurrent])
  assert.deepEqual(duplicate, partial)
  assert.deepEqual((await idle).map(result => result.status), ['fulfilled'])
  assert.equal(partial.status, 'partial')
  assert.equal(partial.errorCode, 'TRANSPORT_ERROR')
  assert.equal(partial.totalParts, 3)
  assert.equal(partial.sentParts, 1)
  assert.equal((await f.run({ action: 'status', deliveryId: partial.deliveryId })).retryable, true)
  assert.equal((await f.run({ action: 'status' })).available, true)
  f.onReply = undefined
  const sent = await f.retry(partial.deliveryId)
  assert.equal(sent.status, 'sent')
  assert.equal(f.replies[1].data.uuid, f.replies[2].data.uuid)
  assert.equal(new Set(f.replies.map(row => row.data.uuid)).size, 3)
  assert.equal([0, 2, 3].map(i => JSON.parse(f.replies[i].data.content).text).join(''), text)
  assert.ok(f.replies.every(row => row.path.message_id === origin.messageId))
  assert.equal((await f.retry(sent.deliveryId)).alreadySent, true)
  assert.equal((await f.run(args)).alreadySent, true)
  assert.equal(f.replies.length, 4)
  await assert.rejects(f.run({ ...args, text: 'changed' }), { message: 'IDEMPOTENCY_CONFLICT' })
  const rows = f.snapshot()
  rows[0].status = 'failed'
  assert.equal(f.inspect(sent.deliveryId).status, 'sent')
  assert.doesNotMatch(JSON.stringify(f.snapshots), /secret|🚀|trusted-origin/)
})

test('native text projects before splitting and retains the caller fingerprint', async () => {
  const f = fixture()
  const root = '/System/Volumes/Data/data'
  const first = 'x'.repeat(7980) + ' '
  const text = `${first}${root}/repo`
  const sent = await f.run({ ...message, text }, 'projected')
  assert.equal(sent.totalParts, 1)
  assert.equal(sent.bytes, Buffer.byteLength(text))
  assert.equal(JSON.parse(f.replies[0].data.content).text, `${first}/data/repo`)
  await assert.rejects(f.run({ ...message, text: `${first}/data/repo` }, 'projected'), { message: 'IDEMPOTENCY_CONFLICT' })

  const urlPrefix = 'https://example.test/' + 'x'.repeat(7979)
  const url = `${urlPrefix}${root}/repo`
  await f.run({ ...message, text: url }, 'url')
  assert.deepEqual(f.replies.slice(1).map(reply => JSON.parse(reply.data.content).text), [urlPrefix, `${root}/repo`])
})

test('snapshots file bytes, recognizes transport error classes, and handles origins changing mid-delivery', async () => {
  const f = fixture()
  const data = Uint8Array.of(10, 20, 30)
  f.onReply = () => { throw Error('secret') }
  const first = await f.run({ ...file, bytes: data, name: 'C:\\directory/a.bin' }, 'file')
  assert.equal(first.status, 'failed')
  f.onReply = undefined
  data.fill(0)
  await f.retry(first.deliveryId)
  assert.deepEqual(f.uploads.map(row => row.bytes), [Buffer.from([10, 20, 30]), Buffer.from([10, 20, 30])])
  assert.equal(f.uploads[0].data.file_name, 'a.bin')
  assert.equal(f.replies[0].data.uuid, f.replies[1].data.uuid)

  const table = [
    [{ code: 234001 }, 'SDK_234001', false], [{ code: 499 }, 'SDK_499', false], [{ code: 600 }, 'SDK_600', false],
    [{ response: { status: 403 } }, 'HTTP_403', false], [{ permanent: true }, 'TRANSPORT_ERROR', false],
    [{ code: 512 }, 'SDK_512', true], [{ code: 2200 }, 'SDK_2200', true], [{ status: 500 }, 'HTTP_500', true],
    [{ statusCode: 301 }, 'HTTP_301', true], [{ response: { status: 429 } }, 'HTTP_429', true],
    [{ code: 1.5 }, 'TRANSPORT_ERROR', true], [{ code: '512', status: '429' }, 'TRANSPORT_ERROR', true],
  ]
  for (const [index, [fields, code, retryable]] of table.entries()) {
    f.onReply = () => { throw Object.assign(Error('secret'), fields) }
    const receipt = await f.run(message, `error-${index}`)
    assert.equal(receipt.errorCode, code)
    assert.equal(receipt.retryable, retryable)
    if (!retryable) {
      assert.equal((await f.run(message, `error-${index}`)).errorCode, code)
      await assert.rejects(f.retry(receipt.deliveryId), { message: 'DELIVERY_PERMANENT_FAILURE' })
    }
  }
  f.onReply = undefined
  const image = { ...file, action: 'image' }
  const controller = new AbortController()
  f.onUpload = () => controller.abort()
  const count = f.replies.length
  assert.equal((await f.run(image, 'aborted-upload', controller.signal)).errorCode, 'EXECUTION_ABORTED')
  f.onUpload = () => { f.active = { ...origin, generation: 2 } }
  const revoked = await f.run(image, 'revoked-upload')
  assert.equal(revoked.errorCode, 'DELIVERY_REVOKED')
  assert.equal(revoked.retryable, false)
  assert.equal(f.replies.length, count)
  await assert.rejects(f.retry(revoked.deliveryId), { message: 'DELIVERY_REVOKED' })
  f.active = { ...origin, requestId: 'different' }
  await assert.rejects(f.retry(revoked.deliveryId), { message: 'DELIVERY_REVOKED' })
  f.onUpload = undefined
  assert.equal((await f.run(image, 'image')).status, 'sent')
  assert.equal(f.replies.at(-1).data.msg_type, 'image')
  f.noClient = true
  assert.equal((await f.run(message, 'missing-client')).errorCode, 'TRANSPORT_ERROR')
})

test('expires retry content, restores only whitelisted receipt data, and never restores a lease', async () => {
  const f = fixture()
  f.onReply = () => { throw Error('secret') }
  const receipt = await f.run(message, 'ttl')
  f.now = 30 * 60 * 1000 - 1
  assert.equal(f.inspect(receipt.deliveryId).retryable, true)
  f.now++
  assert.equal(f.inspect(receipt.deliveryId).retryable, false)
  await assert.rejects(f.retry(receipt.deliveryId), { message: 'CONTENT_EXPIRED' })
  await assert.rejects(f.run(message, 'ttl'), { message: 'CONTENT_EXPIRED' })

  const row = f.snapshot()[0]
  const restored = fixture()
  restored.active = undefined
  restored.restore(undefined)
  restored.restore([
    ...Array(30).fill({ ...row, deliveryId: 'discarded' }), null, { deliveryId: 'invalid' }, { sessionId: session }, row,
    { ...row, deliveryId: 'sent', status: 'sent' },
    { ...row, deliveryId: 'permanent', permanent: true, errorCode: 'SDK_-403' },
    { ...row, deliveryId: 'unsafe', permanent: true, errorCode: 'private=secret', payload: 'secret' },
    { ...row, deliveryId: 'missing', permanent: true, errorCode: undefined },
    { ...row, deliveryId: 'foreign', sessionId: 'other' },
  ])
  assert.equal(restored.inspect(receipt.deliveryId).status, 'expired')
  assert.equal(restored.inspect(receipt.deliveryId).errorCode, 'CONTENT_EXPIRED')
  assert.equal(restored.inspect('sent').errorCode, undefined)
  assert.equal(restored.inspect('permanent').errorCode, 'SDK_-403')
  assert.equal(restored.inspect('unsafe').errorCode, 'CONTENT_EXPIRED')
  assert.equal(restored.inspect('missing').errorCode, 'CONTENT_EXPIRED')
  await assert.rejects(restored.retry(receipt.deliveryId), { message: 'NO_ACTIVE_FEISHU_ORIGIN' })
  restored.active = origin
  await assert.rejects(restored.retry('foreign'), { message: 'DELIVERY_NOT_FOUND' })
  await assert.rejects(restored.retry(receipt.deliveryId), { message: 'CONTENT_EXPIRED' })
  assert.doesNotMatch(JSON.stringify(restored.snapshot()), /secret|payload/)
  const capped = fixture()
  capped.restore(Array.from({ length: 31 }, (_, i) => ({ ...row, deliveryId: `${i}` })))
  assert.throws(() => capped.inspect('0'), { message: 'DELIVERY_NOT_FOUND' })
  assert.equal(capped.inspect('1').status, 'expired')
  assert.equal((await capped.run(message, 'new')).status, 'sent')
  assert.throws(() => capped.inspect('1'), { message: 'DELIVERY_NOT_FOUND' })
})

test('protects bounded stash and receipt count while work is in flight', async () => {
  const f = fixture()
  const gate = Promise.withResolvers()
  f.onPersist = () => gate.promise
  const large = { ...file, bytes: new Uint8Array(20 * 1024 * 1024) }
  const a = f.run(large, 'large-a')
  const b = f.run(large, 'large-b')
  f.now += 30 * 60 * 1000
  await assert.rejects(f.run(message, 'too-large'), { message: 'DELIVERY_STASH_FULL' })
  f.active = undefined
  gate.resolve()
  assert.deepEqual((await Promise.all([a, b])).map(row => row.errorCode), ['DELIVERY_REVOKED', 'DELIVERY_REVOKED'])

  const full = fixture()
  const finish = Promise.withResolvers()
  full.onPersist = () => finish.promise
  const work = Array.from({ length: 30 }, (_, i) => full.run(message, `receipt-${i}`))
  await assert.rejects(full.run(message, 'too-many'), { message: 'DELIVERY_STASH_FULL' })
  finish.resolve()
  const [oldest] = await Promise.all(work)
  assert.equal(full.snapshot().length, 30)
  assert.equal((await full.run(message, 'new')).status, 'sent')
  assert.equal(full.snapshot().length, 30)
  assert.throws(() => full.inspect(oldest.deliveryId), { message: 'DELIVERY_NOT_FOUND' })
})
