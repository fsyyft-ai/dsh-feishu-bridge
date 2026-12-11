// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { helpCard, helpText } from '../dist/help-card.js'

test('help cards use Chinese sentence punctuation in descriptions and tips', () => {
  for (const group of ['sessions', 'questions', 'maintenance']) {
    const card = helpCard('token', group, {}, 'revision')
    const [tabs, ...elements] = card.body.elements
    assert.equal(card.header.title.content, '飞书会话桥 · 帮助')
    assert.deepEqual(tabs.columns.map(column => column.elements[0].text.content), [
      '工作区与会话', '关注与待答', '维护与恢复',
    ])

    for (const row of elements.filter(element => element.tag === 'column_set')) {
      const [commandColumn, shortcutColumn] = row.columns
      const [command, description] = commandColumn.elements
      assert.match(command.content, /^`\/[^`]+`$/u)
      assert.match(description.content, /[。！？]<\/font>$/u, command.content)
      if (shortcutColumn) assert.doesNotMatch(shortcutColumn.elements[0].text.content, /[。！？]$/u)
    }

    const [commandTip, welcome] = elements.slice(-2)
    assert.match(commandTip.content, /[。！？]<\/font>$/u)
    assert.match(welcome.content, /[。！？]<\/font>$/u)
  }
})

test('text help uses Chinese sentence punctuation for each command and tip', () => {
  const lines = helpText().split('\n').filter(Boolean)
  assert.equal(lines[0], '/help  查看命令。')
  assert.deepEqual(lines.filter(line => !line.startsWith('/') && !/[。！？]$/u.test(line)), [
    '工作区与会话', '关注与待答', '维护与恢复',
  ])
  for (const line of lines.filter(line => line.startsWith('/'))) {
    assert.match(line, /^\/[^。！？]+ {2}.+[。！？]$/u)
  }
})

test('session help documents renaming the currently bound session', () => {
  const { body } = helpCard('token', 'sessions', {}, 'revision')
  const rename = body.elements.find(element => element.columns?.[0].elements[0].content === '`/rename <新名称>`')
  assert.ok(rename)
  assert.equal(rename.columns.length, 1)
  assert.equal(rename.columns[0].elements[1].content, '<font color="grey">给当前绑定的会话改名。</font>')
  assert.ok(helpText().split('\n').includes('/rename <新名称>  给当前绑定的会话改名。'))
})
