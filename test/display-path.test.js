// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { displayPath, displayPathText } from '../dist/display-path.js'

const root = '/System/Volumes/Data/data'
const development = `${root}/document/development`

test('applies ordered display path rules throughout prose and shell text', () => {
  assert.equal(displayPath(development), '/development')
  assert.equal(displayPath(`${development}-copy/repo`), '/data/document/development-copy/repo')
  assert.equal(displayPath(`${root}base`), `${root}base`)
  const text = `工作区${development}，**${root}** 或 _${root}_、~~${root}~~\n\`\`\`sh\ncd '${development}/项目'; src=${root}/repo\n\`\`\`\nError at ${root}/src.ts:42`
  const expected = "工作区/development，**/data** 或 _/data_、~~/data~~\n```sh\ncd '/development/项目'; src=/data/repo\n```\nError at /data/src.ts:42"
  assert.equal(displayPathText(text), expected)
  const untouched = `${root}base ${root}.txt ${root}_ ../x${root}/repo ~/x${root}/repo`
  assert.equal(displayPathText(untouched), untouched)
  assert.equal(displayPathText(expected), expected)
})

test('preserves URL and Markdown targets while shortening labels and nearby paths', () => {
  const urls = [`https://example.test/?cwd=${root}/a`, `file://${development}/x`, `//example.test${root}/b`, `<https://example.test${root}/c>`]
  const text = [
    `[${root}](${development}/dir(a)/doc "查看 ${root}")`,
    `[${root}](<${development}/folder with space/doc>)`,
    `[ref]: ${development}/document`,
    `<a href='${root}/a'>${root}</a>`,
    `[escaped](${root}/dir\\(copy\\)/doc)`,
    ...urls,
    `查看 ${development}/place`,
    `[last]: ${root}/file`,
  ].join('\n')
  assert.equal(displayPathText(text), [
    `[/data](${development}/dir(a)/doc "查看 /data")`,
    `[/data](<${development}/folder with space/doc>)`,
    `[ref]: ${development}/document`,
    `<a href='${root}/a'>/data</a>`,
    `[escaped](${root}/dir\\(copy\\)/doc)`,
    ...urls,
    '查看 /development/place',
    `[last]: ${root}/file`,
  ].join('\n'))
  for (const fragment of [`[link](<${root}/doc`, `[link](${root}/file`, `[link](${root}/dir(a b))`]) {
    assert.equal(displayPathText(fragment), fragment.replace(root, '/data'))
  }
})
