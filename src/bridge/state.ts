/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { normalizeFooterData } from '../reply-footer.js'
import { arrayValues, numberValue, record, stringValue } from './host.js'
import type { PromptPart } from './host.js'
import type { AttachmentPart, BridgeCard, ChatBinding, Interrupted, MessageRoute, PendingRow, Progress, ReactionConfig, RetainedResult, ToolRow } from './types.js'

function requiredRecord(value: unknown): Record<string, unknown> {
  const fields = record(value)
  if (!fields || Array.isArray(value)) throw new Error('预期为桥接状态对象')
  return fields
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('桥接状态缺少文本字段')
  return value
}

function route(row: Record<string, unknown>): MessageRoute {
  return { messageId: requiredString(row.messageId), chatId: requiredString(row.chatId), openId: requiredString(row.openId) }
}

function chatBinding(value: unknown): ChatBinding {
  const row = requiredRecord(value)
  const previous = record(row.questionPrevious)
  return {
    workspaceId: stringValue(row.workspaceId), workspaceTitle: stringValue(row.workspaceTitle),
    sessionId: stringValue(row.sessionId), sessionTitle: stringValue(row.sessionTitle),
    ...(previous && { questionPrevious: {
      workspaceId: stringValue(previous.workspaceId), workspaceTitle: stringValue(previous.workspaceTitle),
      sessionId: stringValue(previous.sessionId), sessionTitle: stringValue(previous.sessionTitle),
    } }),
    workspaces: arrayValues(row.workspaces).map(value => {
      const item = requiredRecord(value)
      return { id: requiredString(item.id), title: requiredString(item.title), path: stringValue(item.path), sessionCount: numberValue(item.sessionCount) }
    }),
    sessions: arrayValues(row.sessions).map(value => {
      const item = requiredRecord(value)
      return { id: requiredString(item.id), title: requiredString(item.title), cwd: stringValue(item.cwd), updatedAt: item.updatedAt }
    }),
  }
}

function reactionConfig(row: Record<string, unknown> | undefined): ReactionConfig {
  return {
    ackEmoji: stringValue(row?.ackEmoji) ?? 'Get', reactionEmoji: stringValue(row?.reactionEmoji) ?? 'OnIt',
    doneEmoji: stringValue(row?.doneEmoji) ?? 'Done', enableFeishuCard: row?.enableFeishuCard !== false,
  }
}

function promptPart(value: unknown): PromptPart {
  const row = requiredRecord(value)
  if (row.type === 'text') return { type: row.type, text: requiredString(row.text) }
  if (row.type === 'image') return { type: row.type, name: requiredString(row.name), mediaType: requiredString(row.mediaType), data: requiredString(row.data) }
  if (row.type === 'file') return { type: row.type, receiptId: requiredString(row.receiptId) }
  throw new Error('未知的排队消息类型')
}

function pendingRow(value: unknown): PendingRow & { metadata?: Record<string, unknown> } {
  const row = requiredRecord(value)
  const config = record(row.config)
  return {
    ...route(row), requestId: requiredString(row.requestId), sessionId: requiredString(row.sessionId),
    workspaceId: stringValue(row.workspaceId), dispatched: row.dispatched === true,
    content: row.content == null ? undefined : arrayValues(row.content).map(promptPart),
    metadata: record(row.metadata), config: { ...reactionConfig(config), progressStyle: config?.progressStyle === 'none' ? 'none' : 'card' },
  }
}

export function attachmentParts(content: unknown): AttachmentPart[] {
  const parts: AttachmentPart[] = []
  for (const value of arrayValues(content)) {
    const part = record(value)
    if (part?.type !== 'image' && part?.type !== 'file') continue
    const attachment = record(part.attachment)
    if (attachment && (attachment.name === undefined || typeof attachment.name === 'string')) {
      parts.push({ type: part.type, attachment })
    }
  }
  return parts
}

function toolRow(value: unknown): ToolRow {
  const row = requiredRecord(value)
  return {
    id: requiredString(row.id), name: requiredString(row.name), status: requiredString(row.status),
    step: numberValue(row.step), description: stringValue(row.description), input: stringValue(row.input),
    cwd: stringValue(row.cwd), result: stringValue(row.result), exitCode: numberValue(row.exitCode),
  }
}

function progress(value: unknown): Progress | undefined {
  if (value == null) return undefined
  const row = requiredRecord(value)
  const totals = record(row.totals)
  return {
    hostname: stringValue(row.hostname) ?? 'X', workspace: stringValue(row.workspace) ?? 'X', status: requiredString(row.status),
    thinking: arrayValues(row.thinking).map(value => {
      const item = requiredRecord(value)
      return { id: requiredString(item.id), text: requiredString(item.text), step: numberValue(item.step) }
    }),
    tools: arrayValues(row.tools).map(toolRow), updates: arrayValues(row.updates).map(requiredString),
    totals: totals && { tools: numberValue(totals.tools), thinking: numberValue(totals.thinking) },
  }
}

const lanes = ['thinking', 'tools', 'updates'] as const

function laneValues(value: unknown, valid: (value: unknown) => boolean): boolean {
  const fields = record(value)
  return fields !== undefined && lanes.every(lane => valid(fields[lane]))
}

function isNumber(value: unknown): boolean { return typeof value === 'number' }
function isString(value: unknown): boolean { return typeof value === 'string' }

function isMarkdown(value: unknown): boolean {
  const element = record(value)
  const icon = record(element?.icon)
  return element?.tag === 'markdown' && isString(element.element_id) && isString(element.content) &&
    (element.icon === undefined || (icon?.tag === 'standard_icon' && isString(icon.token)))
}

function isModel(value: unknown): value is BridgeCard['model'] {
  const model = record(value)
  const data = record(model?.data)
  const view = record(model?.view)
  const header = record(view?.header)
  const title = record(header?.title)
  const ids = record(model?.ids)
  // A card persisted before header metadata was added still needs a full
  // update. The transport compares the absent header with its next render.
  const validHeader = view?.header === undefined ||
    (isString(header?.template) && title?.tag === 'plain_text' && isString(title.content))
  return data !== undefined && view !== undefined && ids !== undefined && validHeader &&
    isString(data.status) && isNumber(data.visibleLimit) && laneValues(data.totals, isNumber) &&
    laneValues(data.lanes, rows => Array.isArray(rows) && arrayValues(rows).every(row => isString(record(row)?.id))) &&
    isString(view.status) && isString(view.summary) && isString(view.footer) &&
    laneValues(view.counts, isNumber) && laneValues(view.totals, isNumber) &&
    laneValues(view, rows => Array.isArray(rows) && arrayValues(rows).every(isMarkdown)) &&
    Object.values(ids).every(isString)
}

function restoreBatch(value: unknown): BridgeCard['unsent'] {
  if (value == null) return undefined
  const batch = requiredRecord(value)
  const request = record(batch.request)
  const data = record(request?.data)
  const cardId = stringValue(record(request?.path)?.card_id)
  const model = batch.model
  const sequence = numberValue(data?.sequence)
  if (!cardId || !data || sequence === undefined || !isModel(model)) throw new Error('无效的待发送进度卡')
  const path = { card_id: cardId }
  const uuid = stringValue(data.uuid)
  const common = { sequence, ...(uuid === undefined ? {} : { uuid }) }
  if (batch.operation === 'update') {
    const source = record(data.card)
    if (source?.type !== 'card_json' || typeof source.data !== 'string') throw new Error('无效的待发送进度卡')
    const card = { type: source.type, data: source.data } satisfies { type: 'card_json'; data: string }
    return { operation: 'update', model, request: { path, data: { ...common, card } } }
  }
  const actions = stringValue(data.actions)
  if (actions === undefined) throw new Error('无效的待发送进度卡')
  const body = { model, request: { path, data: { ...common, actions } } }
  // Legacy batches have no operation tag and use the batch-update API.
  return batch.operation === undefined ? body : { operation: 'batchUpdate', ...body }
}

function restoreCard(value: unknown): BridgeCard | undefined {
  if (value == null) return undefined
  const row = requiredRecord(value)
  if (typeof row.cardId !== 'string' || typeof row.sequence !== 'number' || !isModel(row.model)) throw new Error('无效的桥接进度卡')
  const card: BridgeCard = { cardId: row.cardId, sequence: row.sequence, model: row.model }
  const messageId = stringValue(row.messageId)
  const sourceMessageId = stringValue(row.sourceMessageId)
  const requestId = stringValue(row.requestId)
  const fingerprint = stringValue(row.rejectedFingerprint)
  if (messageId !== undefined) card.messageId = messageId
  if (sourceMessageId !== undefined) card.sourceMessageId = sourceMessageId
  if (requestId !== undefined) card.requestId = requestId
  if (fingerprint !== undefined) card.rejectedFingerprint = fingerprint
  if (typeof row.closed === 'boolean') card.closed = row.closed
  const unsent = restoreBatch(row.unsent)
  if (unsent) card.unsent = unsent
  const diagnostic = record(row.lastError)
  const operation = diagnostic?.operation
  const code = diagnostic?.code
  if ((operation === 'card.update' || operation === 'card.batchUpdate') && (typeof code === 'number' || code === 'CARD_REQUEST_REJECTED')) {
    const httpStatus = numberValue(diagnostic?.httpStatus)
    card.lastError = { operation, code, permanent: true, ...(httpStatus === undefined ? {} : { httpStatus }) }
  }
  return card
}

function tableUuids(value: unknown): string[] {
  return arrayValues(value).filter((id): id is string => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))
}

function retainedResult(value: unknown): RetainedResult {
  const row = requiredRecord(value)
  const footerText = stringValue(row.footerText)
  const progressRow = record(row.tableProgress)
  return {
    ...route(row), requestId: requiredString(row.requestId), sessionId: requiredString(row.sessionId),
    originRequestId: stringValue(row.originRequestId), turn: numberValue(row.turn),
    taskCompleted: row.taskCompleted === true, text: requiredString(row.text),
    outputs: arrayValues(row.outputs).map(value => {
      const output = requiredRecord(value)
      return { content: attachmentParts(output.content ?? record(output.data)?.content) }
    }),
    sentAttachments: arrayValues(row.sentAttachments).map(requiredString), resultSent: row.resultSent === true,
    ...(progressRow && { tableProgress: { sent: tableUuids(progressRow.sent), rejected: tableUuids(progressRow.rejected) } }),
    ...(row.previousTurnLabel === true && { previousTurnLabel: true }),
    displayPathVersion: row.displayPathVersion === 1 ? 1 : undefined,
    delivered: typeof row.delivered === 'boolean' ? row.delivered : undefined, failed: row.failed === true,
    ...(row.singleTurn === true && { singleTurn: true }),
    config: reactionConfig(record(row.config)), summary: progress(row.summary), card: restoreCard(row.card),
    footerData: footerText === undefined ? normalizeFooterData(row.footerData) : undefined,
    footerText,
  }
}

function interruption(value: unknown): Interrupted {
  const row = requiredRecord(value)
  return { ...route(row), reason: requiredString(row.reason) }
}

/** Decode the bounded, durable bridge state before changing live maps. */
export function restoreState(value: unknown) {
  const state = requiredRecord(value)
  return {
    chats: Object.entries(requiredRecord(state.chats ?? {})).map(([id, value]) => ({ id, binding: chatBinding(value) })),
    seen: arrayValues(state.seen).slice(-1000).map(requiredString),
    pending: arrayValues(state.pending).slice(-100).map(pendingRow),
    outbox: arrayValues(state.outbox).slice(-30).map(retainedResult),
    interrupted: arrayValues(state.interrupted).slice(-100).map(interruption),
    nativeDeliveries: state.nativeDeliveries,
    questionState: state.questionState,
  }
}
