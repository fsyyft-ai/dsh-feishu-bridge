// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { addAbortListener } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { ApprovalNoticeRequest } from './feishu.js'

interface ApprovalNotificationTask extends ApprovalNoticeRequest {
  isEligible: () => boolean
  send: (request: ApprovalNoticeRequest) => Promise<unknown>
  timeoutMs?: number
  retryDelayMs?: number
}

async function withinDeadline<T>(signal: AbortSignal, timeoutMs: number, operation: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
  const timeout = new AbortController()
  const requestSignal = AbortSignal.any([signal, timeout.signal])
  const timer = setTimeout(() => timeout.abort(new DOMException('飞书审批通知操作超时', 'TimeoutError')), timeoutMs)
  const aborted = Promise.withResolvers<never>()
  const listener = addAbortListener(requestSignal, () => aborted.reject(requestSignal.reason))
  try {
    const work = new Promise<T>(resolve => {
      requestSignal.throwIfAborted()
      resolve(operation(requestSignal))
    })
    return await Promise.race([aborted.promise, work])
  } finally {
    clearTimeout(timer)
    listener[Symbol.dispose]()
  }
}

/** Wait for a positive pending approval state within one shared deadline. */
export async function waitForApprovalPending(
  check: (signal: AbortSignal) => Promise<boolean> | boolean,
  signal: AbortSignal,
  { timeoutMs = 4000, intervalMs = 200 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  try {
    return await withinDeadline(signal, timeoutMs, async requestSignal => {
      while (await check(requestSignal) !== true) {
        await delay(intervalMs, undefined, { signal: requestSignal })
      }
      return true
    })
  } catch {
    return false
  }
}

const transientCodes = new Set([408, 429, 2200, 230020, 99991400, 99991401, 99991663])
const transientNetworkErrors = new Set(['ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'])

function isTransient(error: unknown): boolean {
  const failure = error as {
    permanent?: boolean
    name?: string
    code?: string | number
    status?: number
    statusCode?: number
    response?: { status?: number; data?: { code?: number } }
  } | null | undefined
  if (failure?.permanent) return false
  if (failure?.name === 'TimeoutError') return true
  const status = Number(failure?.response?.status ?? failure?.status ?? failure?.statusCode)
  const code = Number(failure?.response?.data?.code ?? failure?.code)
  // Feishu can report rate limiting as HTTP 400 with a specific business code.
  if (status === 400 && transientCodes.has(code)) return true
  if (status >= 400 && status < 500 && !transientCodes.has(status)) return false
  if (Number.isFinite(code) && code !== 0) return transientCodes.has(code) || (code >= 500 && code < 600)
  return transientCodes.has(status) || (status >= 500 && status < 600) || transientNetworkErrors.has(String(failure?.code))
}

/** 对幂等的原卡更新重试一次，以恢复短暂的传输失败。 */
export async function retryApprovalCardUpdate<T>(update: () => Promise<T>): Promise<T> {
  try {
    return await update()
  } catch (error) {
    if (!isTransient(error)) throw error
    await delay(250)
    return update()
  }
}

/** Send an eligible approval notice, with one bounded retry for a transient failure. */
export async function runApprovalNotification({ signal, uuid, isEligible, send, timeoutMs = 8000, retryDelayMs = 250 }: ApprovalNotificationTask): Promise<void> {
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal.aborted || !isEligible()) return
      try {
        await withinDeadline(signal, timeoutMs, requestSignal => send({ uuid, signal: requestSignal }))
        return
      } catch (error) {
        if (attempt === 1 || !isTransient(error)) throw error
      }
      await delay(retryDelayMs, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) throw error
  }
}
