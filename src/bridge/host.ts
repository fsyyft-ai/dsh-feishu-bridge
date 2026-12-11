/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

/** Cordis services consumed by the bridge, with lookup at call time. */
export interface BridgeContext {
  workspaceRegistry?: unknown
  sessionController?: unknown
  logger?: unknown
  get(name: string): unknown
}

/** Bridge configuration accepts plain values and Cordis volatile values. */
export type BridgeConfig = Partial<Record<
  'appId' | 'appSecret' | 'allowOpenIds' | 'domain' | 'logLevel' | 'ackEmoji' | 'reactionEmoji' | 'doneEmoji' |
  'enableFeishuCard' | 'groupReplyAll' | 'injectSender' | 'progressStyle' | 'progressVisibleLimit' | 'compactTimeoutSeconds' |
  'startupNotification' | 'startupFooterMarkdown' | 'replyFooterTemplate' | 'groupQuestionNotifications' | 'groupFailureNotifications',
  unknown
>>

export type PromptPart =
  | { type: 'text'; text: string }
  | { type: 'image'; name: string; mediaType: string; data: string }
  | { type: 'file'; receiptId: string }

export interface SessionListItem {
  sessionId: string | number
  cwd?: string
  origin?: string
  parentSessionId?: string
  blank?: boolean
  title?: string
  updatedAt?: unknown
  projections?: { values?: { title?: unknown; sessionTitle?: unknown } }
}

interface WorkspaceListItem {
  id: string | number
  title?: string
  path?: string
  sessionIds?: Iterable<string | number>
}

export interface Agent {
  id?: string
  status?: string
  session?: {
    id?: string
    cwd?: string
    header?: { origin?: string; title?: string }
    seq?: number
    snapshotEvents?(fromSeq: number, toSeqExclusive: number): readonly unknown[]
  }
  model?: { current(): ModelSelection | undefined; select(selection: ModelSelection): void }
  send?(message: SteeringMessage, target: 'next-step', wakeup: false): void
  inbox?: { remove(messageId: string): boolean }
}

export interface SteeringMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly [{ readonly type: 'text'; readonly text: string }]
  readonly source: { readonly kind: 'user'; readonly rpcId: string }
}

export interface ModelSelection {
  provider: string
  model: string
}

export interface ModelCatalog {
  groups: readonly { id: string; name: string; models: readonly { id: string; name: string }[] }[]
}

type QuestionAgent = import('../questions/types.js').QuestionAgent
type QuestionAnswer = import('../questions/types.js').QuestionAnswer
type QuestionProjection = import('../questions/types.js').QuestionProjection

interface HostServiceMethods {
  configEditor: {
    edit(entry: object, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
  }
  userQuestions: { answer(agent: QuestionAgent, callId: string, answer: QuestionAnswer): boolean }
  sessionProjections: {
    snapshot(session: unknown, keys: ['conversationContinuation']): { values?: { conversationContinuation?: number | null } } | undefined
    snapshot(session: QuestionAgent['session'], keys: ['userQuestions']): { values?: { userQuestions?: QuestionProjection } } | undefined
    snapshot(session: unknown, keys: ['title']): { values?: { title?: unknown } } | undefined
    onChanged(listener: (session: unknown, key: string) => void): () => void
  }
  workspaceRegistry: { list(): Iterable<WorkspaceListItem> }
  llm: {
    listModels(provider: string): Promise<readonly { id: string }[]>
    resolveCallConfig(selection: ModelSelection): Promise<unknown>
  }
  modelController: { catalog(): Promise<ModelCatalog> }
  sessionController: {
    create(request: { workspaceId?: string; cwd?: string }): Promise<{ sessionId?: string; agent?: Agent }>
    rename(request: { sessionId: string; title: string }): Promise<{ title: string; seq: number }>
    modelCatalog(): Promise<ModelCatalog>
    list(request: Record<string, never>, signal: AbortSignal): Promise<{ items: SessionListItem[] } | SessionListItem[] | undefined>
    prompt(request: { sessionId: string; requestId: string; content: PromptPart[]; mode: 'queue'; clientTimeZone: string }, signal: AbortSignal): Promise<unknown>
    cancel(request: { sessionId: string }): { accepted: true }
    state(request: { sessionId: string }, signal: AbortSignal): Promise<{ pendingInput: readonly string[] }>
  }
  agents: {
    get(sessionId: string): Agent | undefined
    turnBoundaryOf(session: NonNullable<Agent['session']>): { openTurnStartSeq: number | null; lastTurn: number }
  }
  fileUploads: {
    resolveAgent(sessionId: string): Agent | Promise<Agent>
    uploadStream(request: { sessionId: string; data: AsyncIterable<Uint8Array>; name: string; signal: AbortSignal }): Promise<{ receiptId: string }>
  }
  sessions: { flush(session: Agent['session']): Promise<unknown> }
  commands: { execute(agent: Agent, text: string, args: [], signal: AbortSignal): Promise<{ result?: { kind?: string; text?: string } } | undefined> }
  sessionQuery: { listSessions(signal: AbortSignal): Promise<Array<{ header: { id: string; cwd?: string; origin?: string; title?: string }; updatedAt?: unknown }>> }
  attachments: {
    readFileStream(attachment: Attachment, signal: AbortSignal): AsyncIterable<Uint8Array>
    readImage(attachment: Attachment, signal: AbortSignal): Promise<{ data: string }>
  }
  logger: { info(message: string): void; warn(message: string): void; error(message: string): void }
}

export type Attachment = Record<string, unknown> & { name?: string }

export function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

// At the external boundary we only read properties, including prototype methods.
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

/** Verify the required method on a live service before calling its DSH contract. */
function supports<S extends keyof HostServiceMethods, M extends keyof HostServiceMethods[S]>(
  value: unknown, method: M,
): value is Pick<HostServiceMethods[S], M> {
  return typeof method === 'string' && typeof record(value)?.[method] === 'function'
}

export function hostService<S extends keyof HostServiceMethods, M extends keyof HostServiceMethods[S]>(
  ctx: BridgeContext, service: S, method: M,
): Pick<HostServiceMethods[S], M> | undefined {
  let value: unknown
  switch (service) {
    case 'workspaceRegistry': value = ctx.workspaceRegistry; break
    case 'sessionController': value = ctx.sessionController; break
    case 'logger': value = ctx.logger; break
    default: value = ctx.get(service)
  }
  return supports<S, M>(value, method) ? value : undefined
}

/** Prefer the dedicated model controller and retain support for the older session controller. */
export function modelCatalogReader(ctx: BridgeContext): (() => Promise<ModelCatalog>) | undefined {
  const models = hostService(ctx, 'modelController', 'catalog')
  if (models) return models.catalog.bind(models)
  const sessions = hostService(ctx, 'sessionController', 'modelCatalog')
  return sessions?.modelCatalog.bind(sessions)
}

export function requiredHostService<S extends keyof HostServiceMethods, M extends keyof HostServiceMethods[S]>(
  ctx: BridgeContext, service: S, method: M,
): Pick<HostServiceMethods[S], M> {
  const value = hostService(ctx, service, method)
  if (!value) throw new Error(`当前 DSH 没有 ${service}.${String(method)} 服务`)
  return value
}

/** Preserve the Host's shared ordering between model selection and image admission when exposed. */
export async function serializeModelSelection<T>(ctx: BridgeContext, agent: Agent, select: () => Promise<T>): Promise<T> {
  const admission = record(record(ctx.sessionController)?.agents)
  if (typeof admission?.serializeImageAdmission === 'function') return admission.serializeImageAdmission(agent, select)
  return select()
}

export function readValue(value: unknown): unknown {
  const object = record(value)
  return typeof object?.get === 'function' ? object.get() : value
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

export function arrayValues(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function errorMessage(error: unknown): string {
  return String(record(error)?.message ?? error)
}

export function errorCode(error: unknown, fallback: string): number | string {
  return numberValue(record(error)?.code) ?? fallback
}
