/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'

const { buildQuestionCard, buildPendingCard, pendingCardRows, parseQuestionForm } = await import(
  `${process.env.QUESTION_BUILD ?? '../../dist/questions'}/question-cards.js`
)

const single = {
  id: 'single', question: '<at id=all>Literal?', detail: 'Read this first', options: [
    { label: 'yes', description: 'agreed' }, { label: '好'.repeat(120) },
  ],
}
const multiple = { id: 'multiple', question: 'Choose many', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] }
const open = { id: 'open', question: 'Type your answer' }
const questions = [single, multiple, open]
const record = {
  token: 'uuid', chatId: 'chat', openId: 'open-id', chatType: 'p2p', sessionId: 'session', sessionTitle: 'title',
  hostname: 'host', workspace: 'workspace', state: 'pending', callId: 'call', messageId: 'message',
  questions, resultText: '', createdAt: 0, updatedAt: 0,
}

const callback = (element) => element.behaviors[0].value

test('question controls mark optional answers and put navigation outside the form', () => {
  const card = buildQuestionCard(record)
  assert.equal(card.schema, '2.0')
  assert.equal(card.config.update_multi, true)
  const [info, , form, switchButton] = card.body.elements
  assert.deepEqual(info.text, { tag: 'plain_text', content: '会话：title\n主机：host\n工作区：workspace' })
  assert.equal(form.tag, 'form')
  const controls = form.elements.filter(element => element.name)
  assert.deepEqual(controls.map(element => [element.tag, element.name]), [
    ['select_static', 'q0_choice'], ['input', 'q0_custom'], ['multi_select_static', 'q1_choice'], ['input', 'q1_custom'],
    ['input', 'q2_custom'], ['button', 'question_submit'],
  ])
  assert.equal(controls[0].options[1].text.content, '好'.repeat(99) + '…')
  assert.equal(controls[3].max_length, 1000)
  assert.match(JSON.stringify(form), /agreed/)
  assert.equal(form.elements[0].text.tag, 'plain_text')
  assert.deepEqual(callback(controls.at(-1)), { action: 'question-answer', token: 'uuid' })
  assert.equal(controls.at(-1).form_action_type, 'submit')
  assert.deepEqual(callback(switchButton), { action: 'question-switch', token: 'uuid' })
})

test('closed and submitting cards remain readable without an answer form', () => {
  const item = { ...record, sessionTitle: '', hostname: '', workspace: '', resultText: 'complete', answers: [
    { id: 'single', selected: ['yes'], custom: '  clicked  ' }, { id: 'multiple', selected: [] },
  ] }
  for (const state of ['submitting', 'answered', 'cancelled', 'expired']) {
    const card = buildQuestionCard({ ...item, state })
    assert.equal(card.body.elements.some(element => element.tag === 'form'), false)
    assert.match(card.body.elements[0].text.content, /会话：session\n主机：未知\n工作区：未知/)
  }
  const review = JSON.stringify(buildQuestionCard({ ...item, state: 'answered', sessionId: '' }))
  assert.match(review, /未命名会话/)
  assert.match(review, /complete/)
  assert.match(review, /选择：yes/)
  assert.match(review, /补充：clicked/)
  assert.match(review, /回答：已跳过/)
  assert.match(review, /回答：未记录/)
})

test('question cards shorten visible paths before clipping and keep submitted labels intact', () => {
  const path = '/System/Volumes/Data/data/document/development/example'
  const option = 'a'.repeat(95) + ' ' + path
  const item = {
    ...record, state: 'answered', workspace: path, questions: [{ ...single, question: path, options: [{ label: option }] }],
  }
  const review = JSON.stringify(buildQuestionCard(item))
  assert.match(review, /工作区：\/development\/example/)
  assert.match(review, /1\. \/development\/example/)
  assert.doesNotMatch(review, /部分内容因卡片长度限制已截断/)
  const form = buildQuestionCard({ ...item, state: 'pending' }).body.elements.find(element => element.tag === 'form')
  const choice = form.elements.find(element => element.tag === 'select_static').options[0]
  assert.equal(choice.text.content, 'a'.repeat(95) + ' /de…')
  assert.equal(parseQuestionForm(item.questions, { q0_choice: choice.value }).answers[0].selected[0], option)
})

test('large reviews and lists fit the message budget and identify truncation', () => {
  const huge = '🧪'.repeat(4_000)
  const bigQuestion = { id: 'huge', question: huge, detail: huge }
  const answered = buildQuestionCard({ ...record, state: 'answered', questions: Array(21).fill(bigQuestion), resultText: huge,
    answers: [{ id: 'huge', selected: [], custom: huge }] })
  const review = JSON.stringify(answered)
  assert.match(review, /部分内容因卡片长度限制已截断/)
  assert.ok(Buffer.byteLength(review) <= 28_000)
  const rows = Array.from({ length: 21 }, (_, i) => ({ ...record, token: `uuid-${i}`, sessionTitle: huge, hostname: huge, workspace: huge, questions: [bigQuestion] }))
  rows.unshift({ ...record, state: 'expired' })
  rows[1].questions = []
  assert.equal(pendingCardRows(rows).length, 20)
  const list = buildPendingCard(rows)
  const tokens = list.body.elements.filter(element => element.tag === 'button').map(element => callback(element).token)
  assert.deepEqual(tokens, Array.from({ length: 20 }, (_, i) => `uuid-${i}`))
  assert.ok(Buffer.byteLength(JSON.stringify(list)) <= 28_000)
  assert.match(JSON.stringify(list), /仅显示前 20 个请求/)
  assert.match(JSON.stringify(buildPendingCard([])), /当前没有待回答/)
  const wireOverflow = Array.from({ length: 20 }, (_, i) => ({ ...open, id: String(i), detail: huge }))
  assert.throws(() => buildQuestionCard({ ...record, questions: wireOverflow }), /28000 bytes/)
  assert.throws(() => buildQuestionCard({ ...record, token: 'x'.repeat(257) }), /token exceeds/)
})

test('form parser accepts Feishu controls, normalizes text and skips missing values', () => {
  const expected = { answers: [
    { id: 'single', selected: ['好'.repeat(120)] }, { id: 'multiple', selected: ['b', 'a'] },
    { id: 'open', selected: [], custom: 'hello' },
  ] }
  assert.deepEqual(parseQuestionForm(questions, Object.assign(Object.create(null), {
    q0_choice: '1', q1_choice: ['1', '0'], q0_custom: ' ', q2_custom: '  hello  ',
  })), expected)
  const skipped = { answers: questions.map(question => ({ id: question.id, selected: [] })) }
  assert.deepEqual(parseQuestionForm(questions, { q0_choice: null, q1_choice: '', q2_custom: null }), skipped)
  assert.deepEqual(parseQuestionForm(questions, {}), skipped)
})

const badQuestions = [
  [undefined, /1\.\.20/], [[], /1\.\.20/], [Array(21).fill(open), /1\.\.20/], [[null], /question object/],
  [['x'], /question object/], [[open, open], /unique/], [[{ ...open, id: ' ' }], /question.id/],
  [[{ ...open, multiSelect: 1 }], /boolean/], [[{ ...open, options: 'a' }], /options must/],
  [[{ ...open, options: Array(51).fill({ label: 'too many' }) }], /options exceeds/],
  [[{ ...open, options: [null] }], /option.label/], [[{ ...open, options: [{ label: 'y', description: 1 }] }], /option.description/],
]
for (const [input, expected] of badQuestions) {
  test(`invalid question schema is rejected (${expected})`, () => assert.throws(() => parseQuestionForm(input, {}), expected))
}

const badForms = [
  [null, /plain object/], ['bad', /plain object/], [[], /plain object/], [new Date(), /plain object/],
  [{ q2_choice: '0' }, /Unknown form field/], [{ ['k'.repeat(200)]: 1 }, /…/],
  [{ q0_choice: ['0'] }, /must be a string/], [{ q1_choice: '0' }, /must be a string array/],
  [{ q1_choice: ['0', '0', '0'] }, /too many/], [{ q1_choice: ['0', '0'] }, /duplicate/],
  [{ q1_choice: [0] }, /unknown option/], [{ q0_choice: '00' }, /unknown option/], [{ q0_choice: '50' }, /unknown option/],
  [{ q2_custom: 42 }, /custom must be a string/], [{ q2_custom: 'x'.repeat(1001) }, /exceeds/],
]
for (const [input, expected] of badForms) {
  test(`invalid form is rejected (${expected})`, () => assert.throws(() => parseQuestionForm(questions, input), expected))
}

test('plan cards display the proposal and provide three distinct decisions with optional feedback', () => {
  const detail = '# 部署计划\n\n先验证 /System/Volumes/Data/data/document/development/example。'
  const questions = [{ ...open, detail, options: [{ label: '继续' }, { label: '允许' }], intent: { kind: 'plan-review', approve: '允许' } }]
  const review = { ...record, questions }
  const card = buildQuestionCard(review)
  assert.equal(card.header.title.content, 'DSH · 计划评审')
  assert.match(JSON.stringify(card), /先验证 \/development\/example/)
  const form = card.body.elements.find(element => element.tag === 'form')
  const [feedback, proceed] = form.elements
  assert.equal(feedback.name, 'plan_feedback')
  assert.equal(feedback.required, false)
  assert.equal(feedback.max_length, 1000)
  assert.equal(proceed.form_action_type, 'submit')
  const [approve, close, navigation] = card.body.elements.filter(element => element.tag === 'button')
  assert.deepEqual([approve, proceed, close, navigation].map(element => [element.text.content, callback(element).action]), [
    ['批准并执行', 'question-plan-approve'], ['继续规划', 'question-plan-continue'], ['关闭评审', 'question-plan-close'], ['切换到此会话', 'question-switch'],
  ])
  const closed = buildQuestionCard({ ...review, state: 'answered', resultText: '已选择继续规划。', answers: [
    { id: open.id, selected: ['继续'], custom: '请补充验收步骤' },
  ] })
  assert.match(JSON.stringify(closed), /请补充验收步骤/)
  assert.doesNotMatch(JSON.stringify(closed), /question-plan-/)
})

test('plans that fit the card are fully displayed across multiple text elements', () => {
  const detail = '# Plan\n' + '🧪'.repeat(3300) + '\nLast step'
  const questions = [{ ...open, detail, options: [{ label: 'Approve' }, { label: 'Keep planning' }],
    intent: { kind: 'plan-review', approve: 'Approve' } }]
  const card = buildQuestionCard({ ...record, questions })
  const chunks = card.body.elements.slice(1, card.body.elements.findIndex(element => element.tag === 'form'))
  assert.ok(chunks.length > 1)
  assert.equal(chunks.map(element => element.text.content).join(''), detail)
  assert.match(JSON.stringify(card), /question-plan-approve/)
})

test('oversized plans show a visible excerpt notice and direct approval to the original session', () => {
  const questions = [{ ...open, detail: '# ' + '\u0001'.repeat(40_000), options: [{ label: 'Approve' }, { label: 'Keep planning' }],
    intent: { kind: 'plan-review', approve: 'Approve' } }]
  const wire = JSON.stringify(buildQuestionCard({ ...record, questions }))
  assert.match(wire, /请在原会话查看完整计划并批准/)
  assert.doesNotMatch(wire, /question-plan-approve/)
  assert.match(wire, /question-plan-close/)
  assert.ok(Buffer.byteLength(wire) < 28_000)
})

test('[QUESTION-15] 超长计划保留继续规划、关闭评审和切换入口', () => {
  const questions = [{ ...open, detail: '计划首段\n\n' + '长'.repeat(40_000), options: [{ label: 'Approve' }, { label: 'Keep planning' }],
    intent: { kind: 'plan-review', approve: 'Approve' } }]
  const wire = JSON.stringify(buildQuestionCard({ ...record, questions }))
  assert.match(wire, /计划首段/)
  assert.match(wire, /请在原会话查看完整计划并批准/)
  assert.deepEqual([...wire.matchAll(/"action":"(question-[^\"]+)"/g)].map(([, action]) => action).sort(),
    ['question-plan-close', 'question-plan-continue', 'question-switch'])
})
