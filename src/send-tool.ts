// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import type { NativeSendArgs } from './native-send.js'

const MAX_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_BYTES = 10_000_000
const ACTIONS = ['message', 'file', 'image', 'status', 'retry'] as const
const argumentKeys = new Set(['action', 'text', 'file_path', 'deliveryId'])

type SendArgs = { action: typeof ACTIONS[number]; text?: string; file_path?: string; deliveryId?: string }

export interface SendToolBridge {
  nativeSendStatus(sessionId: string, args: { deliveryId?: string }, signal: AbortSignal): unknown
  nativeSend(sessionId: string, args: NativeSendArgs, signal: AbortSignal, callId?: string): unknown
}

interface SendAgent {
  session?: { id?: unknown }
  ctx?: object
}

interface SendExecution {
  agent?: SendAgent
  signal?: AbortSignal
  callId?: string
}

function fail(code: string): never {
  throw new Error(code)
}

function checkSignal(signal: AbortSignal | undefined): asserts signal is AbortSignal {
  if (!signal || signal.aborted) fail('EXECUTION_ABORTED')
}

function validate(value: unknown): asserts value is SendArgs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_ARGUMENT')
  const args = value as Record<string, unknown>
  if (Object.keys(args).some(key => !argumentKeys.has(key))) fail('INVALID_ARGUMENT')
  if (!ACTIONS.some(action => action === args.action)) fail('INVALID_ACTION')
  if (args.deliveryId !== undefined && (typeof args.deliveryId !== 'string' || !args.deliveryId.trim() || args.deliveryId.length > 256)) fail('INVALID_DELIVERY_ID')
  if (args.action === 'message') {
    if (typeof args.text !== 'string' || !args.text.trim()) fail('TEXT_REQUIRED')
    if (Buffer.byteLength(args.text) > 1024 * 1024) fail('TEXT_TOO_LARGE')
  } else if (args.text !== undefined) fail('INVALID_ARGUMENT')
  if (args.action === 'file' || args.action === 'image') {
    if (typeof args.file_path !== 'string' || !args.file_path.trim() || args.file_path.length > 32768 || /[\x00-\x1f]/.test(args.file_path)) fail('INVALID_FILE_PATH')
    const name = basename(args.file_path)
    if (!name || name === '.' || name === '..' || name.length > 255) fail('INVALID_FILE_NAME')
  } else if (args.file_path !== undefined) fail('INVALID_ARGUMENT')
  if (args.action === 'retry' && !args.deliveryId) fail('DELIVERY_ID_REQUIRED')
}

function basename(path: string): string {
  return path.split(/[\\/]/).at(-1)!
}

function isImage(bytes: Uint8Array): boolean {
  const prefix = (...values: number[]) => values.every((value, index) => bytes[index] === value)
  return (bytes.length >= 8 && prefix(137, 80, 78, 71, 13, 10, 26, 10))
    || (bytes.length >= 3 && prefix(255, 216, 255))
    || (bytes.length >= 6 && (prefix(71, 73, 70, 56, 55, 97) || prefix(71, 73, 70, 56, 57, 97)))
    || (bytes.length >= 12 && prefix(82, 73, 70, 70) && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80)
}

function read(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null | undefined)?.[key]
}

type Receipt = Record<string, string | number | boolean>
type BoundedResult = Record<string, string | number | boolean | Receipt[]>

// Keep canonical and rendered results limited to delivery metadata.
function receipt(value: unknown): Receipt {
  const result: Receipt = {}
  if (!value || typeof value !== 'object') return result
  for (const key of ['deliveryId', 'action', 'status', 'createdAt', 'errorCode']) {
    const field = read(value, key)
    if (typeof field === 'string') result[key] = field.slice(0, 256)
  }
  for (const key of ['sentParts', 'totalParts', 'bytes']) {
    const field = read(value, key)
    if (typeof field === 'number' && Number.isFinite(field) && field >= 0) result[key] = field
  }
  for (const key of ['available', 'retryable', 'alreadySent']) {
    const field = read(value, key)
    if (typeof field === 'boolean') result[key] = field
  }
  return result
}

function boundedResult(value: unknown): BoundedResult {
  const result: BoundedResult = receipt(value)
  const deliveries = read(value, 'deliveries')
  if (Array.isArray(deliveries)) {
    result.deliveries = deliveries.slice(-30).map(receipt)
    if (deliveries.length > 30) result.truncated = true
  }
  return result
}

interface OriginStatus { available?: unknown; originToken?: unknown }

function definition(ctx: SendToolContext<unknown>, bridge: SendToolBridge) {
  return {
    name: 'feishu_send',
    description: 'Send a message, file, or image to the active Feishu conversation associated with this session, or inspect delivery status and retry a delivery. Send or retry only when the user explicitly authorized that message or file. Returns bounded delivery receipts; unavailable when this session has no active Feishu origin.',
    parameters: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: [...ACTIONS] },
        text: { type: 'string', description: 'Required for message; up to 1 MiB of UTF-8 text.' },
        file_path: { type: 'string', description: 'Required for file/image. Path relative to the session working directory or an absolute path allowed by its filesystem. Files: maximum 20 MiB. Images: maximum 10 MB (10,000,000 bytes), with PNG, JPEG, WebP, GIF magic.' },
        deliveryId: { type: 'string', description: 'Use the returned delivery receipt ID for retry or to inspect one delivery with status. For a new send, set deliveryId to deduplicate the send or omit it to use the tool call ID.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' as const, additionalProperties: true },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    },
    async execute(args: unknown, execution?: unknown): Promise<BoundedResult> {
      validate(args)
      const exec = execution as SendExecution | undefined
      const agent = exec?.agent
      const sessionId = agent?.session?.id
      if (typeof sessionId !== 'string' || !sessionId.trim() || !agent?.ctx) fail('AGENT_SESSION_REQUIRED')
      const signal = exec?.signal
      checkSignal(signal)
      if (args.action === 'status') {
        const result = await bridge.nativeSendStatus(sessionId, args.deliveryId ? { deliveryId: args.deliveryId } : {}, signal)
        checkSignal(signal)
        return boundedResult(result)
      }
      const payload: NativeSendArgs = { action: args.action }
      if (args.deliveryId !== undefined) payload.deliveryId = args.deliveryId
      if (args.action === 'message') payload.text = args.text
      if (args.action === 'file' || args.action === 'image') {
        const maxBytes = args.action === 'image' ? MAX_IMAGE_BYTES : MAX_BYTES
        const route = await bridge.nativeSendStatus(sessionId, {}, signal) as OriginStatus | null | undefined
        checkSignal(signal)
        if (!route?.available || typeof route.originToken !== 'string' || !route.originToken) fail('NO_ACTIVE_FEISHU_ORIGIN')
        const { fs, workingDirectory } = ctx
        if (!fs || !workingDirectory?.ensure) fail('SCOPED_FILESYSTEM_REQUIRED')
        const cwd = await workingDirectory.ensure(agent, signal)
        checkSignal(signal)
        const path = args.file_path!
        const target = await fs.resolve(path, { cwd, signal })
        checkSignal(signal)
        const info = await fs.stat(target, signal) as { type?: unknown; size?: number } | null | undefined
        checkSignal(signal)
        if (info?.type !== 'file') fail('FILE_NOT_REGULAR')
        if (info.size !== undefined && (!Number.isFinite(info.size) || info.size < 0 || info.size > maxBytes)) fail('FILE_SIZE_INVALID')
        const beforeRead = await bridge.nativeSendStatus(sessionId, {}, signal) as OriginStatus | null | undefined
        checkSignal(signal)
        if (!beforeRead?.available || beforeRead.originToken !== route.originToken) fail('DELIVERY_REVOKED')
        const bytes = await fs.readBytes(target, signal, maxBytes)
        checkSignal(signal)
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > maxBytes) fail('FILE_SIZE_INVALID')
        if (args.action === 'image' && !isImage(bytes)) fail('IMAGE_FORMAT_INVALID')
        const afterRead = await bridge.nativeSendStatus(sessionId, {}, signal) as OriginStatus | null | undefined
        checkSignal(signal)
        if (!afterRead?.available || afterRead.originToken !== route.originToken) fail('DELIVERY_REVOKED')
        payload.originToken = route.originToken
        payload.bytes = bytes
        payload.name = basename(path)
      }
      checkSignal(signal)
      const result = await bridge.nativeSend(sessionId, payload, signal, exec?.callId)
      checkSignal(signal)
      return boundedResult(result)
    },
  }
}

export type FeishuSendToolDefinition = ReturnType<typeof definition>
export interface SendToolContext<Result = () => void> {
  tools: { register(definition: FeishuSendToolDefinition): Result }
  workingDirectory?: { ensure?(agent: SendAgent, signal: AbortSignal): unknown }
  fs?: {
    resolve(path: string, options: { cwd: unknown; signal: AbortSignal }): unknown
    stat(target: unknown, signal: AbortSignal): unknown
    readBytes(target: unknown, signal: AbortSignal, maxBytes: number): unknown
  }
}

// DSH accepts a raw JSON Schema. Omit isConcurrencySafe to keep sends exclusive.
export function registerSendTool<Result>(ctx: SendToolContext<Result>, bridge: SendToolBridge): Result {
  return ctx.tools.register(definition(ctx, bridge))
}
