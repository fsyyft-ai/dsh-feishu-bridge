// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

/** @file 延迟发送启动通知，记录收件人冷却状态并核验桌面进程。 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises'
import { hostname, uptime } from 'node:os'
import { basename, dirname, resolve, win32 } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { formatDisplayDateTime } from './display-time.js'

/** 同一收件人的发送冷却期。 */
export const STARTUP_COOLDOWN_MS = 300_000
/** 插件初始化后的通知延迟。 */
export const STARTUP_DELAY_MS = 30_000
/** 桌面进程查询及单次发送的默认超时。 */
const TIMEOUT_MS = 10_000
const DESKTOP_QUERY_ATTEMPTS = 3
const DESKTOP_QUERY_RETRY_MS = 2_000
const ANCESTOR_LIMIT = 8
const UNKNOWN = '未确认'
const OPEN_ID = /^ou_[A-Za-z0-9]+$/
const UUID = /^[a-f\d]{32}$/i
const DESKTOP_NAME = /^(?:DSH(?: NEXT)?|DeepSeek Harness)(?:\.exe|\.appimage)?$/i
const ELECTRON_ROLE = /(?:^|\s)--type(?:[=\s]|$)/
const HOST_ENTRY = /(?:^|[\/\\\s"'])app\.asar(?=$|[\/\\\s"'])|(?:^|\s)--expose-internals(?=$|\s)/

/** 启动通知依赖的实时配置。 */
export interface StartupNotificationConfig {
  /** 启动通知开关。 */
  startupNotification?: boolean
  /** 飞书应用 ID。 */
  appId?: string
  /** 飞书应用密钥。 */
  appSecret?: string
  /** 应用所属平台。 */
  domain?: string
  /** 获准接收通知的用户 open_id。 */
  allowOpenIds?: string
}

/** 通知卡片的纯文本元素。 */
type PlainText = { tag: 'plain_text'; content: string }

type StartupInfoRow = {
  tag: 'column_set'; flex_mode: 'none'
  columns: { tag: 'column'; width: 'weighted'; weight: number; elements: { tag: 'div'; text: PlainText }[] }[]
}

/** 启动通知使用的飞书消息卡片。 */
export interface StartupCard {
  /** 卡片显示配置。 */
  config: { wide_screen_mode: boolean }
  /** 卡片标题。 */
  header: { template: 'green'; title: PlainText }
  /** 双列进程信息，以及分隔线下方的备注。 */
  elements: (StartupInfoRow | { tag: 'hr' } | { tag: 'note'; elements: { tag: 'lark_md'; content: string }[] })[]
}

/** 卡片展示所需的主机及进程信息。 */
export interface StartupFacts {
  /** 操作系统提供的主机名。 */
  hostname: string
  /** 操作系统启动时间。 */
  systemStartedAt: number
  /** 当前插件宿主进程启动时间。 */
  hostStartedAt: number
  /** 当前插件宿主进程 PID。 */
  hostPid: number
  /** 已核验的 DSH 桌面主进程 PID。 */
  dshPid?: number
  /** 已核验的 DSH 桌面主进程启动时间。 */
  dshStartedAt?: number
}

/** 进程表中用于判断身份和先后关系的字段。 */
interface ProcessEntry {
  parentPid: number
  executable: string
  command: string
  startedAt: number
}

/** 保留原始 UUID 和卡片，供超时或重启时幂等补发。 */
interface Attempt {
  uuid: string
  attemptAt: number
  card: StartupCard
  version?: string
  sentAt?: number
}

/** 文件状态以收件人隔离。 */
interface State {
  recipients: Record<string, Attempt>
}

/** 启动通知的构造参数和可注入的时间及 IO 边界。 */
interface NotificationOptions<Client> {
  /** 持久化冷却记录。 */
  statePath: string
  /** 调用方读取的实际包版本。 */
  version: string
  /** 使用客户端向单个用户发送卡片。 */
  send(client: Client, openId: string, card: StartupCard, uuid: string): Promise<{ code?: number; data?: { message_id?: string } } | null | undefined>
  /** 接收固定诊断信息。 */
  report?(message: string): void
  /** 当前毫秒时间。 */
  now?(): number
  /** 获取主机和进程信息。 */
  facts?(now: number, options: { signal: AbortSignal; report: (message: string) => void }): Promise<StartupFacts>
  /** 单次发送等待时长。 */
  timeoutMs?: number
}

/** 读取原生错误的诊断码供内部分类。 */
function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

/** 对进程查询和发送等待应用超时，并在停用时立即解除等待。 */
async function withDeadline<T>(operation: (signal: AbortSignal) => Promise<T>, lifecycle: AbortSignal, ms: number): Promise<T> {
  lifecycle.throwIfAborted()
  const timeout = new AbortController()
  const signal = AbortSignal.any([timeout.signal, lifecycle])
  const timer = setTimeout(() => timeout.abort(new Error('TIMEOUT')), ms)
  const interrupted = Promise.withResolvers<never>()
  const abort = () => interrupted.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([interrupted.promise, Promise.resolve().then(() => {
      signal.throwIfAborted()
      return operation(signal)
    })])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

/** 使用参数数组执行系统查询，且不传播命令输出和异常文本。 */
function processOutput(file: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { signal, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) => {
      if (error) reject(new Error(errorCode(error) === 'ENOENT' ? 'QUERY_UNAVAILABLE' : 'QUERY_FAILED'))
      else resolve(stdout.trim())
    })
  })
}

/** 获取 POSIX 进程信息。Linux 以 procfs 的可执行文件路径核验身份。 */
async function posixProcess(platform: NodeJS.Platform, pid: number, signal: AbortSignal): Promise<ProcessEntry> {
  const queriedAt = Date.now()
  const info = await processOutput('ps', ['-ww', '-p', String(pid), '-o', 'ppid=', '-o', 'etime=', '-o', 'args='], signal)
  const fields = /^(\d+)\s+(\S+)\s+(.+)$/s.exec(info)
  const elapsed = fields && /^(?:(\d+)-)?(?:(\d+):)?(\d{2}):(\d{2})$/.exec(fields[2])
  if (!fields || !elapsed) throw new Error('INVALID_RESULT')
  const [, days = '0', hours = '0', minutes, seconds] = elapsed
  const age = ((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
  const executable = platform === 'linux'
    ? await readlink(`/proc/${pid}/exe`).catch(() => '')
    : await processOutput('ps', ['-ww', '-p', String(pid), '-o', 'comm='], signal)
  return { parentPid: Number(fields[1]), executable, command: fields[3], startedAt: queriedAt - age }
}

/** 从 CIM 获取 Windows 进程的可执行文件、参数、父进程和创建时间。 */
async function windowsProcess(pid: number, signal: AbortSignal): Promise<ProcessEntry> {
  const command = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if($p){ @{parentPid=$p.ParentProcessId; executable=[string]$p.ExecutablePath; command=[string]$p.CommandLine; startedAt=([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress }`
  const output = await processOutput('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], signal)
  const entry = JSON.parse(output) as Partial<ProcessEntry> | null
  if (!entry || typeof entry.parentPid !== 'number' || typeof entry.executable !== 'string'
    || typeof entry.command !== 'string' || !validTime(entry.startedAt)) throw new Error('INVALID_RESULT')
  return { parentPid: entry.parentPid, executable: entry.executable, command: entry.command, startedAt: entry.startedAt }
}

/** 判断毫秒时间能否用于比较和显示。 */
function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15
}

/** 判断桌面可执行文件路径与当前宿主之间的身份关系。 */
function desktopExecutable(platform: NodeJS.Platform, executable: string): string | undefined {
  if (platform === 'darwin') {
    // Electron 的 macOS 宿主可由同一 App 内的 Helper 承载。
    const match = /^(.*?\/([^/]+)\.app)\/Contents\/(?:MacOS\/\2|Frameworks\/\2 Helper\.app\/Contents\/MacOS\/\2 Helper)$/.exec(executable)
    if (match && DESKTOP_NAME.test(match[2])) return `${match[1]}/Contents/MacOS/${match[2]}`
    return undefined
  }
  const path = platform === 'win32' ? win32.normalize(executable).toLowerCase() : executable
  const name = platform === 'win32' ? win32.basename(path) : basename(path)
  return DESKTOP_NAME.test(name) ? path : undefined
}

/** 验证当前宿主及其祖先，避免把同名进程或 Electron 辅助进程当作主进程。 */
async function queryDesktop(runtime: Pick<NodeJS.Process, 'platform' | 'execPath' | 'pid'>, signal: AbortSignal) {
  const { platform, execPath, pid } = runtime
  const expected = desktopExecutable(platform, execPath)
  if (!expected) throw new Error('IDENTITY_UNCONFIRMED')
  const inspect = platform === 'win32' ? windowsProcess : (pid: number, signal: AbortSignal) => posixProcess(platform, pid, signal)
  const host = await inspect(pid, signal)
  const runtimePath = platform === 'win32' ? win32.normalize(execPath).toLowerCase() : execPath
  const hostPath = platform === 'win32' ? win32.normalize(host.executable).toLowerCase() : host.executable
  if (hostPath !== runtimePath || !HOST_ENTRY.test(host.command)) throw new Error('IDENTITY_UNCONFIRMED')
  let child = host
  for (let depth = 0; depth < ANCESTOR_LIMIT; depth++) {
    const parentPid = child.parentPid
    if (!Number.isSafeInteger(parentPid) || parentPid <= 1) break
    const parent = await inspect(parentPid, signal)
    const parentPath = platform === 'win32' ? win32.normalize(parent.executable).toLowerCase() : parent.executable
    // POSIX 进程表只提供秒级运行时长。
    if (parent.startedAt - child.startedAt > (platform === 'win32' ? 0 : 999)) break
    if (desktopExecutable(platform, parentPath) !== expected) break
    if (parentPath === expected && parent.command && !ELECTRON_ROLE.test(parent.command) && !HOST_ENTRY.test(parent.command)) {
      return { dshPid: parentPid, dshStartedAt: parent.startedAt }
    }
    child = parent
  }
  throw new Error('NOT_FOUND')
}

/** 生成只包含固定类别的诊断消息。 */
function safeReport(report: (message: string) => void, message: string): void {
  try { report(message) } catch { /* 诊断回调失败不影响插件。 */ }
}

/** 收集操作系统、插件宿主与可确认的桌面主进程信息。 */
export async function startupFacts(now = Date.now(), {
  signal = new AbortController().signal, report = () => {}, runtime = process,
  delay = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }),
}: {
  signal?: AbortSignal
  report?(message: string): void
  runtime?: Pick<NodeJS.Process, 'platform' | 'execPath' | 'pid'>
  delay?(ms: number, signal: AbortSignal): Promise<void>
} = {}): Promise<StartupFacts> {
  const facts: StartupFacts = { hostname: hostname(), systemStartedAt: now - uptime() * 1000, hostStartedAt: now - process.uptime() * 1000, hostPid: runtime.pid }
  const diagnostic = (code: string, attempt: number) => safeReport(report, `STARTUP_DESKTOP_${code} attempt=${attempt}`)
  if (signal.aborted) {
    diagnostic('ABORTED', 0)
    return facts
  }
  if (!['win32', 'darwin', 'linux'].includes(runtime.platform) || !Number.isSafeInteger(runtime.pid) || runtime.pid <= 0) {
    diagnostic('UNSUPPORTED_ENV', 0)
    return facts
  }
  for (let attempt = 1; attempt <= DESKTOP_QUERY_ATTEMPTS; attempt++) {
    try {
      const main = await withDeadline(signal => queryDesktop(runtime, signal), signal, TIMEOUT_MS)
      diagnostic('CONFIRMED', attempt)
      return { ...facts, ...main }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const code = signal.aborted ? 'ABORTED'
        : ['TIMEOUT', 'QUERY_UNAVAILABLE', 'INVALID_RESULT', 'IDENTITY_UNCONFIRMED', 'NOT_FOUND'].includes(message) ? message : 'QUERY_FAILED'
      diagnostic(code, attempt)
      if (['ABORTED', 'QUERY_UNAVAILABLE', 'IDENTITY_UNCONFIRMED'].includes(code) || attempt === DESKTOP_QUERY_ATTEMPTS) break
      try { await delay(DESKTOP_QUERY_RETRY_MS, signal) } catch {
        diagnostic(signal.aborted ? 'ABORTED' : 'QUERY_FAILED', attempt)
        break
      }
    }
  }
  return facts
}

/** 生成按上海时区显示的双列启动通知。 */
export function startupCard(facts: StartupFacts, pluginStartedAt: number, version: string): StartupCard {
  const time = (value: number | undefined) => validTime(value) ? formatDisplayDateTime(value, 'Asia/Shanghai') : UNKNOWN
  const text = (content: string): PlainText => ({ tag: 'plain_text', content })
  const cell = (content: string): StartupInfoRow['columns'][number] => ({
    tag: 'column', width: 'weighted', weight: 1, elements: [{ tag: 'div', text: text(content) }],
  })
  const rows = [
    ['插件版本', version], ['主机', facts.hostname || UNKNOWN], ['系统启动时间', time(facts.systemStartedAt)],
    ['DSH 桌面启动时间', time(facts.dshStartedAt)], ['DSH 桌面 PID', String(facts.dshPid ?? UNKNOWN)],
    ['插件宿主启动时间', time(facts.hostStartedAt)], ['插件宿主 / 插件 PID', String(facts.hostPid)],
    ['插件实例启动时间', time(pluginStartedAt)], ['进程关系', '插件与宿主同进程运行'],
  ]
  return {
    config: { wide_screen_mode: true },
    header: { template: 'green', title: text('DSH · 飞书桥已启动') },
    elements: [
      ...rows.map(([name, value]): StartupInfoRow => ({ tag: 'column_set', flex_mode: 'none', columns: [cell(name), cell(value)] })),
      { tag: 'hr' },
      { tag: 'note', elements: [{
        tag: 'lark_md',
        content: '欢迎使用 @fsyyft-ai/dsh-feishu-bridge 飞书桥接插件，有需求或问题可到 [https://github.com/fsyyft-ai/dsh-feishu-bridge/issues](https://github.com/fsyyft-ai/dsh-feishu-bridge/issues) 反馈。',
      }] },
    ],
  }
}

/** 读取已持久化的冷却期和发送尝试。遇到异常文件时保留原状态。 */
async function loadState(statePath: string): Promise<State> {
  try {
    const state = JSON.parse(await readFile(statePath, 'utf8')) as State | null
    if (!state?.recipients || typeof state.recipients !== 'object' || Array.isArray(state.recipients)) throw new Error('INVALID_STATE')
    for (const [id, attempt] of Object.entries(state.recipients)) {
      if (!OPEN_ID.test(id) || !attempt || typeof attempt.uuid !== 'string' || !UUID.test(attempt.uuid) || !validTime(attempt.attemptAt)
        || (attempt.sentAt !== undefined && !validTime(attempt.sentAt)) || !Array.isArray(attempt.card?.elements)) throw new Error('INVALID_STATE')
    }
    return state
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { recipients: {} }
    throw error
  }
}

/** 先写入同目录的临时文件，再原子替换正式状态。 */
async function saveState(statePath: string, state: State): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 })
  const temporary = `${statePath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
    await rename(temporary, statePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/** 同一 Node.js 宿主内按状态路径串行执行，避免热加载覆盖刚写入的记录。 */
const stateWork = new Map<string, Promise<void>>()

/** 解析配置中去重后的个人收件人。 */
function recipientsFor(config: StartupNotificationConfig): Set<string> {
  return new Set((config.allowOpenIds ?? '').split(/[\s,;，；]+/).filter(id => OPEN_ID.test(id)))
}

/** 创建可调度、可停用的单次启动通知实例。 */
export function createStartupNotification<Client>({
  statePath, version, send, report = () => {}, now = Date.now, facts = startupFacts, timeoutMs = TIMEOUT_MS,
}: NotificationOptions<Client>) {
  const stateKey = resolve(statePath)
  const pluginStartedAt = now()
  const lifecycle = new AbortController()
  const signal = lifecycle.signal
  const log = (message: string) => safeReport(report, message)
  let claimed = false
  let scheduled = false
  let timer: NodeJS.Timeout | undefined
  let scheduledWork = Promise.resolve()

  /** 使用同一 UUID 重试发送超时，并仅将确认收据视为成功。 */
  async function sendAttempt(client: Client, openId: string, attempt: Attempt, allowed: () => boolean): Promise<boolean> {
    for (let retry = 0; retry < 2 && allowed(); retry++) {
      try {
        const response = await withDeadline(() => send(client, openId, attempt.card, attempt.uuid), signal, timeoutMs)
        if (response?.code === 0 && response.data?.message_id) return true
      } catch (error) {
        if (signal.aborted) return false
        if (error instanceof Error && error.message === 'TIMEOUT') {
          log('STARTUP_SEND_TIMEOUT')
          continue
        }
      }
      log('STARTUP_SEND_FAILED')
      break
    }
    return false
  }

  /** 通过当前插件连接发送一轮启动通知。 */
  async function ready(config: StartupNotificationConfig, client: Client | null | undefined, getConfig = () => config): Promise<void> {
    if (claimed || signal.aborted || config.startupNotification === false || !config.appId || !config.appSecret || client == null) return
    const recipients = recipientsFor(config)
    if (!recipients.size) return
    claimed = true
    const { appId, appSecret, domain } = config
    const allowed = (openId: string) => {
      if (signal.aborted) return false
      const current = getConfig()
      return current.startupNotification !== false && current.appId === appId && current.appSecret === appSecret
        && current.domain === domain && recipientsFor(current).has(openId)
    }
    const previous = stateWork.get(stateKey) ?? Promise.resolve()
    const work = previous.then(async () => {
      if (signal.aborted) return
      let state: State
      try { state = await loadState(stateKey) } catch { log('STARTUP_STATE_UNREADABLE'); return }
      let card: StartupCard | undefined
      for (const openId of recipients) {
        if (!allowed(openId)) continue
        const at = now()
        const prior = state.recipients[openId]
        if (prior?.sentAt !== undefined && at - prior.sentAt < STARTUP_COOLDOWN_MS) continue
        const reusable = prior && at - prior.attemptAt < STARTUP_COOLDOWN_MS
        // A send may have succeeded without a receipt. Keep its idempotency window
        // across upgrades without replaying a card bearing a different version.
        if (reusable && prior.version !== version) continue
        const attempt = reusable ? prior : {
          card: card ??= startupCard(await facts(at, { signal, report: log }), pluginStartedAt, version),
          uuid: randomUUID().replaceAll('-', ''), attemptAt: now(), version,
        }
        if (!allowed(openId)) continue
        state.recipients[openId] = attempt
        await saveState(stateKey, state)
        if (await sendAttempt(client, openId, attempt, () => allowed(openId))) {
          attempt.sentAt = now()
          await saveState(stateKey, state)
        }
      }
    }).catch(() => log('STARTUP_NOTIFICATION_FAILED'))
    stateWork.set(stateKey, work)
    await work
    if (stateWork.get(stateKey) === work) stateWork.delete(stateKey)
  }

  return {
    ready,
    /** 等待已经开始的通知完成，便于停止时收尾持久化写入。 */
    idle: () => scheduledWork,
    /** 在延迟期结束时读取实时配置和客户端。 */
    schedule(getConfig: () => StartupNotificationConfig, getClient: () => Client | null | undefined) {
      if (scheduled || signal.aborted) return
      scheduled = true
      timer = setTimeout(() => {
        scheduledWork = Promise.resolve().then(() => {
          if (signal.aborted) return
          const client = getClient()
          if (client == null) {
            scheduled = false
            return
          }
          return ready(getConfig(), client, getConfig)
        }).catch(() => log('STARTUP_NOTIFICATION_FAILED'))
      }, STARTUP_DELAY_MS)
      timer.unref()
    },
    /** 停用实例，取消计划和正在进行的等待。 */
    stop() {
      clearTimeout(timer)
      lifecycle.abort()
    },
  }
}
