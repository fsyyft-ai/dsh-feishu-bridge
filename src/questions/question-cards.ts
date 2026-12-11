/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { displayPathText } from '../display-path.js'
import { planFeedbackLimit, planReview } from './plan-review.js'
import type { Question, QuestionAnswer, QuestionCard, QuestionRecord, QuestionState } from './types.js'

const maxQuestions = 20
const maxOptions = 50
const maxCustom = 1000
const maxCardBytes = 28_000
// Leave room for context, controls, and a terminal review's feedback.
const maxPlanBytes = 18_000
const listLimit = 20
const states: Record<QuestionState, [label: string, color: string]> = {
  pending: ['等待回答', 'blue'], submitting: ['提交中', 'blue'], answered: ['已回答', 'green'],
  cancelled: ['已取消', 'grey'], expired: ['已过期', 'grey'],
}

type Element = Record<string, unknown>

function plain(content: string) {
  return { tag: 'plain_text' as const, content }
}

function text(content: string): Element {
  return { tag: 'div', text: plain(content) }
}

function clip(value: string, limit: number): string {
  const chars = Array.from(value)
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : value
}

function clipDisplay(value: string, limit: number): string {
  return clip(displayPathText(value), limit)
}

function validateString(value: unknown, field: string, limit: number, allowEmpty: boolean): asserts value is string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new TypeError(`${field} must be a string`)
  if (value.length > limit) throw new RangeError(`${field} exceeds ${limit} characters`)
}

function validateQuestions(questions: readonly Question[]) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > maxQuestions) {
    throw new RangeError(`questions must contain 1..${maxQuestions} items`)
  }
  const ids = new Set<string>()
  for (const question of questions) {
    if (!question || typeof question !== 'object') throw new TypeError('Expected a question object')
    validateString(question.id, 'question.id', 1000, false)
    if (ids.has(question.id)) throw new TypeError('Question IDs must be unique')
    ids.add(question.id)
    validateString(question.question, 'question.question', 4000, false)
    if (question.multiSelect !== undefined && typeof question.multiSelect !== 'boolean') throw new TypeError('multiSelect must be boolean')
    if (question.options !== undefined && !Array.isArray(question.options)) throw new TypeError('options must be an array')
    const options = question.options ?? []
    if (options.length > maxOptions) throw new RangeError(`options exceeds ${maxOptions} items`)
    for (const option of options) {
      validateString(option?.label, 'option.label', 1000, false)
      if (option.description !== undefined) validateString(option.description, 'option.description', 4000, true)
    }
  }
}

function button(label: string, action: string, token: string): Element {
  validateString(token, 'token', 256, false)
  return { tag: 'button', text: plain(label), type: 'default', behaviors: [{ type: 'callback', value: { action, token } }] }
}

function card(title: string, color: string, elements: Element[]): QuestionCard {
  const result: QuestionCard = {
    schema: '2.0', config: { update_multi: true, summary: { content: title } },
    header: { template: color, title: plain(title) }, body: { elements },
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > maxCardBytes) throw new RangeError(`Question card exceeds ${maxCardBytes} bytes`)
  return result
}

function context(record: QuestionRecord, compact = false): string {
  const title = clipDisplay(record.sessionTitle || record.sessionId || '未命名会话', compact ? 45 : 120)
  const host = clipDisplay(record.hostname || '未知', compact ? 20 : 80)
  const workspace = clipDisplay(record.workspace || '未知', compact ? 50 : 200)
  return `会话：${title}\n主机：${host}\n工作区：${workspace}`
}

function answerForm(record: QuestionRecord): Element {
  validateQuestions(record.questions)
  const fields: Element[] = []
  record.questions.forEach((question, index) => {
    fields.push(text(`${index + 1}. ${question.question}${question.multiSelect ? '（可多选）' : ''}`))
    if (question.detail) fields.push(text(question.detail))
    const options = question.options ?? []
    if (options.length) {
      fields.push({
        tag: question.multiSelect ? 'multi_select_static' : 'select_static', name: `q${index}_choice`,
        required: false, width: 'fill', placeholder: plain('请选择选项（可留空）'),
        behaviors: [{ type: 'callback', value: {} }],
        options: options.map((option, number) => ({ text: plain(clipDisplay(option.label, 100)), value: String(number) })),
      })
      fields.push(text(options.map((option, number) =>
        `${number + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`).join('\n')))
    }
    fields.push({
      tag: 'input', name: `q${index}_custom`, required: false, width: 'fill', input_type: 'multiline_text',
      rows: 2, max_length: maxCustom, placeholder: plain('自定义回答或补充说明（可留空，最多 1000 字符）'),
    })
  })
  fields.push({ ...button('提交全部回答', 'question-answer', record.token), type: 'primary', name: 'question_submit', form_action_type: 'submit' })
  return { tag: 'form', name: 'question_form', elements: fields }
}

function planDetail(detail: string) {
  const elements: Element[] = []
  let bytes = 0
  for (const [chunk] of displayPathText(detail).matchAll(/[\s\S]{1,2000}/gu)) {
    const paragraph = text(chunk)
    bytes += Buffer.byteLength(JSON.stringify(paragraph), 'utf8') + 1
    if (bytes > maxPlanBytes) return { elements, complete: false }
    elements.push(paragraph)
  }
  return { elements, complete: true }
}

export function canApprovePlanInFeishu(detail: string): boolean {
  return planDetail(detail).complete
}

function planElements(record: QuestionRecord, detail: string): Element[] {
  const { elements, complete } = planDetail(detail)
  if (!complete) elements.push(text(record.state === 'pending'
    ? '计划超出卡片容量。请在原会话查看完整计划并批准。'
    : '计划超出卡片容量。请在原会话查看完整计划。'))
  if (record.state === 'pending') {
    elements.push({
      tag: 'form', name: 'plan_review_form', elements: [
        {
          tag: 'input', name: 'plan_feedback', required: false, width: 'fill', input_type: 'multiline_text',
          rows: 2, max_length: planFeedbackLimit, placeholder: plain('继续规划的意见（可留空）'),
        },
        { ...button('继续规划', 'question-plan-continue', record.token), name: 'plan_continue', form_action_type: 'submit' },
      ],
    })
    if (complete) elements.push({ ...button('批准并执行', 'question-plan-approve', record.token), type: 'primary' })
    elements.push(button('关闭评审', 'question-plan-close', record.token))
  } else {
    const feedback = record.answers?.[0]?.custom
    if (record.resultText) elements.push(text(clipDisplay(record.resultText, 300)))
    if (feedback) elements.push(text(`意见：${clipDisplay(feedback, 500)}`))
  }
  return elements
}

function review(record: QuestionRecord, label: string): Element[] {
  const elements = [text(`此问题请求${label}，不能再次提交。`)]
  if (record.resultText) elements.push(text(clipDisplay(record.resultText, 300)))
  if (record.state === 'submitting') elements.push(text('若会话尚未确认，可发送 /pending 刷新待答。'))
  const questions = record.questions.slice(0, maxQuestions)
  const budget = Math.max(50, Math.floor(1800 / Math.max(1, questions.length)))
  let truncated = record.questions.length > questions.length
  function excerpt(value: string) {
    const displayed = displayPathText(value)
    const shortened = clip(displayed, budget)
    if (shortened !== displayed) truncated = true
    return shortened
  }
  questions.forEach((question, index) => {
    elements.push(text(`${index + 1}. ${excerpt(question.question)}`))
    if (question.detail) elements.push(text(excerpt(question.detail)))
    const answer = record.answers?.find(item => item.id === question.id)
    if (!answer) {
      if (record.state === 'answered') elements.push(text('回答：未记录，请查看原会话。'))
      return
    }
    const lines: string[] = []
    if (answer.selected.length) lines.push(`选择：${answer.selected.join('、')}`)
    if (answer.custom?.trim()) lines.push(`补充：${answer.custom.trim()}`)
    elements.push(text(lines.length ? excerpt(lines.join('\n')) : '回答：已跳过'))
  })
  if (truncated) elements.push(text('部分内容因卡片长度限制已截断；完整问题与答案请查看原会话。'))
  return elements
}

export function buildQuestionCard(record: QuestionRecord): QuestionCard {
  const [label, color] = states[record.state]
  const elements = [text(context(record))]
  const plan = planReview(record.questions)
  if (plan) {
    elements.push(...planElements(record, plan.detail))
  } else if (record.state === 'pending') {
    elements.push(text('可选择选项，也可填写自定义回答。留空表示跳过该问题。至少回答一个问题后提交。'))
    elements.push(answerForm(record))
  } else {
    elements.push(...review(record, label))
  }
  elements.push(button('切换到此会话', 'question-switch', record.token))
  elements.push(text('切换后可发送 /back 返回原会话。'))
  const title = plan ? (record.state === 'pending' ? '计划评审' : '计划评审已结束') : label
  return card(`DSH · ${title}`, color, elements)
}

export function pendingCardRows(records: readonly QuestionRecord[]): QuestionRecord[] {
  return records.filter(record => record.state === 'pending').slice(0, listLimit)
}

export function buildPendingCard(records: readonly QuestionRecord[]): QuestionCard {
  const pending = records.filter(record => record.state === 'pending')
  const elements = [text(pending.length ? `共有 ${pending.length} 个待回答请求。点击切换会话查看问题。` : '当前没有待回答的问题。')]
  for (const record of pending.slice(0, listLimit)) {
    elements.push(text(context(record, true)))
    const plan = planReview(record.questions)
    if (plan) elements.push(text(`计划评审：${clipDisplay(plan.detail.trim().split('\n', 1)[0].replace(/^#+\s+/, ''), 65)}`))
    else if (record.questions[0]) elements.push(text(clipDisplay(record.questions[0].question, 70)))
    elements.push(button('切换到此会话', 'question-switch', record.token))
  }
  if (pending.length > listLimit) elements.push(text(`仅显示前 ${listLimit} 个请求。处理后请重新查看列表。`))
  return card('DSH · 待回答问题', 'blue', elements)
}

export function parseQuestionForm(questions: readonly Question[], value: unknown): QuestionAnswer {
  validateQuestions(questions)
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('form_value must be a plain object')
  }
  const form = value as Record<string, unknown>
  const allowed = new Set<string>()
  questions.forEach((question, index) => {
    if (question.options?.length) allowed.add(`q${index}_choice`)
    allowed.add(`q${index}_custom`)
  })
  for (const key of Object.keys(form)) {
    if (!allowed.has(key)) throw new TypeError(`Unknown form field: ${clip(key, 80)}`)
  }
  return { answers: questions.map((question, index) => {
    const options = question.options ?? []
    const raw = Object.hasOwn(form, `q${index}_choice`) ? form[`q${index}_choice`] : undefined
    let values: unknown[] = []
    if (raw !== undefined && raw !== null && raw !== '') {
      if (question.multiSelect) {
        if (!Array.isArray(raw)) throw new TypeError(`q${index}_choice must be a string array`)
        values = raw
      } else {
        if (typeof raw !== 'string') throw new TypeError(`q${index}_choice must be a string`)
        values = [raw]
      }
    }
    if (values.length > options.length) throw new RangeError(`q${index}_choice has too many selections`)
    const seen = new Set<string>()
    const selected = values.map(value => {
      if (typeof value !== 'string' || !/^(0|[1-9][0-9]?)$/.test(value) || Number(value) >= options.length) {
        throw new TypeError(`q${index}_choice contains an unknown option`)
      }
      if (seen.has(value)) throw new TypeError(`q${index}_choice contains duplicate selections`)
      seen.add(value)
      return options[Number(value)].label
    })
    const custom = Object.hasOwn(form, `q${index}_custom`) ? form[`q${index}_custom`] : undefined
    if (custom === undefined || custom === null) return { id: question.id, selected }
    validateString(custom, `q${index}_custom`, maxCustom, true)
    const trimmed = custom.trim()
    return trimmed ? { id: question.id, selected, custom: trimmed } : { id: question.id, selected }
  }) }
}
