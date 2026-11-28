// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { createNavigation, formatUpdatedAt, navigationCard, orderNavigationItems, sessionConfirmationCard, workspaceConfirmationCard, workspaceListCard } from '../../dist/navigation.js'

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

test('workspace confirmation keeps the card binding and starts a fresh menu lifetime', () => {
  let time = 100
  const nav = createNavigation({ now: () => time, ttl: 10 })
  const menu = nav.issue(event, 'workspaces', [{ id: 'workspace', title: 'Workspace' }])
  nav.bind(menu, 'card')
  const action = { ...event, messageId: 'card', value: { token: menu.token } }
  time = 109
  assert.equal(nav.validate(action, allowed), menu)
  time = 111
  const [workspace] = menu.items
  const confirmation = nav.confirmWorkspace(menu, workspace)
  assert.equal(confirmation.expires, 121)
  assert.equal(confirmation.workspaceId, workspace.id)
  assert.equal(confirmation.kind, 'workspace-confirmation')
  assert.deepEqual(confirmation.confirmation, { title: workspace.title, consumed: false, buttonsDisabled: false })
  assert.equal(nav.validate(action, allowed), confirmation)
  assert.equal(nav.confirmWorkspace(menu, workspace), undefined)
  time = 121
  assert.equal(nav.validate(action, allowed), undefined)
})

test('session confirmation keeps the workspace and CardKit bindings and starts a fresh menu lifetime', () => {
  let time = 100
  const nav = createNavigation({ now: () => time, ttl: 10 })
  const menu = nav.issue(event, 'sessions', sessions)
  menu.workspaceId = 'workspace'
  menu.workspaceCard = { id: 'entity', sequence: 3 }
  menu.fromHelp = true
  nav.bind(menu, 'card')
  const action = { ...event, messageId: 'card', value: { token: menu.token } }
  time = 109
  const [session] = sessions
  const confirmation = nav.confirmSession(menu, session)
  assert.equal(confirmation.kind, 'session-confirmation')
  assert.equal(confirmation.workspaceId, menu.workspaceId)
  assert.equal(confirmation.workspaceCard, menu.workspaceCard)
  assert.equal(confirmation.expires, 119)
  assert.equal(confirmation.fromHelp, false)
  assert.deepEqual(confirmation.items, [])
  assert.deepEqual(confirmation.confirmation, { title: session.title, consumed: false, buttonsDisabled: false })
  assert.equal(nav.validate(action, allowed), confirmation)
  assert.equal(nav.confirmSession(menu, session), undefined)
  time = 119
  assert.equal(nav.validate(action, allowed), undefined)
})

test('opening a fresh list at capacity keeps the confirmation available for disabling retries', () => {
  const nav = createNavigation({ limit: 2 })
  const list = nav.issue(event, 'sessions', sessions)
  nav.bind(list, 'card')
  const confirmation = nav.confirmSession(list, sessions[0])
  nav.issue(event, 'sessions', sessions)
  const action = { ...event, messageId: 'card', value: { token: list.token, action: 'reselect' } }
  assert.equal(nav.validate(action, allowed), confirmation)
  nav.issue(event, 'sessions', sessions)
  assert.equal(nav.validate(action, allowed), confirmation)
})

test('formatUpdatedAt accepts ISO, Shanghai dates and seconds or milliseconds', () => {
  const ms = Date.parse('2026-12-01T05:06:07Z')
  for (const value of [ms, ms / 1000, String(ms), ` +${ms / 1000}.1 `, '2026-12-01T05:06:07Z', '2026-12-01T13:06:07+08:00']) {
    assert.equal(formatUpdatedAt(value), '2026-12-01 13:06:07')
  }
  assert.equal(formatUpdatedAt(0), '1970-01-01 08:00:00')
  assert.equal(formatUpdatedAt('2026-12-31T16:00:00Z'), '2027-01-01 00:00:00')
  assert.equal(formatUpdatedAt('2026-12-01'), '2026-12-01 08:00:00')
  for (const value of [undefined, null, '', 'invalid', NaN, Infinity, {}, '2026-02-30T00:00:00Z', '2026-00-01', '2026-01-00', '2026-12-01T25:00:00Z', '2026-12-01T13:06:07']) {
    assert.equal(formatUpdatedAt(value), '时间未知')
  }
})

const rows = card => card.elements.filter(element => element.tag === 'column_set')
const left = row => row.columns[0].elements.map(element => element.text.content)
const right = row => row.columns[1]?.elements ?? []
const footer = card => card.elements.find(element => element.tag === 'action').actions

function assertButtons(buttons, token, expected) {
  assert.deepEqual(buttons.map(button => [button.text.content, button.value]),
    expected.map(([label, action, extra]) => [label, { token, action, ...extra }]))
}

test('workspace card keeps the current workspace first and numbers the actions in command order', () => {
  const items = [
    { id: 'b', title: 'B', cwd: '/System/Volumes/Data/data/project', status: '空闲' },
    { id: 'a', title: 'A <&>_*\nnext', path: '/System/Volumes/Data/data', sessionCount: 0 },
    { id: 'c', title: 'C' },
    { id: 'd', title: 'D', path: '/System/Volumes/Data/database/<repo>' },
  ]
  const ordered = orderNavigationItems('workspaces', items, 'a')
  assert.deepEqual(items.map(item => item.id), ['b', 'a', 'c', 'd'])
  assert.deepEqual(ordered.map(item => item.id), ['a', 'b', 'c', 'd'])
  const workspace = createNavigation().issue(event, 'workspaces', ordered)
  const card = navigationCard(workspace, 'a')
  assert.equal(card.header.title.content, '选择工作区')
  assert.equal(card.config.update_multi, true)
  assert.match(card.elements[0].text.content, /当前工作区.*A &lt;&amp;&gt;\\_\\\* next/)
  const [current, other, last, similarPrefix] = rows(card)
  assert.equal(current.background_style, 'grey')
  assert.match(left(current)[0], /1\. A &lt;&amp;&gt;\\_\\\* next.*当前/)
  assert.equal(left(current)[1], '<font color="grey">0 个会话</font>\n<font color="grey">/data</font>')
  assert.deepEqual(right(current), [])
  assert.deepEqual(left(other), ['**2. B**', '<font color="grey">执行状态：空闲</font>\n<font color="grey">/data/project</font>'])
  assert.equal(left(similarPrefix)[1], '<font color="grey">/System/Volumes/Data/database/&lt;repo&gt;</font>')
  assert.equal(ordered[1].cwd, '/System/Volumes/Data/data/project')
  assert.equal(other.flex_mode, 'none')
  assert.equal(other.columns[0].width, 'weighted')
  assert.equal(other.columns[1].width, 'auto')
  assert.deepEqual(left(last), ['**3. C**'])
  assertButtons(right(other), workspace.token, [['进入', 'use', { id: ordered[1].id }]])
  assertButtons(right(last), workspace.token, [['进入', 'use', { id: ordered[2].id }]])
  assertButtons(footer(card), workspace.token, [['刷新', 'refresh']])
  assert.match(card.elements.at(-1).elements[0].content, /\/use <序号>/)
  const converted = workspaceListCard(card)
  assert.equal(converted.schema, '2.0')
  assert.equal(converted.header.title.content, '选择工作区')
  assert.match(converted.body.elements[1].columns[0].elements[1].content, /color="grey">\/data/)
  const enter = converted.body.elements[2].columns[1].elements[0]
  assert.deepEqual(enter.behaviors, [{ type: 'callback', value: { token: workspace.token, action: 'use', id: 'b' } }])
  const empty = workspaceListCard(navigationCard(createNavigation().issue(event, 'workspaces', [])))
  assert.equal(empty.body.elements[1].text.content, '暂无可用项目。')
})

test('workspace confirmation renders just the name as code and disables both actions together', () => {
  for (const [title, code] of [['Repo', '`Repo`'], ['Repo\nName', '`Repo Name`'], ['`Repo`', '`` `Repo` ``'], [' Repo ', '`  Repo  `'], ['', '']]) {
    assert.equal(workspaceConfirmationCard('token', title).body.elements[0].columns[0].elements[0].content, `已切换到工作区 ${code}`)
  }
  for (const disabled of [false, true]) {
    const card = workspaceConfirmationCard('token', 'Repo', disabled)
    const buttons = card.body.elements[0].columns.slice(1).map(column => column.elements[0])
    assert.deepEqual(buttons.map(button => [button.text.content, button.disabled, button.behaviors[0].value]), [
      ['重新选择', disabled, { token: 'token', action: 'reselect' }],
      ['会话管理', disabled, { token: 'token', action: 'workspace-sessions' }],
    ])
  }
})

test('session confirmation renders one line and a single reselect callback', () => {
  const card = sessionConfirmationCard('token', '`Review`\nnow')
  assert.equal(card.schema, '2.0')
  assert.deepEqual(card.config, { update_multi: true, summary: { content: '已切换到会话' } })
  assert.equal(card.body.elements.length, 1)
  const [row] = card.body.elements
  assert.equal(row.tag, 'column_set')
  assert.equal(row.columns.length, 2)
  assert.deepEqual(row.columns[0].elements, [{ tag: 'markdown', content: '已切换到会话 `` `Review` now ``' }])
  assert.deepEqual(row.columns[1].elements, [{
    tag: 'button', text: { tag: 'plain_text', content: '重新选择' }, type: 'default', disabled: false,
    behaviors: [{ type: 'callback', value: { token: 'token', action: 'reselect' } }],
  }])
  assert.equal(sessionConfirmationCard('token', 'Review', true).body.elements[0].columns[1].elements[0].disabled, true)
})

test('sessions prioritize current, then running and idle by latest update with stable ties', () => {
  const items = [
    { id: 'idle-unknown', title: 'Idle unknown', status: '空闲' },
    { id: 'idle-new', title: 'Idle new', status: '空闲', updatedAt: '2026-12-03' },
    { id: 'running-old', title: 'Running old', status: '运行中', updatedAt: '2026-12-01T13:06:07+08:00' },
    { id: 'running-tie', title: 'Running tie', status: '运行中', updatedAt: Date.parse('2026-12-01T05:06:07Z') / 1000 },
    { id: 'current', title: 'Current', status: '空闲', cwd: '/current', updatedAt: '2026-02-30T03:00:00Z' },
    { id: 'running-new', title: 'Running new', status: '运行中', updatedAt: '2026-12-02' },
    { id: 'idle-older', title: 'Idle older', status: '空闲', updatedAt: '2026-11-01' },
    { id: 'idle-unknown-2', title: 'Idle unknown 2', updatedAt: 'bad date' },
  ]
  const expected = ['current', 'running-new', 'running-old', 'running-tie', 'idle-new', 'idle-older', 'idle-unknown', 'idle-unknown-2']
  const ordered = orderNavigationItems('sessions', items, 'current')
  assert.deepEqual(ordered.map(item => item.id), expected)
  assert.equal(items[0].id, 'idle-unknown')
  const nav = createNavigation()
  const context = { workspaceTitle: 'Project < & >', fromHelp: true }
  const isWatching = id => ['current', 'running-old'].includes(id)
  const menu = nav.issue(event, 'sessions', ordered)
  const first = navigationCard(menu, 'current', isWatching, context)
  assert.equal(first.header.title.content, '选择会话')
  assert.match(first.elements[0].text.content, /当前工作区.*Project &lt; &amp; &gt;/)
  const firstRows = rows(first)
  assert.equal(first.elements[1], firstRows[0])
  assert.equal(firstRows[0].background_style, 'grey')
  assert.equal(JSON.stringify(first.elements).match(/Current/g).length, 1)
  assert.deepEqual(firstRows.map(row => Number(left(row)[0].match(/\d+/)[0])), [1, 2, 3, 4, 5, 6])
  assert.deepEqual(left(firstRows[0]), ['<font color="blue">当前会话</font>：**1. Current**', '<font color="grey">空闲 · 时间未知</font>\n<font color="grey">/current</font>'])
  assert.equal(left(firstRows[2])[1], '<font color="grey">运行中 · 2026-12-01 13:06:07</font>')
  assert.deepEqual(first.elements.filter(element => element.tag === 'div').slice(1).map(element => element.text), [
    { tag: 'lark_md', content: '<font color="grey">**运行中**</font>' },
    { tag: 'lark_md', content: '<font color="grey">**空闲**</font>' },
  ])
  assertButtons(right(firstRows[0]), menu.token, [['取关', 'unwatch', { id: 'current' }]])
  for (const [offset, row] of firstRows.slice(1).entries()) {
    const id = expected[offset + 1]
    const watch = isWatching(id) ? ['取关', 'unwatch'] : ['关注', 'watch']
    assertButtons(right(row), menu.token, [['切换', 'switch', { id }], [...watch, { id }]])
  }
  assertButtons(footer(first), menu.token, [['下一页', 'page', { page: 1 }], ['刷新', 'refresh'], ['新建会话', 'new'], ['返回帮助', 'help-back']])
  const converted = workspaceListCard(first)
  assert.equal(converted.schema, '2.0')
  assert.equal(converted.config.summary.content, '选择会话')
  const [workspaceContext, current, running] = converted.body.elements
  assert.deepEqual(workspaceContext, { tag: 'markdown', content: first.elements[0].text.content })
  assert.equal(current.background_style, 'grey')
  assert.deepEqual(current.columns[0].elements, left(firstRows[0]).map(content => ({ tag: 'markdown', content })))
  assert.deepEqual(current.columns[1].elements[0].behaviors, [{ type: 'callback', value: { token: menu.token, action: 'unwatch', id: 'current' } }])
  assert.deepEqual(running, { tag: 'markdown', content: '<font color="grey">**运行中**</font>' })
  assert.deepEqual(converted.body.elements.at(-1), { tag: 'div', text: {
    tag: 'plain_text', text_color: 'grey', text_size: 'notation',
    content: '第 1/2 页 · 菜单仅限发起者，10 分钟有效 · /switch <序号> · /watch <序号> · /unwatch <序号>',
  } })

  const lastMenu = nav.issue(event, 'sessions', ordered, 1, menu.token)
  const last = navigationCard(lastMenu, 'current', isWatching, context)
  assert.deepEqual(rows(last).map(row => Number(left(row)[0].match(/\d+/)[0])), [1, 7, 8])
  assertButtons(right(rows(last)[0]), menu.token, [['取关', 'unwatch', { id: 'current' }]])
  assertButtons(footer(last).slice(0, 1), lastMenu.token, [['上一页', 'page', { page: 0 }]])
  assert.match(last.elements.at(-1).elements[0].content, /第 2\/2 页/)
})

test('session cards shorten path prefixes in order and only at directory boundaries', () => {
  const data = '/System/Volumes/Data/data'
  const development = `${data}/document/development`
  const cases = [
    [development, '/development'],
    [`${development}/team_repo`, '/development/team\\_repo'],
    [`${development}-copy/repo`, '/data/document/development-copy/repo'],
    [data, '/data'],
    [`${data}/other`, '/data/other'],
    [`${data}base/repo`, `${data}base/repo`],
  ]
  const items = cases.map(([path], index) => ({
    id: `item${index}`, title: `Item ${index}`, ...(index === 1 ? { cwd: path } : { path }),
  }))
  const snapshots = items.map(item => ({ ...item }))
  const nav = createNavigation()
  const session = navigationCard(nav.issue(event, 'sessions', items))
  assert.deepEqual(rows(session).map(row => left(row)[1].split('\n')[1]), cases.map(([, display]) => `<font color="grey">${display}</font>`))
  assert.deepEqual(items, snapshots)
  const workspace = navigationCard(nav.issue(event, 'workspaces', items))
  assert.deepEqual(rows(workspace).map(row => left(row)[1]), cases.map(([, display]) => `<font color="grey">${display}</font>`))
})

test('empty cards and unavailable current selections keep their context without phantom rows', () => {
  const n = createNavigation()
  const empty = navigationCard(n.issue(event, 'workspaces', []), null, undefined, { workspaceTitle: 'Saved project' })
  assert.match(empty.elements[0].text.content, /Saved project/)
  assert.equal(empty.elements[1].text.content, '暂无可用项目。')
  const menu = n.issue(event, 'sessions', sessions)
  menu.workspaceId = 'workspace-id'
  const first = navigationCard(menu, 'missing', undefined, { sessionTitle: 'Saved session' })
  assert.match(first.elements[0].text.content, /workspace\-id/)
  assert.match(first.elements[1].text.content, /Saved session/)
  assert.equal(rows(first).length, 6)
  assert.match(left(rows(first)[0])[1], /时间未知/)
  assertButtons(rows(first).flatMap(right), menu.token,
    sessions.slice(0, 6).map(item => ['切换', 'switch', { id: item.id }]))
  assert.match(navigationCard(menu, 'missing').elements[1].text.content, /missing/)
  assert.match(navigationCard(n.issue(event, 'workspaces', []), 'missing-workspace').elements[0].text.content, /missing-workspace/)
  const unselected = navigationCard(n.issue(event, 'sessions', []))
  assert.match(unselected.elements[0].text.content, /未选择/)
  assert.match(unselected.elements[1].text.content, /未选择/)
  assert.deepEqual(rows(unselected), [])
  const replay = navigationCard(n.issue(event, 'replay', []))
  assert.match(replay.elements[0].text.content, /当前会话/)
})
