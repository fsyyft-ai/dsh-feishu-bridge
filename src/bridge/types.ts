/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import type { ProgressCard } from '../feishu.js'
import type { LatestReplyUsage, ReplyFooterData } from '../reply-footer.js'
import type { Attachment, PromptPart } from './host.js'

export interface MessageRoute {
  chatId: string
  messageId: string
  openId: string
}

export interface ChatTarget {
  workspaceId?: string
  workspaceTitle?: string
  sessionId?: string
  sessionTitle?: string
}

export interface ChatBinding extends ChatTarget {
  questionPrevious?: ChatTarget
  workspaces: Array<{ id: string; title: string; path?: string; sessionCount?: number }>
  sessions: Array<{ id: string; title: string; cwd?: string; updatedAt?: unknown; status?: string }>
}

export interface WorkspaceSnapshot {
  id: string
  title: string
  displayName?: string
  path: string
  sessionIds: string[]
}

export interface SessionSnapshot {
  sessionId: string
  cwd?: string
  title: string
  updatedAt?: unknown
}

export interface ReactionConfig {
  ackEmoji: string
  reactionEmoji: string
  doneEmoji: string
  enableFeishuCard: boolean
}

export interface PendingConfig extends ReactionConfig {
  progressStyle: 'card' | 'none'
}

export interface LiveConfig extends PendingConfig {
  appId: string
  appSecret: string
  allowOpenIds: string
  domain: 'lark' | 'feishu'
  logLevel: 'WARN' | 'INFO' | 'DEBUG'
  groupReplyAll: boolean
  injectSender: boolean
  startupNotification: boolean
  startupFooterMarkdown?: string
  replyFooterTemplate: string
  groupQuestionNotifications: boolean
  groupFailureNotifications: boolean
  progressVisibleLimit: number
  compactTimeoutSeconds: number
}

export interface ToolRow {
  id: string
  name: string
  status: string
  step?: number
  description?: string
  input?: string
  cwd?: string
  result?: string
  exitCode?: number
}

export interface Progress {
  hostname: string
  workspace: string
  status: string
  thinking: Array<{ id: string; step?: number; text: string }>
  tools: ToolRow[]
  updates: string[]
  totals?: { tools?: number; thinking?: number }
}

export interface BridgeCard extends ProgressCard {
  timer?: ReturnType<typeof setTimeout>
  finalizing?: boolean
  requestId?: string
  progressUpdate?: { serialized: string; payload: Progress & { visibleLimit: number } }
  sentAt?: number
}

export type AttachmentType = 'image' | 'file'
export interface AttachmentPart { type: AttachmentType; attachment: Attachment }
export interface Output { content: AttachmentPart[] }

export interface PendingRow extends MessageRoute {
  requestId: string
  sessionId: string
  workspaceId?: string
  dispatched?: boolean
  content?: PromptPart[]
  config: PendingConfig
}

export type ToolKind = 'command' | 'interaction' | 'ordinary' | 'unknown'

export interface PendingItem extends PendingRow {
  generation: number
  text: string
  outputs: Output[]
  progress: Progress
  card?: BridgeCard
  cardTask?: Promise<void>
  toolKinds?: Map<string, ToolKind>
  latestTurn?: number
  latestReplyUsage?: LatestReplyUsage
  goalId?: string
  taskCompleted?: boolean
  muted?: boolean
  ackStarted?: boolean
  started?: boolean
  finished?: boolean
}

export interface OwnedItem extends PendingItem {
  originRequestId: string
  turn: number
}

export interface RetainedResult extends MessageRoute {
  requestId: string
  originRequestId?: string
  turn?: number
  sessionId: string
  taskCompleted: boolean
  text: string
  outputs: Output[]
  sentAttachments: string[]
  resultSent: boolean
  /** 仅表格分卡及降级路径记录各分段的投递 UUID。 */
  tableProgress?: { sent: string[]; rejected: string[] }
  previousTurnLabel?: true
  displayPathVersion?: 1
  delivered?: boolean
  config: ReactionConfig
  failed: boolean
  singleTurn?: true
  summary?: Progress
  card?: BridgeCard
  footerData?: ReplyFooterData
  /** 本轮结束时渲染的签名。空字符串表示显式关闭。 */
  footerText?: string
  isCurrentTurn?: () => boolean
  isMuted?: () => boolean
  cardTask?: Promise<void>
}

export interface Interrupted extends MessageRoute { reason: string }

export interface Activity {
  kind: string
  type?: string
  error?: unknown
  requestId?: string
  deliveryId?: string
  sentParts?: number
  totalParts?: number
  cardId?: string
  toolCallId?: string
  messageId?: string
  sessionId?: string
  stage?: string
  errorCode?: number | string
  openId?: string
  chatId?: string
  text?: string
}

export interface Diagnostic {
  version: string
  lastInboundAt: string | null
  lastOutboundAt: string | null
  deliveryFailures: number
  progressFailures: number
  lastProgressErrorCode: number | string | null
  lastProgressErrorAt: string | null
  interruptedRequests?: number
}
