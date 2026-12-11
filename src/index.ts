/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import Schema from '@deepseek-ai/schemastery'
import { createBridge } from './bridge.js'
import type { BridgeConfig, BridgeContext, BridgeOptions } from './bridge.js'
import type { ApprovalOutcome, ApprovalRequest } from './approval-interaction.js'
import { MAX_COMPACT_TIMEOUT_SECONDS } from './command-timeout.js'
import { hostService, record } from './bridge/host.js'
import type { QuestionAnswer, QuestionRequest } from './questions/types.js'
import { registerSendTool } from './send-tool.js'
import type { SendToolContext } from './send-tool.js'
import { DEFAULT_REPLY_FOOTER_TEMPLATE } from './reply-footer-template.js'
import { welcomeMarkdown } from './welcome-message.js'

/** Cordis 插件 ID，和 bundle patch 的注册项一致。 */
export const name = 'dsh-feishu-bridge'

/** DSH 凭据存储使用的飞书应用密钥引用。 */
export const SECRET_REF = 'DSH_FEISHU_BRIDGE_APP_SECRET'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

/** 飞书桥接所需的宿主服务。 */
export const inject = [
  'sessionController', 'workspaceRegistry', 'agents', 'fileUploads', 'sessions',
  'commands', 'sessionQuery', 'attachments', 'credentials', 'connection',
  'webServer', 'tools', 'fs', 'workingDirectory', 'llm', 'userQuestions', 'sessionProjections',
]

/** 飞书桥接的持久配置。可热更新字段由宿主以 getter 暴露。 */
export const Config = Schema.object({
  appId: Schema.string().default('').volatile(),
  // 兼容既有普通配置中的旧密钥，新密钥由凭据服务保存。
  appSecret: Schema.string().role('secret').default(''),
  allowOpenIds: Schema.string().default('').volatile(),
  domain: Schema.union([Schema.const('feishu'), Schema.const('lark')]).default('feishu').volatile(),
  logLevel: Schema.union([Schema.const('WARN'), Schema.const('INFO'), Schema.const('DEBUG')]).default('INFO').volatile(),
  ackEmoji: Schema.string().default('Get').volatile(),
  reactionEmoji: Schema.string().default('OnIt').volatile(),
  doneEmoji: Schema.string().default('Done').volatile(),
  enableFeishuCard: Schema.boolean().default(true).volatile(),
  groupReplyAll: Schema.boolean().default(true).volatile(),
  injectSender: Schema.boolean().default(false).volatile(),
  startupNotification: Schema.boolean().default(true).volatile(),
  startupFooterMarkdown: Schema.string().default(welcomeMarkdown).volatile(),
  replyFooterTemplate: Schema.string().default(DEFAULT_REPLY_FOOTER_TEMPLATE).volatile(),
  groupQuestionNotifications: Schema.boolean().default(false).volatile(),
  groupFailureNotifications: Schema.boolean().default(false).volatile(),
  progressStyle: Schema.union([Schema.const('card'), Schema.const('none')]).default('card').volatile(),
  progressVisibleLimit: Schema.number().step(1).min(1).max(64).default(10).volatile(),
  compactTimeoutSeconds: Schema.number().step(1).min(0).max(MAX_COMPACT_TIMEOUT_SECONDS).default(300).volatile(),
})

type Dispose = () => void
type EffectCleanup = () => void | Promise<void>
type ConfigEntry = { options: { config?: unknown } }
const skipFooterWrite = Symbol('skip startup footer write')

/** Keep raw profile settings, including an expression that supplies the entire config. */
function needsStartupFooter(config: unknown): boolean {
  const raw = record(config) ?? {}
  return !Object.hasOwn(raw, 'startupFooterMarkdown') && typeof raw.__jsExpr !== 'string'
}

type HostEvents = {
  'agent/created': [input: { agent: { session: unknown } }]
  'agent/inbox/claimed': [input: { agent: unknown; message: unknown; turn: unknown }]
  'agent/assistant-stream': [payload: unknown]
  'session/event': [session: unknown, event: unknown]
  'settings/document-updated': [namespace: string]
  'credentials/reference-updated': [reference: string]
}

/** 插件入口使用的 DSH API 结构。 */
export interface HostContext extends BridgeContext, SendToolContext {
  fiber?: { entry?: ConfigEntry }
  credentials: {
    resolve(reference: string): Promise<{ value?: string } | undefined | null>
  }
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: ['GET']
        requestBody: 'buffered'
        fetch(): Promise<Response>
      }): EffectCleanup
    }
  }
  effect(setup: () => EffectCleanup, label: string): void
  on<K extends keyof HostEvents>(event: K, handler: (...args: HostEvents[K]) => void, options: { global: true }): Dispose
  on(event: 'approval/request', handler: (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>, options: { global: true; prepend: true }): Dispose
  on(event: 'user-questions/request', handler: (request: QuestionRequest, next: () => Promise<QuestionAnswer | undefined>) => Promise<QuestionAnswer | undefined>, options: { global: true; prepend: true }): Dispose
}

/** 通过受控的桥接构造器启动 Host，供单元测试注入外部边界。 */
export function activateHost(
  ctx: HostContext,
  config: BridgeConfig,
  makeBridge: (ctx: BridgeContext, config: BridgeConfig, options: BridgeOptions) => Pick<
    ReturnType<typeof createBridge>,
    'nativeSend' | 'nativeSendStatus' | 'start' | 'stop' | 'reconfigure' | 'onClaimed' | 'onStream' | 'onEvent' | 'diagnostics' |
    'onApproval' | 'onQuestion' | 'onQuestionProjection'
  >,
): () => Promise<void> {
  let secret = ''
  let disposed = false
  const entry = ctx.fiber?.entry
  if (entry && needsStartupFooter(entry.options.config)) {
    const persist = () => setImmediate().then(async () => {
      if (disposed) return
      const editor = hostService(ctx, 'configEditor', 'edit')
      if (!editor) throw new Error('Config editor unavailable')
      await editor.edit(entry, current => {
        if (disposed || !needsStartupFooter(current)) throw skipFooterWrite
        return { ...current, startupFooterMarkdown: welcomeMarkdown }
      })
    }).catch(error => {
      if (!disposed && error !== skipFooterWrite) console.warn('[feishu-bridge] 未能写入启动通知的默认页脚，仍使用内置默认文案')
    })
    // ConfigEditor serializes its write through HMR. A deferred callback alone still inherits
    // the install transaction, so schedule the write outside that context and after apply returns.
    const transaction = record(ctx.get('hmr'))?.executing
    void (transaction instanceof AsyncLocalStorage ? transaction.exit(persist) : persist())
  }
  const refreshSecret = async () => {
    const stored = await ctx.credentials.resolve(SECRET_REF)
    secret = stored?.value ?? String(config.appSecret ?? '')
  }
  const bridge = makeBridge(ctx, config, { version, readConfig: () => ({ ...config, appSecret: secret }) })
  ctx.effect(() => registerSendTool(ctx, bridge), 'feishu-bridge.native-send-tool')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/feishu-bridge/status',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => Response.json({ ok: true, value: bridge.diagnostics() }),
  }), 'feishu-bridge.diagnostics')

  const onProjection = hostService(ctx, 'sessionProjections', 'onChanged')?.onChanged((session, key) => {
    if (key === 'userQuestions') bridge.onQuestionProjection(session)
  })
  const disposers = [
    ctx.on('approval/request', (request, next) => bridge.onApproval(request, next), { global: true, prepend: true }),
    ctx.on('user-questions/request', (request, next) => bridge.onQuestion(request, next), { global: true, prepend: true }),
    ctx.on('agent/created', ({ agent }) => bridge.onQuestionProjection(agent.session), { global: true }),
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      try {
        bridge.onClaimed(agent, message, turn)
      } catch {
        console.warn('[feishu-bridge] AGENT_CLAIM_LISTENER_FAILED')
      }
    }, { global: true }),
    ctx.on('agent/assistant-stream', payload => {
      try {
        bridge.onStream(payload)
      } catch (error) {
        console.error(`[feishu-bridge] 流式监听失败: ${errorMessage(error)}`)
      }
    }, { global: true }),
    ctx.on('session/event', (session, event) => {
      try {
        bridge.onEvent(session, event)
      } catch (error) {
        console.error(`[feishu-bridge] 会话监听失败: ${errorMessage(error)}`)
      }
    }, { global: true }),
  ]

  let startupSettled = false
  const started = refreshSecret().then(() => {
    if (!disposed) return bridge.start()
  }).catch(() => {
    console.error('[feishu-bridge] 启动失败，请查看凭据与连接配置')
  }).finally(() => {
    startupSettled = true
  })

  disposers.push(
    ctx.on('settings/document-updated', namespace => {
      if (namespace !== name || disposed) return
      void (async () => {
        // A running bridge must observe revocation before the next settings notification.
        if (!startupSettled) await started
        if (!disposed) return bridge.reconfigure()
      })().catch(() => {
        console.warn('[feishu-bridge] SETTINGS_RECONFIGURE_FAILED')
      })
    }, { global: true }),
    ctx.on('credentials/reference-updated', reference => {
      if (reference !== SECRET_REF || disposed) return
      void started.then(refreshSecret).then(() => {
        if (!disposed) return bridge.reconfigure()
      }).catch(() => {
        console.error('[feishu-bridge] 凭据更新失败，请重试保存')
      })
    }, { global: true }),
  )

  return async () => {
    disposed = true
    const stopping = bridge.stop()
    for (const dispose of disposers) dispose()
    onProjection?.()
    await Promise.allSettled([started, stopping])
    await bridge.stop()
  }
}

/** 由 Cordis 调用，返回清理当前插件实例的函数。 */
export function apply(ctx: HostContext, config: BridgeConfig): () => Promise<void> {
  return activateHost(ctx, config, createBridge)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
