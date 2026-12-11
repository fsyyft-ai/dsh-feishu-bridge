/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from 'node:crypto'
import { planReview } from './plan-review.js'
import type {
  ClosedQuestionState, Question, QuestionAnswerItem, QuestionEvent, QuestionMetadata, QuestionRecord,
  QuestionRoute, QuestionSnapshot, QuestionSubscription,
} from './types.js'

const maxSubscriptions = 100
const active = new Set(['pending', 'submitting'])
const closed = new Set(['answered', 'cancelled', 'expired'])
type QuestionInput = QuestionMetadata & { sessionId: string; callId: string; questions: readonly Question[] }
type WatchKey = QuestionRoute & { sessionId: string }

function capacity(kind: string) {
  return Object.assign(new Error(`Question store ${kind} capacity reached`), { code: 'QUESTION_STORE_CAPACITY' })
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || !value) throw new TypeError('Expected question store object')
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function required(value: unknown, field: string): string {
  const result = text(value)
  if (!result.trim()) throw new TypeError(`${field} must be a non-empty string`)
  return result
}

function route(input: unknown): WatchKey {
  const value = object(input)
  if (value.chatType !== 'p2p' && value.chatType !== 'group') throw new TypeError('Invalid question chat type')
  return {
    chatType: value.chatType,
    chatId: required(value.chatId, 'chatId'),
    openId: required(value.openId, 'openId'),
    sessionId: required(value.sessionId, 'sessionId'),
  }
}

function subscription(input: unknown): QuestionSubscription {
  return { ...route(input), sessionTitle: text(object(input).sessionTitle) }
}

function copyQuestions(questions: unknown): Question[] {
  if (!Array.isArray(questions)) throw new TypeError('questions must be an array')
  const copies = questions.map(source => {
    const question = object(source)
    return {
      id: required(question.id, 'question.id'),
      question: required(question.question, 'question.question'),
      header: text(question.header),
      detail: text(question.detail),
      multiSelect: question.multiSelect === true,
      options: Array.isArray(question.options) ? question.options.map(source => {
        const option = object(source)
        return { label: required(option.label, 'option.label'), description: text(option.description) }
      }) : [],
    }
  })
  const review = planReview(questions)
  if (!review) return copies
  return [{ ...copies[0], intent: { kind: 'plan-review', approve: review.approve, callId: review.callId } }]
}

function copyAnswers(input: unknown): QuestionAnswerItem[] {
  if (!Array.isArray(input)) return []
  const answers: QuestionAnswerItem[] = []
  for (const value of input) {
    if (!value || typeof value.id !== 'string' || !Array.isArray(value.selected) ||
      !value.selected.every((entry: unknown) => typeof entry === 'string')) continue
    const answer = { id: value.id, selected: [...value.selected] }
    answers.push(typeof value.custom === 'string' ? { ...answer, custom: value.custom } : answer)
  }
  return answers
}

function copyRecord(record: QuestionRecord): QuestionRecord {
  return { ...record, questions: copyQuestions(record.questions), answers: record.answers && copyAnswers(record.answers) }
}

function watchKey(chatId: string, openId: string, sessionId: string): string {
  return JSON.stringify([chatId, openId, sessionId])
}

function keyOf(value: WatchKey): string {
  return watchKey(value.chatId, value.openId, value.sessionId)
}

function timestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function createQuestionStore({ now = Date.now, token = randomUUID, maxRecords = 200 } = {}) {
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1) throw new RangeError('maxRecords must be a positive safe integer')
  let watchers = new Map<string, QuestionSubscription>()
  let records = new Map<string, QuestionRecord>()
  let suppressions = new Map<string, WatchKey>()

  function callRecords(sessionId: string, callId: string) {
    return [...records.values()].filter(record => record.sessionId === sessionId && record.callId === callId)
  }

  function isWatching(chatId: string, openId: string, sessionId: string) {
    return watchers.has(watchKey(chatId, openId, sessionId))
  }

  function suppress(input: WatchKey) {
    const key = keyOf(input)
    const value = route(input)
    suppressions.set(key, value)
  }

  return {
    watch(input: QuestionSubscription) {
      const value = subscription(input)
      const key = keyOf(value)
      if (!watchers.has(key) && watchers.size >= maxSubscriptions) throw capacity('subscription')
      watchers.set(key, value)
      suppressions.delete(key)
      return { ...value }
    },
    unwatch(input: WatchKey) {
      const key = keyOf(input)
      const value = watchers.get(key)
      if (value && value.chatType !== input.chatType) return false
      suppress(input)
      return watchers.delete(key)
    },
    isWatching,
    isAutoWatchSuppressed(chatId: string, openId: string, sessionId: string) {
      return suppressions.has(watchKey(chatId, openId, sessionId))
    },
    subscriptions(sessionId?: string) {
      return [...watchers.values()].filter(value => sessionId === undefined || value.sessionId === sessionId).map(value => ({ ...value }))
    },
    add(input: QuestionInput, watcher: QuestionSubscription) {
      const value = subscription(watcher)
      if (value.sessionId !== input.sessionId) throw new TypeError('subscription sessionId must match question sessionId')
      const callId = required(input.callId, 'callId')
      const existing = callRecords(value.sessionId, callId)
        .find(record => active.has(record.state) && keyOf(record) === keyOf(value) && record.chatType === value.chatType)
      if (existing) return existing
      const record: QuestionRecord = {
        ...value, callId, questions: copyQuestions(input.questions), hostname: text(input.hostname), workspace: text(input.workspace),
        token: required(token(), 'token'), state: 'pending', messageId: '', resultText: '', createdAt: now(), updatedAt: 0,
      }
      record.updatedAt = record.createdAt
      if (records.has(record.token)) throw new Error('Question token collision')
      if (records.size >= maxRecords) {
        const evictable = [...records.values()].find(item => closed.has(item.state))
        if (!evictable) throw capacity('record')
        records.delete(evictable.token)
      }
      records.set(record.token, record)
      return record
    },
    callRecords,
    routeRecords(chatId: string, openId: string) {
      return [...records.values()].filter(record => record.chatId === chatId && record.openId === openId)
    },
    get(token: string) { return records.get(token) },
    authorize(record: QuestionRecord, event: QuestionEvent) {
      return Boolean(record.messageId) && record.messageId === event.messageId &&
        record.chatId === event.chatId && record.openId === event.openId &&
        (event.chatType === undefined || record.chatType === event.chatType)
    },
    claim(record: QuestionRecord) {
      if (record.state !== 'pending' || callRecords(record.sessionId, record.callId).some(item => item.state === 'submitting')) return false
      record.state = 'submitting'
      record.updatedAt = now()
      return true
    },
    release(record: QuestionRecord) {
      if (record.state !== 'submitting') return false
      record.state = 'pending'
      record.updatedAt = now()
      return true
    },
    settle(record: QuestionRecord, state: ClosedQuestionState, resultText: string) {
      if (!active.has(record.state)) return false
      record.state = state
      record.resultText = resultText
      record.updatedAt = now()
      return true
    },
    recordAnswers(record: QuestionRecord, answers: readonly QuestionAnswerItem[] | undefined) {
      if (record.state !== 'answered') return false
      const known = new Set(record.questions.map(question => question.id))
      const merged = [...(record.answers ?? [])]
      const previousCount = merged.length
      const present = new Set(merged.map(answer => answer.id))
      for (const answer of copyAnswers(answers)) {
        if (known.has(answer.id) && !present.has(answer.id)) {
          merged.push(answer)
          present.add(answer.id)
        }
      }
      if (merged.length === previousCount) return false
      record.answers = merged
      record.updatedAt = now()
      return true
    },
    exportState(): QuestionSnapshot {
      return {
        subscriptions: [...watchers.values()].map(subscription),
        records: [...records.values()].map(copyRecord),
        autoWatchSuppressions: [...suppressions.values()].map(route),
      }
    },
    restore(snapshot: unknown) {
      const value = object(snapshot)
      if (!Array.isArray(value.subscriptions) || !Array.isArray(value.records)) throw new TypeError('Invalid question store snapshot')
      const nextWatchers = new Map<string, QuestionSubscription>()
      for (const source of value.subscriptions) {
        const value = subscription(source)
        nextWatchers.set(keyOf(value), value)
        if (nextWatchers.size > maxSubscriptions) throw capacity('subscription')
      }
      const nextRecords = new Map<string, QuestionRecord>()
      for (const source of value.records) {
        const value = object(source)
        const state = text(value.state)
        const wasActive = active.has(state)
        if (!wasActive && !closed.has(state)) throw new TypeError('Invalid restored record state')
        const id = required(value.token, 'token')
        if (nextRecords.has(id)) throw new TypeError('Duplicate restored question token')
        nextRecords.set(id, {
          ...subscription(value), token: id, callId: required(value.callId, 'callId'),
          questions: copyQuestions(value.questions), hostname: text(value.hostname), workspace: text(value.workspace),
          state: wasActive ? 'expired' : state as ClosedQuestionState,
          messageId: text(value.messageId), resultText: text(value.resultText),
          answers: Array.isArray(value.answers) ? copyAnswers(value.answers) : undefined,
          createdAt: timestamp(value.createdAt), updatedAt: wasActive ? now() : timestamp(value.updatedAt),
        })
      }
      const nextSuppressions = new Map<string, WatchKey>()
      const priorSuppressions = Array.isArray(value.autoWatchSuppressions) ? value.autoWatchSuppressions : []
      for (const source of priorSuppressions) {
        const value = route(source)
        nextSuppressions.set(keyOf(value), value)
      }
      watchers = nextWatchers
      records = new Map([...nextRecords].slice(-maxRecords))
      suppressions = nextSuppressions
    },
  }
}
