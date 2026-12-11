// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { replyResult } from '../dist/feishu.js'
import { resultDeliveryChunks } from '../dist/transport/cards.js'

const tables = n => Array.from({ length: n }, (_, i) => `| A | B |\n|---|---|\n| r${i} | value |`).join('\n\n')
const limit = { code: 230099, msg: 'Failed to create card content, ext=ErrCode: 11310; ErrMsg: card table number over limit; ErrorValue: table;' }
const ok = { code: 0, data: { message_id: 'receipt' } }
function fixture(hook = () => ok) {
  const calls = []
  const client = { im: { message: { async reply({ path, data }) {
    assert.equal(path.message_id, 'origin')
    const { body, text } = JSON.parse(data.content)
    calls.push({ uuid: data.uuid, kind: data.msg_type, text: text ?? body.elements[0].content, footer: body?.elements[2]?.text.content })
    return hook(calls.length, calls.at(-1))
  } } } }
  const options = { deliveryKey: 'fixed', displayPathVersion: 1, footerText: 'signature', tableProgress: { sent: [], rejected: [] } }
  return { calls, options, send: text => replyResult(client, 'origin', text, options) }
}

test('[DELIVERY-17] twelve short tables fit four per card and preserve the last signature', async () => {
  const f = fixture()
  await f.send(tables(12))
  assert.deepEqual(f.calls.map(c => c.text.match(/^\|---/gm).length), [4, 4, 4])
  assert.equal(f.calls.map(c => c.text).join(''), tables(12))
  assert.deepEqual(f.calls.map(c => c.footer), [undefined, undefined, 'signature'])
  assert.equal(new Set(f.calls.map(c => c.uuid)).size, 3)
})

test('[DELIVERY-17] 7/5/0 original segments split locally without renumbering the last message', async () => {
  const block = n => `${tables(n)}\n\n${'z'.repeat(6000)}\n\n`
  const source = block(7) + block(5) + 'end'
  for (const legacy of [false, true]) {
    const f = fixture()
    if (legacy) delete f.options.displayPathVersion
    await f.send(source)
    assert.deepEqual(f.calls.map(c => c.text.match(/^\|---/gm)?.length ?? 0), [4, 3, 4, 1, 0])
    const expected = createHash('sha256').update(JSON.stringify(['fixed', 'origin', 2, 'end', 'signature'])).digest('hex').slice(0, 32)
    assert.equal(f.calls.at(-1).uuid, expected)
    assert.equal(f.calls.map(c => c.text).join(''), source)
  }
})

test('[DELIVERY-17] keep a fitting table intact across the previous byte boundary', () => {
  const source = 'a'.repeat(7945) + '\n' + tables(1)
  const { chunks } = resultDeliveryChunks(source, false)
  assert.equal(chunks.at(-1).display, tables(1))
  assert.equal(chunks.map(c => c.display).join(''), source)
})

test('[DELIVERY-18] isolate rejected cards and fall back only for the rejected child', async () => {
  const f = fixture(n => {
    if (n === 1) return limit
    if (n === 3) throw { code: 'ERR_BAD_REQUEST', response: { status: 400, data: limit } }
    return ok
  })
  await f.send(tables(2))
  assert.deepEqual(f.calls.map(c => c.kind), ['interactive', 'interactive', 'interactive', 'text'])
  assert.equal(f.calls[1].footer, undefined)
  assert.match(f.calls[3].text, /r1[\s\S]*signature$/)
  assert.doesNotMatch(f.calls[3].text, /r0/)
  assert.equal(new Set(f.calls.map(c => c.uuid)).size, 4)
})

test('[DELIVERY-18] unrelated errors and revocation cannot trigger additional sends', async () => {
  for (const error of [{ code: 11310, msg: 'invalid template' }, { code: 42, msg: 'card table number over limit' }]) {
    const f = fixture(() => error)
    await assert.rejects(f.send(tables(2)), { code: error.code })
    assert.equal(f.calls.length, 1)
  }
  const f = fixture(() => limit)
  f.options.isActive = () => !f.calls.length
  await assert.rejects(f.send(tables(2)), /DELIVERY_REVOKED/)
  assert.equal(f.calls.length, 1)
})

test('[DELIVERY-18] a failed text continuation resumes without duplicating text or mentions', async () => {
  const f = fixture(n => {
    if (n === 1) throw { code: 11310, msg: 'card table number over limit' }
    if (n === 3) return { code: 721, msg: 'connection error' }
    return ok
  })
  f.options.footerText = 's'.repeat(300) + '<at id=all>all</at>'
  const source = tables(1) + '\n<at id=all>all</at>' + 'x'.repeat(7700)
  await assert.rejects(f.send(source), { code: 721 })
  await f.send(source)
  assert.deepEqual(f.calls.map(c => c.kind), ['interactive', 'text', 'text', 'text'])
  assert.equal(f.calls[2].uuid, f.calls[3].uuid)
  assert.ok(f.calls.slice(1).every(c => !c.text.includes('<at')))
})

test('[DELIVERY-17] oversized rows keep their entire text and do not produce broken Markdown cards', async () => {
  const f = fixture()
  const row = tables(1).replace('value', '超'.repeat(3500))
  f.options.footerText = ''
  await f.send(row)
  assert.ok(f.calls.length > 1)
  assert.ok(f.calls.every(c => c.kind === 'text' && Buffer.byteLength(JSON.stringify(c.text)) - 2 <= 8000))
  assert.equal(f.calls.map(c => c.text).join(''), row)
})

test('[DELIVERY-17] trailing line endings cannot separate a fitting row from its header', async () => {
  for (const width of [7945, 7946]) {
    const table = `|A|B|\n|---|---|\n|${'x'.repeat(width)}|b|`
    for (const ending of ['\n', '\r\n']) {
      const f = fixture()
      await f.send(table + ending)
      assert.equal(f.calls.length, 1)
      assert.equal(f.calls[0].kind, 'interactive')
      assert.equal(f.calls[0].text, table)
      assert.equal(f.calls[0].footer, 'signature')
    }
  }
})
