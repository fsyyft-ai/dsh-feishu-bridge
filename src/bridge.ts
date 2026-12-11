/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from 'node:crypto'
import { createFailureNotifications } from './failure-notifications.js'
import { failureText } from './failure-card.js'
import { appendFile, mkdir, readFile, writeFile, rename, stat }  from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import {
  closeCard,
  closeApprovalCard,
  stopSending,
  connectFeishu,
  downloadResource,
  fileRef,
  imageKeys,
  messageText,
  addReaction,
  deleteReaction,
  openCard,
  replyText,
  sendFile,
  sendImage,
  replyResult,
  MissingCardReceipt,
  navigationMessageId,
  replyNavigation,
  refreshNavigation,
  replyWorkspaceNavigation,
  updateWorkspaceNavigation,
  getConnectionStatus,
  sendApprovalCard,
  sendApprovalNotice,
  sendStartupPrivate,
  sendQuestionCard,
  sendQuestionPrivate,
  sniffImageType,
  updateCard,
} from './feishu.js'

import { CompactWaitTimeout, compactTimeoutSeconds, executeWithCommandTimeout } from './command-timeout.js'
import { createNavigation, navigationCard, formatUpdatedAt, orderNavigationItems, sessionConfirmationCard, workspaceConfirmationCard, workspaceListCard } from './navigation.js'
import { helpActionGroup, helpCard, helpText, isHelpAction, isHelpGroup } from './help-card.js'
import type { HelpAction, HelpContext, HelpGroup, NewSessionTarget } from './help-card.js'
import { modelCard, modelItems, sameModel } from './model-card.js'
import type { ModelItem, ModelMenu } from './model-card.js'
import { displayPathText } from './display-path.js'
import { createNativeSender } from './native-send.js'
import { senderContext } from './sender-context.js'
import { createReactionStates } from './reaction-state.js'
import { commandEnd, progressVisibleLimit, toolKind } from './transport/cards.js'
import { captureReplyFooter, formatTemplatedReplyFooter, latestReplyUsage } from './reply-footer.js'
import { DEFAULT_REPLY_FOOTER_TEMPLATE, isReplyFooterTemplate } from './reply-footer-template.js'
import { createStartupNotification } from './startup-notification.js'
import { retryApprovalCardUpdate, runApprovalNotification, waitForApprovalPending } from './approval-notification.js'
import { createApprovalInteraction } from './approval-interaction.js'
import type { ApprovalCardState, ApprovalOutcome, ApprovalRequest } from './approval-interaction.js'
import { createQuestionHub } from './questions/question-hub.js'
import type { QuestionAgent, QuestionAnswer, QuestionRequest, QuestionRoute } from './questions/types.js'

import type { FeishuAction, FeishuConnection, FeishuEvent } from './feishu.js'
import type { NavigationItem, NavigationKind, NavigationMenu } from './navigation.js'
import { arrayValues, errorCode, errorMessage, hostService, modelCatalogReader, numberValue, readValue, record, requiredHostService, serializeModelSelection, stringValue } from './bridge/host.js'
import type { Agent, Attachment, BridgeConfig, BridgeContext, PromptPart, SessionListItem } from './bridge/host.js'
import { attachmentParts, restoreState } from './bridge/state.js'
import { bridgeStoragePaths, MigrationVerificationError, migrateBridgeStorage } from './bridge/storage.js'
import type { Activity, AttachmentType, BridgeCard, ChatBinding, Diagnostic, Interrupted, LiveConfig, MessageRoute, OwnedItem, PendingItem, Progress, ReactionConfig, RetainedResult, SessionSnapshot, ToolKind, ToolRow, WorkspaceSnapshot } from './bridge/types.js'

export type { BridgeConfig, BridgeContext } from './bridge/host.js'

/** Optional injection points for the Host and tests. */
export interface BridgeOptions {
  services?: Record<string, unknown>
  statePath?: string
  connection?: FeishuConnection
  connectFeishu?: typeof connectFeishu
  readConfig?: () => BridgeConfig
  version?: string
}

const MAX_BYTES = 20 * 1024 * 1024
const HISTORY_LIMIT = 200

// Redact before truncating so a truncated credential cannot escape matching.
export function safeSummary(value: unknown, limit = 1200): string {
  const sensitiveKey = /authorization|token|password|passwd|secret|credential|api[_-]?key|access[_-]?key|^pwd$/i
  const sanitize = (node: unknown, depth = 0): unknown => {
    if (depth > 30) return '[OMITTED]'
    if (Array.isArray(node)) return node.map(item => sanitize(item, depth + 1))
    if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, sensitiveKey.test(key) ? '[REDACTED]' : sanitize(item, depth + 1)]))
    if (typeof node !== 'string') return node
    // JSON arguments can themselves contain nested serialized JSON values.
    try {
      const parsed: unknown = JSON.parse(node)
      if (parsed && typeof parsed === 'object') return JSON.stringify(sanitize(parsed, depth + 1))
    } catch {}
    return redactText(node)
  }
  const sanitized = sanitize(value ?? '')
  const text = displayPathText(typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized) ?? '')
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

function redactText(text: string) {
  return text.replace(/(["']?authorization["']?\s*[:=]\s*["']?)(?:bearer\s+|basic\s+)?[^\r\n,;}"']+/gi, '$1[REDACTED]')
    .replace(/(["']?(?:[\w.-]*(?:token|password|passwd|secret|credential|api[_-]?key|access[_-]?key)[\w.-]*|pwd)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&}]+)/gi, '$1[REDACTED]')
    .replace(/([?&][^=\s&#]+)=([^&#\s]+)/g, '$1=[REDACTED]')
    .replace(/((?:--?|\/)(?:password|passwd|pwd|token|secret|api[_-]?key)(?:\s+|=))(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\S+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/g, '[REDACTED]')
}

function toolDetails(value: unknown) {
  let parsed = value
  if (typeof value === 'string') { try { parsed = JSON.parse(value) } catch {} }
  const fields = parsed !== null && typeof parsed === 'object' ? record(parsed) : undefined
  const description = fields
    ? fields.description || fields.command || fields.file_path || fields.path || fields.pattern || fields.url || fields.query || ''
    : parsed
  const input = stringValue(fields?.command) ?? parsed
  const cwd = fields?.workdir || fields?.cwd
  return { description: safeSummary(description, 240), input: safeSummary(input, 1200), ...(cwd ? { cwd: safeSummary(cwd, 240) } : {}) }
}

function toolResultDetails(data: Record<string, unknown> | undefined, message: Record<string, unknown> | undefined, step: number | undefined, kind: ToolKind, follow = false) {
  const showOutput = !follow || kind === 'command' || kind === 'ordinary'
  const result = showOutput ? textOf(message?.content) : ''
  // Older events without a tool name may carry a standalone status marker.
  const command = kind === 'command' || (kind === 'unknown' && /^\[exit code: *-?\d+\]\s*$/i.test(result))
  const end = command ? commandEnd(result) : undefined
  const status = data?.error || message?.isError ? '失败' : end?.status ?? '完成'
  return {
    step, status,
    result: showOutput ? safeSummary(result || (status === '失败' ? '工具报告错误' : '已报告结果')) : '结果未同步',
    ...(end?.exitCode !== undefined ? { exitCode: end.exitCode } : {}),
  }
}

function rememberTool(item: PendingItem, id: string, details: Partial<ToolRow>, kind?: ToolKind) {
  item.toolKinds ??= new Map()
  let row = item.progress.tools.find(tool => tool.id === id)
  if (!row && !item.toolKinds.has(id)) {
    item.toolKinds.set(id, 'unknown')
    item.progress.totals ??= {}
    item.progress.totals.tools = (item.progress.totals.tools ?? 0) + 1
    row = { id, name: '工具', status: '运行中' }
    item.progress.tools.push(row)
    if (item.progress.tools.length > HISTORY_LIMIT) item.progress.tools.shift()
  }
  if (kind) item.toolKinds.set(id, kind)
  if (row) Object.assign(row, details)
}

function rememberCall(item: PendingItem, id: string, rawName: unknown, details: Partial<ToolRow>) {
  const name = stringValue(rawName)?.trim() ?? ''
  const kind = toolKind(name)
  rememberTool(item, id, { ...details, name: safeSummary(name || '工具', 100) }, kind)
  return kind
}

function rememberSummary(item: PendingItem, text: string, step: number | undefined) {
  // Only callers with public execution commentary may enter this lane. Keep a
  // single short sentence, never an assistant answer or hidden reasoning.
  const compact = safeSummary(text, 10000).replace(/```[\s\S]*?(?:```|$)/g, '').replace(/\s+/g, ' ').trim()
  const sentence = compact.match(/^.*?(?:[。！？]|[.!?](?:\s|$))|^.+$/u)?.[0]?.trim() ?? ''
  const summary = Array.from(sentence).slice(0, 120).join('')
  if (!summary || item.progress.thinking.at(-1)?.text === summary) return
  item.progress.totals ??= {}
  const count = item.progress.totals.thinking = (item.progress.totals.thinking ?? 0) + 1
  item.progress.thinking.push({ id: `summary-${count}`, step, text: summary })
  item.progress.thinking = item.progress.thinking.slice(-HISTORY_LIMIT)
}

function cardReference(card: BridgeCard | undefined): BridgeCard | undefined {
  if (!card) return undefined
  return { cardId: card.cardId, messageId: card.messageId, sourceMessageId: card.sourceMessageId, sequence: card.sequence, model: card.model, closed: card.closed, unsent: card.unsent, lastError: card.lastError, rejectedFingerprint: card.rejectedFingerprint, requestId: card.requestId }
}
type RoutedFeishuEvent = FeishuEvent & MessageRoute

type StopTarget = {
  agent: Agent
  session: NonNullable<Agent['session']>
  turn: number
  startSeq?: number
}

type StopRequest = { target: StopTarget; confirm: () => void }
type TurnSupplements = { turn: number; inbox: NonNullable<Agent['inbox']>; ids: Set<string> }
type TurnFollow = {
  target: StopTarget
  item: OwnedItem
  pendingApprovals: Set<string>
  pendingAnswers: Set<string>
  binding: ChatBinding
  bindingRevision: symbol | undefined
  connection: FeishuConnection
  throughSeq: number
}

interface ApprovalRoute {
  openId: string
  client: FeishuConnection['client']
  eligible: () => boolean
  onActive: () => void
  title: string
  workspace: string
  reason: string
  operation?: string
  directory?: string
}

/** 渲染单次工具权限请求及其最终结果。 */
function approvalCard(request: ApprovalRequest, route: ApprovalRoute, state: ApprovalCardState) {
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const status = state.status === 'pending' ? '等待决定'
    : state.status === 'expired' ? '请求已失效'
    : `已${state.decision === 'allowed-once' ? '允许本次' : '拒绝'} · ${state.source === 'feishu' ? '飞书' : 'DSH'}`
  const lines = [
    `会话：${route.title}`,
    `工作区：${route.workspace}`,
    `工具：${safeSummary(request.toolName, 100)}`,
    route.operation && `操作摘要：${route.operation}`,
    route.directory && `执行目录：${route.directory}`,
    route.reason && `原因：${route.reason}`,
    status,
  ].filter(Boolean)
  const actions = state.status === 'pending' ? [{ tag: 'action', actions: [
    { tag: 'button', type: 'primary', text: plain('允许本次'), value: { action: 'approval-decide', token: state.token, decision: 'allow' } },
    { tag: 'button', type: 'default', text: plain('拒绝'), value: { action: 'approval-decide', token: state.token, decision: 'reject' } },
  ] }] : []
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { template: state.status === 'pending' ? 'orange' : 'grey', title: plain('DSH 请求工具权限') },
    elements: [...lines.map(line => ({ tag: 'div', text: plain(String(line)) })), ...actions],
  }
}

function packageVersion(): string {
  const manifest: unknown = createRequire(import.meta.url)('../package.json')
  const version = stringValue(record(manifest)?.version)
  if (!version) throw new Error('插件清单缺少版本')
  return version
}

export function createBridge(ctx: BridgeContext | undefined, config: BridgeConfig, extras: BridgeOptions = {}) {
  if (extras.services) {
    const services = extras.services
    ctx = {
      workspaceRegistry: services.workspaceRegistry,
      sessionController: services.sessionController,
      logger: services.logger,
      get: (name) => services[name],
    }
  }
  if (!ctx) throw new Error('桥接缺少 DSH 服务上下文')
  const host = ctx
  const version = extras.version ?? packageVersion()
  const connect = extras.connectFeishu ?? connectFeishu
  const storage = bridgeStoragePaths(homedir())
  const statePath = extras.statePath ?? storage.statePath
  const log = logger(host, () => liveConfig().logLevel)
  let connectedKey = ''
  let questionAudience = ''
  const chats = new Map<string, ChatBinding>()
  const bindingRevisions = new WeakMap<ChatBinding, symbol>()
  const recentModelLists = new WeakMap<ChatBinding, { items: ModelItem[]; generation: number; bindingRevision?: symbol }>()
  const seen = new Set<string>()
  const outbox = new Map<string, RetainedResult>()
  const resultDeliveries = new WeakMap<RetainedResult, Promise<void>>()
  type ReplayAttempt = { result: WeakRef<RetainedResult>; delivered?: true }
  const replayAttempts = new WeakMap<RetainedResult, ReplayAttempt>()
  const replayCards = new WeakMap<NavigationMenu, ReplayAttempt>()
  const navigation = createNavigation()
  const confirmationReplies = new WeakMap<NavigationMenu, Map<string, NavigationReply & { cards: boolean }>>()
  const contaminated = new Set<string>()
  const interrupted = new Map<string, Interrupted>()
  let loaded = false
  const diagnostic: Diagnostic = { version, lastInboundAt: null, lastOutboundAt: null, deliveryFailures: 0, progressFailures: 0, lastProgressErrorCode: null, lastProgressErrorAt: null }
  let logWriting = Promise.resolve()
  const failedLogWrites = new Set<string>()
  const pending = new Map<string, PendingItem>()
  const live = new Map<string, OwnedItem>()
  const activeOrigins = new Map<string, PendingItem>()
  const generations = new Map<string, number>()
  const knownRequests = new Map<string, string>()
  const supplements = new Map<StopTarget['session'], TurnSupplements>()
  const follows = new Map<ChatBinding, TurnFollow>()
  const endedTurns = new Set<string>()
  const turns = new Map<string, number>()
  const turnStarts = new Map<string, { turn: number; time: number }>()
  const desktopClaims = new Map<string, number>()
  const stopRequests = new Map<string, StopRequest>()
  const stoppedQueueEntries = new WeakSet<PendingItem>()
  const approvalNotices = new Map<string, Map<string, { controller: AbortController; callId?: string; toolName?: string }>>()
  const approvalGoals = new WeakMap<PendingItem, { goalId: string; claimedTurn?: number }>()
  const tasks = new Set<Promise<unknown>>()
  const reactionStates = createReactionStates({
    add: async (messageId, emoji) => {
      const client = connection?.client
      if (stopped || !client) return
      return { client, id: await addReaction(client, messageId, emoji) }
    },
    remove: (messageId, receipt) => deleteReaction(receipt.client, messageId, receipt.id),
    report: ({ reason, attempt }) => log.warn(`飞书回应状态: ${reason}${attempt ? ` retry=${attempt}` : ''}`),
  })
  const receiving = new Set<Promise<unknown>>()
  const chatQueues = new Map<string, Promise<unknown>>()
  const compactingSessions = new Set<string>()
  let connection: FeishuConnection | undefined
  let workspaceSnapshot: WorkspaceSnapshot[] = []
  let sessionSnapshot: SessionSnapshot[] = []
  let stopped = false
  const footerLifecycle = new AbortController()
  let writing = Promise.resolve()
  let configuring = Promise.resolve()
  const nativeSender = createNativeSender({
    route: sessionId => {
      const origin = activeOrigins.get(sessionId)
      if (stopped || !connection || !origin || origin.muted || origin.generation !== (generations.get(sessionId) ?? 0)) return
      if (!new Set(splitIds(liveConfig().allowOpenIds)).has(origin.openId)) return
      return { requestId: origin.requestId, generation: origin.generation, messageId: origin.messageId }
    },
    client: () => connection?.client,
    persist: saveState,
    report: ({ deliveryId, action, status, errorCode, sentParts, totalParts }) => {
      const kind = errorCode === 'NATIVE_PERSIST_FAILED' ? 'native-persist-failed' : 'native-send-failed'
      void appendActivity({ kind, deliveryId, type: action, stage: status, error: true, errorCode, sentParts, totalParts })
    },
  })

  const startupNotice = createStartupNotification({
    statePath: join(dirname(statePath), 'startup-notifications.json'), version, send: sendStartupPrivate,
    report: code => log.warn(code),
    recordDelivery: ({ messageId, errorCode }) => appendActivity({
      kind: errorCode === undefined ? 'startup-sent' : 'startup-failed',
      messageId, type: 'interactive', stage: 'startup-send', error: errorCode !== undefined, errorCode,
    }),
  })
  const scheduleStartupNotice = () => startupNotice.schedule(liveConfig, () => connection?.client)
  const approvals = createApprovalInteraction<ApprovalRoute>({
    deliver: async (request, route, token, signal) => {
      signal.throwIfAborted()
      // If DSH decides during POST, preserve the receipt so the newly delivered card can be closed.
      const response = await sendApprovalCard(route.client, route.openId, approvalCard(request, route, { status: 'pending', token }), {
        uuid: token, signal: AbortSignal.timeout(8000),
      })
      const messageId = response?.data?.message_id
      if (!messageId) throw new Error('APPROVAL_CARD_NOT_DELIVERED')
      return { messageId, chatId: response.data?.chat_id }
    },
    patch: (request, route, receipt, state) => {
      const card = approvalCard(request, route, state)
      return retryApprovalCardUpdate(() => closeApprovalCard(route.client, receipt.messageId, card))
    },
    report: (_error, phase) => log.warn(`飞书审批卡: APPROVAL_CARD_${phase === 'deliver' ? 'DELIVERY' : 'UPDATE'}_FAILED`),
  })
  const questions = createQuestionHub({
    allowed: () => new Set(splitIds(liveConfig().allowOpenIds)),
    groupEnabled: () => liveConfig().groupQuestionNotifications,
    getAgent: questionAgent,
    projection: agent => hostService(host, 'sessionProjections', 'snapshot')?.snapshot(agent.session, ['userQuestions'])?.values?.userQuestions,
    answer: (agent, callId, answer) => hostService(host, 'userQuestions', 'answer')?.answer(agent, callId, answer) === true,
    metadata: targetMetadata,
    send: (route, card, uuid) => route.chatType === 'group'
      ? sendQuestionCard(questionClient(), route.chatId, card, uuid)
      : sendQuestionPrivate(questionClient(), route.openId, card, uuid),
    patch: (messageId, card) => refreshNavigation(questionClient(), messageId, card),
    reply: (event, card) => replyNavigation(questionClient(), event.messageId, card),
    switchSession: (chatId, sessionId) => queueChat(chatId, () => switchToQuestion(chatId, sessionId)),
    persist: saveState,
    report: code => log.warn(code),
  })

  const failures = createFailureNotifications({
    host, signal: footerLifecycle.signal, background, client: () => connection?.client,
    routes: id => questions.subscriptions(id).filter(r => r.chatType === 'p2p' || liveConfig().groupFailureNotifications),
    metadata: (session, id) => {
      let model = ''
      try { model = hostService(host, 'agents', 'get')?.get(id)?.model?.current()?.model ?? '' } catch { /* optional */ }
      return { title: replySessionTitle(session) || '', workspace: targetMetadata(id).workspace, model }
    },
    navigate: (route, messageId, models, valid) => queueChat(route.chatId, async () => {
      if (valid()) await switchToQuestion(route.chatId, route.sessionId)
      if (models && valid()) return showModels({ ...route, messageId })
    }),
    feedback: (messageId, text) => safeReply({ messageId }, text), warn: code => log.warn(code),
  })

  function questionClient() {
    if (!connection || stopped) throw new Error('飞书桥接未连接')
    return connection.client
  }

  function questionAgent(sessionId: string): QuestionAgent | undefined {
    const agent = hostService(host, 'agents', 'get')?.get(sessionId)
    if (agent?.session?.id === sessionId) return agent as QuestionAgent
  }

  return {
    onApproval,
    onQuestion(request: QuestionRequest, next: () => Promise<QuestionAnswer | undefined>) {
      return connection ? questions.onQuestion(request, next) : next()
    },
    onQuestionProjection(session: unknown) {
      const id = stringValue(record(session)?.id)
      if (!loaded || !connection || !id) return
      try { questions.sync(questionAgent(id)) } catch { log.warn('QUESTION_PROJECTION_SYNC_FAILED') }
    },
    nativeSend: nativeSender.send,
    nativeSendStatus: nativeSender.status,
    start,
    stop,
    reconfigure,
    onStream,
    onEvent,
    onClaimed(agent: unknown, message: unknown, turn: unknown) {
      if (stopped) return
      const sessionId = sessionIdOf(agent)
      if (!sessionId || typeof turn !== 'number' || !Number.isInteger(turn)) return
      const source = record(record(message)?.source)
      const requestId = stringValue(source?.rpcId)
      const item = requestId === undefined ? undefined : pending.get(requestId)
      if (item?.sessionId === sessionId) claimOrigin(item, turn)
      if ((source?.kind === 'user' || source?.kind === 'retry') &&
        !(requestId && knownRequests.get(requestId) === sessionId)) desktopClaims.set(sessionId, turn)
      const origin = activeOrigins.get(sessionId)
      const goal = origin && approvalGoals.get(origin)
      if (goal && source?.kind === 'goal' && source.goalId === goal.goalId) goal.claimedTurn = turn
    },
    onAction: handleAction,
    diagnostics: () => ({ ...diagnostic, configured: Boolean(liveConfig().appId && liveConfig().appSecret), credentialsVerified: false, connection: getConnectionStatus(connection).state || 'unknown', online: getConnectionStatus(connection).online === true, pending: pending.size, retainedResults: outbox.size }),
    idle: async () => { while (tasks.size) await Promise.all([...tasks]); await nativeSender.idle(); await reactionStates.idle(); await approvals.idle(); await questions.idle(); await startupNotice.idle(); await writing; await logWriting },
    receive: handleMessage,
  }

  function questionAudienceKey(current: LiveConfig) {
    return JSON.stringify([current.groupQuestionNotifications, splitIds(current.allowOpenIds)])
  }

  function resumeQuestions(current: LiveConfig) {
    questionAudience = questionAudienceKey(current)
    return questions.resume()
  }

  async function start() {
    if (!loaded) {
      if (extras.statePath === undefined) await migrateBridgeStorage(statePath, storage.legacyDirectory).catch(error => {
        log.warn(error instanceof MigrationVerificationError ? `STATE_MIGRATION_VERIFICATION_FAILED ${error.message}` : 'STATE_MIGRATION_FAILED')
        throw error
      })
      await loadState()
      loaded = true
    }
    try { refreshWorkspaces() } catch (error) {
      log.warn(`启动时读取工作区失败: ${error instanceof Error ? error.message : String(error)}`)
    }
    try { await refreshSessions() } catch (error) {
      log.warn(`启动时读取会话失败: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!extras.connection) await writeProbe()
    if (stopped) return
    const current = liveConfig()
    if (extras.connection) {
      connection = extras.connection
      scheduleStartupNotice()
      await resumeQuestions(current)
      for (const sessionId of new Set([...pending.values()].map(item => item.sessionId))) submitNext(sessionId)
      return
    }
    if (!current.appId || !current.appSecret) {
      log.info('飞书会话桥未连接：在插件配置里填写 App ID 和 App Secret')
      return
    }
    try {
      connection = await connect({
        appId: current.appId,
        appSecret: current.appSecret,
        domain: current.domain,
        onMessage: handleMessage,
        onNotice: handleNotice,
        onAction: handleAction,
        traceMessage: messageTrace,
        log,
      })
      if (stopped) { await connection.stop(); connection = undefined; return }
      connectedKey = credentialKey(current)
      scheduleStartupNotice()
      await resumeQuestions(liveConfig())
      if (stopped) return
      for (const sessionId of new Set([...pending.values()].map(item => item.sessionId))) submitNext(sessionId)
      await writeFile(join(dirname(statePath), 'connection.json'), JSON.stringify({
        at: new Date().toISOString(),
        version,
        connected: getConnectionStatus(connection).online === true,
        status: getConnectionStatus(connection).state || 'unknown',
        workspaces: workspaceSnapshot.length,
      }))
    } catch (error) {
      connectedKey = ''
      log.error(`飞书连接失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function reconfigure() {
    // Capture revocation before the queued reconnect can observe a later settings update.
    if (!stopped && follows.size) revokeUnauthorizedFollows(liveConfig().allowOpenIds)
    configuring = configuring.catch(() => {}).then(reconnect)
    return configuring
  }

  async function reconnect() {
    if (stopped) return
    const current = liveConfig()
    revokeUnauthorizedFollows(current.allowOpenIds)
    const next = credentialKey(current)
    if (extras.connection || (connection && next === connectedKey)) {
      approvals.invalidate(route => !route.eligible())
      if (questionAudience !== questionAudienceKey(current)) await resumeQuestions(current)
      return
    }
    if (connection) {
      approvals.invalidate()
      for (const { item } of follows.values()) {
        item.muted = true
        if (item.card?.timer) clearTimeout(item.card.timer)
      }
      follows.clear()
      for (const sessionId of approvalNotices.keys()) cancelApprovalNotices(sessionId)
      stopSending(connection.client)
      for (const item of pending.values()) { if (item.card?.timer) clearTimeout(item.card.timer); item.card = undefined }
      await connection.stop().catch(() => log.warn('CONNECTION_CLOSE_FAILED stage=reconnect'))
    }
    navigation.clear()
    failures.clear()
    connection = undefined
    await start()
  }

  function liveConfig(): LiveConfig {
    const raw = extras.readConfig ? extras.readConfig() : config
    const value = (key: keyof BridgeConfig) => readValue(raw[key])
    const replyFooterTemplate = value('replyFooterTemplate')
    return {
      appId: String(value('appId') ?? ''), appSecret: String(value('appSecret') ?? ''),
      allowOpenIds: String(value('allowOpenIds') ?? ''), domain: value('domain') === 'lark' ? 'lark' : 'feishu',
      logLevel: readLogLevel(value('logLevel')),
      ackEmoji: String(value('ackEmoji') ?? 'Get'), reactionEmoji: String(value('reactionEmoji') ?? 'OnIt'), doneEmoji: String(value('doneEmoji') ?? 'Done'),
      enableFeishuCard: value('enableFeishuCard') !== false, groupReplyAll: value('groupReplyAll') !== false,
      injectSender: value('injectSender') === true,
      startupNotification: value('startupNotification') !== false,
      startupFooterMarkdown: stringValue(value('startupFooterMarkdown')),
      replyFooterTemplate: isReplyFooterTemplate(replyFooterTemplate) ? replyFooterTemplate : DEFAULT_REPLY_FOOTER_TEMPLATE,
      groupQuestionNotifications: value('groupQuestionNotifications') === true,
      groupFailureNotifications: value('groupFailureNotifications') === true,
      progressStyle: value('progressStyle') === 'none' ? 'none' : 'card',
      progressVisibleLimit: progressVisibleLimit(value('progressVisibleLimit')),
      compactTimeoutSeconds: compactTimeoutSeconds(value('compactTimeoutSeconds')),
    }
  }

  async function stop() {
    stopped = true
    for (const { item } of follows.values()) {
      if (item.card?.timer) clearTimeout(item.card.timer)
    }
    follows.clear()
    for (const entry of supplements.values()) discardSupplements(entry)
    supplements.clear()
    approvals.invalidate()
    for (const sessionId of approvalNotices.keys()) cancelApprovalNotices(sessionId)
    startupNotice.stop()
    questions.stop()
    failures.clear()
    footerLifecycle.abort()
    stopSending(connection?.client)
    for (const item of pending.values()) if (item.card?.timer) clearTimeout(item.card.timer)
    navigation.clear()
    reactionStates.stop()
    if (connection) await connection.stop().catch(() => log.warn('CONNECTION_CLOSE_FAILED stage=stop'))
    await Promise.allSettled([configuring, ...receiving, ...tasks, nativeSender.idle(), approvals.idle(), questions.idle(), startupNotice.idle()])
    await writing.catch(() => {})
    await logWriting
    pending.clear()
    live.clear()
    activeOrigins.clear()
    turns.clear()
    desktopClaims.clear()
    stopRequests.clear()
    connection = undefined
  }

  async function handleNotice() { /* No unsolicited messages on chat entry. */ }

  function queueChat<T>(chatId: string, run: () => Promise<T>): Promise<T> {
    const previous = chatQueues.get(chatId) ?? Promise.resolve()
    const work = trackReceive(previous.catch(() => {}).then(run))
    chatQueues.set(chatId, work)
    work.finally(() => {
      if (chatQueues.get(chatId) === work) chatQueues.delete(chatId)
    }).catch(() => {})
    return work
  }

  function trackReceive<T>(work: Promise<T>) {
    receiving.add(work)
    work.finally(() => receiving.delete(work)).catch(() => {})
    return work
  }

  function handleMessage(incoming: FeishuEvent) {
    const { messageId, chatId, openId = '' } = incoming
    if (!messageId || !chatId) return appendActivity({ kind: 'inbound-rejected', stage: 'receive', error: true, errorCode: 'MESSAGE_ROUTE_MISSING' })
    const event = { ...incoming, messageId, chatId, openId }
    const text = messageText(event)
    const command = /^\/(stop|ps|follow)(?=\s|$)/i.exec(text)?.[1]?.toLowerCase()
    if (command) return trackReceive(receiveMessage(event, { name: command, text }))
    return queueChat(chatId, () => receiveMessage(event))
  }

  function questionRoute(event: Pick<MessageRoute, 'chatId' | 'openId'> & { chatType?: string }): QuestionRoute | undefined {
    const { chatId, openId, chatType } = event
    if (chatType === 'p2p' || (chatType === 'group' && liveConfig().groupQuestionNotifications)) return { chatId, openId, chatType }
  }

  function autoWatch(event: Pick<MessageRoute, 'chatId' | 'openId'> & { chatType?: string }) {
    const route = questionRoute(event)
    const chat = chats.get(event.chatId)
    const sessionId = chat?.sessionId
    if (!route || !sessionId || questions.isWatching(route.chatId, route.openId, sessionId)
      || questions.isAutoWatchSuppressed(route.chatId, route.openId, sessionId)) return
    try {
      questions.watch({ ...route, sessionId, sessionTitle: chat.sessionTitle })
    } catch {
      log.warn('QUESTION_AUTO_WATCH_FAILED')
    }
  }

  async function receiveMessage(event: RoutedFeishuEvent, control?: { name: string; text: string }) {
    if (stopped) return
    const activity = recordActivity({ kind: 'inbound', type: event.messageType, messageId: event.messageId, stage: 'received' })
    const inbound = control === undefined ? activity : activity.catch(() => {})
    if (control === undefined) await inbound
    const receivedConnection = connection
    if (event.senderType === 'app' || (event.chatType === 'group' && !liveConfig().groupReplyAll && !mentioned(event)) || seen.has(event.messageId)) {
      await inbound
      return
    }
    seen.add(event.messageId)
    if (seen.size > 1000) deleteOldest(seen)
    const saved = saveState()
    let sessionId: string | undefined
    let target: StopTarget | undefined
    let bindingRevision: symbol | undefined
    let followReply: string | undefined
    try {
      // Pin the turn before the dedupe write yields to the running Agent.
      if (control && splitIds(liveConfig().allowOpenIds).includes(event.openId)) {
        const binding = chats.get(event.chatId)
        if (binding?.sessionId) {
          sessionId = binding.sessionId
          bindingRevision = bindingRevisions.get(binding)
          target = currentStopTarget(sessionId)
        }
        if (control.name === 'follow') followReply = followTurn(event, control.text, binding, target, saved)
      }
    } finally {
      await Promise.all([inbound, saved])
    }
    if (!new Set(splitIds(liveConfig().allowOpenIds)).has(event.openId)) {
      await recordUnauthorized(event)
      const openId = /^[a-zA-Z0-9_-]+$/.test(event.openId) ? `\`${event.openId}\`` : '（没有可用的 open_id）'
      await safeReply(event, `用户未授权。\n需要您把这个 open_id 加到插件配置 allowOpenIds：${openId}`, replyResult)
      return
    }
    const text = control?.text ?? messageText(event)
    if (stopped) return
    try {
      if (control) {
        if (connection !== receivedConnection) return
        if (control.name === 'follow') {
          if (followReply) await safeReply(event, followReply)
        } else if (control.name === 'ps') await safeReply(event, supplementTurn(event, text.slice(3).trim(), sessionId, target, bindingRevision))
        else await stopSession(event, text, sessionId, target)
        return
      }
      if (text.startsWith('/')) {
        if (/^\/help(?:\s|$)/i.test(text) && liveConfig().enableFeishuCard) {
          autoWatch(event)
          await showHelp(event)
          return
        }
        if (/^\/(workspace|workspaces|ws|sessions|list)(?:\s|$)/i.test(text) && liveConfig().enableFeishuCard) {
          autoWatch(event)
          await showNavigation(event, /^\/(sessions|list)(?:\s|$)/i.test(text) ? 'sessions' : 'workspaces'); return
        }
        const generation = navigation.generation
        const reply = await command(event, text)
        if (reply === undefined) return
        await recordActivity({ kind: 'reply', openId: event.openId, chatId: event.chatId, text: String(reply).slice(0, 500) })
        if (generation === navigation.generation) await safeReply(event, reply)
        return
      }
      autoWatch(event)
      await deliver(event, text)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await recordActivity({ kind: 'error', messageId: event.messageId, stage: 'receive', error: true, errorCode: errorCode(error, 'MESSAGE_PROCESSING_FAILED') })
      await safeReply(event, `处理失败：${message}`)
      await clearReaction(event.messageId)
    }
  }

  async function command(event: MenuTrigger, text: string, help?: HelpContext) {
    const [raw, ...rest] = text.trim().split(/\s+/)
    const name = raw.slice(1).toLowerCase()
    const arg = rest.join(' ').trim()
    if (name === 'watch' || name === 'unwatch' || name === 'watching' || name === 'pending' || name === 'back') {
      const route = questionRoute(event)
      if (!route) return '当前聊天未启用待答功能。'
      const chat = ensureChat(route.chatId)
      if (name === 'back') {
        const previous = chat.questionPrevious
        if (!previous) return '没有可返回的会话。'
        bindSession(chat, previous.sessionId ? { id: previous.sessionId, title: previous.sessionTitle } : undefined)
        Object.assign(chat, previous, { questionPrevious: undefined, sessions: [] })
        await saveState()
        return previous.sessionId ? `已返回原会话。\n${statusText(route.chatId)}` : '已恢复为未绑定会话。'
      }
      if (name === 'pending' || name === 'watching') return questionListing({ ...route, messageId: event.messageId }, name)
      const target = arg ? pick(chat.sessions, arg) : { id: chat.sessionId, title: chat.sessionTitle }
      if (!target?.id) return '先选择会话，或发送 /watch <会话列表序号>。'
      changeWatch(route, name, target.id, target.title)
      await saveState()
      return `${name === 'watch' ? '已关注' : '已取消关注'}：${target.title || target.id}。`
    }
    if (name === 'use') {
      const chat = ensureChat(event.chatId)
      if (!chat.workspaces.length) await listWorkspaces(event.chatId)
      const workspace = pick(chat.workspaces, arg)
      if (!workspace) {
        autoWatch(event)
        return '没有这个工作区。先发送 /workspaces。'
      }
      const trace = navigationTrace('command', event.messageId, name)
      const generation = navigation.generation
      const fallback = await useWorkspace(event.chatId, workspace, trace)
      autoWatch(event)
      if (!liveConfig().enableFeishuCard) return fallback
      if (generation !== navigation.generation) return
      const menu = issueMenu(event, 'workspace-confirmation', [], 0)
      if (!await showWorkspaceConfirmation(event, menu, workspace, trace)) return fallback
      return
    }
    if (name === 'switch' || name === 'new') {
      const reply = await (name === 'switch' ? switchSession(event.chatId, arg)
        : createSession(event.chatId, help ? help.newTarget : await newSessionTarget(event.chatId)))
      autoWatch(event)
      return reply
    }
    if (name === 'unbind') return unbind(event.chatId)
    autoWatch(event)
    if (name === 'help') return helpText()
    if (name === 'workspaces' || name === 'workspace' || name === 'ws') return listWorkspaces(event.chatId)
    if (name === 'resend') { await replay(event, arg); return undefined }
    if (name === 'sessions' || name === 'list') return listSessions(event.chatId)
    if (name === 'status') return statusText(event.chatId)
    if (name === 'rename') return renameSession(event.chatId, arg)
    if (name === 'models') return showModels(event)
    if (name === 'model') return switchModelByText(event, arg)
    if (name === 'compact') return runSessionCommand(event, text)
    return '命令不可用。发送 /help 查看命令。'
  }

  function questionListing(event: QuestionRoute & { messageId: string }, name: 'pending' | 'watching') {
    if (name === 'pending') return questions.pending(event)
    const entries = questions.watching(event.chatId, event.openId)
    return ['关注的会话：', ...entries.map(item => item.sessionTitle || item.sessionId)].join('\n')
  }

  async function newSessionTarget(chatId: string): Promise<NewSessionTarget | undefined> {
    const { workspaceId, sessionId } = ensureChat(chatId)
    if (workspaceId) return { workspaceId }
    if (!sessionId) return
    const current = (await visibleSessions(undefined)).find((item) => item.sessionId === sessionId)
    if (current?.cwd) return { cwd: current.cwd }
  }

  async function createSession(chatId: string, target: NewSessionTarget | undefined) {
    if (!target) return '先用 /workspaces 和 /use <序号> 选择工作区，再发送 /new。'
    const created = await requiredHostService(host, 'sessionController', 'create').create(target)
    const sessionId = String(created.sessionId ?? created.agent?.id ?? '')
    if (!sessionId) throw new Error('没有得到新会话编号')
    bindSession(ensureChat(chatId), { id: sessionId, title: 'new session' })
    await saveState()
    return `已新建并绑定会话 ${sessionId}。`
  }

  async function renameSession(chatId: string, proposedTitle: string) {
    if (!proposedTitle) return '请发送 /rename <新名称>。'
    const sessionId = chats.get(chatId)?.sessionId
    if (!sessionId) return '当前聊天还没有绑定会话。'
    const controller = hostService(host, 'sessionController', 'rename')
    if (!controller) return '当前 DSH 版本不支持会话改名。'

    const { title } = await controller.rename({ sessionId, title: proposedTitle }).catch(error => {
      if (record(error)?.code === 'session/title-invalid') throw new Error('会话名称必须包含可见字符。', { cause: error })
      throw error
    })
    const snapshot = sessionSnapshot.find(item => item.sessionId === sessionId)
    if (snapshot) snapshot.title = title
    for (const chat of chats.values()) {
      if (chat.sessionId === sessionId) chat.sessionTitle = title
      if (chat.questionPrevious?.sessionId === sessionId) chat.questionPrevious.sessionTitle = title
      const listed = chat.sessions.find(item => item.id === sessionId)
      if (listed) listed.title = title
    }
    await saveState()
    return `已将会话改名为「${title}」。`
  }

  function currentStopTarget(sessionId: string): StopTarget | undefined {
    const agent = hostService(host, 'agents', 'get')?.get(sessionId)
    if (agent?.status !== 'running' || !agent.session) return
    const session = agent.session
    const boundary = hostService(host, 'agents', 'turnBoundaryOf')?.turnBoundaryOf(session)
    if (boundary) {
      if (boundary.openTurnStartSeq === null) return
      return { agent, session, turn: boundary.lastTurn, startSeq: boundary.openTurnStartSeq }
    }
    const turn = turns.get(sessionId)
    if (turn !== undefined) return { agent, session, turn }
  }

  async function stopSession(event: MessageRoute, text: string, sessionId: string | undefined, target: StopTarget | undefined) {
    if (text.toLowerCase() !== '/stop') return safeReply(event, '用法：/stop')
    if (!sessionId) return safeReply(event, '还没有绑定会话。先发送 /workspaces，再用 /use <序号>。')
    if (chats.get(event.chatId)?.sessionId !== sessionId) return safeReply(event, '当前绑定会话已变化，请重新发送 /stop。')
    if (!target) return safeReply(event, '当前会话没有正在运行的轮次。')
    const controller = hostService(host, 'sessionController', 'cancel')
    if (!controller) {
      await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'stop', error: true, errorCode: 'SESSION_CANCEL_UNAVAILABLE' })
      return safeReply(event, '当前 DSH 不支持停止会话。')
    }

    // rc.5 cancellation and projection lookup are synchronous. Recheck the
    // exact live Agent and open turn immediately before aborting its signal.
    const current = currentStopTarget(sessionId)
    if (!sameStopTarget(current, target)) return safeReply(event, '收到 /stop 时的轮次已结束或变化，请重新发送 /stop。')
    if (sameStopTarget(stopRequests.get(sessionId)?.target, target)) {
      return safeReply(event, '已请求停止当前轮，正在等待结束。')
    }
    const acknowledged = Promise.withResolvers<boolean>()
    const request: StopRequest = { target, confirm: () => background(acknowledged.promise.then(sent => {
      if (sent && splitIds(liveConfig().allowOpenIds).includes(event.openId)) return safeReply(event, '当前轮已停止。')
    })) }
    stopRequests.set(sessionId, request)
    let accepted = false
    try {
      accepted = controller.cancel({ sessionId })?.accepted === true
      if (!accepted) {
        await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'stop', error: true, errorCode: 'SESSION_CANCEL_NOT_ACCEPTED' })
        return await safeReply(event, 'DSH 未确认接收停止请求。')
      }
      const sent = await safeReply(event, '已请求停止当前轮，排队消息保留。')
      acknowledged.resolve(sent)
      return sent
    } finally {
      acknowledged.resolve(false)
      if (!accepted && stopRequests.get(sessionId) === request) stopRequests.delete(sessionId)
    }
  }

  function sameStopTarget(left: StopTarget | undefined, right: StopTarget) {
    return left?.agent === right.agent && left.session === right.session && left.turn === right.turn && left.startSeq === right.startSeq
  }

  function canDeliverFollow(follow: TurnFollow) {
    const { item, binding, bindingRevision } = follow
    if (stopped || connection !== follow.connection || item.muted || chats.get(item.chatId) !== binding
      || binding.sessionId !== item.sessionId || bindingRevisions.get(binding) !== bindingRevision) return false
    if (splitIds(liveConfig().allowOpenIds).includes(item.openId)) return true
    revokeFollow(follow)
    return false
  }

  function revokeUnauthorizedFollows(allowOpenIds: string) {
    if (!follows.size) return
    const allowed = splitIds(allowOpenIds)
    for (const follow of follows.values()) {
      if (!allowed.includes(follow.item.openId)) revokeFollow(follow)
    }
  }

  function revokeFollow(follow: TurnFollow) {
    const { binding, item } = follow
    if (follows.get(binding) === follow) follows.delete(binding)
    item.muted = true
    if (item.card?.timer) { clearTimeout(item.card.timer); item.card.timer = undefined }
    const result = outbox.get(item.requestId)
    if (result && !result.delivered) {
      outbox.delete(item.requestId)
      background(saveState())
    }
  }

  function closeFollow(follow: TurnFollow) {
    const { binding, item } = follow
    follows.delete(binding)
    item.muted = true
    if (item.card?.timer) clearTimeout(item.card.timer)
    background((async () => {
      await item.cardTask
      const card = item.card
      if (!card) return
      await card.pending
      if (card.closed || stopped || connection !== follow.connection) return
      // Close the visible card without replaying a revoked progress update.
      const closing = { ...card, unsent: undefined, isMuted: undefined, isActive: undefined }
      await closeCard(follow.connection.client, closing, undefined, '已结束跟进')
    })())
  }

  function followTurn(event: RoutedFeishuEvent, text: string, binding: ChatBinding | undefined, target: StopTarget | undefined, saved: Promise<unknown>) {
    if (text.toLowerCase() !== '/follow') return '用法：/follow'
    if (event.chatType !== 'p2p') return '请在机器人私聊中使用 /follow。'
    if (!binding?.sessionId) return '还没有绑定会话。先发送 /workspaces，再用 /use <序号>。'
    if (!target) return '当前会话没有正在运行的轮次。'
    const conn = connection
    if (!conn) return '机器人尚未连接飞书。'
    const sessionId = binding.sessionId
    const current = follows.get(binding)
    if (current && sameStopTarget(current.target, target) && canDeliverFollow(current)) return '当前轮已在飞书同步。'
    const key = `${sessionId}:${target.turn}`
    if (contaminated.has(key)) return '当前轮已混入其他入口的指令，请在 DSH 中查看。'
    const owner = live.get(key) ?? (desktopClaims.get(sessionId) === target.turn ? undefined : activeOrigins.get(sessionId))
    if (owner && !owner.muted) {
      return owner.chatId === event.chatId ? '当前轮已在飞书同步。' : '当前轮由另一飞书聊天发起，请在原聊天中查看进度。'
    }

    const { session, startSeq } = target
    const endSeq = session.seq
    if (startSeq === undefined || endSeq === undefined || !session.snapshotEvents) {
      void appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'follow-history', error: true, errorCode: 'FOLLOW_HISTORY_UNAVAILABLE' })
      return '当前 DSH 不支持读取本轮进展。'
    }
    const requestId = randomUUID()
    const config = liveConfig()
    const item: OwnedItem = {
      chatId: event.chatId, messageId: event.messageId, openId: event.openId, sessionId,
      turn: target.turn, requestId, originRequestId: requestId, generation: generations.get(sessionId) ?? 0,
      text: '', outputs: [], config, progress: { ...targetMetadata(sessionId), status: '跟进中', thinking: [], tools: [], updates: [] },
    }
    const follow: TurnFollow = {
      target, item, binding, bindingRevision: bindingRevisions.get(binding), connection: conn, throughSeq: endSeq - 1,
      pendingApprovals: new Set(), pendingAnswers: new Set(),
    }
    try {
      // The bounded synchronous read and registration share one host turn of the event loop.
      for (const entry of session.snapshotEvents(Math.max(startSeq, endSeq - HISTORY_LIMIT), endSeq)) {
        const history = record(entry)
        if (history) foldFollowProgress(follow, history)
      }
    } catch (error) {
      void appendActivity({ kind: 'command-failed', ...item, stage: 'follow-history', error: true, errorCode: errorCode(error, 'FOLLOW_HISTORY_FAILED') })
      return '无法读取当前轮的近期进展，请稍后重试。'
    }
    // Register before awaiting storage or transport, including for a turn about to end.
    follows.set(binding, follow)
    item.cardTask = openFollow(follow, saved)
    background(item.cardTask)
  }

  async function openFollow(follow: TurnFollow, saved: Promise<unknown>) {
    const { item } = follow
    const isActive = () => canDeliverFollow(follow)
    await saved
    if (!isActive()) return
    if (item.config.enableFeishuCard && item.config.progressStyle === 'card') {
      try {
        item.card = await openCard(follow.connection.client, item.messageId, progressPayload(item.progress), { isActive })
        item.card.requestId = item.requestId
        item.card.isMuted = () => !isActive()
        if (!item.finished) await pushCard(item.card, item.progress)
        return
      } catch {
        log.warn('跟进进度卡不可用，使用文字回执')
      }
    }
    if (!isActive()) return
    const recent = [...item.progress.thinking.map(row => row.text), ...item.progress.tools.map(row => `${row.name} · ${row.status}`)]
    const text = ['正在跟进当前轮，结束后会发送结果。', ...recent.slice(-liveConfig().progressVisibleLimit)].join('\n')
    try { await replyText(follow.connection.client, item.messageId, text, { isActive }) } catch {
      if (isActive()) log.warn('跟进文字回执发送失败')
    }
  }

  function updateFollowStatus({ item, pendingApprovals, pendingAnswers }: TurnFollow) {
    item.progress.status = pendingApprovals.size ? '等待权限审批' : pendingAnswers.size ? '等待回答' : '跟进中'
  }

  function foldFollowProgress(follow: TurnFollow, event: Record<string, unknown>) {
    const { item, pendingApprovals, pendingAnswers } = follow
    const data = record(event.data)
    if (!data) return false
    const turn = numberValue(data.turn)
    if (turn !== undefined && turn !== item.turn) return false
    const step = numberValue(data.step)
    if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      const id = stringValue(data.id)
      if (!id) return false
      if (event.type === 'approval/asked') pendingApprovals.add(id)
      else pendingApprovals.delete(id)
      updateFollowStatus(follow)
      return true
    }
    if (event.type === 'tool/call') {
      item.text = ''
      const id = stringValue(data.callId)
      if (id && rememberCall(item, id, data.name, { step, status: '运行中' }) === 'interaction') {
        pendingAnswers.add(id)
        updateFollowStatus(follow)
      }
      return true
    }
    if (event.type === 'tool/result') {
      const message = record(data.message)
      const id = stringValue(message?.toolCallId)
      if (id) {
        // The bounded history may contain a result without its call. Only show
        // results from known tools, keeping question and plan answers in DSH.
        const kind = item.toolKinds?.get(id) ?? 'unknown'
        rememberTool(item, id, toolResultDetails(data, message, step, kind, true))
        if (pendingAnswers.delete(id)) updateFollowStatus(follow)
      }
      return true
    }
    if (event.type !== 'assistant/message') return false
    const message = record(data.message)
    const channel = message?.channel ?? data.channel
    if (!message || (channel != null && channel !== 'commentary' && channel !== 'final')) return false
    const parts = arrayValues(message.content).map(record)
    const text = parts.filter(part => part?.type === 'text').map(part => stringValue(part?.text) ?? '').join('')
    const usesTools = parts.some(part => part?.type === 'tool-call')
    if (usesTools) item.text = ''
    if (text && (channel === 'commentary' || (channel == null && usesTools))) rememberSummary(item, text, step)
    if (text && !usesTools && channel !== 'commentary') item.text = safeSummary(text, Infinity)
    item.latestReplyUsage = latestReplyUsage(data)
    return true
  }

  function observeFollow(session: unknown, event: Record<string, unknown>) {
    const seq = numberValue(event.seq)
    if (seq === undefined) return
    for (const follow of follows.values()) {
      const { item, binding, target } = follow
      if (target.session !== session || !canDeliverFollow(follow) || item.finished || seq <= follow.throughSeq) continue
      follow.throughSeq = seq
      const data = record(event.data)
      if (event.type === 'turn/end' && data?.turn === item.turn) {
        const start = turnStarts.get(item.sessionId)
        item.finished = true
        background((async () => {
          try {
            await finishOwned(item, data.reason, session, turnEventTime(event.time), start?.turn === item.turn ? start.time : undefined, follow)
          } finally {
            if (follows.get(binding) === follow) follows.delete(binding)
          }
        })())
      } else if (foldFollowProgress(follow, event)) background(pushCard(item.card, item.progress))
    }
  }

  function supplementTurn(event: RoutedFeishuEvent, text: string, sessionId: string | undefined, target: StopTarget | undefined, bindingRevision: symbol | undefined) {
    if (!text) return '用法：/ps <补充指令>'
    if (!sessionId) return '还没有绑定会话。先发送 /workspaces，再用 /use <序号>。'
    const binding = chats.get(event.chatId)
    if (binding?.sessionId !== sessionId || bindingRevisions.get(binding) !== bindingRevision) return '当前绑定会话已变化，请重新发送 /ps。'
    if (!target) return '当前会话没有正在运行的轮次。'
    const { agent, session, turn } = target
    const { inbox } = agent
    if (typeof agent.send !== 'function' || typeof inbox?.remove !== 'function') return '当前 DSH 不支持补充指令。'
    if (!sameStopTarget(currentStopTarget(sessionId), target)) return '收到 /ps 时的轮次已结束或变化，请重新发送 /ps。'

    const id = randomUUID()
    const content = [{ type: 'text', text: senderContext(event, liveConfig()) + text }] as const
    const entry = supplements.get(session) ?? { turn, inbox, ids: new Set<string>() }
    entry.ids.add(id)
    supplements.set(session, entry)
    knownRequests.set(id, sessionId)
    agent.send({ id, role: 'user', content, source: { kind: 'user', rpcId: id } }, 'next-step', false)
    return '已提交补充指令，等待当前轮处理。'
  }

  function discardSupplements(entry: TurnSupplements) {
    // The Host rejects reentrant appends while publishing session/event.
    // Defer removal until publication ends, before the driver resumes.
    for (const id of entry.ids) {
      background(Promise.resolve().then(() => {
        try { entry.inbox.remove(id) } finally { knownRequests.delete(id) }
      }))
    }
  }

  async function runSessionCommand(event: MessageRoute, text: string) {
    const options = liveConfig()
    reactionStates.set(event.messageId, 'ack', options.ackEmoji)
    let succeeded = false
    try {
      const reply = await executeSessionCommand(event, text, options)
      if (typeof reply !== 'object') return reply
      succeeded = true
      if (!stopped) markDone(event.messageId, options)
      return reply.text
    } finally {
      if (!succeeded) reactionStates.clear(event.messageId)
    }
  }

  async function executeSessionCommand(event: MessageRoute, text: string, options: LiveConfig) {
    const sessionId = chats.get(event.chatId)?.sessionId
    if (!sessionId) return '还没有绑定会话。先发送 /workspaces，再用 /use <序号>。'
    const commands = hostService(host, 'commands', 'execute')
    if (!commands) return '当前 DSH 没有斜杠命令服务，不能执行这条指令。'
    const busy = '未执行：当前会话忙碌，不打断当前任务。'
    if (compactingSessions.has(sessionId)) return busy
    // Claim before resolving the Agent so another chat cannot overtake this request.
    compactingSessions.add(sessionId)
    try {
      const agent = await agentFor(sessionId)
      if (agent.status === 'running') return busy
      let executed
      reactionStates.set(event.messageId, 'processing', options.reactionEmoji)
      try {
        executed = await executeWithCommandTimeout(commands, agent, text, options.compactTimeoutSeconds, footerLifecycle.signal)
      } catch (error) {
        if (stopped) return undefined
        if (error instanceof CompactWaitTimeout) {
          await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'command-execute', error: true, errorCode: 'COMPACT_TIMEOUT' })
          return error.message
        }
        throw error
      }
      if (executed === undefined) return `${text.split(/\s+/)[0]} 在这个会话里不可用。`
      await flushSession(agent, sessionId, 'command-flush')
      const result = executed.result ?? {}
      if (result.kind !== 'success') throw new Error(result.text || '命令执行失败')
      return { succeeded: true, text: result.text || '已执行。' }
    } finally {
      compactingSessions.delete(sessionId)
    }
  }

  async function agentFor(sessionId: string) {
    const live = hostService(host, 'agents', 'get')?.get(sessionId)
    if (live) return live
    const uploads = hostService(host, 'fileUploads', 'resolveAgent')
    if (uploads) return uploads.resolveAgent(sessionId)
    throw new Error('这个会话还没打开，命令无法执行。')
  }

  function appendRotated(name: string, entry: Record<string, unknown>, maxBytes = 256 * 1024) {
    const at = new Date().toISOString()
    logWriting = logWriting.then(async () => {
      const file = join(dirname(statePath), name)
      await mkdir(dirname(file), { recursive: true })
      const existing = await stat(file).catch(error => {
        if (record(error)?.code !== 'ENOENT') throw error
      })
      if (existing && existing.size > maxBytes) {
        await rename(file, file + '.1').then(() => failedLogWrites.delete(`${name}:rotate`), () => reportLogWriteFailure(name, 'rotate'))
      }
      await appendFile(file, JSON.stringify({ at, ...entry }) + '\n', { mode: 0o600 })
      failedLogWrites.delete(`${name}:write`)
    }).catch(() => reportLogWriteFailure(name, 'write'))
    return logWriting
  }

  function reportLogWriteFailure(name: string, stage: 'rotate' | 'write') {
    const key = `${name}:${stage}`
    if (failedLogWrites.has(key)) return
    failedLogWrites.add(key)
    log.warn(`LOG_FILE_WRITE_FAILED file=${name} stage=${stage}`)
  }

  function messageTrace() {
    if (liveConfig().logLevel !== 'DEBUG') return
    return (entry: Record<string, unknown>) => {
      void appendRotated('feishu-messages.log', { level: 'DEBUG', ...entry }, 10 * 1024 * 1024)
    }
  }

  function safeLogId(value: unknown) {
    return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) ? value : undefined
  }

  function navigationTrace(source: 'command' | 'callback', messageId: string, action?: unknown) {
    if (liveConfig().logLevel !== 'DEBUG') return undefined
    const traceId = randomUUID()
    const started = performance.now()
    const knownActions = ['help-tab', 'help-back', 'help-open', 'help-run', 'watch', 'unwatch', 'replay', 'refresh', 'page', 'use', 'switch', 'new', 'reselect', 'workspace-sessions']
    return (stage: string, details?: Record<string, string | number | boolean | undefined>) => {
      void appendRotated('debug.log', {
        at: new Date().toISOString(), level: 'DEBUG', traceId, source, stage,
        messageId: safeLogId(messageId), action: knownActions.find(known => known === action),
        elapsedMs: Math.round(performance.now() - started), ...details,
      })
    }
  }

  function appendActivity(entry: Activity) {
    const failed = Boolean(entry.error)
    if (failed || liveConfig().logLevel !== 'WARN') {
      return appendRotated('activity.log', {
        level: failed ? 'WARN' : 'INFO', kind: entry.kind, type: entry.type, failed,
        requestId: safeLogId(entry.requestId), deliveryId: safeLogId(entry.deliveryId),
        cardId: safeLogId(entry.cardId), toolCallId: safeLogId(entry.toolCallId),
        messageId: safeLogId(entry.messageId), sessionId: safeLogId(entry.sessionId), stage: safeLogId(entry.stage),
        errorCode: typeof entry.errorCode === 'number' ? entry.errorCode : safeLogId(entry.errorCode),
        sentParts: entry.sentParts, totalParts: entry.totalParts,
      })
    }
  }

  async function recordActivity(entry: Activity) {
    if (entry.kind === 'inbound') diagnostic.lastInboundAt = new Date().toISOString()
    if (entry.kind === 'delivered') diagnostic.lastOutboundAt = new Date().toISOString()
    if (entry.kind === 'delivery-failed') diagnostic.deliveryFailures++
    if (entry.kind === 'card-failed') {
      diagnostic.progressFailures++
      diagnostic.lastProgressErrorAt = new Date().toISOString()
      diagnostic.lastProgressErrorCode = typeof entry.errorCode === 'number' ? entry.errorCode : 'TRANSPORT_ERROR'
    }
    const writingActivity = appendActivity(entry)
    if (writingActivity) await writingActivity
    try {
      await mkdir(dirname(statePath), { recursive: true })
      await writeFile(join(dirname(statePath), 'diagnostics.json'), JSON.stringify({ ...diagnostic, credentialsVerified: false, at: new Date().toISOString(), configured: Boolean(liveConfig().appId && liveConfig().appSecret), connected: getConnectionStatus(connection).online === true, pending: pending.size, retainedResults: outbox.size, lastEvent: entry.kind, failed: Boolean(entry.error) }))
      failedLogWrites.delete('diagnostics.json:write')
    } catch (error) {
      reportLogWriteFailure('diagnostics.json', 'write')
      // A diagnostic write cannot change an already observed delivery outcome.
      if (entry.kind === 'delivered' || entry.kind === 'delivery-failed') return
      throw error
    }
  }

  async function recordUnauthorized(event: RoutedFeishuEvent) {
    await appendRotated('unauthorized.log', { level: 'WARN', openId: event.openId, userId: event.userId || '', chatId: event.chatId, messageId: event.messageId, type: event.messageType || '', text: messageText(event).slice(0, 2000) })
  }

  function acknowledge(item: PendingItem) {
    if (item.ackStarted || item.muted || item.generation !== (generations.get(item.sessionId) ?? 0)) return
    item.ackStarted = true
    // Receipt work is independent of admission and result delivery.
    reactionStates.set(item.messageId, 'ack', item.config.ackEmoji)
  }

  function beginOwned(item: PendingItem) {
    if (item.started || item.muted || item.generation !== (generations.get(item.sessionId) ?? 0)) return
    item.started = true
    item.progress.status = '处理中'
    reactionStates.set(item.messageId, 'processing', item.config.reactionEmoji)
    background(pushCard(item.card, item.progress))
  }

  function markDone(messageId: string, options: ReactionConfig) {
    reactionStates.set(messageId, 'done', options.doneEmoji)
  }

  async function deliver(event: RoutedFeishuEvent, text: string) {
    if (stopped || !connection) return
    const binding = chats.get(event.chatId)
    if (!binding?.sessionId) {
      await safeReply(event, `还没有绑定会话。先发送 /workspaces，再用 /use <序号>。\n${await listWorkspaces(event.chatId)}`)
      await clearReaction(event.messageId)
      return
    }
    const sessionId = binding.sessionId
    const requestId = randomUUID()
    const options = liveConfig()
    const item: PendingItem = { generation: generations.get(sessionId) ?? 0, requestId, sessionId, workspaceId: binding.workspaceId, chatId: event.chatId, messageId: event.messageId, openId: event.openId, config: options, text: '', outputs: [], progress: { ...targetMetadata(sessionId), status: '已排队', thinking: [], tools: [], updates: [] } }
    let stage = 'prompt-prepare'
    try {
      const content = await promptContent(event, sessionId, text, options)
      if (stopped) return
      item.content = content
      pending.set(requestId, item)
      knownRequests.set(requestId, sessionId)
      stage = 'prompt-enqueue'
      await saveState()
      const earlier = [...pending.values()].find(other => other !== item && other.sessionId === sessionId && other.dispatched)
      if (!earlier) await submitOwned(item)
      else {
        acknowledge(item)
        // A cancelled desktop turn can leave an unclaimed Feishu prompt in the
        // Host inbox. A new message wakes it via the oldest bridge-queued item.
        if (stoppedQueueEntries.delete(earlier)) {
          const next = [...pending.values()].find(other => other.sessionId === sessionId && !other.dispatched)
          if (next) {
            await submitOwned(next)
            if (next.finished && !earlier.started) stoppedQueueEntries.add(earlier)
          }
        }
      }
      if (stopped) return
      if (!item.finished && options.enableFeishuCard && options.progressStyle !== 'none' && connection) {
        const client = connection.client
        item.cardTask = (async () => {
          try {
            item.card = await openCard(client, item.messageId, progressPayload(item.progress), { isActive: () => !stopped && !item.muted && item.generation === (generations.get(item.sessionId) ?? 0) })
            item.card.requestId = item.requestId
            item.card.isMuted = () => item.muted === true || item.generation !== (generations.get(item.sessionId) ?? 0)
            if (item.card.isMuted()) return
            if (stopped) return
            if (!item.finished) await pushCard(item.card, item.progress)
          } catch (error) { log.warn('进度卡不可用，仅保留最终结果'); await recordActivity({ kind: 'card-failed', ...item, stage: 'progress-create', error: true, errorCode: errorCode(error, 'TRANSPORT_ERROR') }) }
        })()
        background(item.cardTask)
      }
    } catch (error) {
      pending.delete(requestId)
      item.finished = true
      if (!stopped) await appendActivity({ kind: 'prompt-failed', ...item, stage, error: true, errorCode: errorCode(error, 'PROMPT_PREPARATION_FAILED') })
      await clearReaction(item.messageId)
      await safeReply(event, '没有进入会话：' + errorMessage(error))
    }
  }

  async function submitOwned(item: PendingItem) {
    if (stopped || item.dispatched) return
    if (item.muted || item.generation !== (generations.get(item.sessionId) ?? 0)) { pending.delete(item.requestId); await saveState(); submitNext(item.sessionId); return }
    if (!new Set(splitIds(liveConfig().allowOpenIds)).has(item.openId)) {
      pending.delete(item.requestId)
      interrupted.set(item.messageId, { messageId: item.messageId, chatId: item.chatId, openId: item.openId, reason: '发送者授权已撤销，排队请求未执行' })
      while (interrupted.size > 100) deleteOldest(interrupted)
      diagnostic.interruptedRequests = interrupted.size
      await saveState()
      submitNext(item.sessionId)
      return
    }
    item.dispatched = true
    try {
      // Durable dispatched marker is written before invoking the model. A crash
      // here is intentionally not auto-replayed because admission is ambiguous.
      await saveState()
      if (stopped || item.muted || item.generation !== (generations.get(item.sessionId) ?? 0) || pending.get(item.requestId) !== item) return
      if (!item.content) throw new Error('排队请求缺少消息内容')
      await prompt(item.sessionId, item.requestId, item.content)
      await recordActivity({ kind: 'admitted', ...item, stage: 'prompt' })
      delete item.content
      acknowledge(item)
    } catch (error) {
      pending.delete(item.requestId)
      item.finished = true
      clearReaction(item.messageId)
      await recordActivity({ kind: 'prompt-failed', ...item, stage: 'prompt', error: true, errorCode: errorCode(error, 'PROMPT_ERROR') })
      await safeReply(item, '没有进入会话：' + errorMessage(error))
      submitNext(item.sessionId)
    }
  }

  function submitNext(sessionId: string) {
    if (stopped || [...pending.values()].some(item => item.sessionId === sessionId && item.dispatched)) return
    const next = [...pending.values()].find(item => item.sessionId === sessionId && !item.dispatched)
    if (next) background(submitOwned(next))
  }

  async function promptContent(event: RoutedFeishuEvent, sessionId: string, text: string, options: LiveConfig) {
    const parts: PromptPart[] = []
    if (text) parts.push({ type: 'text', text })
    const signal = AbortSignal.timeout(120000)
    for (const key of imageKeys(event)) {
      const bytes = await downloadInbound(event.messageId, key, 'image')
      assertSize(bytes)
      parts.push(imagePart(bytes))
    }
    const file = fileRef(event)
    if (file) {
      const bytes = await downloadInbound(event.messageId, file.fileKey, 'file')
      assertSize(bytes)
      const mediaType = sniffImageType(bytes)
      parts.push(mediaType ? imagePart(bytes, file.fileName, mediaType) : await stageFile(sessionId, bytes, file.fileName, signal))
    }
    if (parts.length === 0) throw new Error('这条消息没有文本、图片或文件')
    // Only original, allowlisted inbound prompts reach here. Freeze the
    // prefix with content once; queue submission/recovery never transforms it.
    const prefix = senderContext(event, options)
    if (prefix) {
      if (parts[0].type === 'text') parts[0] = { ...parts[0], text: prefix + parts[0].text }
      else parts.unshift({ type: 'text', text: prefix })
    }
    return parts
  }

  function downloadInbound(messageId: string, key: string, type: AttachmentType) {
    if (!connection) throw new Error('飞书连接已停止')
    return downloadResource(connection.client, messageId, key, type)
  }

  function imagePart(bytes: Uint8Array, name = 'image', mediaType = sniffImageType(bytes)): PromptPart {
    if (!mediaType) throw new Error('这张图片不是 PNG、JPEG、WebP 或 GIF，没有进入会话')
    return {
      type: 'image',
      name,
      mediaType,
      data: Buffer.from(bytes).toString('base64'),
    }
  }

  async function stageFile(sessionId: string, bytes: Uint8Array, name: string, signal: AbortSignal): Promise<PromptPart> {
    const uploads = hostService(host, 'fileUploads', 'uploadStream')
    if (!uploads) throw new Error('当前 DSH 没有文件上传服务，不能发送图片或文件')
    const staged = await uploads.uploadStream({
      sessionId,
      data: oneChunk(bytes),
      name,
      signal,
    })
    return { type: 'file', receiptId: staged.receiptId }
  }

  async function prompt(sessionId: string, requestId: string, content: PromptPart[]) {
    const request = {
      sessionId,
      requestId,
      content,
      mode: 'queue' as const,
      clientTimeZone: 'Asia/Shanghai',
    }
    await requiredHostService(host, 'sessionController', 'prompt').prompt(request, AbortSignal.timeout(120000))
    const agent = hostService(host, 'agents', 'get')?.get(sessionId)
    if (agent) await flushSession(agent, sessionId, 'prompt-flush')
  }

  async function flushSession(agent: Agent, sessionId: string, stage: string) {
    await hostService(host, 'sessions', 'flush')?.flush(agent.session).catch(error =>
      appendActivity({ kind: 'session-flush-failed', sessionId, stage, error: true, errorCode: errorCode(error, 'SESSION_FLUSH_FAILED') }))
  }

  function background(work: Promise<unknown>) {
    const task = Promise.resolve(work).catch(() => log.error('后台桥接操作失败: BRIDGE_BACKGROUND_ERROR'))
    tasks.add(task)
    task.finally(() => tasks.delete(task))
  }

  function revokeOrigin(sessionId: string) {
    cancelApprovalNotices(sessionId)
    const turn = turns.get(sessionId)
    generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1)
    const origin = activeOrigins.get(sessionId)
    if (origin) reactionStates.clear(origin.messageId, true)
    activeOrigins.delete(sessionId)
    if (turn !== undefined && live.has(`${sessionId}:${turn}`)) contaminated.add(`${sessionId}:${turn}`)
    for (const item of [...pending.values(), ...live.values()]) if (item.sessionId === sessionId) {
      item.muted = true
      reactionStates.clear(item.messageId, true)
      if (item.card?.timer) clearTimeout(item.card.timer)
      pending.delete(item.requestId)
    }
    background(saveState())
  }

  function claimOrigin(item: PendingItem, turn: number | undefined) {
    if (item.muted || item.generation !== (generations.get(item.sessionId) ?? 0)) return
    stoppedQueueEntries.delete(item)
    activeOrigins.set(item.sessionId, item)
    item.latestTurn = turn
    if (turn === undefined || !Number.isInteger(turn)) return
    const key = `${item.sessionId}:${turn}`
    const previous = live.get(key)
    if (previous && previous.originRequestId !== item.requestId) contaminated.add(key)
    for (const follow of follows.values()) {
      if (follow.item.sessionId === item.sessionId && follow.item.turn === turn && !follow.item.finished) closeFollow(follow)
    }
    const owned = Object.assign(item, { originRequestId: item.requestId, turn })
    live.set(key, owned)
    beginOwned(owned)
  }

  function observeInput(sessionId: string, message: unknown, admitted = false) {
    const source = record(record(message)?.source)
    const requestId = stringValue(source?.rpcId)
    const item = requestId === undefined ? undefined : pending.get(requestId)
    const origin = activeOrigins.get(sessionId)
    if (origin && source?.kind === 'goal') origin.goalId = stringValue(source.goalId)
    if (item?.sessionId === sessionId) {
      if (admitted) claimOrigin(item, turns.get(sessionId))
    } else if ((source?.kind === 'user' || source?.kind === 'retry') &&
      !(requestId && (requestId === origin?.requestId || knownRequests.get(requestId) === sessionId))) {
      const turn = turns.get(sessionId)
      const previousTurn = origin?.latestTurn
      if (admitted && turn !== undefined && !live.has(`${sessionId}:${turn}`)
        && (previousTurn === undefined || endedTurns.has(`${sessionId}:${previousTurn}`))) {
        // A new desktop turn releases the previous origin without canceling its
        // already-settled delivery or the Feishu prompts still in the inbox.
        activeOrigins.delete(sessionId)
      } else revokeOrigin(sessionId)
    }
  }

  function ownedFor(sessionId: string, turn: number | undefined): OwnedItem[] {
    const key = `${sessionId}:${turn}`
    if (turn === undefined || !Number.isInteger(turn) || contaminated.has(key) || endedTurns.has(key)) return []
    const origin = activeOrigins.get(sessionId)
    if (!origin) return []
    const existing = live.get(key)
    if (existing) return existing.muted ? [] : [existing]
    if (desktopClaims.get(sessionId) === turn) return []
    const item: OwnedItem = { ...origin, requestId: randomUUID(), originRequestId: origin.requestId, turn, text: '', outputs: [], latestReplyUsage: undefined, started: false, finished: false }
    live.set(key, item)
    origin.latestTurn = turn
    item.progress.status = '处理中'
    if (item.card) item.card.finalizing = false
    if (origin.cardTask) {
      item.cardTask = origin.cardTask.then(() => {
        item.card = origin.card
        if (item.card && !item.muted) {
          item.card.finalizing = false
          return pushCard(item.card, item.progress)
        }
      })
      background(item.cardTask)
    }
    return [item]
  }

  function onStream(payload: unknown) {
    // Raw reasoning never leaves the host. Public assistant messages supply summaries.
    if (stopped || !connection) return
    const stream = record(payload)
    const frame = record(stream?.frame)
    const sessionId = sessionIdOf(stream?.agent)
    if (frame?.type !== 'start' || sessionId === undefined) return
    for (const item of ownedFor(sessionId, numberValue(frame.turn))) beginOwned(item)
  }

  function approvalOwner(sessionId: string): PendingItem | undefined {
    const origin = activeOrigins.get(sessionId)
    const turn = turns.get(sessionId)
    const key = `${sessionId}:${turn}`
    const owner = live.get(key)
    if (!origin || !owner || origin.muted || owner.muted || contaminated.has(key) || owner.originRequestId !== origin.requestId) return
    if (pending.get(origin.requestId) === owner || approvalGoals.get(origin)?.claimedTurn === turn) return origin
  }

  /** 将实时审批交给当前飞书发起人与 DSH 原生入口共同处理。 */
  function onApproval(request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) {
    const sessionId = request.agent.id
    const conn = connection
    const owner = approvalOwner(sessionId)
    const isEligible = () => !stopped && connection === conn && liveConfig().enableFeishuCard &&
      approvalOwner(sessionId) === owner && !!owner && splitIds(liveConfig().allowOpenIds).includes(owner.openId)
    if (!conn || !owner || !isEligible()) return next()
    const session = record(request.agent)?.session
    const metadata = targetMetadata(sessionId)
    const turn = turns.get(sessionId)
    const tool = request.callId === undefined ? undefined
      : live.get(`${sessionId}:${turn}`)?.progress.tools.find(item => item.id === request.callId)
    const reason = request.displayReason?.['zh-CN'] ?? request.displayReason?.zh ?? request.displayReason?.en ?? request.reason
    return approvals.request(request, next, {
      client: conn.client,
      openId: owner.openId,
      eligible: () => turns.get(sessionId) === turn && isEligible(),
      title: safeSummary(replySessionTitle(session) || sessionSnapshot.find(item => item.sessionId === sessionId)?.title || sessionId, 120),
      workspace: safeSummary(metadata.workspace, 100),
      reason: safeSummary(reason, 480),
      operation: tool?.input,
      directory: tool?.cwd,
      // The audit event was appended before the live request. Leave unrelated notices alone.
      onActive: () => {
        const notice = [...(approvalNotices.get(sessionId)?.values() ?? [])].find(row =>
          !row.controller.signal.aborted && row.callId === request.callId && row.toolName === request.toolName)
        notice?.controller.abort()
      },
    })
  }

  function cancelApprovalNotices(sessionId: string) {
    for (const { controller } of approvalNotices.get(sessionId)?.values() ?? []) controller.abort()
    approvalNotices.delete(sessionId)
  }

  function observeApproval(sessionId: string, type: 'approval/asked' | 'approval/decided', data: Record<string, unknown> | undefined) {
    const id = stringValue(data?.id)
    if (!id) return
    const existing = approvalNotices.get(sessionId)
    if (type === 'approval/decided') {
      existing?.get(id)?.controller.abort()
      return
    }
    const conn = connection
    const owner = approvalOwner(sessionId)
    const sessionState = hostService(host, 'sessionController', 'state')
    if (!conn || !owner || !sessionState || existing?.has(id)) return
    const notices = existing ?? new Map()
    const controller = new AbortController()
    const { signal } = controller
    notices.set(id, { controller, callId: stringValue(data?.callId), toolName: stringValue(data?.toolName) })
    if (!existing) approvalNotices.set(sessionId, notices)
    const turn = turns.get(sessionId)
    const isEligible = () => !stopped && connection === conn && turns.get(sessionId) === turn &&
      approvalOwner(sessionId) === owner && splitIds(liveConfig().allowOpenIds).includes(owner.openId)
    const isPending = async (probeSignal: AbortSignal) => {
      const state = await sessionState.state({ sessionId }, probeSignal)
      return state.pendingInput.includes('approval')
    }
    const sessionLabel = /^[A-Za-z0-9-]{1,128}$/.test(sessionId) ? `（${sessionId.slice(-12)}）` : ''
    const text = `DSH 会话${sessionLabel}有待处理的权限审批，请打开对应会话查看。`
    // The audit event precedes the approval route. Wait for the Host to report pending input.
    background(setImmediate().then(async () => {
      if (signal.aborted || !isEligible() || !await waitForApprovalPending(isPending, signal)) return
      try {
        await runApprovalNotification({
          uuid: randomUUID(), signal, isEligible,
          send: async request => {
            if (await isPending(request.signal) && !request.signal.aborted && isEligible()) {
              await sendApprovalNotice(conn.client, owner.openId, text, request)
            }
          },
        })
      } catch {
        log.warn('飞书审批通知发送失败: APPROVAL_NOTIFICATION_FAILED')
      }
    }))
  }

  function onEvent(session: unknown, incoming: unknown) {
    const sessionRecord = record(session)
    const sessionId = stringValue(sessionRecord?.id)
    const event = record(incoming)
    if (!sessionRecord || sessionId === undefined || !event) return
    const data = record(event.data)
    const turn = numberValue(data?.turn)
    if (event.type === 'turn/end') {
      const entry = supplements.get(sessionRecord)
      if (entry && entry.turn === turn) {
        supplements.delete(sessionRecord)
        discardSupplements(entry)
      }
    }
    if (stopped || !connection) return
    if (turn !== undefined && event.type === 'turn/start') failures.resume(sessionId, turn)
    if (turn !== undefined && event.type === 'turn/end' && !endedTurns.has(`${sessionId}:${turn}`)) {
      try {
        failures.observe(sessionRecord, sessionId, turn, numberValue(event.seq) ?? -1, turnEventTime(event.time), data?.reason)
      } catch { log.warn('FAILURE_NOTIFICATION_FAILED') }
    }
    observeFollow(session, event)
    if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      observeApproval(sessionId, event.type, data)
      return
    }
    const stopRequest = stopRequests.get(sessionId)
    if (event.type === 'turn/start') {
      if (stopRequest && (stopRequest.target.session !== session || stopRequest.target.turn !== turn)) stopRequests.delete(sessionId)
      if (turn !== undefined) {
        turns.set(sessionId, turn)
        desktopClaims.delete(sessionId)
        turnStarts.set(sessionId, { turn, time: turnEventTime(event.time) })
      }
      return
    }
    if (event.type === 'goal/change') {
      const origin = activeOrigins.get(sessionId)
      const goalId = stringValue(record(data?.goal)?.id)
      const operation = data?.operation
      if (origin && (operation === 'create' || operation === 'resume')) {
        origin.goalId = goalId
        if (goalId && approvalOwner(sessionId) === origin) approvalGoals.set(origin, { goalId })
      }
      if (origin?.goalId && origin.goalId === goalId) {
        origin.taskCompleted = operation === 'complete'
        const current = live.get(`${sessionId}:${turns.get(sessionId)}`)
        if (current) current.taskCompleted = origin.taskCompleted
      }
      return
    }
    if (event.type === 'agent/inbox/spliced') {
      if (data?.target === 'next-turn') return
      for (const message of arrayValues(data?.inserted)) observeInput(sessionId, message)
      return
    }
    if (event.type === 'user/message') { observeInput(sessionId, event.data, true); return }
    if (event.type === 'tool/call' || event.type === 'tool/result') {
      const isCall = event.type === 'tool/call'
      const message = record(data?.message)
      for (const item of ownedFor(sessionId, turn)) {
        if (isCall) item.text = ''
        const id = stringValue(isCall ? data?.callId : message?.toolCallId)
        if (!id) continue
        const step = numberValue(data?.step)
        if (isCall) {
          rememberCall(item, id, data?.name, { step, ...toolDetails(data?.arguments), status: '运行中' })
        } else {
          const details = toolResultDetails(data, message, step, item.toolKinds?.get(id) ?? 'unknown')
          rememberTool(item, id, details)
          if (details.status !== '完成' && details.status !== '已停止') {
            const code = details.status === '超时' ? 'TOOL_TIMEOUT' : details.status === '已终止' ? 'TOOL_TERMINATED' : 'TOOL_ERROR'
            background(recordActivity({ kind: 'tool-failed', ...item, toolCallId: id, stage: 'tool-result', error: true, errorCode: code }))
          }
        }
        background(pushCard(item.card, item.progress))
      }
      return
    }
    if (event.type === 'assistant/message') {
      const owners = ownedFor(sessionId, turn)
      const message = record(data?.message)
      if (!message || !owners.length) return
      // Accounting is public metadata even when the message's content is hidden.
      for (const item of owners) item.latestReplyUsage = latestReplyUsage(data)
      const channel = message.channel ?? data?.channel
      if (channel === 'analysis' || channel === 'reasoning') return
      const publicChannel = channel == null || channel === 'commentary' || channel === 'final'
      const parts = arrayValues(message.content).map(record).filter(part => part !== undefined)
      const tools = parts.filter(part => part.type === 'tool-call')
      const text = parts.filter(part => part.type === 'text').map(part => stringValue(part.text) ?? '').join('')
      for (const item of owners) {
        const step = numberValue(data?.step)
        if (publicChannel && text && channel !== 'final' && (channel === 'commentary' || tools.length)) rememberSummary(item, text, step)
        for (const tool of tools) {
          const id = stringValue(tool.id || tool.toolCallId || tool.callId)
          if (id) rememberCall(item, id, tool.name, { ...toolDetails(tool.arguments), step })
        }
        // Unchannelled text is a final candidate until a later tool or message;
        // explicit commentary is public progress and never replaces the answer.
        if (publicChannel && tools.length) item.text = ''
        if (publicChannel && !tools.length && text && channel !== 'commentary') item.text = text
        if (publicChannel) item.outputs.push({ content: attachmentParts(parts) })
        background(pushCard(item.card, item.progress))
      }
      return
    }
    if (event.type !== 'turn/end') return
    if (stopRequest && stopRequest.target.session === session && stopRequest.target.turn === turn) {
      stopRequests.delete(sessionId)
      if (isUserAbort(data?.reason)) {
        for (const item of pending.values()) {
          if (item.sessionId === sessionId && item.dispatched && !item.started) stoppedQueueEntries.add(item)
        }
        stopRequest.confirm()
      }
    }
    const key = `${sessionId}:${turn}`
    if (endedTurns.has(key)) return
    const owners = ownedFor(sessionId, turn)
    const mixed = contaminated.delete(key)
    endedTurns.add(key)
    const held = live.get(key)
    if (held && !owners.includes(held)) owners.push(held)
    live.delete(key)
    const completedAt = turnEventTime(event.time)
    const start = turnStarts.get(sessionId)
    const startedAt = start && start.turn === turn ? start.time : undefined
    if (turns.get(sessionId) === turn) {
      cancelApprovalNotices(sessionId)
      turns.delete(sessionId)
      desktopClaims.delete(sessionId)
      turnStarts.delete(sessionId)
    }
    for (const item of owners) {
      pending.delete(item.originRequestId)
      item.finished = true
      if (mixed || item.muted) { if (item.card?.timer) clearTimeout(item.card.timer); continue }
      background(finishOwned(item, data?.reason, session, completedAt, startedAt))
      const origin = activeOrigins.get(sessionId)
      if (origin) origin.taskCompleted = false
    }
    submitNext(sessionId)
  }

  function clearReaction(messageId: string) {
    reactionStates.clear(messageId)
  }

  async function finishOwned(owned: OwnedItem, reason: unknown, session: unknown, completedAt: number, startedAt?: number, follow?: TurnFollow) {
    const kind = record(reason)?.kind
    const failed = kind !== 'completed'
    const userStopped = isUserAbort(reason)
    if (failed && !userStopped) void appendActivity({ kind: 'turn-failed', ...owned, stage: 'turn-end', error: true, errorCode: 'TURN_FAILED' })
    const detail = kind === 'error' && record(reason)?.error ? ` · ${failureText(reason)}` : ''
    const failureMessage = userStopped ? '当前轮已停止。' : '处理未完成：' + safeSummary(kind || 'unknown', 80) + detail
    if (failed && !follow && activeOrigins.get(owned.sessionId)?.latestTurn === owned.turn) clearReaction(owned.messageId)
    owned.progress.status = follow && userStopped ? '已停止' : failed ? '处理未完成' : '结果待送达'
    for (const tool of owned.progress.tools) if (tool.status === '运行中') tool.status = failed ? '取消 / 未报告结果' : '未报告结果'
    // Result delivery must not wait for an in-flight progress card creation.
    if (owned.card?.timer) { clearTimeout(owned.card.timer); owned.card.timer = undefined }
    const summary = structuredClone(owned.progress)
    const emptyResult = follow ? '本轮已结束。' : '本轮结束，等待后续进展。'
    const result: RetainedResult = { taskCompleted: owned.taskCompleted === true, originRequestId: owned.originRequestId, turn: owned.turn, requestId: owned.requestId, messageId: owned.messageId, chatId: owned.chatId, openId: owned.openId, sessionId: owned.sessionId, text: failed ? [owned.text, failureMessage].filter(Boolean).join('\n\n') : owned.text || emptyResult, outputs: owned.outputs, sentAttachments: [], resultSent: false, config: owned.config, failed, ...(follow && { singleTurn: true }), summary, card: cardReference(owned.card) }
    if (kind === 'error') failures.claim(result, owned.text)
    result.displayPathVersion = 1
    const { replyFooterTemplate } = liveConfig()
    result.footerText = ''
    if (replyFooterTemplate.trim()) {
      // Freeze the template and synchronous metadata before lookups can overlap the next turn.
      const sessionTitle = replySessionTitle(session)
      try { refreshWorkspaces() } catch { /* Use the last known registry snapshot. */ }
      const workspaces = workspaceSnapshot
      const data = await captureReplyFooter(host, { session, latest: owned.latestReplyUsage, signal: footerLifecycle.signal })
      const workspace = workspaces.find(item => item.sessionIds.includes(owned.sessionId))
        ?? workspaces.find(item => samePath(data.cwd, item.path))
      result.footerText = formatTemplatedReplyFooter(replyFooterTemplate, data, {
        sessionId: owned.sessionId, sessionTitle, workspaceName: workspace?.displayName, completedAt,
        durationMs: startedAt === undefined ? undefined : completedAt - startedAt,
      })
    }
    const isMuted = () => follow ? !canDeliverFollow(follow) : owned.muted === true || owned.generation !== (generations.get(owned.sessionId) ?? 0)
    if (stopped || !connection || isMuted()) return
    // Keep the runtime card object for serialization with outstanding transport work.
    if (owned.card) result.card = owned.card
    const isCurrentTurn = () => follow !== undefined || activeOrigins.get(owned.sessionId)?.latestTurn === owned.turn
    Object.defineProperty(result, 'isCurrentTurn', { value: isCurrentTurn, enumerable: false })
    Object.defineProperty(result, 'isMuted', { value: isMuted, enumerable: false })
    Object.defineProperty(result, 'cardTask', { value: owned.cardTask?.then(() => { if (owned.card) result.card = owned.card }), enumerable: false })
    // Do not persist app credentials with results.
    result.config = { ackEmoji: owned.config.ackEmoji, reactionEmoji: owned.config.reactionEmoji, doneEmoji: owned.config.doneEmoji, enableFeishuCard: owned.config.enableFeishuCard }
    if (isPreviousTurn(result)) result.previousTurnLabel = true
    outbox.set(result.requestId, result)
    while (outbox.size > 30 || (outbox.size > 1 && Buffer.byteLength(JSON.stringify([...outbox.values()].map(row => ({ ...row, card: cardReference(row.card) })))) > 2 * 1024 * 1024)) deleteOldest(outbox)
    await queueResultDelivery(result, async () => {
      await saveState()
      await sendResult(result)
      if (isCurrentTurn()) owned.progress.status = summary.status
    })
  }

  function queueResultDelivery<T>(record: RetainedResult, deliver: () => Promise<T>) {
    const work = (resultDeliveries.get(record) ?? Promise.resolve()).then(deliver)
    resultDeliveries.set(record, work.then(() => {}, () => {}))
    return work
  }

  function isPreviousTurn(result: RetainedResult) {
    const turn = result.turn
    if (result.singleTurn || turn === undefined) return false
    const origin = activeOrigins.get(result.sessionId)
    if (origin?.messageId === result.messageId && origin.latestTurn !== undefined && origin.latestTurn > turn) return true
    return [...outbox.values()].some(row => row.sessionId === result.sessionId && row.messageId === result.messageId && row.turn !== undefined && row.turn > turn)
  }

  function ownsResultProgress(result: RetainedResult) {
    return !result.previousTurnLabel && (!result.isCurrentTurn || result.isCurrentTurn()) && !isPreviousTurn(result)
  }

  // After an acknowledgement, keep the receipt in memory even if the disk is
  // unavailable. Retry the current snapshot, never the Feishu request.
  async function saveResultProgress(record: RetainedResult, stage: string) {
    try { await saveState() } catch {
      await appendActivity({ kind: 'result-persist-failed', requestId: record.requestId, messageId: record.messageId,
        sessionId: record.sessionId, stage, error: true, errorCode: 'RESULT_PERSIST_FAILED' })
      // saveState already reports ongoing write failures to the host.
      await saveState().catch(() => {})
    }
  }

  async function deliverResult(record: RetainedResult) {
    try {
      const conn = connection
      if (stopped || !conn || record.isMuted?.()) return
      if (!record.resultSent) {
        const previous = previousTurnText(record)
        const body = record.previousTurnLabel ? `${previous}\n\n${record.text}` : record.text
        const tableProgress = record.tableProgress ?? { sent: [], rejected: [] }
        let rejectedCount = tableProgress.rejected.length
        const notice = record.config.enableFeishuCard && record.failed ? failures.reply(record, body, previous) : undefined
        const replies = await (notice ?? (record.config.enableFeishuCard ? replyResult : replyText)(conn.client, record.messageId, body, {
          deliveryKey: record.requestId, isActive: () => !stopped && !record.isMuted?.(),
          footerData: record.footerData, footerText: record.footerText, displayPathVersion: record.displayPathVersion,
          tableProgress,
          saveTableProgress: async () => {
            record.tableProgress = tableProgress
            await saveResultProgress(record, 'table-segment')
            if (tableProgress.rejected.length > rejectedCount) {
              rejectedCount = tableProgress.rejected.length
              await appendActivity({ kind: 'card-table-limit', requestId: record.requestId, messageId: record.messageId,
                sessionId: record.sessionId, stage: 'result', error: true, errorCode: 'CARD_TABLE_LIMIT' })
            }
          },
        }))
        record.resultSent = true
        await saveResultProgress(record, 'result')
        if (!record.previousTurnLabel && connection === conn && !record.isMuted?.() && isPreviousTurn(record)) {
          // The submitted body keeps its original chunks and delivery UUIDs.
          const receipt = replies.find(reply => stringValue(reply.data?.message_id)?.trim())
          const messageId = receipt?.data?.message_id?.trim() || record.messageId
          const deliveryKey = `${record.requestId}:previous-turn`
          background(safeReply({ messageId }, previous, (client, target, text) => replyText(client, target, text, deliveryKey)))
        }
      }
      for (const output of record.outputs) { if (record.isMuted?.()) return; await sendGeneratedFiles(record, output) }
      if (stopped || record.isMuted?.()) return
    } catch (error) {
      if (record.isMuted?.()) return
      const label = record.previousTurnLabel || isPreviousTurn(record) ? `${previousTurnText(record)}。` : ''
      const tableLimit = error instanceof Error && 'code' in error && error.code === 'CARD_TABLE_LIMIT'
      const reason = tableLimit ? '飞书卡片表格数量超限，' : ''
      const failure = `${label}${reason}结果发送未完成。发送 /resend ${record.requestId} 重发未送达内容，不重跑任务。`
      if (record.config.enableFeishuCard && !stopped && connection) {
        const attempt = replayAttempts.get(record) ?? { result: new WeakRef(record) }
        replayAttempts.set(record, attempt)
        const menu = navigation.issue({ ...record }, 'replay', [])
        menu.requestId = record.requestId
        replayCards.set(menu, attempt)
        try {
          const response = await replyNavigation(connection.client, record.messageId, { config: { wide_screen_mode: true }, elements: [{ tag: 'div', text: { tag: 'plain_text', content: failure } }, { tag: 'action', actions: [{ tag: 'button', text: { tag: 'plain_text', content: '重发结果' }, value: { token: menu.token, action: 'replay', id: record.requestId } }] }] })
          navigation.bind(menu, navigationMessageId(response.data?.message_id))
        } catch (error) {
          await appendActivity({ kind: 'reply-failed', ...record, stage: 'replay-card', error: true, errorCode: error instanceof MissingCardReceipt ? 'CARD_RECEIPT_MISSING' : errorCode(error, 'REPLAY_CARD_FAILED') })
          await safeReply(record, failure)
        }
      } else await safeReply(record, failure)
      await recordActivity({ kind: 'delivery-failed', ...record, stage: record.resultSent ? 'attachments' : 'result', error: true, errorCode: tableLimit ? 'CARD_TABLE_LIMIT' : errorCode(error, 'TRANSPORT_ERROR') })
      return
    }
    record.delivered = true
    const attempt = replayAttempts.get(record)
    if (attempt) attempt.delivered = true
    await saveResultProgress(record, 'delivered')
    // Only an explicit goal completion verifies task completion; a turn alone does not.
    if (!record.isMuted?.() && ownsResultProgress(record) && !record.failed && record.taskCompleted) markDone(record.messageId, record.config)
    await recordActivity({ kind: 'delivered', ...record, stage: 'result-and-attachments' })
  }

  function previousTurnText(result: RetainedResult) {
    return `上一轮结果（第 ${result.turn} 轮）`
  }

  async function sendResult(record: RetainedResult) {
    try {
      await deliverResult(record)
    } finally {
      if (record.summary && !record.isMuted?.()) {
        await record.cardTask
        if (!record.delivered) record.summary.status = '结果待重发'
        else if (record.singleTurn && !record.failed) record.summary.status = '本轮跟进结束'
        else if (record.summary.status !== '已停止') record.summary.status = record.failed ? '处理未完成' : record.taskCompleted ? '已完成' : '本轮已回复'
        if (!ownsResultProgress(record)) { await saveResultProgress(record, 'summary'); return }
        if (record.delivered && !record.failed && !record.taskCompleted && !record.singleTurn) {
          if (record.card) record.card.finalizing = false
          await pushCard(record.card, record.summary)
        } else await finishCard(record.card, record.summary, record.summary.status)
        await saveResultProgress(record, 'summary')
      }
      if ((record.failed || !record.delivered) && ownsResultProgress(record)) clearReaction(record.messageId)
    }
  }

  async function replay(event: MessageRoute, id: string | undefined) {
    const record = id ? (outbox.get(id) ?? [...outbox.values()].reverse().find(row => row.requestId === id || row.messageId === id)) : [...outbox.values()].reverse().find(row => row.chatId === event.chatId && row.openId === event.openId)
    if (!record || record.chatId !== event.chatId || record.openId !== event.openId) { await safeReply(event, '没有可重发的结果。'); return }
    await queueResultDelivery(record, async () => {
      if (record.delivered) {
        // Explicit replay may repeat the result, but keeps attachment delivery receipts.
        replayAttempts.delete(record)
        record.resultSent = false
        delete record.tableProgress
        record.delivered = false
        record.requestId = randomUUID()
        record.displayPathVersion = 1
        if (isPreviousTurn(record)) record.previousTurnLabel = true
        await saveState()
      }
      await sendResult(record)
    })
  }

  async function replayFromCard(event: FeishuAction, menu: NavigationMenu) {
    const attempt = replayCards.get(menu)
    const result = attempt?.result.deref()
    const deliver = async () => {
      if (attempt?.delivered) {
        background(safeReply(event, '该结果已补发。'))
        return true
      }
      if (result && [...outbox.values()].includes(result)) await sendResult(result)
      else await safeReply({ messageId: menu.triggerId }, '没有可重发的结果。')
      return false
    }
    return result && !attempt?.delivered ? queueResultDelivery(result, deliver) : deliver()
  }

  function targetMetadata(sessionId: string) {
    // Use only synchronous, already-visible host metadata. Admission must not
    // resolve/load an agent or wait on another session query just for a title.
    try { refreshWorkspaces() } catch {}
    const session = sessionSnapshot.find(item => item.sessionId === sessionId)
    const listed = [...chats.values()].flatMap(chat => chat.sessions).find(item => item.id === sessionId)
    let liveCwd
    try { liveCwd = hostService(host, 'agents', 'get')?.get(sessionId)?.session?.cwd } catch {}
    const cwd = liveCwd || session?.cwd || listed?.cwd
    const workspace = workspaceSnapshot.find(item => item.sessionIds.includes(sessionId))
      ?? workspaceSnapshot.find(item => samePath(cwd, item.path))
    return { hostname: hostName(), workspace: workspaceBasename(workspace?.path) || workspaceBasename(cwd) || workspace?.title || 'X' }
  }

  function projectedTitle(session: unknown) {
    try {
      const title = hostService(host, 'sessionProjections', 'snapshot')?.snapshot(session, ['title'])?.values?.title
      if (typeof title === 'string' && title.trim()) return title
    } catch { /* The host may not expose the title projection. */ }
  }

  function replySessionTitle(session: unknown) {
    return projectedTitle(session) ?? stringValue(record(record(session)?.header)?.title)
  }

  function progressPayload(progress: Progress) {
    return { ...structuredClone(progress), visibleLimit: liveConfig().progressVisibleLimit }
  }

  async function pushCard(card: BridgeCard | undefined, markdown: Progress) {
    if (stopped || !card || !connection || card.finalizing || card.isMuted?.()) return
    const now = Date.now()
    const payload = progressPayload(markdown)
    const serialized = JSON.stringify(payload)
    const queued = card.progressUpdate ??= { serialized: '', payload }
    if (queued.serialized === serialized) return
    queued.serialized = serialized
    queued.payload = payload
    if (card.timer) return
    const wait = Math.max(0, 1500 - (now - (card.sentAt ?? 0)))
    card.timer = setTimeout(() => {
      card.timer = undefined
      if (stopped || !connection || card.isMuted?.()) return
      card.sentAt = Date.now()
      const next = progressPayload(queued.payload)
      background(updateCard(connection.client, card, next).catch(async (error) => {
        log.warn('卡片更新失败: TRANSPORT_ERROR')
        await recordActivity({ kind: 'card-failed', requestId: card.requestId, cardId: card.cardId, messageId: card.sourceMessageId, stage: 'progress-update', error: true, errorCode: errorCode(error, 'TRANSPORT_ERROR') })
      }))
    }, wait)
  }

  async function finishCard(card: BridgeCard | undefined, markdown: Progress, summary: string) {
    if (stopped || !card || !connection || card.isMuted?.()) return
    card.finalizing = true
    if (card.timer) { clearTimeout(card.timer); card.timer = undefined }
    try {
      await closeCard(connection.client, card, progressPayload(markdown), summary)
    } catch (error) {
      log.warn('卡片收尾失败: TRANSPORT_ERROR')
      await recordActivity({ kind: 'card-failed', requestId: card.requestId, cardId: card.cardId, messageId: card.sourceMessageId, stage: 'progress-final', error: true, errorCode: errorCode(error, 'TRANSPORT_ERROR') })
    }
  }

  async function sendGeneratedFiles(owned: RetainedResult, message: RetainedResult['outputs'][number]) {
    if (stopped || !connection) return
    for (const type of ['image', 'file'] as const) {
      for (const { attachment } of message.content.filter(part => part.type === type)) {
        const key = `${type}:${JSON.stringify(attachment)}`
        if (owned.sentAttachments.includes(key)) continue
        const bytes = await readAttachment(attachment, type)
        if (stopped || !connection || owned.isMuted?.()) return
        await (type === 'image' ? sendImage : sendFile)(connection.client, owned.messageId, bytes, attachment.name, { deliveryKey: `${owned.requestId}:${key}`, isActive: () => !stopped && !owned.isMuted?.() })
        owned.sentAttachments.push(key)
        await saveResultProgress(owned, 'attachment')
      }
    }
  }

  async function readAttachment(attachment: Attachment, type: AttachmentType) {
    const signal = AbortSignal.timeout(120000)
    if (type === 'file') {
      const chunks = []
      let size = 0
      const store = requiredHostService(host, 'attachments', 'readFileStream')
      for await (const chunk of store.readFileStream(attachment, signal)) {
        size += chunk.length
        if (size > MAX_BYTES) throw new Error('回复附件超过 20MB')
        chunks.push(Buffer.from(chunk))
      }
      return Buffer.concat(chunks)
    }
    const store = requiredHostService(host, 'attachments', 'readImage')
    const result = await store.readImage(attachment, signal)
    const bytes = Buffer.from(result.data, 'base64')
    assertSize(bytes)
    return bytes
  }

  function refreshWorkspaces() {
    const registry = hostService(host, 'workspaceRegistry', 'list')
    if (!registry) return workspaceSnapshot
    workspaceSnapshot = [...registry.list()].map((item) => ({
      id: String(item.id),
      title: item.title || item.path || String(item.id),
      displayName: item.title,
      path: item.path || '',
      sessionIds: [...(item.sessionIds ?? [])].map(String),
    }))
    return workspaceSnapshot
  }

  async function listWorkspaces(chatId: string) {
    try { refreshWorkspaces() } catch (error) {
      log.warn(`刷新工作区失败，使用启动时的列表: ${error instanceof Error ? error.message : String(error)}`)
    }
    const chat = ensureChat(chatId)
    chat.workspaces = orderNavigationItems('workspaces', workspaceSnapshot.map((item) => ({
      id: item.id, title: item.title, path: item.path, sessionCount: item.sessionIds.length,
    })), chat.workspaceId)
    await saveState()
    if (chat.workspaces.length === 0) return '当前 DSH 没有工作区。'
    return ['工作区：', ...chat.workspaces.map((item, index) => `${index + 1}. ${item.title}\n${item.path}`), '', '发送 /use <序号> 进入工作区。'].join('\n')
  }

  async function listSessions(chatId: string) {
    const chat = ensureChat(chatId)
    const sessions = await visibleSessions(chat.workspaceId)
    const agents = hostService(host, 'agents', 'get')
    chat.sessions = orderNavigationItems('sessions', sessions.map(item => ({
      id: item.sessionId, title: item.title, cwd: item.cwd, updatedAt: item.updatedAt,
      status: agents?.get(item.sessionId)?.status === 'running' ? '运行中' : '空闲',
    })), chat.sessionId)
    await saveState()
    if (chat.sessions.length === 0) return '这个范围内没有可继续的会话。'
    return ['会话：', ...chat.sessions.map((item, index) => `${index + 1}. ${item.title}\n${item.cwd || item.id} · ${formatUpdatedAt(item.updatedAt)}`), '', '发送 /switch <序号> 继续该会话。'].join('\n')
  }

  async function useWorkspace(chatId: string, workspace: NavigationItem, trace?: NavigationTrace) {
    const chat = ensureChat(chatId)
    const previousWorkspaceId = trace && safeLogId(chat.workspaceId)
    const workspaceId = trace && safeLogId(workspace.id)
    trace?.('workspace-save-start', { previousWorkspaceId, workspaceId })
    bindSession(chat)
    chat.sessions = []
    chat.workspaceId = workspace.id
    chat.workspaceTitle = workspace.title
    await saveState()
    trace?.('workspace-saved', { previousWorkspaceId, workspaceId })
    const sessions = await listSessions(chatId)
    if (chat.sessions.length === 1) {
      bindSession(chat, chat.sessions[0])
      await saveState()
      return `已使用工作区 ${workspace.title}，并绑定唯一会话。\n${statusText(chatId)}`
    }
    return `已使用工作区 ${workspace.title}。\n${sessions}`
  }

  async function switchSession(chatId: string, arg: string) {
    const chat = ensureChat(chatId)
    if (!chat.sessions.length) await listSessions(chatId)
    const found = pick(chat.sessions, arg)
    if (!found) return '没有这个会话。先发送 /sessions。'
    bindSession(chat, found)
    await saveState()
    return statusText(chatId)
  }

  function changeWatch(route: QuestionRoute, action: 'watch' | 'unwatch', sessionId: string, sessionTitle?: string) {
    if (action === 'watch') questions.watch({ ...route, sessionId, sessionTitle })
    else questions.unwatch({ ...route, sessionId })
  }

  async function switchToQuestion(chatId: string, sessionId: string) {
    const session = hostService(host, 'agents', 'get')?.get(sessionId)?.session
    if (!session) throw new Error('原会话未打开')
    const chat = ensureChat(chatId)
    const sameSession = chat.sessionId === sessionId
    // An ID persisted by an older card switch must not mask a readable title.
    const title = [
      projectedTitle(session),
      session.header?.title,
      sameSession ? chat.sessionTitle : undefined,
      chat.sessions.find(item => item.id === sessionId)?.title,
      ...questions.subscriptions(sessionId).filter(route => route.chatId === chatId).map(route => route.sessionTitle),
    ].find(value => value?.trim() && value.trim() !== sessionId)?.trim() || sessionId
    if (sameSession) {
      if (chat.sessionTitle === title) return
      chat.sessionTitle = title
      await saveState()
      return
    }
    chat.questionPrevious = {
      sessionId: chat.sessionId, sessionTitle: chat.sessionTitle,
      workspaceId: chat.workspaceId, workspaceTitle: chat.workspaceTitle,
    }
    const workspace = workspaceSnapshot.find(item => item.sessionIds.includes(sessionId))
      ?? workspaceSnapshot.find(item => samePath(session.cwd, item.path))
    chat.workspaceId = workspace?.id
    chat.workspaceTitle = workspace?.title
    chat.sessions = []
    bindSession(chat, { id: sessionId, title })
    await saveState()
  }

  function bindSession(chat: ChatBinding, session?: { id: string; title?: string }) {
    if (chat.sessionId !== session?.id) {
      bindingRevisions.set(chat, Symbol())
      const follow = follows.get(chat)
      if (follow) closeFollow(follow)
    }
    chat.sessionId = session?.id
    chat.sessionTitle = session?.title
  }

  function statusText(chatId: string) {
    const chat = chats.get(chatId)
    if (!chat?.sessionId) return '当前聊天还没有绑定会话。'
    const agent = hostService(host, 'agents', 'get')?.get(chat.sessionId)
    return [
      `工作区：${chat.workspaceTitle || '未选择'}`,
      `会话：${chat.sessionTitle || chat.sessionId}`,
      `状态：${agent?.status === 'running' ? '正在回复，新消息会排队' : '空闲'}`,
      `排队：${[...pending.values()].filter(item => item.chatId === chatId && !item.started).length} · 仅回传飞书请求`,
      ...[...interrupted.values()].filter(item => item.chatId === chatId).map(item => `中断请求 ${item.messageId}：${item.reason}。检查原会话后可发送新消息。`),
    ].join('\n')
  }

  async function unbind(chatId: string) {
    const chat = ensureChat(chatId)
    bindSession(chat)
    await saveState()
    return '已解除当前聊天的会话绑定。工作区选择还在。'
  }

  async function refreshSessions() {
    const signal = AbortSignal.timeout(20000)
    let items: SessionListItem[] = []
    try {
      const listed = await requiredHostService(host, 'sessionController', 'list').list({}, signal)
      items = Array.isArray(listed) ? listed : listed?.items ?? []
    } catch (error) {
      log.info(`会话列表走查询接口: ${error instanceof Error ? error.message : String(error)}`)
      const records = await hostService(host, 'sessionQuery', 'listSessions')?.listSessions(signal)
      items = (records ?? []).map((record) => ({
        sessionId: record.header.id,
        cwd: record.header.cwd,
        origin: record.header.origin,
        title: record.header.title,
        updatedAt: record.updatedAt,
      }))
    }
    sessionSnapshot = items
      .filter((item) => item.origin !== 'subagent' && !item.parentSessionId)
      .filter((item) => item.blank !== true)
      .map((item) => ({
        sessionId: String(item.sessionId),
        cwd: item.cwd,
        title: titleOf(item),
        updatedAt: item.updatedAt,
      }))
    return sessionSnapshot
  }

  async function visibleSessions(workspaceId: string | undefined) {
    try { await refreshSessions() } catch (error) {
      log.warn(`刷新会话失败，使用启动时的列表: ${error instanceof Error ? error.message : String(error)}`)
    }
    const items = sessionSnapshot
    const workspace = workspaceId ? workspaceSnapshot.find((item) => item.id === String(workspaceId)) : undefined
    const allowed = workspace ? new Set(workspace.sessionIds) : undefined
    return items
      .filter((item) => !allowed || allowed.has(String(item.sessionId)) || samePath(item.cwd, workspace?.path))
  }

  function ensureChat(chatId: string) {
    let chat = chats.get(chatId)
    if (!chat) {
      chat = { workspaces: [], sessions: [] }
      chats.set(chatId, chat)
    }
    return chat
  }

  async function writeProbe() {
    await recordActivity({ kind: 'started' })
  }

  type MenuTrigger = MessageRoute & { chatType?: string }

  function issueMenu(event: MenuTrigger, kind: NavigationKind, items: NavigationMenu['items'], page: number, previous?: NavigationMenu) {
    const menu = navigation.issue(event, kind, items, page, previous?.token)
    menu.chatType = previous?.chatType ?? (event.chatType === 'p2p' || event.chatType === 'group' ? event.chatType : undefined)
    return menu
  }

  type NavigationTrace = ReturnType<typeof navigationTrace>
  type NavigationReply = { uuid: string; cardId?: string; prepared?: { menu: NavigationMenu; card: unknown }; text?: string }

  async function sendMenu(event: MenuTrigger, menu: NavigationMenu, card: unknown, fallback: string | undefined, trace = navigationTrace('command', event.messageId), acknowledge?: () => void, delivery?: NavigationReply) {
    if (stopped || !connection) {
      trace?.('card-send-skipped', { stopped, connected: Boolean(connection) })
      return false
    }
    const client = connection.client
    const generation = navigation.generation
    // Feishu can keep the old card if an independent update starts before callback acknowledgement.
    if (menu.cardId && acknowledge) {
      acknowledge()
      await delay(500)
      if (generation !== navigation.generation) return false
    }
    const started = trace ? performance.now() : 0
    const usesCardKit = menu.kind === 'workspaces' || menu.kind === 'sessions' || menu.kind === 'workspace-confirmation'
    const operation = menu.workspaceCard ? 'cardkit-update' : usesCardKit ? 'cardkit-reply' : menu.cardId ? 'patch' : 'reply'
    trace?.('card-send-start', { operation, cardId: safeLogId(menu.cardId), kind: menu.kind })
    try {
      if (menu.workspaceCard) {
        const entity = menu.workspaceCard
        try {
          await updateWorkspaceNavigation(client, entity.id, card, ++entity.sequence)
        } catch (error) {
          const responseCode = record(record(record(error)?.response)?.data)?.code
          if (String(responseCode ?? errorCode(error, 'TRANSPORT_ERROR')) !== '200810') throw error
          await delay(350)
          if (generation !== navigation.generation) return false
          await updateWorkspaceNavigation(client, entity.id, card, ++entity.sequence)
        }
      } else if (usesCardKit) {
        const result = await replyWorkspaceNavigation(connection.client, event.messageId, card, delivery)
        menu.workspaceCard = { id: result.cardId, sequence: 1 }
        navigation.bind(menu, result.messageId)
      } else if (menu.cardId) await refreshNavigation(connection.client, menu.cardId, card)
      else {
        const response = await replyNavigation(connection.client, event.messageId, card)
        navigation.bind(menu, navigationMessageId(response.data?.message_id))
      }
      trace?.('card-send-result', { operation, cardId: safeLogId(menu.cardId), businessCode: 0, durationMs: Math.round(performance.now() - started) })
      return true
    } catch (error) {
      if (trace) {
        const transport = record(record(error)?.response)
        const headers = record(transport?.headers)
        trace('card-send-result', {
          operation, cardId: safeLogId(menu.cardId), failed: true,
          businessCode: numberValue(record(transport?.data)?.code) ?? numberValue(record(error)?.code),
          httpStatus: numberValue(transport?.status), requestId: safeLogId(headers?.['x-tt-logid'] ?? headers?.['x-request-id']),
          durationMs: Math.round(performance.now() - started),
        })
        if (fallback !== undefined) trace('card-send-fallback', { operation })
      }
      const missing = error instanceof MissingCardReceipt
      await recordActivity({ kind: 'navigation-failed', messageId: event.messageId, stage: missing ? 'navigation-receipt' : 'navigation-send', error: true, errorCode: missing ? 'CARD_RECEIPT_MISSING' : errorCode(error, 'TRANSPORT_ERROR') })
      if (fallback !== undefined) await safeReply(event, fallback)
      return false
    }
  }

  async function showWorkspaceConfirmation(event: MenuTrigger, menu: NavigationMenu, workspace: NavigationItem, trace?: NavigationTrace, acknowledge?: () => void) {
    const sent = await sendMenu(event, menu, workspaceConfirmationCard(menu.token, workspace.title), undefined, trace, acknowledge)
    if (sent) navigation.confirmWorkspace(menu, workspace)
    return sent
  }

  async function readHelpContext(event: MenuTrigger, group: HelpGroup): Promise<HelpContext> {
    const chat = ensureChat(event.chatId)
    const workspace = (id?: string, title?: string) => id ? { id, title: title || workspaceSnapshot.find(item => item.id === id)?.title || id } : undefined
    const session = (id?: string, title?: string) => id ? { id, title: title || sessionSnapshot.find(item => item.sessionId === id)?.title || id } : undefined
    const previous = questionRoute(event) ? chat.questionPrevious : undefined
    const newTarget = group === 'sessions' ? await newSessionTarget(event.chatId) : undefined
    return {
      newTarget,
      workspace: workspace(chat.workspaceId, chat.workspaceTitle),
      session: session(chat.sessionId, chat.sessionTitle),
      bindingRevision: bindingRevisions.get(chat),
      back: previous && { workspace: workspace(previous.workspaceId, previous.workspaceTitle), session: session(previous.sessionId, previous.sessionTitle) },
    }
  }

  type HelpPage = { group: HelpGroup; context: HelpContext; revision: string }
  type HelpMenu = NavigationMenu & { help: HelpPage }

  function isHelpMenu(menu: NavigationMenu): menu is HelpMenu {
    return menu.kind === 'help'
  }

  async function renderHelp(event: MenuTrigger, menu: HelpMenu, group: HelpGroup, context: HelpContext, trace?: NavigationTrace, acknowledge?: () => void) {
    if (!navigation.isCurrent(menu)) return false
    const revision = randomUUID()
    const sent = await sendMenu(event, menu, helpCard(menu.token, group, context, revision), menu.cardId ? undefined : helpText(), trace, acknowledge)
    if (sent) menu.help = { group, context, revision }
    return sent
  }

  async function showHelp(event: MenuTrigger, trace?: NavigationTrace) {
    const menu = Object.assign(issueMenu(event, 'help', [], 0), { help: { group: 'sessions', context: {}, revision: '' } } satisfies { help: HelpPage })
    await renderHelp(event, menu, 'sessions', await readHelpContext(event, 'sessions'), trace)
  }

  async function modelCatalogUnavailable(event: MenuTrigger, sessionId: string) {
    await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'model-catalog', error: true, errorCode: 'MODEL_CATALOG_UNAVAILABLE' })
    return '当前 DSH 不支持读取可用模型。'
  }

  async function showModels(event: MenuTrigger, trace?: NavigationTrace) {
    const binding = ensureChat(event.chatId)
    const sessionId = binding.sessionId
    if (!sessionId) return '当前聊天未绑定会话，请先选择会话。'
    if (!liveConfig().enableFeishuCard) return '请启用飞书卡片后，再发送 /models。'
    const generation = navigation.generation
    const catalog = modelCatalogReader(host)
    if (!catalog) return modelCatalogUnavailable(event, sessionId)
    try {
      const agent = await agentFor(sessionId)
      if (agent.status === 'running') return '会话正在运行，请等本轮结束后再切换模型。'
      if (!agent.model || agent.session?.header?.origin === 'subagent') return '当前会话不支持切换模型。'
      const items = modelItems(await catalog())
      if (generation !== navigation.generation) return
      if (!items.length) return '暂无可用模型。'
      const sessionTitle = binding.sessionTitle || sessionSnapshot.find(item => item.sessionId === sessionId)?.title || sessionId
      const menu: ModelMenu = Object.assign(issueMenu(event, 'models', items, 0), {
        items, model: { sessionId, sessionTitle, bindingRevision: bindingRevisions.get(binding), current: agent.model.current() },
      })
      if (!await sendMenu(event, menu, modelCard(menu), undefined, trace)) return '模型选择卡发送失败，请重试。'
      recentModelLists.set(binding, { items, generation, bindingRevision: menu.model.bindingRevision })
    } catch (error) {
      await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'model-menu', error: true, errorCode: errorCode(error, 'MODEL_MENU_FAILED') })
      return '无法打开模型选择卡，请重试。'
    }
  }

  function isModelBindingCurrent(chatId: string, binding: ChatBinding, sessionId: string, revision: symbol | undefined) {
    return chats.get(chatId) === binding && binding.sessionId === sessionId && bindingRevisions.get(binding) === revision
  }

  async function switchModelByText(event: MenuTrigger, arg: string) {
    if (!arg) return '用法：/model <模型名称或序号>。发送 /models 查看可用模型。'
    const binding = ensureChat(event.chatId)
    const sessionId = binding.sessionId
    if (!sessionId) return '当前聊天未绑定会话，请先选择会话。'
    const generation = navigation.generation
    const revision = bindingRevisions.get(binding)
    let target: ModelItem | undefined
    if (/^\d+$/.test(arg)) {
      const recent = recentModelLists.get(binding)
      if (!recent || recent.generation !== generation || recent.bindingRevision !== revision) {
        return '请先发送 /models 查看当前会话的模型序号。'
      }
      target = recent.items[Number(arg) - 1]
      if (!target) return '没有这个模型序号。发送 /models 查看可用模型。'
    } else {
      const catalog = modelCatalogReader(host)
      if (!catalog) return modelCatalogUnavailable(event, sessionId)
      try {
        const items = modelItems(await catalog())
        const normalized = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
        const route = ({ selection }: ModelItem) => `${selection.provider}/${selection.model}`
        const query = normalized(arg)
        const qualified = items.filter(item => normalized(route(item)) === query)
        const matches = qualified.length ? qualified : items.filter(item => [item.name, item.selection.model, item.title].some(name => normalized(name) === query))
        if (matches.length > 1) return ['匹配到多个模型，请使用以下命令之一：', ...matches.map(item => `/model ${route(item)}`)].join('\n')
        target = matches[0]
        if (!target) return '没有找到这个模型。发送 /models 查看可用模型。'
      } catch (error) {
        await appendActivity({ kind: 'command-failed', messageId: event.messageId, sessionId, stage: 'model-catalog', error: true, errorCode: errorCode(error, 'MODEL_CATALOG_FAILED') })
        return '无法读取可用模型，请重试。'
      }
    }
    const result = await selectSessionModel(sessionId, target, config => {
      if (generation !== navigation.generation || !splitIds(config.allowOpenIds).includes(event.openId)) return '当前无权操作，请重试。'
      if (!isModelBindingCurrent(event.chatId, binding, sessionId, revision)) return '当前绑定的会话已变更，请重新发送 /model。'
    })
    if (typeof result === 'string') return result
    return result.alreadyCurrent ? `当前已使用 ${target.title}。` : `已切换到 ${target.title}。`
  }

  async function selectSessionModel(sessionId: string, target: ModelItem, checkAccess: (config: LiveConfig) => string | undefined) {
    const list = hostService(host, 'llm', 'listModels')
    const llm = hostService(host, 'llm', 'resolveCallConfig')
    const busy = '会话正在运行，请等本轮结束后再切换模型。'
    try {
      const agent = await agentFor(sessionId)
      if (agent.status === 'running') return busy
      const model = agent.model
      if (!model || agent.session?.header?.origin === 'subagent' || !llm || !list) return '当前会话不支持切换模型。'
      return await serializeModelSelection(host, agent, async () => {
        const models = await list.listModels(target.selection.provider)
        if (!models.some(model => model.id === target.selection.model)) return '该模型已不可用，请重新发送 /models。'
        await llm.resolveCallConfig(target.selection)
        const feedback = checkAccess(liveConfig())
        if (feedback) return feedback
        if (requiredHostService(host, 'agents', 'get').get(sessionId) !== agent) return '会话状态已变化，请重新发送 /models。'
        if (agent.status === 'running') return busy
        const alreadyCurrent = sameModel(model.current(), target.selection)
        // The controller's selectModel also saves the profile default. Record this choice on the Agent only.
        if (!alreadyCurrent) model.select(target.selection)
        return { alreadyCurrent }
      })
    } catch (error) {
      await appendActivity({ kind: 'command-failed', sessionId, stage: 'model-select', error: true, errorCode: errorCode(error, 'MODEL_SELECT_FAILED') })
      return '模型切换失败，请重试。'
    }
  }

  async function useModelMenu(event: FeishuAction, trigger: MenuTrigger, menu: ModelMenu, acknowledge: () => void, trace?: NavigationTrace) {
    const modelError = (content: string) => ({ toast: { type: 'error', content } })
    const stale = '当前绑定的会话已变更，请重新发送 /models。'
    const { sessionId, bindingRevision } = menu.model
    if (!liveConfig().enableFeishuCard) return modelError('请启用飞书卡片后，再发送 /models。')
    const binding = ensureChat(menu.chatId)
    if (!isModelBindingCurrent(menu.chatId, binding, sessionId, bindingRevision)) return modelError(stale)
    const target = menu.items.find(item => item.id === event.option)
    if (!target || sameModel(target.selection, menu.model.current)) return modelError('操作不可用。')
    if (menu.model.selected && menu.model.selected !== target) return modelError('模型已选择，请重新发送 /models。')
    acknowledge()
    await setImmediate()
    if (!menu.model.selected) {
      const result = await selectSessionModel(sessionId, target, config => {
        if (!config.enableFeishuCard || navigation.validate(event, new Set(splitIds(config.allowOpenIds))) !== menu) return '菜单已过期或无权操作，请重新发送 /models。'
        if (!isModelBindingCurrent(menu.chatId, binding, sessionId, bindingRevision)) return stale
      })
      if (typeof result === 'string') return modelError(result)
      menu.model.selected = target
    } else {
      const live = hostService(host, 'agents', 'get')?.get(sessionId)
      if (!sameModel(live?.model?.current(), target.selection)) return modelError('当前模型已变化，请重新发送 /models。')
    }
    if (!await sendMenu(trigger, menu, modelCard(menu), undefined, trace, acknowledge)) {
      return modelError('模型已切换，卡片更新失败，请重试。')
    }
  }

  function helpActionTarget(action: HelpAction, context: HelpContext) {
    const session = context.session?.id
    const workspace = context.workspace?.id
    if (action === 'new') return [context.newTarget, session]
    if (action === 'unbind') return [session, workspace]
    if (action === 'back') return [session, workspace, context.back]
    return [session]
  }

  async function refreshHelpAction(trigger: MenuTrigger, menu: HelpMenu, group: HelpGroup, context: HelpContext, acknowledge: () => void, trace?: NavigationTrace) {
    const refreshed = await renderHelp(trigger, menu, group, context, trace, acknowledge)
    return { toast: { type: 'error', content: refreshed ? '操作目标已变化，帮助卡已刷新，请重新确认后点击。' : '帮助卡刷新失败，请重试。' } }
  }

  async function runHelpStop(event: FeishuAction, trigger: MenuTrigger, menu: HelpMenu, acknowledge: () => void, trace?: NavigationTrace) {
    const sessionId = menu.help.context.session?.id
    const matchesPage = () => {
      const { group, revision, context } = menu.help
      const chat = ensureChat(menu.chatId)
      return group === 'maintenance' && revision === event.value.revision
        && chat.sessionId === sessionId && bindingRevisions.get(chat) === context.bindingRevision
    }
    const canUseMenu = () => {
      const config = liveConfig()
      return config.enableFeishuCard && navigation.validate(event, new Set(splitIds(config.allowOpenIds))) === menu
    }
    if (!canUseMenu()) return { toast: { type: 'error', content: '菜单已过期或无权操作，请重新发送命令。' } }

    // The stop callback bypasses the chat queue. Capture the turn before acknowledging the click.
    const matchedOnClick = matchesPage()
    const target = matchedOnClick && sessionId ? currentStopTarget(sessionId) : undefined
    acknowledge()
    await setImmediate()
    if (!canUseMenu()) return
    if (!matchedOnClick || !matchesPage()) {
      return queueChat(menu.chatId, async () => {
        if (!canUseMenu()) return
        const { group } = menu.help
        const context = await readHelpContext(trigger, group)
        if (canUseMenu()) return refreshHelpAction(trigger, menu, group, context, acknowledge, trace)
      })
    }
    const delivered = await stopSession({ ...trigger, messageId: event.messageId }, '/stop', sessionId, target)
    if (!delivered) return { toast: { type: 'error', content: '命令已处理，结果发送失败。' } }
  }

  async function runHelpAction(event: FeishuAction, trigger: MenuTrigger, menu: HelpMenu, action: HelpAction, acknowledge: () => void, trace?: NavigationTrace) {
    if (action === 'stop') return runHelpStop(event, trigger, menu, acknowledge, trace)
    const shown = menu.help
    acknowledge()
    await setImmediate()
    const context = await readHelpContext(trigger, shown.group)
    if (!navigation.isCurrent(menu)) return
    if (shown.group !== helpActionGroup(action) || shown.revision !== event.value.revision
      || JSON.stringify(helpActionTarget(action, shown.context)) !== JSON.stringify(helpActionTarget(action, context))) {
      return refreshHelpAction(trigger, menu, shown.group, context, acknowledge, trace)
    }
    if (action === 'back' && !context.back) return { toast: { type: 'error', content: '没有可恢复的切换前状态。' } }

    const replyEvent = { ...trigger, messageId: event.messageId }
    // Invalidate the clicked button even if the command only partly succeeds or the PATCH fails.
    if (action !== 'compact') shown.revision = randomUUID()
    let reply: string | undefined
    try {
      reply = await command(replyEvent, `/${action}`, context)
      if (reply !== undefined) await recordActivity({ kind: 'reply', openId: menu.owner, chatId: menu.chatId, text: reply.slice(0, 500) })
    } catch (error) {
      const message = errorMessage(error)
      await recordActivity({ kind: 'error', messageId: menu.cardId, stage: 'help-command', error: true, errorCode: errorCode(error, 'HELP_COMMAND_FAILED') })
      reply = `处理失败：${message}`
    }
    if (reply === undefined || !navigation.isCurrent(menu)) return
    const delivered = await safeReply(replyEvent, reply)
    if (action !== 'compact' && navigation.isCurrent(menu)) {
      const updated = await renderHelp(trigger, menu, shown.group, await readHelpContext(trigger, shown.group), trace, acknowledge)
      if (!updated) return { toast: { type: 'error', content: delivered
        ? '命令结果已回复，帮助卡更新失败，点击旧按钮可刷新。'
        : '命令已处理，结果和帮助卡均发送失败，点击旧按钮可刷新。' } }
    }
    if (!delivered) return { toast: { type: 'error', content: '命令已处理，结果发送失败。' } }
  }

  async function showNavigation(event: MenuTrigger, kind: 'workspaces' | 'sessions', page = 0, previous?: NavigationMenu, trace?: NavigationTrace, acknowledge?: () => void, delivery?: NavigationReply) {
    if (stopped || !connection) return
    if (delivery?.prepared) {
      return sendMenu(event, delivery.prepared.menu, delivery.prepared.card, undefined, trace, acknowledge, delivery)
    }
    const fallback = kind === 'workspaces' ? await listWorkspaces(event.chatId) : await listSessions(event.chatId)
    const chat = ensureChat(event.chatId)
    const items = kind === 'workspaces' ? chat.workspaces : chat.sessions
    // Open the CardKit list as a separate reply so the help card remains available.
    const menu = issueMenu(event, kind, items, page, previous?.kind === 'help' ? undefined : previous)
    menu.workspaceId = chat.workspaceId
    menu.fromHelp = previous?.kind === 'help' || previous?.fromHelp === true
    const card = renderNavigation(menu)
    if (delivery) delivery.prepared = { menu, card }
    return sendMenu(event, menu, card, delivery ? undefined : fallback, trace, acknowledge, delivery)
  }

  function renderNavigation(menu: NavigationMenu) {
    const chat = ensureChat(menu.chatId)
    const route = questionRoute({ chatId: menu.chatId, openId: menu.owner, chatType: menu.chatType })
    return workspaceListCard(navigationCard(menu, menu.kind === 'workspaces' ? chat.workspaceId : chat.sessionId,
      route && (id => questions.isWatching(route.chatId, route.openId, id)), {
        workspaceTitle: chat.workspaceTitle ?? workspaceSnapshot.find(item => item.id === chat.workspaceId)?.title,
        sessionTitle: chat.sessionTitle, fromHelp: menu.fromHelp,
      }))
  }

  async function handleAction(event: FeishuAction) {
    if (event.value?.failureToken !== undefined) return failures.action(event)
    const action = event.value?.action
    if (action === 'approval-decide') {
      const { token, decision } = event.value
      const result = typeof token === 'string' && (decision === 'allow' || decision === 'reject')
        ? approvals.action({ ...event, token, decision }) : 'forbidden'
      if (result === 'accepted') return { toast: { type: 'success', content: '决定已提交。' } }
      return { toast: { type: 'error', content: '这条审批已处理、失效或无权操作。' } }
    }
    if (action === 'question-answer' || action === 'question-switch' || action === 'question-plan-approve' ||
      action === 'question-plan-continue' || action === 'question-plan-close') {
      const work = questions.action(event).catch(() => {
        log.warn('QUESTION_ACTION_FAILED')
        return { toast: { type: 'error', content: '待答操作失败，请重试。' } }
      })
      receiving.add(work)
      void work.then(() => receiving.delete(work))
      return work
    }
    const trace = navigationTrace('callback', event.messageId, action)
    trace?.('callback-received')
    let deferred = false
    const waiting = Promise.withResolvers<{ toast: { type: string; content: string } }>()
    const acknowledge = () => {
      deferred = true
      waiting.resolve({ toast: { type: 'info', content: '正在处理，请稍候。' } })
    }
    const generation = navigation.generation
    const work = action === 'help-run' && event.value.id === 'stop'
      ? trackReceive(receiveAction(event, acknowledge, trace))
      : queueChat(event.chatId, async () => {
        if (generation === navigation.generation) return receiveAction(event, acknowledge, trace)
      })
    const timer = setTimeout(acknowledge, 2400)
    try {
      const response = await Promise.race([work, waiting.promise])
      if (deferred) background(work.then(async result => {
        if (result?.toast.type === 'error' && generation === navigation.generation) await safeReply(event, result.toast.content)
      }))
      trace?.('callback-response', { toast: response?.toast.type, deferred })
      return response
    } finally { clearTimeout(timer) }
  }

  async function receiveAction(event: FeishuAction, acknowledge: () => void, trace?: NavigationTrace) {
    if (stopped || !connection) return
    const menu = navigation.validate(event, new Set(splitIds(liveConfig().allowOpenIds)))
    if (!menu || (menu.kind === 'sessions' && menu.workspaceId !== ensureChat(menu.chatId).workspaceId)) {
      trace?.('callback-rejected', { reason: menu ? 'workspace-changed' : 'menu-validation' })
      return { toast: { type: 'error', content: '菜单已过期或无权操作，请重新发送命令。' } }
    }
    trace?.('callback-accepted', { kind: menu.kind, triggerId: safeLogId(menu.triggerId) })
    const trigger = { openId: menu.owner, chatId: menu.chatId, messageId: menu.triggerId, chatType: menu.chatType }
    const action = event.value?.action
    const id = stringValue(event.value?.id)
    const page = numberValue(event.value?.page)
    try {
      const route = questionRoute(trigger)
      if (action === 'help-tab' && isHelpMenu(menu) && isHelpGroup(id)) {
        const sent = await renderHelp(trigger, menu, id, await readHelpContext(trigger, id), trace, acknowledge)
        if (!sent) {
          return { toast: { type: 'error', content: '帮助卡切换失败，请重试。' } }
        }
      } else if (action === 'help-run' && isHelpMenu(menu) && isHelpAction(id)) {
        return await runHelpAction(event, trigger, menu, id, acknowledge, trace)
      } else if (action === 'help-back' && menu.fromHelp) {
        await showHelp(trigger, trace)
      } else if (action === 'help-open' && menu.kind === 'help') {
        if (id === 'workspaces' || id === 'sessions') await showNavigation(trigger, id, 0, menu, trace)
        else if (id === 'model') {
          const feedback = await showModels(trigger, trace)
          if (feedback) await safeReply(event, feedback)
        } else if (id === 'status') await safeReply(event, statusText(menu.chatId))
        else if (id === 'pending' || id === 'watching') {
          const messageId = event.messageId
          const reply = route ? await questionListing({ ...route, messageId }, id) : '当前聊天未启用待答功能。'
          await safeReply({ messageId }, reply)
        } else return { toast: { type: 'error', content: '操作不可用。' } }
      } else if (action === 'model-select' && menu.kind === 'models') {
        const response = await useModelMenu(event, trigger, menu as ModelMenu, acknowledge, trace)
        if (response) return response
      } else if ((action === 'watch' || action === 'unwatch') && menu.kind === 'sessions' && route) {
        const target = menu.items.find(item => item.id === id)
        if (!target) return { toast: { type: 'error', content: '操作不可用。' } }
        changeWatch(route, action, target.id, target.title)
        if (!await sendMenu(trigger, menu, renderNavigation(menu), undefined, trace, acknowledge)) {
          await safeReply(event, `${action === 'watch' ? '已关注' : '已取消关注'}，卡片更新失败，请重试。`)
          return
        }
      } else if (action === 'replay' && menu.kind === 'replay' && (id === menu.requestId || id === menu.triggerId)) {
        if (await replayFromCard(event, menu)) return
      } else if ((menu.kind === 'workspaces' || menu.kind === 'sessions')
        && (action === 'refresh' || (action === 'page' && page !== undefined && Number.isInteger(page)))) {
        autoWatch(trigger)
        await showNavigation(trigger, menu.kind, action === 'page' ? page : menu.page, menu, trace, acknowledge)
      }
      else if (action === 'use' && menu.kind === 'workspaces') {
        const workspace = menu.items.find(item => item.id === id)
        if (!workspace) return { toast: { type: 'error', content: '操作不可用。' } }
        ensureChat(menu.chatId).workspaces = menu.items
        await useWorkspace(menu.chatId, workspace, trace)
        // A reconnect invalidates menu tokens and may replace the connected bot.
        if (!navigation.isCurrent(menu)) return
        autoWatch(trigger)
        if (!await showWorkspaceConfirmation(trigger, menu, workspace, trace, acknowledge)) {
          await safeReply(event, '工作区已切换，卡片更新失败，请重试。')
          return
        }
      } else if (menu.confirmation && (action === 'reselect' || (action === 'workspace-sessions' && menu.kind === 'workspace-confirmation'))) {
        const confirmation = menu.confirmation
        const sessionConfirmation = menu.kind === 'session-confirmation'
        const sessions = sessionConfirmation || action === 'workspace-sessions'
        if (!confirmation.consumed) {
          if (sessions && menu.workspaceId !== ensureChat(menu.chatId).workspaceId) {
            const content = sessionConfirmation
              ? '工作区已切换，请重新打开当前工作区的会话列表。'
              : '工作区已切换，请从最新确认卡进入会话管理。'
            return { toast: { type: 'error', content } }
          }
          const reply = { ...trigger, messageId: event.messageId }
          autoWatch(reply)
          let deliveries = confirmationReplies.get(menu)
          if (!deliveries) confirmationReplies.set(menu, deliveries = new Map())
          let delivery = deliveries.get(action)
          if (!delivery) deliveries.set(action, delivery = { uuid: randomUUID(), cards: liveConfig().enableFeishuCard })
          let sent
          if (delivery.cards) sent = await showNavigation(reply, sessions ? 'sessions' : 'workspaces', 0, undefined, trace, acknowledge, delivery)
          else {
            delivery.text ??= await (sessions ? listSessions(reply.chatId) : listWorkspaces(reply.chatId))
            sent = await safeReply(reply, delivery.text, (client, messageId, text) => replyText(client, messageId, text, delivery.uuid))
          }
          if (!sent) return { toast: { type: 'error', content: '列表发送失败，请重试。' } }
          confirmation.consumed = true
        }
        if (!confirmation.buttonsDisabled) {
          const confirmationCard = sessionConfirmation ? sessionConfirmationCard : workspaceConfirmationCard
          confirmation.buttonsDisabled = await sendMenu(trigger, menu, confirmationCard(menu.token, confirmation.title, true), undefined, trace, acknowledge)
          if (!confirmation.buttonsDisabled) {
            await safeReply(event, '列表已发送，按钮状态更新失败。')
            return
          }
        }
      } else if (action === 'switch' && menu.kind === 'sessions') {
        const target = menu.items.find(item => item.id === id)
        if (!target) return { toast: { type: 'error', content: '操作不可用。' } }
        const generation = navigation.generation
        bindSession(ensureChat(menu.chatId), target)
        await saveState()
        if (generation !== navigation.generation) return
        autoWatch(trigger)
        navigation.prepareSessionConfirmation(menu, target)
        if (!await sendMenu(trigger, menu, sessionConfirmationCard(menu.token, target.title), undefined, trace, acknowledge)) {
          await safeReply(event, '会话已切换，卡片更新失败，请重试。')
          return
        }
        navigation.confirmSession(menu, target)
      } else if (action === 'new' && menu.kind === 'sessions') {
        const target = await newSessionTarget(menu.chatId)
        if (!target) return { toast: { type: 'error', content: '请先选择工作区，再新建会话。' } }
        await createSession(menu.chatId, target)
        autoWatch(trigger)
        await showNavigation(trigger, 'sessions', 0, menu, trace, acknowledge)
      } else return { toast: { type: 'error', content: '操作不可用。' } }
      return { toast: { type: 'success', content: '已更新' } }
    } catch (error) {
      const code = errorCode(error, 'ACTION_ERROR')
      trace?.('callback-failed', { code })
      await recordActivity({ kind: 'navigation-failed', messageId: menu.triggerId, stage: 'navigation-action', error: true, errorCode: code })
      return { toast: { type: 'error', content: '操作失败，请重试。' } }
    }
  }

  async function loadState() {
    try {
      const parsed: unknown = JSON.parse(await readFile(statePath, 'utf8'))
      const saved = restoreState(parsed)
      if (saved.questionState !== undefined) questions.restore(saved.questionState)
      for (const { id, binding } of saved.chats) chats.set(id, binding)
      for (const id of saved.seen) seen.add(id)
      for (const row of saved.outbox) outbox.set(row.requestId, row)
      nativeSender.restore(saved.nativeDeliveries)
      for (const row of saved.interrupted) interrupted.set(row.messageId, row)
      for (const row of saved.pending) {
        if (row.dispatched || row.content?.some(part => part.type === 'file' && part.receiptId)) {
          interrupted.set(row.messageId, { messageId: row.messageId, chatId: row.chatId, openId: row.openId, reason: row.dispatched ? '提交状态不明确，未自动重跑' : '附件暂存凭据已过期，请重新上传' })
          continue
        }
        pending.set(row.requestId, { ...row, generation: 0, text: '', outputs: [], progress: { hostname: typeof row.metadata?.hostname === 'string' ? row.metadata.hostname : hostName(), workspace: typeof row.metadata?.workspace === 'string' ? row.metadata.workspace : 'X', status: '已排队', thinking: [], tools: [], updates: ['已恢复尚未提交的排队请求'] } })
      }
      while (interrupted.size > 100) deleteOldest(interrupted)
      diagnostic.interruptedRequests = interrupted.size
    } catch (error) {
      if (record(error)?.code !== 'ENOENT') {
        log.warn('STATE_READ_FAILED')
        throw new Error('桥接状态文件损坏或无法读取；已停止启动以保护现有数据。', { cause: error })
      }
    }
  }

  function saveState() {
    const body = {
      nativeDeliveries: nativeSender.snapshot(),
      questionState: questions.snapshot(),
      seen: [...seen], outbox: [...outbox.values()].map(record => ({ ...record, card: cardReference(record.card) })),
      pending: [...pending.values()].map(item => ({ requestId: item.requestId, sessionId: item.sessionId, workspaceId: item.workspaceId, chatId: item.chatId, messageId: item.messageId, openId: item.openId, dispatched: item.dispatched === true, content: item.content, metadata: { hostname: item.progress.hostname, workspace: item.progress.workspace }, config: { ackEmoji: item.config.ackEmoji, reactionEmoji: item.config.reactionEmoji, doneEmoji: item.config.doneEmoji, enableFeishuCard: item.config.enableFeishuCard, progressStyle: item.config.progressStyle } })),
      interrupted: [...interrupted.values()],
      chats: Object.fromEntries([...chats].map(([chatId, value]) => [chatId, {
        workspaceId: value.workspaceId,
        workspaceTitle: value.workspaceTitle,
        sessionId: value.sessionId,
        sessionTitle: value.sessionTitle,
        questionPrevious: value.questionPrevious,
        workspaces: value.workspaces,
        sessions: value.sessions,
      }])),
    }
    const serialized = JSON.stringify(body, null, 2)
    writing = writing.catch(() => {}).then(async () => {
      await mkdir(dirname(statePath), { recursive: true })
      await writeFile(statePath + '.tmp', serialized, { mode: 0o600 })
      await rename(statePath + '.tmp', statePath)
      failedLogWrites.delete('state.json:write')
    }).catch(error => {
      reportLogWriteFailure('state.json', 'write')
      throw error
    })
    return writing
  }

  async function safeReply(event: Pick<MessageRoute, 'messageId'>, text: string, reply = replyText) {
    if (stopped || !connection) return false
    try {
      await reply(connection.client, event.messageId, text)
      return true
    } catch (error) {
      log.error(`飞书回复失败: ${error instanceof Error ? error.message : String(error)}`)
      await appendActivity({ kind: 'reply-failed', messageId: event.messageId, stage: 'reply', error: true, errorCode: errorCode(error, 'REPLY_FAILED') })
      return false
    }
  }
}

function isUserAbort(reason: unknown) {
  const cause = record(reason)
  return cause?.kind === 'aborted' && record(cause.reason)?.kind === 'user'
}

function credentialKey(current: LiveConfig) {
  return `${current.domain}\n${current.appId}\n${current.appSecret}`
}

function splitIds(value: string) {
  return value.split(/[\s,;，；]+/).filter(Boolean)
}

function mentioned(event: FeishuEvent) {
  return (event.mentions ?? []).length > 0
}

function pick<T extends { id: string; title: string }>(items: T[], arg: string) {
  if (!arg) return undefined
  const number = Number(arg)
  if (Number.isInteger(number) && number >= 1 && number <= items.length) return items[number - 1]
  return items.find((item) => item.id === arg || item.title === arg)
}

function titleOf(item: SessionListItem) {
  const projected = item.projections?.values?.title ?? item.projections?.values?.sessionTitle
  if (typeof projected === 'string' && projected.trim()) return projected.trim()
  if (typeof item.title === 'string' && item.title.trim()) return item.title.trim()
  if (item.cwd) return item.cwd.split(/[\\/]/).filter(Boolean).at(-1) || item.cwd
  return String(item.sessionId).slice(0, 8)
}

function turnEventTime(value: unknown): number {
  const time = numberValue(value)
  return time !== undefined && Number.isSafeInteger(time) && time >= 0 && time <= 8.64e15 ? time : Date.now()
}

function hostName() {
  try { return hostname() || 'X' } catch { return 'X' }
}

function workspaceBasename(path: string | undefined) {
  if (!path?.trim()) return ''
  return path.trim().split(/[\\/]/).filter(Boolean).at(-1) || ''
}

function samePath(left: string | null | undefined, right: string | undefined) {
  if (!left || !right) return false
  return left.replace(/[\\/]+$/, '').toLowerCase() === right.replace(/[\\/]+$/, '').toLowerCase()
}

function assertSize(bytes: Uint8Array) {
  if (bytes.length > MAX_BYTES) throw new Error('文件超过 20MB，这条消息没有进入会话')
}

async function* oneChunk(bytes: Uint8Array) {
  yield new Uint8Array(bytes)
}

/** Extract displayable text while discarding hidden reasoning deltas. */
export function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textOf).join('')
  const fields = record(value)
  if (!fields) return ''
  if (fields.type === 'text-delta') return stringValue(fields.text) ?? ''
  if (fields.type === 'reasoning-delta' || fields.type === 'tool-call-delta') return ''
  if (fields.type === 'block-end') return textOf(fields.block)
  if (typeof fields.text === 'string' && fields.type !== 'tool-call') return fields.text
  if (typeof fields.delta === 'string') return fields.delta
  return arrayValues(fields.content).map(textOf).join('')
}

function sessionIdOf(agent: unknown): string | undefined {
  const data = record(agent)
  return stringValue(record(data?.session)?.id ?? data?.id)
}

function deleteOldest(items: Set<string> | Map<string, unknown>): void {
  // Callers apply capacity bounds before evicting, so a first key always exists.
  const [first] = items.keys()
  items.delete(first)
}

function readLogLevel(value: unknown): LiveConfig['logLevel'] {
  return value === 'DEBUG' || value === 'WARN' ? value : 'INFO'
}

function logger(ctx: BridgeContext, level: () => LiveConfig['logLevel']) {
  const warn = (message: string) => {
    const text = `[feishu-bridge] ${message}`
    const host = hostService(ctx, 'logger', 'warn')
    if (host) host.warn(text)
    else {
      const legacy = hostService(ctx, 'logger', 'error')
      if (legacy) legacy.error(text)
      else console.warn(text)
    }
  }
  return {
    info: (message: string) => {
      if (level() !== 'WARN') (hostService(ctx, 'logger', 'info') ?? console).info(`[feishu-bridge] ${message}`)
    },
    warn,
    error: warn,
  }
}

/** Decode a reasoning delta for callers of the legacy bridge utility. */
export function reasoningOf(chunk: unknown): string {
  const fields = record(chunk)
  return fields?.type === 'reasoning-delta' ? stringValue(fields.text) || stringValue(fields.delta) || '' : ''
}
