// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client as LarkClient, WSClient as LarkSocket } from '@larksuiteoapi/node-sdk'

import { createProgress, updateProgress, resultCard, resultDeliveryChunks } from './transport/cards.js'
import { splitTables } from './transport/table-chunks.js'
import type { ProgressModel, ProgressPayload } from './transport/cards.js'
import { cardDisplayPaths } from './transport/card-display.js'
import { displayPathProjection, displayPathText } from './display-path.js'
import { formatReplyFooter } from './reply-footer.js'

type SdkModule = typeof import('@larksuiteoapi/node-sdk')
type SdkIm = LarkClient['im']['v1']
type SdkCard = LarkClient['cardkit']['v1']['card']
type Im = {
  message: Pick<SdkIm['message'], 'create' | 'reply' | 'patch'>
  messageReaction: Pick<SdkIm['messageReaction'], 'create' | 'delete'>
  messageResource: Pick<SdkIm['messageResource'], 'get'>
  image: Pick<SdkIm['image'], 'create'>
  file: Pick<SdkIm['file'], 'create'>
}
export interface FeishuClient {
  im: { v1: Im } | Im
  cardkit: { v1: { card: Pick<SdkCard, 'create' | 'update' | 'batchUpdate'> } }
  request?: LarkClient['request']
}

export interface FeishuConnectionStatus {
  state: string
  online: boolean
  lastConnectTime?: number
  nextConnectTime?: number
  reconnectAttempts?: number
}
export interface FeishuConnection {
  client: FeishuClient
  getConnectionStatus(): FeishuConnectionStatus
  stop(): Promise<void>
}

type EventHandlers = Record<string, (event: unknown) => Promise<unknown>>
interface Dispatcher { register(events: EventHandlers): Dispatcher }
interface Socket {
  start(input: { eventDispatcher: Dispatcher }): Promise<void> | void
  close?(input: { force: boolean }): Promise<void> | void
  getConnectionStatus?(): Omit<FeishuConnectionStatus, 'online'>
}
export interface FeishuSdk {
  Client: new (options: ConstructorParameters<typeof LarkClient>[0]) => FeishuClient
  EventDispatcher: new (options: object) => Dispatcher
  WSClient: new (options: ConstructorParameters<typeof LarkSocket>[0]) => Socket
  Domain: Pick<SdkModule['Domain'], 'Lark' | 'Feishu'>
  AppType: Pick<SdkModule['AppType'], 'SelfBuild'>
  LoggerLevel: Pick<SdkModule['LoggerLevel'], 'warn'>
}

type NoticeKind = 'bot-added' | 'p2p-entered'
type TraceMessage = (entry: Record<string, unknown>) => void
interface ConnectOptions {
  appId: string
  appSecret: string
  domain?: string
  onMessage(event: FeishuEvent): unknown
  onNotice?(event: FeishuNotice): unknown
  onAction?(event: FeishuAction): unknown
  log?: Pick<Console, 'info' | 'error'>
  traceMessage?: () => TraceMessage | undefined
  sdk?: FeishuSdk
}

type StartingConnection = Omit<FeishuConnection, 'client'> & { client?: FeishuClient }
const connectionHandles = new WeakMap<object, StartingConnection>()
const stoppedClients = new WeakSet<object>()
export function stopSending(client?: FeishuClient | null) {
  if (client) stoppedClients.add(client)
}
function assertActive(client: FeishuClient) {
  if (stoppedClients.has(client)) throw new Error('飞书连接已停止')
}

const credentialField = /^(?:.*authorization|cookie|setcookie|credentials?|auth|[a-z]*(?:token|secret|passwor[d])|apikey|encryptkey|appticket|clientassertion|privatekey|signature)$/i
const isCredentialField = (key: string) => credentialField.test(key.replace(/[-_]/g, ''))
const redacted = '[redacted]'

function traceSnapshot(value: unknown, redactSecret: (text: string) => string, ancestors: WeakSet<object>, depth = 0): unknown {
  if (depth > 64) return '[depth limit]'
  const snapshot = (item: unknown) => traceSnapshot(item, redactSecret, ancestors, depth + 1)
  if (typeof value === 'string') {
    if (/^\s*(?:\{|\[|")/.test(value)) {
      let parsed: unknown
      try { parsed = JSON.parse(value) } catch { /* Plain message text. */ }
      if (parsed !== undefined) return JSON.stringify(snapshot(parsed))
    }
    return redactSecret(value)
  }
  if (typeof value === 'bigint') return redactSecret(String(value))
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (!value || typeof value !== 'object') return value
  const data = fields(value)
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || isBinaryStream(value)
    || typeof data.getReadableStream === 'function' || (data.type === 'Buffer' && Array.isArray(data.data))) return '[binary]'
  if (ancestors.has(value)) return '[circular]'
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return value.map(snapshot)
    return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value)).flatMap(([key, descriptor]) => {
      if (!descriptor.enumerable || !('value' in descriptor) || ['headers', 'stack'].includes(key.toLowerCase())) return []
      return [[redactSecret(key), isCredentialField(key) ? redacted : snapshot(descriptor.value)]]
    }))
  } finally {
    ancestors.delete(value)
  }
}

function createTraceEmitter(getTrace: NonNullable<ConnectOptions['traceMessage']>, appSecret: string) {
  const redactSecret = (text: string) => appSecret ? text.replaceAll(appSecret, () => redacted) : text
  return (entry: () => Record<string, unknown>) => {
    try {
      const trace = getTrace()
      if (!trace) return
      const result = trace(fields(traceSnapshot(entry(), redactSecret, new WeakSet())))
      // A callback typed as void can still return a promise at runtime.
      if (result !== undefined) void Promise.resolve(result).catch(() => {})
    } catch { /* Debug tracing cannot affect delivery. */ }
  }
}

type TraceEmitter = ReturnType<typeof createTraceEmitter>
let traceRequestId = 0
function traceClient(client: FeishuClient, emit: TraceEmitter) {
  function wrap<T extends object, K extends keyof T>(api: T, key: K, operation: string) {
    const method = api[key]
    if (typeof method !== 'function') return
    const wrapped = new Proxy(method, {
      apply(target, receiver, args) {
        const base = { direction: 'outbound', operation, requestId: ++traceRequestId }
        emit(() => {
          const { data, path, params, method, url } = fields(args[0])
          return { ...base, phase: 'attempt', request: {
            method, url: typeof url === 'string' ? url.split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/]+/i, '') : undefined, path, params, data,
          } }
        })
        const settled = (outcome: 'resolved' | 'rejected', value: unknown) => emit(() => {
          const result = fields(value)
          const http = outcome === 'rejected' ? fields(result.response) : result
          const httpStatus = http.status ?? result.status ?? result.statusCode
          const isHttpResponse = outcome === 'rejected' || (typeof http.status === 'number' && 'config' in http)
          const response = isHttpResponse ? http.data : value
          return { ...base, phase: 'result', outcome, httpStatus, code: fields(response).code ?? result.code, response }
        })
        let result: unknown
        try {
          result = Reflect.apply(target, receiver, args)
        } catch (error) {
          settled('rejected', error)
          throw error
        }
        const observe = async () => {
          try { settled('resolved', await result) } catch (error) { settled('rejected', error) }
        }
        void observe()
        return result
      },
    })
    Reflect.set(api, key, wrapped)
  }
  const sdkIm = im(client)
  wrap(sdkIm.message, 'create', 'im.message.create')
  wrap(sdkIm.message, 'reply', 'im.message.reply')
  wrap(sdkIm.message, 'patch', 'im.message.patch')
  wrap(sdkIm.messageReaction, 'create', 'im.messageReaction.create')
  wrap(sdkIm.messageReaction, 'delete', 'im.messageReaction.delete')
  wrap(sdkIm.messageResource, 'get', 'im.messageResource.get')
  wrap(sdkIm.image, 'create', 'im.image.create')
  wrap(sdkIm.file, 'create', 'im.file.create')
  const cards = client.cardkit.v1.card
  wrap(cards, 'create', 'cardkit.card.create')
  wrap(cards, 'update', 'cardkit.card.update')
  wrap(cards, 'batchUpdate', 'cardkit.card.batchUpdate')
  wrap(client, 'request', 'client.request')
}

const GLOBAL_CONNECTION = '__feishuBridgeConnection'
const connections = globalThis as typeof globalThis & { [GLOBAL_CONNECTION]?: StartingConnection }
export async function connectFeishu({ appId, appSecret, domain, onMessage, onNotice, onAction, log = console, sdk, traceMessage }: ConnectOptions): Promise<FeishuConnection> {
  // Reserve ownership before the first await so concurrent reconnects cannot both win.
  const previous = connections[GLOBAL_CONNECTION]
  let active = true
  let ws: Socket | undefined
  let stopPromise: Promise<void> | undefined
  const started = Promise.withResolvers<void>()
  const ownsConnection = () => active && connections[GLOBAL_CONNECTION] === handle
  const handle: StartingConnection = {
    client: undefined,
    getConnectionStatus() {
      const status = ws?.getConnectionStatus?.() ?? { state: active ? 'connecting' : 'stopped' }
      return { ...status, state: active ? status.state : 'stopped', online: active && status.state === 'connected' }
    },
    stop() {
      if (stopPromise) return stopPromise
      active = false
      stopSending(handle.client)
      ws?.close?.({ force: true })
      if (connections[GLOBAL_CONNECTION] === handle) connections[GLOBAL_CONNECTION] = undefined
      stopPromise = started.promise.then(() => ws?.close?.({ force: true }))
      return stopPromise
    },
  }
  connections[GLOBAL_CONNECTION] = handle
  try {
    await previous?.stop()
    if (!active) throw new Error('飞书连接已被后续连接替代')
    const lark: FeishuSdk = sdk ?? await import('@larksuiteoapi/node-sdk')
    if (!active) throw new Error('飞书连接已停止')
    const base = { appId, appSecret, domain: domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu }
    const client = new lark.Client({ ...base, appType: lark.AppType.SelfBuild })
    const emit = traceMessage && createTraceEmitter(traceMessage, appSecret)
    if (emit) traceClient(client, emit)
    const notice = async (kind: NoticeKind, operation: string, event: unknown) => {
      if (!ownsConnection()) return
      emit?.(() => ({ direction: 'inbound', operation, event }))
      try {
        await onNotice?.(normalizeNotice(kind, event))
      } catch (error) {
        log.error(`飞书事件处理失败: ${errorMessage(error)}`)
      }
    }
    const dispatcher = new lark.EventDispatcher({}).register({
      'im.message.receive_v1': async event => {
        if (!ownsConnection()) return
        emit?.(() => ({ direction: 'inbound', operation: 'im.message.receive_v1', event }))
        try {
          await onMessage(normalizeEvent(event))
        } catch (error) {
          log.error(`飞书消息处理失败: ${errorMessage(error)}`)
        }
      },
      'card.action.trigger': async event => {
        if (!ownsConnection()) return {}
        const operation = 'card.action.trigger'
        emit?.(() => ({ direction: 'inbound', operation, event }))
        let response: unknown = {}
        try {
          response = callbackDisplayPaths((await onAction?.(normalizeAction(event))) ?? {})
        } catch (error) {
          log.error(`飞书卡片处理失败: ${errorMessage(error)}`)
        }
        emit?.(() => ({ direction: 'outbound', operation, phase: 'result', response }))
        return response
      },
      'im.chat.member.bot.added_v1': event => notice('bot-added', 'im.chat.member.bot.added_v1', event),
      'im.chat.access_event.bot_p2p_chat_entered_v1': event => notice('p2p-entered', 'im.chat.access_event.bot_p2p_chat_entered_v1', event),
    })
    ws = new lark.WSClient({ ...base, loggerLevel: lark.LoggerLevel.warn })
    handle.client = client
    connectionHandles.set(client, handle)
    await ws.start({ eventDispatcher: dispatcher })
    if (!ownsConnection()) throw new Error('飞书连接已停止')
    log.info(`飞书长连接已启动，状态: ${handle.getConnectionStatus().state}`)
    started.resolve()
    return handle as FeishuConnection
  } catch (error) {
    started.resolve()
    await handle.stop()
    throw error
  }
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
export function getConnectionStatus(connection: FeishuConnection | FeishuClient | StartingConnection | null | undefined = connections[GLOBAL_CONNECTION]): FeishuConnectionStatus {
  const handle = connectionHandles.get(connection as object) ?? connection
  return (handle as StartingConnection | undefined)?.getConnectionStatus?.() ?? { state: 'stopped', online: false }
}

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}
function callbackDisplayPaths(value: unknown): unknown {
  const response = fields(value)
  const toast = fields(response.toast)
  const card = fields(response.card)
  const content = typeof toast.content === 'string' ? displayPathText(toast.content) : undefined
  const withToast = content !== undefined && content !== toast.content ? { ...response, toast: { ...toast, content } } : value
  return card.type === 'raw' ? { ...fields(withToast), card: { ...card, data: cardDisplayPaths(card.data) } } : withToast
}
function bodyOf(event: unknown) { return fields(fields(event).event ?? event) }
function stringField(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined }

export interface FeishuAction {
  openId: string
  chatId: string
  messageId: string
  sourceMessageId: string
  chatType?: 'p2p' | 'group'
  value: Record<string, string | boolean | number>
  option?: string
  formValue?: Record<string, string | (string | null)[]>
}

function normalizeFormValue(raw: unknown): FeishuAction['formValue'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const formValue: NonNullable<FeishuAction['formValue']> = {}
  for (const [key, item] of Object.entries(raw).slice(0, 40)) {
    if (key !== 'plan_feedback' && !/^q\d+_(choice|custom)$/.test(key)) continue
    if (typeof item === 'string') formValue[key] = item.slice(0, 8001)
    else if (Array.isArray(item)) {
      formValue[key] = item.slice(0, 101).map(choice => typeof choice === 'string' ? choice.slice(0, 200) : null)
    }
  }
  return formValue
}

export function normalizeAction(event: unknown): FeishuAction {
  const body = bodyOf(event)
  const scalar = (value: unknown) => stringField(value)?.slice(0, 2048) ?? ''
  const value: FeishuAction['value'] = {}
  // Only accept bounded own scalar fields. Identity comes from operator and context.
  const action = fields(body.action)
  const raw = action.value
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, item] of Object.entries(raw).slice(0, 32)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key) || key.length > 80) continue
      if (typeof item === 'string') value[key] = scalar(item)
      else if (typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) value[key] = item
    }
  }
  const context = fields(body.context)
  const messageId = scalar(context.open_message_id ?? body.open_message_id)
  const actionEvent: FeishuAction = {
    openId: scalar(fields(body.operator).open_id), chatId: scalar(context.open_chat_id ?? body.open_chat_id),
    messageId, sourceMessageId: messageId, value,
  }
  const chatType = context.chat_type ?? body.chat_type
  if (chatType === 'p2p' || chatType === 'group') actionEvent.chatType = chatType
  if (action.tag === 'select_static' && typeof action.option === 'string') actionEvent.option = scalar(action.option)
  const formValue = normalizeFormValue(action.form_value)
  if (formValue) actionEvent.formValue = formValue
  return actionEvent
}

export interface FeishuNotice {
  kind: NoticeKind
  chatId: string
  openId: string
  userId: string
  unionId: string
  name: string
}
export function normalizeNotice(kind: NoticeKind, event: unknown): FeishuNotice {
  const body = bodyOf(event)
  const operator = fields(body.operator_id ?? body.operator)
  return {
    kind, chatId: stringField(body.chat_id) ?? '', openId: stringField(operator.open_id) ?? '',
    userId: stringField(operator.user_id) ?? '', unionId: stringField(operator.union_id) ?? '', name: stringField(body.name) ?? '',
  }
}

export interface FeishuEvent {
  messageId?: string
  chatId?: string
  chatType?: string
  messageType?: string
  content: unknown
  mentions: unknown[]
  openId: string
  userId: string
  unionId: string
  senderType: string
}
export function normalizeEvent(event: unknown): FeishuEvent {
  const body = bodyOf(event)
  const message = fields(body.message)
  const sender = fields(body.sender)
  const senderId = fields(sender.sender_id)
  return {
    messageId: stringField(message.message_id), chatId: stringField(message.chat_id),
    chatType: stringField(message.chat_type), messageType: stringField(message.message_type),
    content: parseContent(message.content), mentions: Array.isArray(message.mentions) ? message.mentions : [],
    openId: stringField(senderId.open_id) ?? '', userId: stringField(senderId.user_id) ?? '',
    unionId: stringField(senderId.union_id) ?? '', senderType: stringField(sender.sender_type) ?? '',
  }
}

function parseContent(raw: unknown): unknown {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw))
  } catch {
    return { text: String(raw) }
  }
}

export function messageText(event: Pick<FeishuEvent, 'content' | 'messageType'>): string {
  const content = fields(event.content)
  if (typeof content.text === 'string') return stripMentions(content.text)
  if (event.messageType === 'post') return stripMentions(postText(content))
  return ''
}

function postText(content: Record<string, unknown>) {
  const rows: unknown[] = Array.isArray(content.content) ? content.content : []
  const parts: unknown[] = [content.title]
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    parts.push(row.map(fields).filter(item => item.tag === 'text' || item.tag === 'a').map(item => item.text || item.href || '').join(''))
  }
  return parts.filter(Boolean).join('\n')
}

export function imageKeys(event: Pick<FeishuEvent, 'content' | 'messageType'>): string[] {
  const keys: string[] = []
  const content = fields(event.content)
  if (event.messageType === 'image' && typeof content.image_key === 'string' && content.image_key) keys.push(content.image_key)
  const rows: unknown[] = Array.isArray(content.content) ? content.content : []
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    for (const item of row.map(fields)) if (item.tag === 'img' && typeof item.image_key === 'string' && item.image_key) keys.push(item.image_key)
  }
  return keys
}

export function fileRef(event: Pick<FeishuEvent, 'content' | 'messageType'>) {
  if (event.messageType !== 'file') return undefined
  const content = fields(event.content)
  const fileKey = stringField(content.file_key)
  if (!fileKey) return undefined
  return { fileKey, fileName: stringField(content.file_name) || 'attachment' }
}

function stripMentions(text: string) {
  return text.replace(/@_user_\d+/g, '').replace(/<at[^>]*>.*?<\/at>/g, '').trim()
}

type DeliveryKey = string | number | boolean | bigint | symbol
export interface DeliveryOptions {
  tableProgress?: { sent: string[]; rejected: string[] }
  saveTableProgress?: () => Promise<void>
  deliveryKey?: DeliveryKey
  footerData?: unknown
  footerText?: string
  displayPathVersion?: 1
  isActive?: () => boolean
}
type Delivery = DeliveryKey | DeliveryOptions | null | undefined
function deliveryOptions(delivery: Delivery): DeliveryOptions {
  if (typeof delivery === 'object') return delivery ?? {}
  return { deliveryKey: delivery }
}
function assertDelivery(client: FeishuClient, options?: DeliveryOptions) {
  assertActive(client)
  if (options?.isActive && !options.isActive()) throw new Error('DELIVERY_REVOKED')
}

function assertOpenId(openId: string) {
  if (!/^ou_[A-Za-z0-9]+$/.test(openId)) throw permanentError('INVALID_OPEN_ID', 'INVALID_OPEN_ID')
}

async function sendInteractiveCard(client: FeishuClient, receiverType: 'open_id' | 'chat_id', receiverId: string, card: unknown, uuid: string, operation: string) {
  assertActive(client)
  if (receiverType === 'open_id') assertOpenId(receiverId)
  return checkResponse(await im(client).message.create({
    params: { receive_id_type: receiverType },
    data: { receive_id: receiverId, msg_type: 'interactive', content: serializeDisplayCard(card), uuid },
  }), operation)
}

export function sendStartupPrivate(client: FeishuClient, openId: string, card: unknown, uuid: string) {
  return sendInteractiveCard(client, 'open_id', openId, card, uuid, '发送启动通知')
}

export function sendQuestionPrivate(client: FeishuClient, openId: string, card: unknown, uuid: string = randomUUID()) {
  return sendInteractiveCard(client, 'open_id', openId, card, uuid, '发送待答卡片')
}

export function sendQuestionCard(client: FeishuClient, chatId: string, card: unknown, uuid: string = randomUUID()) {
  return sendInteractiveCard(client, 'chat_id', chatId, card, uuid, '发送待答卡片')
}

export interface ApprovalNoticeRequest {
  uuid: string
  signal: AbortSignal
}

/** Send a short approval notice privately to the original request sender. */
export async function sendApprovalNotice(client: FeishuClient, openId: string, text: string, options?: ApprovalNoticeRequest) {
  return sendPrivateApproval(client, openId, 'text', JSON.stringify({ text: displayPathText(text) }), options)
}

/** 向本轮发起人私发审批卡，发送时遵循本次请求的取消信号。 */
export async function sendApprovalCard(client: FeishuClient, openId: string, card: unknown, options: ApprovalNoticeRequest) {
  return sendPrivateApproval(client, openId, 'interactive', serializeDisplayCard(card), options)
}

/** 关闭已有审批卡。长连已停用时，仍可用原卡所属应用提交终态。 */
export async function closeApprovalCard(client: FeishuClient, messageId: string, card: unknown) {
  const data = { content: serializeDisplayCard(card) }
  const response = client.request
    ? await client.request<Awaited<ReturnType<SdkIm['message']['patch']>>>({
      method: 'PATCH', url: `open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, data, signal: AbortSignal.timeout(8000),
    })
    : await im(client).message.patch({ path: { message_id: messageId }, data })
  return checkResponse(response, '关闭审批卡片')
}

async function sendPrivateApproval(client: FeishuClient, openId: string, messageType: 'text' | 'interactive', content: string, options?: ApprovalNoticeRequest) {
  assertActive(client)
  assertOpenId(openId)
  options?.signal.throwIfAborted()
  const request = {
    params: { receive_id_type: 'open_id' },
    data: { receive_id: openId, msg_type: messageType, content, uuid: options?.uuid ?? randomUUID() },
  } as const
  // The generated message.create wrapper discards AbortSignal. Client.request forwards it to Axios.
  const response = client.request
    ? await client.request<Awaited<ReturnType<SdkIm['message']['create']>>>({ method: 'POST', url: 'open-apis/im/v1/messages', ...request, signal: options?.signal })
    : await im(client).message.create(request)
  return checkResponse(response, messageType === 'interactive' ? '发送审批卡片' : '发送审批通知')
}

export async function sendTextToChat(client: FeishuClient, chatId: string, text: unknown) {
  const responses = []
  for (const chunk of textChunks(displayPathText(String(text)))) {
    assertActive(client)
    responses.push(checkResponse(await im(client).message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text: chunk }) },
    }), '发送文本'))
  }
  return responses
}

export async function replyText(client: FeishuClient, messageId: string, text: unknown, deliveryKey?: Delivery) {
  const responses = []
  const options = deliveryOptions(deliveryKey)
  const legacy = needsLegacyChunks(options)
  const answer = String(text)
  // Text messages interpret Feishu mention tags even though the signature is plain text.
  const footer = options.footerText === undefined ? resultFooter(options)
    : options.footerText.replace(/<(?=\/?at(?:\s|>))/gi, '＜')
  const signature = footer ? '\n\n────────\n' + footer : ''
  const content = answer + signature
  const display = legacy ? content : displayPathText(content)
  const project = legacy ? displayPathProjection(content) : undefined
  const sourceFingerprint = content === display ? undefined : sha256(content)
  const chunks = !legacy && options.footerText
    ? textChunksWithSignature(displayPathText(answer), displayPathText(signature)) : textChunks(display)
  let start = 0
  for (const [index, chunk] of chunks.entries()) {
    const end = start + chunk.length
    const visible = project ? project(start, end) : chunk
    start = end
    if (!visible) continue
    const uuid = deliveryUuid(options.deliveryKey, key => ['text', key, messageId, index, chunk, ...(sourceFingerprint ? [sourceFingerprint] : [])])
    responses.push(await sendTextReply(client, messageId, visible, uuid, options))
  }
  return responses
}

/** 新签名整体留在末段，必要时单独占用一个文本消息。 */
function textChunksWithSignature(answer: string, signature: string) {
  const chunks = textChunks(answer)
  const tail = textChunks((chunks.at(-1) ?? '') + signature)
  if (tail.length === 1 && chunks.length) chunks[chunks.length - 1] = tail[0]
  else chunks.push(...textChunks(signature))
  return chunks
}

function resultFooter(options: DeliveryOptions) {
  return options.footerText ?? (options.footerData ? formatReplyFooter(options.footerData, 'legacy') : '')
}

function needsLegacyChunks(options: DeliveryOptions) {
  // A result persisted before v1 may have delivered some chunks before the upgrade.
  return options.deliveryKey !== undefined && options.displayPathVersion === undefined
}

async function sendTextReply(client: FeishuClient, messageId: string, text: string, uuid: string, options: DeliveryOptions) {
  assertDelivery(client, options)
  return checkResponse(await im(client).message.reply({
    path: { message_id: messageId }, data: { msg_type: 'text', content: JSON.stringify({ text }), uuid },
  }), '回复文本')
}

export function replyPreparedText(client: FeishuClient, messageId: string, text: string, options: DeliveryOptions) {
  // Native delivery has already normalized and split the full text. Keep any carried-over URL literal.
  const uuid = deliveryUuid(options.deliveryKey, key => ['text', key, messageId, 0, text])
  return sendTextReply(client, messageId, text, uuid, options)
}

// Bound the encoded JSON as well as Unicode text and preserve surrogate pairs.
export function textChunks(text: string) {
  const chunks: string[] = []
  let chunk = '', size = 0
  for (const char of String(text)) {
    const bytes = Buffer.byteLength(JSON.stringify(char)) - 2
    if (size + bytes > 8000) {
      chunks.push(chunk)
      chunk = ''
      size = 0
    }
    chunk += char
    size += bytes
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

export async function addReaction(client: FeishuClient, messageId: string, emojiType: string) {
  assertActive(client)
  const response = checkResponse(await im(client).messageReaction.create({
    path: { message_id: messageId }, data: { reaction_type: { emoji_type: emojiType } },
  }), '添加表情')
  const id = response.data?.reaction_id
  if (!id) throw new Error('飞书没有返回 reaction_id')
  return id
}

export async function deleteReaction(client: FeishuClient, messageId: string, reactionId?: string | null) {
  if (!reactionId) return
  assertActive(client)
  return checkResponse(await im(client).messageReaction.delete({
    path: { message_id: messageId, reaction_id: reactionId },
  }), '删除表情')
}

function permanentError(message: string, code?: string | number) {
  return Object.assign(new Error(message), { permanent: true, code })
}

// Target references may repeat. Element definitions must be unique in their scope.
export function validateElementIds<T>(value: T): T {
  const definitions = new Set<string>()
  const visit = (node: unknown, path = ''): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${path}/${index}`))
      return
    }
    for (const [key, item] of Object.entries(node)) {
      if (key === 'element_ids') {
        if (!Array.isArray(item)) throw permanentError('卡片 element_ids 必须是数组')
        item.forEach(id => visit({ target_element_id: id }, path))
      }
      if (key === 'element_id' || key === 'target_element_id') {
        if (typeof item !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(item)) {
          throw permanentError('卡片 element_id 无效（需 1–20 位字母、数字、下划线，以字母开头）', 'INVALID_ELEMENT_ID')
        }
        const reference = key === 'target_element_id' || /\/params$/.test(path)
        if (!reference) {
          if (definitions.has(item)) throw permanentError(`卡片 element_id 重复: ${item}`, 'DUPLICATE_ELEMENT_ID')
          definitions.add(item)
        }
      }
      visit(item, `${path}/${key}`)
    }
  }
  visit(value)
  return value
}

type CardOperation = 'update' | 'batchUpdate'
interface CardDiagnostic { operation: `card.${CardOperation}`; code: number | 'CARD_REQUEST_REJECTED'; httpStatus?: number; permanent: true }
function cardErrorInfo(error: unknown, operation: CardOperation): CardDiagnostic | undefined {
  const info = fields(error)
  const response = fields(info.response)
  const rawCode = info.code ?? fields(response.data).code
  const code = Number(rawCode)
  const status = Number(info.status ?? info.statusCode ?? response.status)
  if (info.permanent || status === 400 || (Number.isFinite(code) && code !== 0 && ![2200, 429, 99991400, 99991401, 99991663].includes(code))) {
    // Never persist SDK messages, request bodies, URLs, headers or credentials.
    return { operation: `card.${operation}`, code: /^[0-9]+$/.test(String(info.code)) ? Number(info.code) : 'CARD_REQUEST_REJECTED', httpStatus: status || undefined, permanent: true }
  }
  return undefined
}

type UpdateRequest = NonNullable<Parameters<SdkCard['update']>[0]>
type BatchRequest = NonNullable<Parameters<SdkCard['batchUpdate']>[0]>
type CardBatch = { operation: 'update'; model: ProgressModel; request: UpdateRequest } | { operation?: 'batchUpdate'; model: ProgressModel; request: BatchRequest }
export interface ProgressCard {
  cardId: string
  messageId?: string
  sourceMessageId?: string
  sequence: number
  model: ProgressModel
  isActive?: () => boolean
  isMuted?: () => boolean
  pending?: Promise<unknown>
  unsent?: CardBatch
  lastError?: CardDiagnostic
  rejectedFingerprint?: string
  closed?: boolean
}

const serializeDisplayCard = (card: unknown) => JSON.stringify(cardDisplayPaths(validateElementIds(card)))
const snapshotPayload = (payload: ProgressPayload): ProgressPayload => payload == null ? payload : JSON.parse(JSON.stringify(payload)) as ProgressPayload

export async function openCard(client: FeishuClient, messageId: string, payload?: ProgressPayload, options?: DeliveryOptions): Promise<ProgressCard> {
  const captured = snapshotPayload(payload)
  assertDelivery(client, options)
  const initial = createProgress(captured)
  const created = checkResponse(await client.cardkit.v1.card.create({
    data: { type: 'card_json', data: JSON.stringify(validateElementIds(initial.json)) },
  }), '创建进度卡片')
  const cardId = created.data?.card_id
  if (!cardId) throw new Error('飞书没有返回卡片 ID')
  assertDelivery(client, options)
  const sent = checkResponse(await im(client).message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'interactive', content: JSON.stringify({ type: 'card', data: { card_id: cardId } }), uuid: randomUUID() },
  }), '发送进度卡片')
  return { cardId, messageId: sent.data?.message_id, sourceMessageId: messageId, sequence: 0, model: initial.model, isActive: options?.isActive }
}

function assertNotMuted(card: ProgressCard) {
  if (card.isMuted?.()) throw new Error('DELIVERY_REVOKED')
}
function enqueueCard<T>(client: FeishuClient, card: ProgressCard, operation: () => Promise<T>) {
  const result = (card.pending ?? Promise.resolve()).then(() => {
    assertNotMuted(card)
    assertDelivery(client, card)
    return operation()
  })
  card.pending = result.catch(() => {})
  return result
}

async function flushCardBatch(client: FeishuClient, card: ProgressCard) {
  const batch = card.unsent
  if (!batch) return
  assertDelivery(client, card)
  assertNotMuted(card)
  // Legacy persisted batches have no operation discriminator.
  const operation = batch.operation === 'update' ? 'update' : 'batchUpdate'
  const content = batch.operation === 'update' ? batch.request.data?.card?.data : batch.request.data?.actions
  try {
    // Restored cards cross the same validation boundary as new diffs.
    if (content === undefined) throw permanentError('进度卡片更新缺少请求正文')
    validateElementIds(JSON.parse(content))
    const api = client.cardkit.v1.card
    const response = batch.operation === 'update' ? await api.update(batch.request) : await api.batchUpdate(batch.request)
    const result = checkResponse(response, '更新进度卡片')
    card.model = batch.model
    card.unsent = undefined
    card.lastError = undefined
    card.rejectedFingerprint = undefined
    return result
  } catch (error) {
    const diagnostic = cardErrorInfo(error, operation)
    if (diagnostic) {
      card.unsent = undefined
      card.rejectedFingerprint = sha256(content ?? '')
      card.lastError = diagnostic
      throw permanentError(`进度卡片更新被拒绝: code=${diagnostic.code}, HTTP=${diagnostic.httpStatus ?? 'unknown'}`, diagnostic.code)
    }
    throw error
  }
}

async function writeCardContent(client: FeishuClient, card: ProgressCard, payload: ProgressPayload) {
  // A timed-out request may already have applied. Replay its sequence, UUID and actions first.
  await flushCardBatch(client, card)
  const next = updateProgress(card.model, payload)
  if (!next.json && !next.actions.length) {
    card.model = next.model
    return
  }
  const content = JSON.stringify(validateElementIds(next.json ?? next.actions))
  if (card.rejectedFingerprint === sha256(content)) {
    throw permanentError(`进度卡片相同请求已被永久拒绝: code=${card.lastError?.code ?? 'unknown'}`, card.lastError?.code)
  }
  const path = { card_id: card.cardId }
  const requestData = { sequence: ++card.sequence, uuid: randomUUID() }
  card.unsent = next.json
    ? { operation: 'update', model: next.model, request: { path, data: { ...requestData, card: { type: 'card_json', data: content } } } }
    : { operation: 'batchUpdate', model: next.model, request: { path, data: { ...requestData, actions: content } } }
  return flushCardBatch(client, card)
}

export function updateCard(client: FeishuClient, card: ProgressCard, payload?: ProgressPayload) {
  const captured = snapshotPayload(payload)
  return enqueueCard(client, card, () => writeCardContent(client, card, captured))
}

export function closeCard(client: FeishuClient, card: ProgressCard, payload?: ProgressPayload, summary?: string) {
  const captured = snapshotPayload(payload)
  const finalPayload = typeof captured === 'string'
    ? { thinking: captured, status: summary || '已完成', summary: summary || '已完成' }
    : { ...captured, status: captured?.status || summary || '已完成', summary: summary || captured?.summary || captured?.status || '已完成' }
  return enqueueCard(client, card, async () => {
    const result = await writeCardContent(client, card, finalPayload)
    card.closed = true
    return result
  })
}

export class MissingCardReceipt extends Error {}

export function navigationMessageId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new MissingCardReceipt('飞书没有返回导航消息 ID')
  return value.trim()
}

export function replyNavigation(client: FeishuClient, messageId: string, card: unknown, uuid: string = randomUUID()) {
  return sendCardReply(client, messageId, () => serializeDisplayCard(card), uuid)
}

async function sendCardReply(client: FeishuClient, messageId: string, content: () => string, uuid: string) {
  assertActive(client)
  return checkResponse(await im(client).message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'interactive', content: content(), uuid },
  }), '回复卡片')
}

export async function refreshNavigation(client: FeishuClient, cardMessageId: string, card: unknown) {
  assertActive(client)
  return checkResponse(await im(client).message.patch({
    path: { message_id: cardMessageId }, data: { content: serializeDisplayCard(card) },
  }), '更新导航卡片')
}

export interface WorkspaceNavigationDelivery {
  uuid: string
  cardId?: string
}

export async function replyWorkspaceNavigation(client: FeishuClient, messageId: string, card: unknown, delivery: WorkspaceNavigationDelivery = { uuid: randomUUID() }) {
  assertActive(client)
  if (!delivery.cardId) {
    const created = checkResponse(await client.cardkit.v1.card.create({
      data: { type: 'card_json', data: serializeDisplayCard(card) },
    }), '创建工作区导航卡片')
    if (!created.data?.card_id) throw new Error('飞书没有返回卡片 ID')
    delivery.cardId = created.data.card_id
  }

  assertActive(client)
  const cardId = delivery.cardId
  const sent = checkResponse(await im(client).message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'interactive', content: JSON.stringify({ type: 'card', data: { card_id: cardId } }), uuid: delivery.uuid },
  }), '回复工作区导航卡片')
  return { cardId, messageId: navigationMessageId(sent.data?.message_id) }
}

/** The caller advances the sequence per card before each attempt, including after a timeout. */
export async function updateWorkspaceNavigation(client: FeishuClient, cardId: string, card: unknown, sequence: number) {
  assertActive(client)
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError('卡片更新序号必须是正整数')
  return checkResponse(await client.cardkit.v1.card.update({
    path: { card_id: cardId },
    data: { sequence, uuid: randomUUID(), card: { type: 'card_json', data: serializeDisplayCard(card) } },
  }), '更新工作区导航卡片')
}

// 11310 covers several unrelated failures. The SDK may return a business
// response or throw an HTTP error with the actual reason nested in data.msg.
function tableLimit(error: unknown) {
  const info = fields(error)
  const data = fields(fields(info.response).data)
  const message = String(data.msg ?? info.message ?? info.msg)
  return /\bcard table number over limit\b/i.test(message) &&
    (String(data.code ?? info.code) === '11310' || /\bErrCode:\s*11310\b/i.test(message))
}

export async function replyResult(client: FeishuClient, messageId: string, text: unknown, deliveryKey?: Delivery) {
  const responses: Awaited<ReturnType<typeof sendCardReply>>[] = []
  const options = deliveryOptions(deliveryKey)
  const legacy = needsLegacyChunks(options)
  const source = String(text)
  const { chunks, changed } = resultDeliveryChunks(source, legacy)
  const footer = resultFooter(options)
  const displayedFooter = displayPathText(footer)
  const sourceFingerprint = changed ? sha256(source) : undefined
  const footerFingerprint = !legacy && footer !== displayedFooter ? sha256(footer) : undefined
  if (!chunks.length && footer) chunks.push({ original: '', display: '', index: 0 })
  const progress = options.tableProgress ?? { sent: [], rejected: [] }
  let tracking = chunks.some(chunk => chunk.child !== undefined) || progress.rejected.length > 0
  const confirmed = new Set(progress.sent)

  async function confirm(uuid: string) {
    confirmed.add(uuid)
    if (tracking) {
      progress.sent = [...confirmed]
      await options.saveTableProgress?.()
    }
  }

  async function deliver(body: string, signature: string, uuid: string, single = false): Promise<void> {
    assertDelivery(client, options)
    if (confirmed.has(uuid)) return
    if (!progress.rejected.includes(uuid)) {
      try {
        responses.push(await sendCardReply(client, messageId, () => JSON.stringify(validateElementIds(resultCard(body, signature))), uuid))
        return confirm(uuid)
      } catch (error) {
        if (!tableLimit(error)) throw error
        tracking = true
        progress.sent = [...confirmed]
        progress.rejected.push(uuid)
        await options.saveTableProgress?.()
      }
    }

    // Never retry the same rejected payload. Only this card can change shape.
    const parts = single ? [body] : splitTables(body, 1)
    if (parts.length > 1) {
      for (const [i, part] of parts.entries()) {
        await deliver(part, i === parts.length - 1 ? signature : '', deliveryUuid(uuid, key => [key, 'single', i, part]), true)
      }
      return
    }
    await deliverPlain(body, signature, uuid)
  }

  async function deliverPlain(body: string, signature: string, uuid: string) {
    const plain = (value: string) => value.replace(/<(?=\/?at(?:\s|>))/gi, '＜')
    const lines = textChunksWithSignature(plain(body), signature ? '\n\n────────\n' + plain(signature) : '')
    for (const [i, line] of lines.entries()) {
      const id = deliveryUuid(uuid, key => [key, 'plain', i, line])
      if (confirmed.has(id)) continue
      try {
        responses.push(await sendTextReply(client, messageId, line, id, options))
      } catch (error) {
        if (tableLimit(error)) throw permanentError('飞书拒收表格内容', 'CARD_TABLE_LIMIT')
        throw error
      }
      await confirm(id)
    }
  }

  for (const [position, chunk] of chunks.entries()) {
    const isLast = position === chunks.length - 1
    const finalFooter = isLast ? displayedFooter : ''
    if (!chunk.display && !finalFooter) continue
    const sourceFooter = isLast ? footer : ''
    const fingerprints = sourceFingerprint || (isLast && footerFingerprint) ? [sourceFingerprint, isLast ? footerFingerprint : undefined] : []
    const uuid = deliveryUuid(options.deliveryKey, key => [key, messageId, chunk.index, chunk.original, legacy ? sourceFooter : finalFooter, ...fingerprints])
    const id = chunk.child === undefined ? uuid : deliveryUuid(uuid, key => [key, 'table', chunk.child, chunk.display])
    if (chunk.plain) await deliverPlain(chunk.display, finalFooter, id)
    else await deliver(chunk.display, finalFooter, id)
  }
  return responses
}

export async function downloadResource(client: FeishuClient, messageId: string, fileKey: string, type: 'image' | 'file') {
  const response = await im(client).messageResource.get({
    path: { message_id: messageId, file_key: fileKey }, params: { type },
  })
  return readBinary(response)
}

function sha256(value: string | Uint8Array) { return createHash('sha256').update(value).digest('hex') }
function deliveryUuid(key: DeliveryKey | undefined, parts: (key: string) => unknown[]) {
  return key === undefined ? randomUUID() : sha256(JSON.stringify(parts(String(key)))).slice(0, 32)
}

async function sendAttachment(client: FeishuClient, messageId: string, bytes: Uint8Array, type: 'image' | 'file', fileName: string, options: DeliveryOptions) {
  assertDelivery(client, options)
  const dir = await mkdtemp(join(tmpdir(), 'feishu-bridge-'))
  try {
    const localName = fileName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    const file = join(dir, ['.', '..'].includes(localName) ? 'upload' : localName)
    await writeFile(file, bytes)
    assertDelivery(client, options)
    const stream = createReadStream(file)
    try {
      const asset = type === 'image'
        ? { image_key: uploadKey(await im(client).image.create({ data: { image_type: 'message', image: stream } }), 'image_key', '上传图片') }
        : { file_key: uploadKey(await im(client).file.create({ data: { file_type: 'stream', file_name: fileName, file: stream } }), 'file_key', '上传文件'), file_name: fileName }
      assertDelivery(client, options)
      const uuid = deliveryUuid(options.deliveryKey, key => [key, messageId, type, fileName, sha256(bytes)])
      return checkResponse(await im(client).message.reply({
        path: { message_id: messageId }, data: { msg_type: type, content: JSON.stringify(asset), uuid },
      }), type === 'image' ? '回复图片' : '回复文件')
    } finally {
      stream.destroy()
    }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}

export async function sendImage(client: FeishuClient, messageId: string, bytes: Uint8Array, name?: string, deliveryKey?: Delivery) {
  return sendAttachment(client, messageId, bytes, 'image', name || 'image.png', deliveryOptions(deliveryKey))
}

export async function sendFile(client: FeishuClient, messageId: string, bytes: Uint8Array, name?: string, deliveryKey?: Delivery) {
  return sendAttachment(client, messageId, bytes, 'file', name || 'attachment.bin', deliveryOptions(deliveryKey))
}

export function uploadKey(response: unknown, key: string, operation: string) {
  // Upload endpoints can return unwrapped payloads. Reject explicit errors in either shape.
  const result = fields(response)
  if (result.code !== undefined && result.code !== 0) throw responseError(result, operation)
  const value = fields(result.data)[key] ?? result[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${operation}未返回有效资源标识`)
  return value
}

function im(client: FeishuClient): Im {
  return 'v1' in client.im ? client.im.v1 : client.im
}

function responseError(response: { code?: unknown; msg?: unknown } | undefined | null, operation: string) {
  return Object.assign(new Error(`${operation}失败: ${response?.code ?? '无响应码'} ${response?.msg ?? ''}`), { code: response?.code })
}
function checkResponse<T extends { code?: number; msg?: string }>(response: T | undefined | null, operation: string): T {
  if (!response || response.code !== 0) throw responseError(response, operation)
  return response
}

function isBinaryStream(value: unknown): value is AsyncIterable<Uint8Array> {
  return !!value && typeof (value as Partial<AsyncIterable<Uint8Array>>)[Symbol.asyncIterator] === 'function'
}
async function readBinary(response: unknown) {
  if (!response) return Buffer.alloc(0)
  if (Buffer.isBuffer(response)) return response
  const { data, getReadableStream } = fields(response)
  if (Buffer.isBuffer(data)) return data
  const stream: unknown = typeof getReadableStream === 'function' ? getReadableStream.call(response) : response
  if (isBinaryStream(stream)) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > 20 * 1024 * 1024) throw new Error('文件超过 20MB')
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }
  throw new Error('无法读取飞书文件内容')
}

export function sniffImageType(bytes: Uint8Array) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) return 'image/gif'
  return undefined
}
