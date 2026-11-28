// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { createNavigation, formatUpdatedAt, navigationCard } from '../../dist/navigation.js'

const event = { openId: 'owner', chatId: 'chat', messageId: 'trigger' }
const allowed = new Set(['owner', 'other'])
const sessions = Array.from({ length: 7 }, (_, index) => ({ id: `s${index}`, title: `Session ${index}` }))

test('navigation tokens bind to requester, chat and card, preserve expiry, and evict in order', () => {
  let time = 100
  const n = createNavigation({ now: () => time, ttl: 10, limit: 2 })
  const first = n.issue(event, 'sessions', sessions, -1)
  assert.equal(first.page, 0)
  assert.match(first.token, /^[a-f0-9-]{36}$/)
  const action = { ...event, messageId: 'card', value: { token: first.token } }
  assert.equal(n.validate(action, allowed), undefined)
  n.bind(first, 'card')
  assert.equal(n.validate(action, allowed), first)
  for (const changed of [{ openId: 'other' }, { chatId: 'elsewhere' }, { messageId: 'elsewhere' }, { value: undefined }, { value: { token: 3 } }]) {
    assert.equal(n.validate({ ...action, ...changed }, allowed), undefined)
  }
  assert.equal(n.validate(action, new Set()), undefined)
  time += 2
  const refreshed = n.issue(event, 'sessions', sessions, 50, first.token)
  assert.equal(refreshed.page, 1)
  assert.equal(refreshed.expires, 110)
  assert.equal(n.validate(action, allowed), refreshed)
  time = 110
  assert.equal(n.validate(action, allowed), undefined)
  time = 102
  const second = n.issue(event, 'replay', [], undefined, 'unbound')
  assert.equal(second.page, 0)
  n.issue(event, 'workspaces', [])
  assert.equal(n.validate(action, allowed), undefined)
  n.bind(second, 'card')
  const secondAction = { ...action, value: { token: second.token } }
  assert.equal(n.validate(secondAction, allowed), second)
  n.clear()
  assert.equal(n.validate(secondAction, allowed), undefined)
  assert.ok(createNavigation().issue(event, 'workspaces', []).expires > Date.now())
})

test('formatUpdatedAt accepts ISO, Shanghai dates and seconds or milliseconds', () => {
  const ms = Date.parse('2026-12-01T05:06:07Z')
  for (const value of [ms, ms / 1000, String(ms), ` +${ms / 1000}.1 `, '2026-12-01T05:06:07Z', '2026-12-01T13:06:07+08:00']) {
    assert.equal(formatUpdatedAt(value), '261201130607')
  }
  assert.equal(formatUpdatedAt(0), '700101080000')
  assert.equal(formatUpdatedAt('2026-12-31T16:00:00Z'), '270101000000')
  assert.equal(formatUpdatedAt('2026-12-01'), '261201080000')
  for (const value of [undefined, null, '', 'invalid', NaN, Infinity, {}, '2026-02-30T00:00:00Z', '2026-00-01', '2026-01-00', '2026-12-01T25:00:00Z', '2026-12-01T13:06:07']) {
    assert.equal(formatUpdatedAt(value), '时间未知')
  }
})

test('workspace and session cards render safe selection labels and actionable pagination', () => {
  const n = createNavigation()
  const workspace = n.issue(event, 'workspaces', [
    { id: 'a', title: 'A <&>_*\nnext', path: '/work', sessionCount: 0 },
    { id: 'b', title: 'B', cwd: '/fallback', status: '空闲' },
  ])
  const card = navigationCard(workspace, 'a')
  assert.equal(card.header.title.content, '选择工作区')
  assert.match(card.elements[0].text.content, /A &lt;&amp;&gt;\\_\\\* next/)
  assert.match(card.elements.find(e => e.text?.content.includes('/work')).text.content, /0 个会话/)
  assert.match(card.elements.find(e => e.text?.content.includes('/fallback')).text.content, /执行状态：空闲/)
  assert.deepEqual(card.elements.flatMap(e => e.actions ?? []).map(a => [a.value.action, a.type]), [['use', 'primary'], ['use', 'default'], ['refresh', undefined]])

  const first = navigationCard(n.issue(event, 'sessions', sessions), 'missing')
  assert.match(first.elements[0].text.content, /missing/)
  assert.equal(first.header.title.content, '选择会话')
  assert.match(first.elements[1].text.content, /时间未知/)
  const buttons = first.elements.flatMap(e => e.actions ?? [])
  assert.equal(buttons.filter(a => a.value.action === 'switch').length, 6)
  assert.deepEqual(buttons.slice(-3).map(a => [a.value.action, a.value.page]), [['page', 1], ['refresh', undefined], ['new', undefined]])
  const last = navigationCard(n.issue(event, 'sessions', sessions, 1), 's6')
  assert.equal(last.elements.flatMap(e => e.actions ?? []).find(a => a.value.action === 'page').value.page, 0)
  assert.match(last.elements.at(-1).elements[0].content, /第 2\/2 页/)
  const empty = navigationCard(n.issue(event, 'workspaces', []))
  assert.match(empty.elements[0].text.content, /未选择/)
  assert.equal(empty.elements[1].text.content, '暂无可用项目。')
})
