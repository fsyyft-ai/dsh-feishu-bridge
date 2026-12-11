// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'
import { splitTables, tableRanges } from '../dist/transport/table-chunks.js'

const table = '| A | B |\n|---|---|\n| 1 | 2 |'
const size = text => Buffer.byteLength(JSON.stringify(text)) - 2

test('[DELIVERY-17] preserves content and caps each card at four actual tables', () => {
  for (const count of [1, 4, 5, 12]) {
    const text = Array.from({ length: count }, (_, i) => table.replace('1', String(i))).join('\n\n')
    const chunks = splitTables(text, 4)
    assert.equal(chunks.join(''), text)
    assert.equal(chunks.length, Math.ceil(count / 4))
    assert.equal(chunks.flatMap(tableRanges).length, count)
    assert.ok(chunks.every(chunk => tableRanges(chunk).length <= 4))
  }
  assert.deepEqual(splitTables(`${table}\n\n${table}`, 1), [`${table}\n\n`, table])
})

test('table offsets use UTF-16, preserve CRLF and distinguish escaped and structural pipes', () => {
  const first = '左\\|列 | 右\\\\|末\r\n :--- | :--: | --:\r\n甲 | 乙 | 丙'
  const second = '| 列 |\r\n| --- |'
  const prefix = '🪴\r\n'
  const between = '\r\n说明\r\n'
  const text = prefix + first + between + second + '\r\n'
  const start = prefix.length + first.length + between.length
  assert.deepEqual(tableRanges(text), [
    { start: prefix.length, end: prefix.length + first.length },
    { start, end: start + second.length },
  ])
})

test('ignores prose, pipelines, escaped pipes and fenced examples even with shorter inner fences', () => {
  const text = ['echo A | sort', '---', 'A \\| B', '--- | ---', 'A | B', '|---|',
    '````md', '```', table, '````', '~~~', '```', table, '~~~', '```', table].join('\n')
  assert.deepEqual(tableRanges(text), [])
  assert.deepEqual(splitTables(text, 1, 10), [text])
  assert.deepEqual(tableRanges(''), [])
  assert.equal(tableRanges(`~~~md\n${table}\n~~~\n${table}`).length, 1)
})

test('moves a whole table across a byte boundary, accounting for escaped JSON and Unicode', () => {
  const prefix = '说明\n'
  const suffix = '\n后文'
  const rich = table.replace('1', '汉字"\\')
  assert.deepEqual(splitTables(prefix + rich + suffix, 4, size(rich)), [prefix, rich, suffix])
  assert.deepEqual(splitTables(prefix + rich, 4, size(prefix + rich)), [prefix + rich])
  const full = table.replace('1', '1234567890')
  assert.deepEqual(splitTables(full + '\n\n' + table, 4, size(full)), [full, '\n\n' + table])
  assert.deepEqual(splitTables(`\n${table}\n`, 4, size(table)), [`\n${table}\n`])
})

test('a fenced example immediately following a table is not another data row', () => {
  const text = `${table}\n~~~example | sample\n${table}\n~~~`
  assert.deepEqual(tableRanges(text), [{ start: 0, end: table.length }])
})

test('repeats the header on long tables without dropping or duplicating rows', () => {
  const head = '| A | B |\r\n|---|---|\r\n'
  const rows = ['| 1 | 2 |', '| 3 | 4 |', '| 5 | 6 |']
  const text = head + rows.join('\r\n')
  const limit = size(head + rows[0] + '\r\n' + rows[1] + '\r\n')
  assert.deepEqual(splitTables(text, 4, limit), [head + rows[0] + '\r\n' + rows[1] + '\r\n', head + rows[2]])
  assert.deepEqual(splitTables(table, 1, 5), [table])
})
