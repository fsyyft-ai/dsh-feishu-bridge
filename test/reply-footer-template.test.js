// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_REPLY_FOOTER_TEMPLATE,
  REPLY_FOOTER_MAX_RENDERED_CODE_POINTS,
  REPLY_FOOTER_TEMPLATE_MAX_LENGTH,
  REPLY_FOOTER_VARIABLES,
  isReplyFooterTemplate,
  renderReplyFooterTemplate,
} from '../dist/reply-footer-template.js'

test('preserves the exact default template and its spacing', () => {
  assert.equal(
    DEFAULT_REPLY_FOOTER_TEMPLATE,
    '{MODEL} · {USAGE}  · {CONTEXTWINDOW} · 《{SESSION}》  · {SESSIONID} · {WORKSPACE} · {TIME} · {DURATION}  · {HOSTNAME}',
  )
  assert.equal(isReplyFooterTemplate(DEFAULT_REPLY_FOOTER_TEMPLATE), true)
})

test('accepts each documented placeholder and Unicode plain text', () => {
  assert.deepEqual(REPLY_FOOTER_VARIABLES, [
    'MODEL', 'USAGE', 'CONTEXTWINDOW', 'SESSION', 'SESSIONID', 'WORKSPACE',
    'TIME', 'DURATION', 'HOSTNAME', 'WORKSPACENAME', 'INPUTTOKENS',
  ])
  assert.equal(isReplyFooterTemplate(REPLY_FOOTER_VARIABLES.map((name) => `{${name}}`).join('')), true)
  assert.equal(isReplyFooterTemplate(' 工程２ · Étude-Résumé ｜ Чат：١: (《会话》、模型，完成。) '), true)
  assert.equal(isReplyFooterTemplate('项目签名'), true)
  assert.equal(isReplyFooterTemplate('    - 固定签名'), true)
  assert.equal(isReplyFooterTemplate(''), true)
  assert.equal(isReplyFooterTemplate(' '.repeat(REPLY_FOOTER_TEMPLATE_MAX_LENGTH)), true)
  assert.equal(isReplyFooterTemplate('a'.repeat(REPLY_FOOTER_TEMPLATE_MAX_LENGTH)), true)
  assert.equal(isReplyFooterTemplate('a'.repeat(REPLY_FOOTER_TEMPLATE_MAX_LENGTH + 1)), false)
})

test('rejects non-string inputs and malformed placeholders', () => {
  for (const value of [
    undefined, null, 12, false, {}, ['{MODEL}'],
    '{}', '{', '}', '{UNKNOWN}', '{model}', '{ MODEL}', '{MODEL }',
    '{{MODEL}}', '{MODEL}{UNSUPPORTED}', '{MODEL}{', '}{MODEL}',
  ]) {
    assert.equal(isReplyFooterTemplate(value), false, String(value))
  }
})

test('rejects unsafe characters and line breaks', () => {
  for (const text of [
    '/', '\\', '%', '$', '<b>签名</b>', '[链接](站点)', '*文本*', '`代码`', '# 标题',
    '!!!', '🎉', '&', '+', '.', '＝', '｛',
    '\r', '\n', '\r\n', '\t', '\u0000', '\u007f', '\u00a0', '\u200b', '\u2028', '\u2029', '\u202e', '\ufeff',
  ]) {
    assert.equal(isReplyFooterTemplate(`${text}{MODEL}`), false, JSON.stringify(text))
  }
  assert.equal(isReplyFooterTemplate(' \n '), false)
  assert.equal(isReplyFooterTemplate(' \t '), false)
})

test('renders reordered and repeated placeholders in one literal pass', () => {
  const template = '《{WORKSPACENAME}》  · {MODEL}{USAGE} - {MODEL} · {INPUTTOKENS}'
  const values = Object.fromEntries(REPLY_FOOTER_VARIABLES.map((name) => [name, name.toLowerCase()]))
  values.MODEL = '{USAGE} $& $$ $1'
  values.USAGE = '60%'
  values.WORKSPACENAME = '开发'
  values.INPUTTOKENS = ''

  assert.equal(isReplyFooterTemplate(template), true)
  assert.equal(
    renderReplyFooterTemplate(template, values),
    '《开发》  · {USAGE} $& $$ $160% - {USAGE} $& $$ $1 · ',
  )
  assert.equal(renderReplyFooterTemplate('固定签名', values), '固定签名')
})

test('caps expanded output at 1200 Unicode code points without splitting surrogate pairs', () => {
  const template = '《{MODEL}{MODEL}》'
  const values = Object.fromEntries(REPLY_FOOTER_VARIABLES.map((name) => [name, '']))
  values.MODEL = '𠮷'.repeat(800)
  assert.equal(REPLY_FOOTER_MAX_RENDERED_CODE_POINTS, 1200)
  assert.equal(renderReplyFooterTemplate(template, values), `《${'𠮷'.repeat(1199)}`)
  assert.equal(renderReplyFooterTemplate('{MODEL}', values), values.MODEL)
})
