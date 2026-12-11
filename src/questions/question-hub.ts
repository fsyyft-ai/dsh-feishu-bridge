/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { retryApprovalCardUpdate } from '../approval-notification.js'
import { planReview, planReviewAnswer, planReviewDismissed } from './plan-review.js'
import { questionErrorCode, raceQuestionAnswer } from './question-answerer.js'
import { buildPendingCard, buildQuestionCard, canApprovePlanInFeishu, parseQuestionForm, pendingCardRows } from './question-cards.js'
import { createQuestionStore } from './question-store.js'
import type {
  ClosedQuestionState, Question, QuestionAgent, QuestionAnswer, QuestionAnswerItem, QuestionEvent,
  QuestionHubDependencies, QuestionMessage, QuestionReceipt, QuestionRecord, QuestionRequest, QuestionRoute,
  QuestionSubscription, QuestionToast,
} from './types.js'

function callKey(sessionId: string, callId: string): string {
  return JSON.stringify([sessionId, callId])
}

function eligible(questions: readonly Question[]): boolean {
  return Array.isArray(questions) && questions.length > 0 && questions.length <= 10 &&
    questions.every(question => question && question.intent === undefined)
}

function receiptId(result: QuestionReceipt | undefined, failure: string): string {
  const messageId = result?.data?.message_id
  if ((result?.code !== undefined && result.code !== 0) || !messageId) throw new Error(failure)
  return messageId
}

function toast(type: QuestionToast['toast']['type'], content: string): QuestionToast {
  return { toast: { type, content } }
}

const noPending = '没有待回答的问题。'

/** Question subscriptions grant only question delivery and interaction. */
export function createQuestionHub<Agent extends QuestionAgent>(dependencies: QuestionHubDependencies<Agent>) {
  const store = createQuestionStore()
  const lifecycle = new AbortController()
  const waits = new Map<string, { sessionId: string; finish(answer: QuestionAnswer): boolean; dismiss(): boolean; disable(): void }>()
  const updates = new Map<string, Promise<void>>()
  const jobs = new Set<Promise<unknown>>()
  const listTokens = new Map<string, QuestionMessage & { recordToken: string }>()

  function allowed(route: QuestionRoute): boolean {
    return !lifecycle.signal.aborted && dependencies.allowed().has(route.openId) &&
      (route.chatType === 'p2p' || (route.chatType === 'group' && dependencies.groupEnabled?.() === true))
  }

  function subscriptions(sessionId?: string) {
    return store.subscriptions(sessionId).filter(allowed)
  }

  function watching(chatId: string, openId: string) {
    return subscriptions().filter(watcher => watcher.chatId === chatId && watcher.openId === openId)
  }

  function watched(route: QuestionSubscription): boolean {
    return watching(route.chatId, route.openId).some(watcher => watcher.sessionId === route.sessionId && watcher.chatType === route.chatType)
  }

  function track(job: Promise<unknown>) {
    jobs.add(job)
    const complete = () => jobs.delete(job)
    void job.then(complete, () => {
      complete()
      dependencies.report?.('QUESTION_DELIVERY_FAILED')
    })
  }

  function persist() {
    track(Promise.resolve().then(() => {
      if (!lifecycle.signal.aborted) return dependencies.persist()
    }))
  }

  function update(record: QuestionRecord): Promise<void> {
    const before = updates.get(record.token) ?? Promise.resolve()
    async function deliver() {
      // Let the interaction return its toast before patching the original review card.
      const closedPlan = record.state !== 'pending' && planReview(record.questions)
      if (closedPlan) await setImmediate()
      const canDeliver = () => allowed(record) && (record.state === 'cancelled' || watched(record))
      if (record.messageId) {
        const messageId = record.messageId
        const patch = async () => {
          if (!canDeliver()) return
          const patched = await dependencies.patch(messageId, buildQuestionCard(record))
          if (patched === false || (patched && typeof patched === 'object' && patched.code !== undefined && patched.code !== 0)) {
            throw Object.assign(new Error('QUESTION_PATCH_FAILED'), { code: patched && patched.code })
          }
        }
        if (closedPlan) await retryApprovalCardUpdate(patch)
        else await patch()
      } else if (record.state === 'pending' && canDeliver()) {
        const { chatId, openId, chatType, sessionId, sessionTitle } = record
        const result = await dependencies.send({ chatId, openId, chatType, sessionId, sessionTitle }, buildQuestionCard(record), record.token.replaceAll('-', ''))
        record.messageId = receiptId(result, 'QUESTION_CARD_NOT_DELIVERED')
        if (!lifecycle.signal.aborted) await dependencies.persist()
      }
    }
    const task = before.then(deliver, deliver)
    updates.set(record.token, task)
    const cleanup = () => { if (updates.get(record.token) === task) updates.delete(record.token) }
    void task.then(cleanup, cleanup)
    track(task)
    return task
  }

  function close(sessionId: string, callId: string, state: ClosedQuestionState, text: string, answers?: readonly QuestionAnswerItem[]) {
    let dirty = false
    for (const record of store.callRecords(sessionId, callId)) {
      const changed = store.settle(record, state, text)
      const enriched = state === 'answered' && store.recordAnswers(record, answers)
      if (changed || enriched) {
        dirty = true
        update(record)
      }
    }
    if (dirty) persist()
  }

  function publish(sessionId: string, callId: string, questions: readonly Question[]): QuestionRecord[] {
    if (store.callRecords(sessionId, callId).some(record => record.state === 'answered')) return []
    const routes = subscriptions(sessionId)
    if (!routes.length) return []
    const metadata = dependencies.metadata(sessionId)
    const records: QuestionRecord[] = []
    for (const route of routes) {
      const record = store.add({ sessionId, callId, questions, ...metadata }, route)
      records.push(record)
      if (!record.messageId && !updates.has(record.token)) update(record)
    }
    persist()
    return records
  }

  async function confirmPublication(record: QuestionRecord) {
    // Persistence may fail after delivery. The receipt still makes the card usable.
    await Promise.allSettled([updates.get(record.token)])
    if (!record.messageId) throw new Error('QUESTION_CARD_NOT_DELIVERED')
  }

  function sync(agent: Agent | undefined, retryQueued = false) {
    if (!agent || lifecycle.signal.aborted || agent.session.header?.origin === 'subagent') return
    const view = dependencies.projection(agent)
    if (!view) return
    const settled = new Set<string>()
    for (const question of view.settled ?? []) {
      settled.add(question.callId)
      close(agent.session.id, question.callId, 'answered', '问题已处理。', question.answers)
    }
    for (const question of view.active ?? []) {
      if (question.state === 'continued' && !settled.has(question.callId) && eligible(question.questions)) {
        // A queued reply may be discarded before admission. A user-initiated
        // refresh allows retry, with the host guarding its actual queue.
        if (retryQueued) {
          for (const record of store.callRecords(agent.session.id, question.callId)) {
            if (store.release(record)) update(record)
          }
        }
        try {
          publish(agent.session.id, question.callId, question.questions)
        } catch {
          dependencies.report?.('QUESTION_DELIVERY_FAILED')
        }
      }
    }
  }

  async function onQuestion(request: QuestionRequest<Agent>, next: () => QuestionAnswer | undefined | PromiseLike<QuestionAnswer | undefined>) {
    const agent = request.agent
    if (!agent?.session.id || agent.session.header?.origin === 'subagent' || !subscriptions(agent.session.id).length) return next()
    // The host's plan reviews are live blocking asks, outside the continued-question projection.
    const plan = request.wait === undefined && Array.isArray(request.questions) ? planReview(request.questions) : undefined
    if (!plan && !eligible(request.questions)) return next()
    const sessionId = agent.session.id
    const callId = plan?.callId ?? request.wait?.callId ?? randomUUID()
    const key = callKey(sessionId, callId)
    if (waits.has(key)) return next()
    let cleanup: (() => void) | undefined
    let result: QuestionAnswer | undefined
    try {
      result = await raceQuestionAnswer(request, next, ({ signal, tryAnswer, tryReject }) => new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        cleanup = () => {
          signal.removeEventListener('abort', abort)
          waits.delete(key)
        }
        waits.set(key, {
          sessionId,
          finish(answer) {
            const accepted = tryAnswer(answer)
            if (accepted) resolve(answer)
            return accepted
          },
          dismiss: () => tryReject(planReviewDismissed()),
          disable: () => reject(new Error('QUESTION_NO_SUBSCRIPTION')),
        })
        try {
          const records = publish(sessionId, callId, request.questions)
          if (!records.length) reject(new Error('QUESTION_NO_SUBSCRIPTION'))
          else void Promise.any(records.map(confirmPublication)).catch(reject)
        } catch (error) {
          reject(error)
        }
      }), lifecycle.signal)
    } catch (error) {
      cleanup?.()
      if (!lifecycle.signal.aborted) {
        const text = plan
          ? (questionErrorCode(error) === 'ASK_CANCELLED' ? '评审已关闭。本轮结束，计划模式仍开启。' : '计划评审已结束，请在原会话查看。')
          : '本次等待已结束；若问题转为后台待答，将重新显示。'
        close(sessionId, callId, 'cancelled', text)
      }
      if (questionErrorCode(error) === 'ASK_TIMED_OUT') sync(agent)
      throw error
    }
    cleanup?.()
    if (!lifecycle.signal.aborted) {
      let text = '问题已回答，会话可继续执行。'
      if (plan) {
        const item = result?.answers.find(item => item.id === plan.questionId)
        text = !item ? '计划评审已结束，请在原会话查看。'
          : item.selected.length === 1 && item.selected[0] === plan.approve && item.custom === undefined
            ? '已批准并执行。'
            : '已选择继续规划。'
      }
      close(sessionId, callId, 'answered', text, result?.answers)
    }
    return result
  }

  async function action(event: QuestionEvent): Promise<QuestionToast> {
    const token = event.value?.token
    const command = event.value?.action
    const unavailable = () => toast('error', '卡片已过期或无权操作。')
    if (typeof token !== 'string') return unavailable()
    const list = listTokens.get(token)
    const record = store.get(list?.recordToken ?? token)
    if (!record || !watched(record)) return unavailable()
    if (list) {
      if (command !== 'question-switch' || list.messageId !== event.messageId || list.chatId !== event.chatId ||
        list.openId !== event.openId || (event.chatType !== undefined && list.chatType !== event.chatType)) return unavailable()
    } else if (!store.authorize(record, event)) return unavailable()
    if (command === 'question-switch') {
      await dependencies.switchSession(event.chatId, record.sessionId)
      return toast('success', '已切换到此会话；请在问题卡片提交答案。')
    }
    const plan = planReview(record.questions)
    if (plan) {
      if (command !== 'question-plan-approve' && command !== 'question-plan-continue' && command !== 'question-plan-close') {
        return toast('error', '操作不可用。')
      }
      const wait = waits.get(callKey(record.sessionId, record.callId))
      if (!wait || record.state !== 'pending') return toast('error', '计划评审已结束或正在处理。')
      if (command === 'question-plan-approve' && !canApprovePlanInFeishu(plan.detail)) {
        return toast('error', '请在原会话查看完整计划并批准。')
      }
      let answer: QuestionAnswer | undefined
      if (command !== 'question-plan-close') {
        try {
          answer = planReviewAnswer(plan, command === 'question-plan-approve', event.formValue)
        } catch {
          return toast('error', '意见格式不正确，请检查文字长度。')
        }
      }
      if (!store.claim(record)) return toast('error', '计划评审正在处理。')
      const accepted = answer ? wait.finish(answer) : wait.dismiss()
      if (!accepted) {
        store.release(record)
        return toast('error', '计划评审已结束。')
      }
      return toast('success', answer ? '计划评审决定已提交。' : '已关闭计划评审。')
    }
    if (command !== 'question-answer') return toast('error', '操作不可用。')
    if (record.state !== 'pending') return toast('error', '问题已处理或正在提交。')
    let answer: QuestionAnswer
    try {
      answer = parseQuestionForm(record.questions, event.formValue ?? {})
    } catch {
      return toast('error', '答案格式不正确，请检查选项和文字长度。')
    }
    if (!answer.answers.some(item => item.selected.length || item.custom)) return toast('error', '请选择选项或填写回答。')
    if (!store.claim(record)) return toast('error', '问题正在处理。')
    const { sessionId, callId } = record
    try {
      const wait = waits.get(callKey(sessionId, callId))
      if (wait) {
        if (!wait.finish(answer)) throw new Error('QUESTION_ALREADY_SETTLED')
        close(sessionId, callId, 'answered', '已通过飞书提交回答。', answer.answers)
        return toast('success', '答案已提交；当前聊天目标不变。')
      }
      const agent = dependencies.getAgent(sessionId)
      if (!agent || !dependencies.projection(agent)?.active?.some(question => question.callId === callId && question.state === 'continued')) {
        close(sessionId, callId, 'expired', '问题已结束或无法恢复，请在原会话查看。')
        return toast('error', '问题已失效。')
      }
      if (!dependencies.answer(agent, callId, answer)) throw new Error('QUESTION_EXPIRED')
      update(record)
      persist()
      return toast('success', '答案已进入提交队列，请等待会话确认。')
    } catch (error) {
      const code = questionErrorCode(error)
      if (code === 'REPLY_QUEUED') {
        update(record)
        persist()
        return toast('error', '已有答案正在提交，请等待会话确认。')
      }
      if (!(error instanceof Error && ['QUESTION_EXPIRED', 'QUESTION_ALREADY_SETTLED'].includes(error.message))) {
        dependencies.report?.('QUESTION_ANSWER_FAILED')
      }
      store.release(record)
      return toast('error', '未提交，请刷新待办或到原会话确认。')
    }
  }

  function pendingRows(event: QuestionMessage): QuestionRecord[] {
    return store.routeRecords(event.chatId, event.openId)
      .filter(record => record.state === 'pending' && record.chatType === event.chatType && watched(record))
  }

  async function pending(event: QuestionMessage): Promise<string> {
    if (!allowed(event)) return noPending
    for (const route of watching(event.chatId, event.openId)) {
      if (route.chatType === event.chatType) sync(dependencies.getAgent(route.sessionId), true)
    }
    const rows = pendingRows(event)
    await Promise.allSettled(pendingCardRows(rows).map(row => {
      const inFlight = updates.get(row.token)
      if (inFlight) return inFlight
      if (!row.messageId) return update(row)
    }))
    const current = pendingRows(event)
    if (!current.length) return noPending
    const entries = current.filter(record => record.messageId)
      .map(record => ({ ...record, token: randomUUID(), recordToken: record.token }))
    const undelivered = current.length - entries.length
    const detail = undelivered ? `另有 ${undelivered} 个问题的卡片暂未送达，可稍后刷新。` : ''
    if (!entries.length) return `${undelivered} 个问题的卡片暂未送达，可稍后刷新。`
    const messageId = receiptId(await dependencies.reply(event, buildPendingCard(entries)), 'QUESTION_LIST_NOT_DELIVERED')
    for (const entry of entries.slice(0, pendingCardRows(entries).length)) {
      listTokens.set(entry.token, { ...event, messageId, recordToken: entry.recordToken })
    }
    while (listTokens.size > 200) listTokens.delete(listTokens.keys().next().value!)
    return `待回答：${entries.length} 个。请在对应问题卡片回答或切换。${detail}`
  }

  function disableUnavailableWaits() {
    for (const wait of waits.values()) {
      if (!subscriptions(wait.sessionId).length) wait.disable()
    }
  }

  async function idle() {
    while (jobs.size) await Promise.allSettled(jobs)
  }

  return {
    onQuestion, action, pending, subscriptions, watching, idle,
    sync(agent: Agent | undefined) { sync(agent) },
    isWatching(chatId: string, openId: string, sessionId: string) {
      return watching(chatId, openId).some(route => route.sessionId === sessionId)
    },
    isAutoWatchSuppressed: store.isAutoWatchSuppressed,
    watch(input: QuestionSubscription) {
      if (!allowed(input)) return undefined
      const route = store.watch(input)
      persist()
      sync(dependencies.getAgent(route.sessionId))
      return route
    },
    unwatch(input: QuestionRoute & { sessionId: string }) {
      if (!allowed(input)) return false
      const removed = store.unwatch(input)
      if (removed) {
        for (const record of store.routeRecords(input.chatId, input.openId)) {
          if (record.sessionId === input.sessionId && record.state === 'pending' && store.settle(record, 'cancelled', '已取消关注。')) update(record)
        }
      }
      persist()
      disableUnavailableWaits()
      return removed
    },
    snapshot: store.exportState,
    restore: store.restore,
    async resume() {
      disableUnavailableWaits()
      for (const record of store.exportState().records) {
        const closed = record.state === 'answered' || record.state === 'cancelled'
        const refreshClosed = closed && (record.chatType === 'group' || planReview(record.questions))
        if (record.messageId && (record.state === 'expired' || refreshClosed)) update(record)
      }
      for (const sessionId of new Set(subscriptions().map(route => route.sessionId))) sync(dependencies.getAgent(sessionId))
      await idle()
    },
    stop() { lifecycle.abort(new Error('QUESTION_BRIDGE_STOPPED')) },
  }
}

export type QuestionHub<Agent extends QuestionAgent = QuestionAgent> = ReturnType<typeof createQuestionHub<Agent>>
