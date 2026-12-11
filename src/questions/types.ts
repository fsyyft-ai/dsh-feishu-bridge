/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

export interface QuestionAgent {
  session: { id: string; header?: { origin?: string }; cwd?: string }
}

export interface Question {
  id: string
  question: string
  header?: string
  detail?: string
  multiSelect?: boolean
  intent?: unknown
  options?: readonly { label: string; description?: string }[]
}

export interface PlanReviewIntent {
  kind: 'plan-review'
  approve: string
  callId?: string
}

export interface QuestionAnswerItem {
  id: string
  selected: readonly string[]
  custom?: string
}

export interface QuestionAnswer {
  answers: readonly QuestionAnswerItem[]
}

export interface QuestionRequest<Agent extends QuestionAgent = QuestionAgent> {
  agent?: Agent
  questions: readonly Question[]
  signal?: AbortSignal
  wait?: { callId?: string }
}

export interface QuestionProjection {
  active?: readonly { callId: string; state: string; questions: readonly Question[] }[]
  settled?: readonly { callId: string; state?: string; answers?: readonly QuestionAnswerItem[] }[]
}

export type QuestionChatType = 'p2p' | 'group'

export interface QuestionRoute {
  chatId: string
  openId: string
  chatType: QuestionChatType
}

export interface QuestionMessage extends QuestionRoute {
  messageId: string
}

export interface QuestionEvent extends Omit<QuestionMessage, 'chatType'> {
  chatType?: QuestionChatType
  value?: { action?: unknown; token?: unknown }
  formValue?: unknown
}

export interface QuestionSubscription extends QuestionRoute {
  sessionId: string
  sessionTitle?: string
}

export interface QuestionMetadata {
  hostname?: string
  workspace?: string
}

export type QuestionState = 'pending' | 'submitting' | 'answered' | 'cancelled' | 'expired'
export type ClosedQuestionState = Exclude<QuestionState, 'pending' | 'submitting'>

export interface QuestionRecord extends QuestionSubscription, QuestionMetadata {
  token: string
  callId: string
  questions: readonly Question[]
  state: QuestionState
  messageId: string
  resultText: string
  answers?: readonly QuestionAnswerItem[]
  createdAt: number
  updatedAt: number
}

export interface QuestionSnapshot {
  subscriptions: QuestionSubscription[]
  records: QuestionRecord[]
  autoWatchSuppressions: Array<QuestionRoute & { sessionId: string }>
}

export interface QuestionCard {
  schema: '2.0'
  config: { update_multi: true; summary: { content: string } }
  header: { template: string; title: { tag: 'plain_text'; content: string } }
  body: { elements: Record<string, unknown>[] }
}

export interface QuestionReceipt {
  code?: number
  data?: { message_id?: string }
}

export interface QuestionToast {
  toast: { type: 'success' | 'error'; content: string }
}

type Awaitable<T> = T | PromiseLike<T>

export interface QuestionHubDependencies<Agent extends QuestionAgent = QuestionAgent> {
  allowed(): ReadonlySet<string>
  groupEnabled?(): boolean
  getAgent(sessionId: string): Agent | undefined
  projection(agent: Agent): QuestionProjection | undefined
  answer(agent: Agent, callId: string, answer: QuestionAnswer): boolean
  metadata(sessionId: string): QuestionMetadata
  send(subscription: QuestionSubscription, card: QuestionCard, idempotencyKey: string): Awaitable<QuestionReceipt | undefined>
  patch(messageId: string, card: QuestionCard): Awaitable<QuestionReceipt | boolean | void>
  reply(event: QuestionMessage, card: QuestionCard): Awaitable<QuestionReceipt | undefined>
  switchSession(chatId: string, sessionId: string): Awaitable<unknown>
  persist(): Awaitable<unknown>
  report?(code: string): void
}
