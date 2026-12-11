// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeSender } from '../dist/native-send.js'

function fixture(failWrite, sendError) {
  const reports = [], replies = [], saved = []
  let writes = 0
  const sender = createNativeSender({
    route: () => ({ requestId: 'request', messageId: 'source', generation: 1 }),
    client: () => ({ im: { message: { async reply(request) {
      replies.push(JSON.parse(request.data.content).text)
      if (sendError) throw sendError
      return { code: 0, data: { message_id: 'receipt' } }
    } } } }),
    async persist() {
      if (failWrite(++writes)) throw Object.assign(new Error('private write details'), { code: 403 })
      saved.push(sender.snapshot()[0])
    },
    report: failure => reports.push({ ...failure }),
  })
  return {
    reports, replies, saved,
    send: (text = 'hello') => sender.send('session', { action: 'message', text, deliveryId: 'key' }),
    retry: deliveryId => sender.send('session', { action: 'retry', deliveryId }),
  }
}

test('failed initial persistence blocks sending and allows a retry after storage recovers', async () => {
  const f = fixture(n => n === 1)
  const result = await f.send()
  assert.equal(result.status, 'failed')
  assert.equal(result.retryable, true)
  assert.equal(result.errorCode, 'NATIVE_PERSIST_FAILED')
  assert.deepEqual(f.replies, [])
  assert.deepEqual(f.reports.map(row => row.errorCode), ['NATIVE_PERSIST_FAILED'])
  assert.equal((await f.retry(result.deliveryId)).status, 'sent')
  assert.deepEqual(f.replies, ['hello'])
})

test('an ongoing storage failure reports once without attempting a send', async () => {
  const f = fixture(() => true)
  assert.equal((await f.send()).errorCode, 'NATIVE_PERSIST_FAILED')
  assert.deepEqual(f.reports.map(row => row.status), ['failed'])
  assert.deepEqual(f.replies, [])
})

test('failed intermediate persistence pauses multipart delivery and resumes at the first unsent part', async () => {
  const f = fixture(n => n === 2)
  const text = 'a'.repeat(8000) + 'b'
  const result = await f.send(text)
  assert.equal(result.status, 'partial')
  assert.equal(result.sentParts, 1)
  assert.equal(result.errorCode, 'NATIVE_PERSIST_FAILED')
  assert.equal(f.replies.length, 1)
  assert.equal((await f.retry(result.deliveryId)).status, 'sent')
  assert.equal(f.replies.join(''), text)
  assert.deepEqual(f.reports.map(row => row.status), ['partial'])
})

test('a failed receipt save preserves full delivery and never resends the final part', async () => {
  const f = fixture(n => n === 2)
  const receipt = await f.send()
  assert.equal(receipt.status, 'sent')
  assert.equal(receipt.retryable, false)
  assert.equal(receipt.errorCode, undefined)
  assert.equal(f.saved.at(-1).status, 'sent')
  assert.deepEqual(f.reports.map(({ status, sentParts, totalParts, errorCode }) => [status, sentParts, totalParts, errorCode]),
    [['sent', 1, 1, 'NATIVE_PERSIST_FAILED']])
  assert.equal((await f.retry(receipt.deliveryId)).alreadySent, true)
  assert.equal((await f.send()).alreadySent, true)
  assert.deepEqual(f.replies, ['hello'])
})

test('persistent storage outage after acknowledgement leaves the in-memory receipt sent', async () => {
  const f = fixture(n => n >= 2)
  const receipt = await f.send()
  assert.equal(receipt.status, 'sent')
  assert.equal((await f.retry(receipt.deliveryId)).alreadySent, true)
  assert.deepEqual(f.replies, ['hello'])
  assert.deepEqual(f.reports.map(row => row.errorCode), ['NATIVE_PERSIST_FAILED'])
})

test('receipt persistence errors do not replace an independent transport failure', async () => {
  const f = fixture(n => n >= 2, { code: 429 })
  const receipt = await f.send()
  assert.equal(receipt.status, 'failed')
  assert.equal(receipt.retryable, true)
  assert.equal(receipt.errorCode, 'SDK_429')
  assert.deepEqual(f.reports.map(row => row.errorCode), ['SDK_429', 'NATIVE_PERSIST_FAILED'])
})
