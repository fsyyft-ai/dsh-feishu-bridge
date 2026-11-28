// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { hostname } from 'node:os'
import { displayPath, displayPathText } from './display-path.js'

export interface LatestReplyUsage {
  readonly model: string | null
  readonly provider: string | null
  readonly inputTokens: number | null
}

export interface ReplyFooterData extends LatestReplyUsage {
  readonly contextPercent: number | null
  readonly contextWindow: number | null
  readonly cwd: string | null
  readonly hostname: string | null
  readonly usageNote: string
}

interface FooterAgent { session?: unknown }
interface FooterServices {
  agents: { get(sessionId?: string): FooterAgent | undefined }
  workingDirectory: {
    get?(session: unknown): unknown
    ensure?(agent: FooterAgent, signal: AbortSignal): unknown
  }
  llm: {
    resolveModelInfo?(provider: string, model: string, signal: AbortSignal): unknown
  }
}

type FooterContext = Partial<FooterServices> & { get?(name: keyof FooterServices): unknown }

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 1024) : null
}

function service<Name extends keyof FooterServices>(context: unknown, name: Name): FooterServices[Name] | undefined {
  const ctx = context as FooterContext | null | undefined
  try {
    return (ctx?.[name] ?? ctx?.get?.(name)) as FooterServices[Name] | undefined
  } catch {
    return undefined
  }
}

function read(value: unknown, key: PropertyKey): unknown {
  return (value as Record<PropertyKey, unknown> | null | undefined)?.[key]
}

// DSH reports uncached input, cache reads and cache writes separately for a single model call.
export function latestReplyUsage(data: unknown): LatestReplyUsage {
  const usage = read(data, 'usage')
  const input = number(read(usage, 'inputTokens'))
  const cacheRead = read(usage, 'cacheReadTokens')
  const cacheWrite = read(usage, 'cacheWriteTokens')
  const cachedRead = cacheRead === undefined ? 0 : number(cacheRead)
  const cachedWrite = cacheWrite === undefined ? 0 : number(cacheWrite)
  const source = read(read(data, 'message'), 'source')
  return Object.freeze({
    model: text(read(source, 'model')),
    provider: text(read(source, 'provider')),
    inputTokens: input !== null && cachedRead !== null && cachedWrite !== null ? number(input + cachedRead + cachedWrite) : null,
  })
}

// Only allowlisted scalar fields cross the outbox boundary.
export function normalizeFooterData(data: unknown = {}): ReplyFooterData {
  if (!data || typeof data !== 'object') data = {}
  const inputTokens = number(read(data, 'inputTokens'))
  const window = number(read(data, 'contextWindow'))
  const contextWindow = window === 0 ? null : window
  return Object.freeze({
    model: text(read(data, 'model')), provider: text(read(data, 'provider')),
    contextPercent: inputTokens !== null && contextWindow !== null ? Math.round(inputTokens / contextWindow * 1000) / 10 : null,
    inputTokens, contextWindow, cwd: text(read(data, 'cwd')), hostname: text(read(data, 'hostname')),
    usageNote: inputTokens === null ? '最近一次调用未报告用量' : '最近一次调用输入，含缓存读写；非整轮累计',
  })
}

export async function captureReplyFooter(ctx: unknown, { sessionId, latest, signal, timeoutMs = 300 }: {
  sessionId?: string
  latest?: LatestReplyUsage
  signal?: AbortSignal
  timeoutMs?: number
} = {}): Promise<ReplyFooterData> {
  const base: { cwd?: unknown; contextWindow?: unknown } & Partial<LatestReplyUsage> & { hostname: string } = { ...latest, hostname: hostname() }
  const agents = service(ctx, 'agents')
  let agent: FooterAgent | undefined
  try { agent = agents?.get(sessionId) } catch { /* The session may already have closed. */ }
  const directory = service(ctx, 'workingDirectory')
  try {
    if (agent?.session) base.cwd = directory?.get?.(agent.session)
  } catch { /* The working directory can still be resolved by ensure below. */ }
  const control = new AbortController()
  const stopped = Promise.withResolvers<void>()
  const onAbort = () => {
    control.abort()
    stopped.resolve()
  }
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(onAbort, timeoutMs)

  // Bound the wait even for adapters that ignore AbortSignal.
  const work: Promise<void>[] = []
  const llm = service(ctx, 'llm')
  if (!control.signal.aborted && latest?.provider && latest.model && llm?.resolveModelInfo) {
    const { provider, model } = latest
    const resolveModelInfo = llm.resolveModelInfo
    work.push(Promise.resolve().then(() => resolveModelInfo.call(llm, provider, model, control.signal)).then(info => {
      if (!control.signal.aborted) base.contextWindow = read(read(info, 'context'), 'contextWindow')
    }).catch(() => {}))
  }
  if (!control.signal.aborted && agent?.session && directory?.ensure) {
    const ensure = directory.ensure
    const activeAgent = agent
    work.push(Promise.resolve().then(() => ensure.call(directory, activeAgent, control.signal)).then(cwd => {
      if (!control.signal.aborted) base.cwd = cwd
    }).catch(() => {}))
  }
  try {
    await Promise.race([Promise.all(work), stopped.promise])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    control.abort()
  }
  return normalizeFooterData(base)
}

// Transport appends the footer as plain text to the final chunk.
export function formatReplyFooter(data: unknown, format: 'display' | 'legacy' = 'display'): string {
  const value = normalizeFooterData(data)
  const percent = value.contextPercent === null ? 'X' : `${value.contextPercent}%`
  const cwd = value.cwd === null ? 'X' : displayPath(value.cwd)
  const footer = [value.model ?? 'X', percent, cwd, value.hostname ?? 'X'].join(' · ')
  return format === 'legacy' ? footer : displayPathText(footer)
}
