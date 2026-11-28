// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

export const DEFAULT_COMPACT_TIMEOUT_SECONDS = 300
export const MAX_COMPACT_TIMEOUT_SECONDS = 2147483

export function compactTimeoutSeconds(value: unknown = DEFAULT_COMPACT_TIMEOUT_SECONDS): number {
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > MAX_COMPACT_TIMEOUT_SECONDS) {
    throw new RangeError(`compactTimeoutSeconds 必须为 0–${MAX_COMPACT_TIMEOUT_SECONDS} 的整数`)
  }
  return Number(value)
}

export class CompactWaitTimeout extends Error {
  constructor(seconds: number) {
    super(`压缩等待已达到设定时长（${seconds} 秒），已请求取消。实际压缩结果需在 DSH 会话中查看；不会自动重跑。`)
    this.name = 'CompactWaitTimeout'
  }
}

type CommandResult = { result?: { kind?: string } | null } | null | undefined

// DSH commands.execute forwards the signal and aborts its wait, even if the handler keeps running.
export async function executeWithCommandTimeout<A, R extends CommandResult>(
  commands: { execute(agent: A, text: string, args: [], signal: AbortSignal): R | Promise<R> },
  agent: A,
  text: string,
  configuredSeconds: unknown,
  lifecycle: AbortSignal,
): Promise<R> {
  const compact = /^\/compact(?:\s|$)/i.test(text.trim())
  const seconds = compact ? compactTimeoutSeconds(configuredSeconds) : 120
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  const stop = () => {
    clear()
    controller.abort(lifecycle.reason)
  }
  lifecycle.addEventListener('abort', stop, { once: true })
  const execute = async () => {
    if (lifecycle.aborted) stop()
    else if (seconds > 0) {
      timer = setTimeout(() => {
        controller.abort(compact ? new CompactWaitTimeout(seconds) : new DOMException('Command wait timed out', 'TimeoutError'))
      }, seconds * 1000)
    }
    const executed = await commands.execute(agent, text, [], controller.signal)
    if (executed?.result?.kind !== 'success' && controller.signal.reason instanceof CompactWaitTimeout) {
      throw controller.signal.reason
    }
    return executed
  }
  return execute().catch(error => {
    if (controller.signal.reason instanceof CompactWaitTimeout) throw controller.signal.reason
    throw error
  }).finally(() => {
    clear()
    lifecycle.removeEventListener('abort', stop)
  })
}
