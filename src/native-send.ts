// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto'
import { replyPreparedText, sendFile, sendImage, textChunks } from './feishu.js'
import { displayPathText } from './display-path.js'
import type { FeishuClient } from './feishu.js'

const MAX_BYTES = 20 * 1024 * 1024
const MAX_STASH = 40 * 1024 * 1024
const TTL = 30 * 60 * 1000
const deliveryActions = new Set<unknown>(['message', 'file', 'image'])
const argumentKeys = new Set(['action', 'text', 'path', 'bytes', 'name', 'deliveryId', 'originToken'])

export type NativeDeliveryAction = 'message' | 'file' | 'image'
export interface NativeSendArgs {
  action?: NativeDeliveryAction | 'status' | 'retry'
  text?: string
  path?: string
  bytes?: Uint8Array
  name?: string
  deliveryId?: string
  originToken?: string
}

export interface NativeOrigin {
  requestId: string
  generation: number
  messageId: string
}

export interface NativeDeliveryRecord {
  deliveryId: string
  sessionId: string
  originId: string
  generation: number
  fingerprint: string
  action: NativeDeliveryAction
  status: 'pending' | 'sending' | 'sent' | 'partial' | 'failed' | 'expired'
  permanent?: boolean
  sentParts: number
  totalParts: number
  bytes: number
  createdAt: string
  errorCode?: string
}

export type NativeDeliveryView = Pick<NativeDeliveryRecord,
  'deliveryId' | 'action' | 'status' | 'sentParts' | 'totalParts' | 'bytes' | 'createdAt' | 'errorCode'> & {
  retryable: boolean
  alreadySent: boolean
}

export interface NativeStatus {
  available: boolean
  originToken: string | undefined
  deliveries: NativeDeliveryView[]
}

type Payload = { payload: Buffer } & (
  { action: 'message'; chunks: string[] } | { action: 'file' | 'image'; name: string }
)
type Content = Payload & { at: number }

function hash(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function fail(code: string): never {
  throw new Error(code)
}

function isDeliveryAction(action: unknown): action is NativeDeliveryAction {
  return deliveryActions.has(action)
}

function originToken(sessionId: string, origin: NativeOrigin): string {
  return hash(JSON.stringify([sessionId, origin.requestId, origin.generation]))
}

function read(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null | undefined)?.[key]
}

// Only whitelisted receipts reach disk. Recovery does not restore leases or payloads.
export function createNativeSender({ route, client, persist, report, now = Date.now }: {
  route(sessionId: string): NativeOrigin | undefined
  client(): FeishuClient | undefined
  persist(): unknown
  report?(failure: Pick<NativeDeliveryRecord, 'deliveryId' | 'action' | 'status' | 'errorCode' | 'sentParts' | 'totalParts'>): void
  now?: () => number
}) {
  const records = new Map<string, NativeDeliveryRecord>()
  const stash = new Map<string, Content>()
  const running = new Map<string, Promise<NativeDeliveryView>>()

  function expire() {
    for (const [id, content] of stash) {
      if (!running.has(id) && now() - content.at >= TTL) stash.delete(id)
    }
  }

  function active(sessionId: string, expected: NativeDeliveryRecord, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false
    const current = route(sessionId)
    return Boolean(current && current.requestId === expected.originId && current.generation === expected.generation)
  }

  function view(row: NativeDeliveryRecord): NativeDeliveryView {
    return {
      deliveryId: row.deliveryId, action: row.action, status: row.status, sentParts: row.sentParts,
      totalParts: row.totalParts, bytes: row.bytes, createdAt: row.createdAt, errorCode: row.errorCode,
      retryable: row.status !== 'sent' && stash.has(row.deliveryId) && active(row.sessionId, row),
      alreadySent: row.status === 'sent',
    }
  }

  function snapshot(): NativeDeliveryRecord[] {
    return [...records.values()].map(row => ({ ...row }))
  }

  function restore(rows: unknown) {
    if (!Array.isArray(rows)) return
    for (const value of rows.slice(-30)) {
      const deliveryId = read(value, 'deliveryId')
      const sessionId = read(value, 'sessionId')
      if (typeof deliveryId !== 'string' || typeof sessionId !== 'string') continue
      const row = value as NativeDeliveryRecord
      const permanent = row.permanent === true
      const status = row.status === 'sent' ? 'sent' : permanent ? row.status : 'expired'
      const safeError = permanent && typeof row.errorCode === 'string' && /^(?:SDK_-?\d+|HTTP_\d+|TRANSPORT_ERROR)$/.test(row.errorCode)
      records.set(deliveryId, {
        deliveryId, sessionId, originId: row.originId, generation: row.generation, fingerprint: row.fingerprint,
        action: row.action, status, permanent, sentParts: row.sentParts, totalParts: row.totalParts, bytes: row.bytes,
        createdAt: row.createdAt, errorCode: status === 'sent' ? undefined : safeError ? row.errorCode : 'CONTENT_EXPIRED',
      })
    }
  }

  function status(sessionId: string, args?: { deliveryId?: undefined }, signal?: AbortSignal): NativeStatus
  function status(sessionId: string, args: { deliveryId: string }, signal?: AbortSignal): NativeDeliveryView
  function status(sessionId: string, args: { deliveryId?: string }, signal?: AbortSignal): NativeStatus | NativeDeliveryView
  function status(sessionId: string, args: { deliveryId?: string } = {}, signal?: AbortSignal): NativeStatus | NativeDeliveryView {
    if (signal?.aborted) fail('EXECUTION_ABORTED')
    expire()
    const rows = [...records.values()].filter(row => row.sessionId === sessionId)
    if (args.deliveryId) {
      const row = rows.find(row => row.deliveryId === args.deliveryId)
      if (!row) fail('DELIVERY_NOT_FOUND')
      return view(row)
    }
    const origin = route(sessionId)
    return { available: Boolean(origin), originToken: origin ? originToken(sessionId, origin) : undefined, deliveries: rows.map(view) }
  }

  function makePayload(action: NativeDeliveryAction, args: NativeSendArgs): Payload {
    if (action === 'message') {
      if (typeof args.text !== 'string' || !args.text.trim()) fail('TEXT_REQUIRED')
      const payload = Buffer.from(args.text)
      if (payload.length > 1024 * 1024) fail('TEXT_TOO_LARGE')
      return { action, payload, chunks: textChunks(displayPathText(args.text)) }
    }
    if (!(args.bytes instanceof Uint8Array)) fail('VALIDATED_BYTES_REQUIRED')
    if (!args.bytes.byteLength || args.bytes.byteLength > MAX_BYTES) fail('FILE_SIZE_INVALID')
    if (action === 'image' && args.bytes.byteLength > 10_000_000) fail('IMAGE_SIZE_INVALID')
    const fallback = action === 'image' ? 'image.png' : 'attachment.bin'
    const name = String(args.name || fallback).split(/[\\/]/).at(-1)!
    if (name.length > 255 || /[\x00-\x1f]/.test(name)) fail('FILE_NAME_INVALID')
    return { action, payload: Buffer.from(args.bytes), name }
  }

  async function send(sessionId: string, args: NativeSendArgs = {}, signal?: AbortSignal, callId?: string): Promise<NativeDeliveryView | NativeStatus> {
    if (Object.keys(args).some(key => !argumentKeys.has(key))) fail('INVALID_ARGUMENT')
    if (args.action === 'status') return status(sessionId, args, signal)
    if (!isDeliveryAction(args.action) && args.action !== 'retry') fail('INVALID_ACTION')
    if (signal?.aborted) fail('EXECUTION_ABORTED')
    const origin = route(sessionId)
    if (!origin) fail('NO_ACTIVE_FEISHU_ORIGIN')
    if (args.originToken !== undefined && args.originToken !== originToken(sessionId, origin)) fail('DELIVERY_REVOKED')
    expire()
    let row: NativeDeliveryRecord
    let content: Content
    if (args.action === 'retry') {
      const existing = records.get(args.deliveryId!)
      if (!existing || existing.sessionId !== sessionId) fail('DELIVERY_NOT_FOUND')
      if (!active(sessionId, existing, signal)) fail('DELIVERY_REVOKED')
      if (existing.status === 'sent') return view(existing)
      if (existing.permanent) fail('DELIVERY_PERMANENT_FAILURE')
      const cached = stash.get(existing.deliveryId)
      if (!cached) fail('CONTENT_EXPIRED')
      row = existing
      content = cached
    } else {
      const key = args.deliveryId ?? callId
      if (typeof key !== 'string' || !key || key.length > 256) fail('DELIVERY_KEY_REQUIRED')
      const deliveryId = hash(JSON.stringify([sessionId, origin.requestId, key])).slice(0, 32)
      const requested = makePayload(args.action, args)
      const name = requested.action === 'message' ? undefined : requested.name
      const fingerprint = hash(JSON.stringify([args.action, name, hash(requested.payload)]))
      const existing = records.get(deliveryId)
      if (existing) {
        if (existing.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT')
        if (existing.status === 'sent' || existing.permanent) return view(existing)
        const cached = stash.get(deliveryId)
        if (!cached) fail('CONTENT_EXPIRED')
        row = existing
        content = cached
      } else {
        for (const [id, candidate] of records) {
          if (records.size < 30) break
          if (!running.has(id) && (candidate.status === 'sent' || !stash.has(id))) {
            records.delete(id)
            stash.delete(id)
          }
        }
        if (records.size >= 30 || [...stash.values()].reduce((sum, item) => sum + item.payload.length, 0) + requested.payload.length > MAX_STASH) {
          fail('DELIVERY_STASH_FULL')
        }
        row = {
          deliveryId, sessionId, originId: origin.requestId, generation: origin.generation,
          fingerprint, action: args.action, status: 'pending', sentParts: 0,
          totalParts: requested.action === 'message' ? requested.chunks.length : 1,
          bytes: requested.payload.length, createdAt: new Date(now()).toISOString(),
        }
        content = { ...requested, at: now() }
        records.set(deliveryId, row)
        stash.set(deliveryId, content)
      }
    }
    const inflight = running.get(row.deliveryId)
    if (inflight) return inflight
    const work = Promise.resolve().then(async () => {
      const persistFailure = 'NATIVE_PERSIST_FAILED'
      async function saveReceipt() {
        try { await persist(); return true } catch { return false }
      }
      row.status = 'sending'
      row.errorCode = undefined
      while (row.sentParts < row.totalParts) {
        // Persist progress before each new part so a failed checkpoint stops further sends.
        if (!await saveReceipt()) {
          row.status = row.sentParts ? 'partial' : 'failed'
          row.errorCode = persistFailure
          report?.(row)
          break
        }
        try {
          if (!active(sessionId, row, signal)) fail('DELIVERY_REVOKED')
          const options = { deliveryKey: `native:${row.deliveryId}:${row.sentParts}`, isActive: () => active(sessionId, row, signal) }
          const currentClient = client()
          if (!currentClient) fail('TRANSPORT_ERROR')
          if (content.action === 'message') await replyPreparedText(currentClient, origin.messageId, content.chunks[row.sentParts], options)
          else {
            const transport = content.action === 'image' ? sendImage : sendFile
            await transport(currentClient, origin.messageId, content.payload, content.name, options)
          }
          row.sentParts++
        } catch (error) {
          row.status = row.sentParts ? 'partial' : 'failed'
          const sdkCode = read(error, 'code')
          const code = typeof sdkCode === 'number' && Number.isSafeInteger(sdkCode) ? sdkCode : undefined
          const http = read(read(error, 'response'), 'status') ?? read(error, 'status') ?? read(error, 'statusCode')
          const hasHttp = typeof http === 'number' && Number.isInteger(http)
          const permanentHttp = hasHttp && http >= 400 && http < 500 && ![408, 429].includes(http)
          const permanentCode = code !== undefined && ![0, 408, 429, 2200, 99991400, 99991401, 99991663].includes(code) && !(code >= 500 && code <= 599)
          row.permanent = read(error, 'permanent') === true || permanentHttp || permanentCode
          row.errorCode = signal?.aborted ? 'EXECUTION_ABORTED' : !active(sessionId, row, signal) ? 'DELIVERY_REVOKED'
            : code !== undefined ? `SDK_${code}` : hasHttp ? `HTTP_${http}` : 'TRANSPORT_ERROR'
          if (row.permanent) stash.delete(row.deliveryId)
          if (row.errorCode !== 'DELIVERY_REVOKED' && row.errorCode !== 'EXECUTION_ABORTED') report?.(row)
          break
        }
      }
      if (row.sentParts === row.totalParts) {
        row.status = 'sent'
        stash.delete(row.deliveryId)
      }
      // A failed final save cannot change what Feishu already acknowledged.
      if (!await saveReceipt() && row.errorCode !== persistFailure) {
        report?.({ ...row, errorCode: persistFailure })
        await saveReceipt()
      }
      return view(row)
    }).finally(() => running.delete(row.deliveryId))
    running.set(row.deliveryId, work)
    return work
  }

  return { send, status, snapshot, restore, idle: () => Promise.allSettled([...running.values()]) }
}
