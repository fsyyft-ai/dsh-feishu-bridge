/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import type { PlanReviewIntent, Question, QuestionAnswer } from './types.js'

export const planFeedbackLimit = 1000

export function planReview(questions: readonly Question[]) {
  if (questions.length !== 1) return undefined
  const [question] = questions
  const intent = question?.intent as Partial<PlanReviewIntent> | undefined
  if (intent?.kind !== 'plan-review' || typeof intent.approve !== 'string' || !intent.approve.trim() ||
    (intent.callId !== undefined && (typeof intent.callId !== 'string' || !intent.callId.trim())) ||
    question.multiSelect || typeof question.detail !== 'string' || !question.detail.trim() ||
    !Array.isArray(question.options) || question.options.length !== 2) return undefined
  const [first, second] = question.options
  if (typeof first?.label !== 'string' || !first.label.trim() || typeof second?.label !== 'string' || !second.label.trim() ||
    first.label === second.label || (first.label !== intent.approve && second.label !== intent.approve)) return undefined
  return {
    questionId: question.id,
    detail: question.detail,
    approve: intent.approve,
    continueLabel: first.label === intent.approve ? second.label : first.label,
    callId: intent.callId,
  }
}

export function planReviewAnswer(review: NonNullable<ReturnType<typeof planReview>>, approve: boolean, form: unknown): QuestionAnswer {
  const item = { id: review.questionId, selected: [approve ? review.approve : review.continueLabel] }
  if (approve || form === undefined) return { answers: [item] }
  if (!form || typeof form !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(form)) ||
    Object.keys(form).some(key => key !== 'plan_feedback')) throw new TypeError('Invalid plan review form')
  const value = (form as { plan_feedback?: unknown }).plan_feedback
  if (value === undefined) return { answers: [item] }
  if (typeof value !== 'string' || value.length > planFeedbackLimit) throw new TypeError('Invalid plan review feedback')
  const custom = value.trim()
  return { answers: [custom ? { ...item, custom } : item] }
}

export function planReviewDismissed(): Error {
  // Host userQuestions.ask reconstructs UserQuestionError from these fields.
  return Object.assign(new Error('The user dismissed the plan review.'), { name: 'UserQuestionError', code: 'ASK_CANCELLED' })
}
