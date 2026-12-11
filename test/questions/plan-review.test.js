/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'

const { planReview, planReviewAnswer } = await import(`${process.env.QUESTION_BUILD ?? '../../dist/questions'}/plan-review.js`)

const intent = { kind: 'plan-review', approve: 'Go', callId: 'tool' }
const question = {
  id: 'plan', question: 'Review?', detail: '# Plan', intent,
  options: [{ label: 'Revise' }, { label: 'Go' }],
}

test('plan intent maps exact host labels independent of option order', () => {
  assert.deepEqual(planReview([question]), { questionId: 'plan', detail: '# Plan', approve: 'Go', continueLabel: 'Revise', callId: 'tool' })
  for (const overrides of [
    { intent: { ...intent, approve: 7 } }, { intent: { ...intent, approve: ' ' } },
    { intent: { ...intent, callId: 7 } }, { intent: { ...intent, callId: ' ' } },
    { detail: undefined }, { detail: '' }, { options: null }, { options: [] }, { options: [null, { label: 'Go' }] },
    { options: [{ label: '' }, { label: 'Go' }] }, { options: [{ label: 'Revise' }, null] },
    { options: [{ label: 'Revise' }, { label: '' }] }, { options: [{ label: 'Revise' }, { label: 'Revise' }] },
    { options: [{ label: 'Revise' }, { label: 'Other' }] },
  ]) assert.equal(planReview([{ ...question, ...overrides }]), undefined)
})

test('plan feedback accepts an empty form or optional trimmed text and rejects invalid values', () => {
  const review = planReview([question])
  for (const form of [{}, { plan_feedback: ' ' }]) {
    assert.deepEqual(planReviewAnswer(review, false, form), { answers: [{ id: 'plan', selected: ['Revise'] }] })
  }
  assert.deepEqual(planReviewAnswer(review, false, Object.assign(Object.create(null), { plan_feedback: '  revise  ' })), {
    answers: [{ id: 'plan', selected: ['Revise'], custom: 'revise' }],
  })
  for (const form of [null, 'oops', [], { choice: 'Go' }, { plan_feedback: 0 }, { plan_feedback: 'x'.repeat(1001) }]) {
    assert.throws(() => planReviewAnswer(review, false, form), TypeError)
  }
})
