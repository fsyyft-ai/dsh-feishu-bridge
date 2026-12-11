// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

export const DEFAULT_REPLY_FOOTER_TEMPLATE = '{MODEL} · {USAGE}  · {CONTEXTWINDOW} · 《{SESSION}》  · {SESSIONID} · {WORKSPACE} · {TIME} · {DURATION}  · {HOSTNAME}'

export const REPLY_FOOTER_VARIABLES = Object.freeze([
  'MODEL', 'USAGE', 'CONTEXTWINDOW', 'SESSION', 'SESSIONID', 'WORKSPACE',
  'TIME', 'DURATION', 'HOSTNAME', 'WORKSPACENAME', 'INPUTTOKENS',
] as const)

export type ReplyFooterVariable = typeof REPLY_FOOTER_VARIABLES[number]

export const REPLY_FOOTER_TEMPLATE_MAX_LENGTH = 512
export const REPLY_FOOTER_MAX_RENDERED_CODE_POINTS = 1200

const placeholder = new RegExp(`\\{(${REPLY_FOOTER_VARIABLES.join('|')})\\}`, 'g')
const invalidLiteral = /[^\p{L}\p{N} ·｜：:()《》、，。-]/u

/** 校验占位符和字面字符。 */
export function isReplyFooterTemplate(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= REPLY_FOOTER_TEMPLATE_MAX_LENGTH
    && !invalidLiteral.test(value.replace(placeholder, ''))
}

/** 单次替换已校验模板，并为消息预留空间。 */
export function renderReplyFooterTemplate(template: string, values: Record<ReplyFooterVariable, string>): string {
  const rendered = template.replace(placeholder, (_match: string, name: ReplyFooterVariable) => values[name])
  if (rendered.length <= REPLY_FOOTER_MAX_RENDERED_CODE_POINTS) return rendered

  let end = 0
  let codePoints = 0
  for (const character of rendered) {
    end += character.length
    codePoints += 1
    if (codePoints === REPLY_FOOTER_MAX_RENDERED_CODE_POINTS) break
  }
  return rendered.slice(0, end)
}
