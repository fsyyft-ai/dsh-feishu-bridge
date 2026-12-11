// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { failureCard, failureText } from '../dist/failure-card.js'

const input = {
  token: 'card-id', title: '演示会话', workspace: '演示项目', model: '模型甲', time: Date.UTC(2026, 11, 16, 10, 35, 26),
  reason: { kind: 'error', error: { code: 'SERVER', status: 502, message: 'private-response', body: 'private-body' } },
}

test('failure text only exposes recognized codes and bounded HTTP statuses', () => {
  assert.equal(failureText(input.reason), '上游服务异常（SERVER · HTTP 502）')
  for (const [code, label] of [['HTTP_429', '请求频率超限（HTTP 429）'], ['HTTP_401', '上游认证失败（HTTP 401）'],
    ['HTTP_403', '上游拒绝访问（HTTP 403）'], ['HTTP_503', '上游服务异常（HTTP 503）'], ['HTTP_400', '上游请求失败（HTTP 400）'],
    ['TIMEOUT', '上游请求超时（TIMEOUT）'], ['QUOTA', '上游账户额度不足（QUOTA）'], ['EMPTY_RESPONSE', '上游返回空响应（EMPTY_RESPONSE）']]) {
    assert.equal(failureText({ kind: 'error', error: { code, message: 'private' } }), label)
  }
  for (const error of [null, 'private', { code: 'UNKNOWN' }, { code: '__proto__' }, { code: 'PRIVATE_TOKEN', status: 999 },
    { code: 'HTTP_502_private', status: 401.1 }, { code: 403, status: 'private' }]) {
    assert.equal(failureText({ kind: 'error', error }), '会话执行异常（UNKNOWN）')
  }
  assert.equal(failureText(null), '会话执行异常（UNKNOWN）')
})

test('pending failure card renders the session and exposes exactly four opaque callbacks', () => {
  const card = failureCard(input)
  assert.equal(card.header.template, 'red')
  assert.equal(card.config.update_multi, true)
  const lines = card.body.elements.filter(item => item.tag === 'div').map(item => item.text.content)
  assert.deepEqual(lines, ['会话：演示会话', '工作区：演示项目', '模型：模型甲', '发生时间：2026-12-16 18:35:26', '上游服务异常（SERVER · HTTP 502）'])
  const buttons = card.body.elements.flatMap(row => row.columns ?? []).flatMap(column => column.elements)
  assert.deepEqual(buttons.map(button => button.text.content), ['重试', '切换会话', '切换模型', '忽略'])
  assert.deepEqual(buttons.flatMap(button => button.behaviors), ['retry', 'switch', 'model', 'ignore'].map(failureAction => ({
    type: 'callback', value: { failureToken: input.token, failureAction },
  })))
  assert.doesNotMatch(JSON.stringify(card), /private/u)
})

test('handled failure cards retain context without interactive controls or tokens', () => {
  const card = failureCard({ ...input, status: '已忽略' })
  assert.equal(card.header.template, 'green')
  assert.equal(card.body.elements.at(-1).text.content, '已忽略')
  assert.match(JSON.stringify(card), /演示会话/u)
  assert.doesNotMatch(JSON.stringify(card), /button|callback|card-id|private/u)
  const fallback = failureCard({ ...input, title: '', workspace: '', model: '', status: '' })
  assert.equal(fallback.body.elements.at(-1).text.content, '已处理')
  assert.doesNotMatch(JSON.stringify(fallback), /button/u)
})

test('non-retryable cards retain the other actions, partial reply and plain footer', () => {
  const result = '部分答复\n\n处理未完成：error'
  const card = failureCard({ ...input, retryable: false, result, footer: '模型甲 · 50%' })
  const actions = card.body.elements.flatMap(row => row.columns ?? []).map(column => column.elements[0].behaviors[0].value.failureAction)
  assert.deepEqual(actions, ['switch', 'model', 'ignore'])
  assert.ok(card.body.elements.some(element => element.text?.content === result))
  assert.deepEqual(card.body.elements.at(-1).text, { tag: 'plain_text', content: '模型甲 · 50%', text_size: 'notation', text_color: 'grey' })
})

test('long replies preserve the failure marker and footer after a card is handled', () => {
  const long = '🟠\n"'.repeat(10000)
  const card = failureCard({ ...input, status: '已忽略', result: `开头${long}处理未完成：error`, footer: `模型甲${long}主机` })
  const reply = card.body.elements.find(element => element.text?.content.startsWith('开头')).text.content
  assert.match(reply, /已省略部分内容.*处理未完成：error$/su)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) <= 7900)
  assert.match(card.body.elements.at(-1).text.content, /^模型甲.*主机$/su)
  assert.ok(Buffer.byteLength(JSON.stringify(card)) < 16000)
  assert.doesNotMatch(JSON.stringify(card), /button|callback|private|\\ud[89ab][0-9a-f]{2}/iu)
})
