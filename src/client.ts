/*
 * @license
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import {
  DEFAULT_REPLY_FOOTER_TEMPLATE,
  REPLY_FOOTER_TEMPLATE_MAX_LENGTH,
  REPLY_FOOTER_VARIABLES,
  isReplyFooterTemplate,
} from './reply-footer-template.js'
import { FEISHU_ONLY_REACTION_EMOJI_KEYS, REACTION_EMOJIS } from './reaction-emoji.js'

// DSH loads this entry as a classic script and owns the React singleton.
(() => {
  const packageName = '@fsyyft-ai/dsh-feishu-bridge'
  const pluginId = 'dsh-feishu-bridge'
  const slot = 'plugins.bundle.config'
  const credentialRef = 'DSH_FEISHU_BRIDGE_APP_SECRET'

  type Disposer = () => void
  type Element = object
  type Child = Element | string | null
  type Translate = (key: MessageKey | EmojiMessageKey) => string

  interface ReactApi {
    createElement(type: string, props: object | null, ...children: Child[]): Element
    createElement<Props>(type: (props: Props) => Element, props: Props): Element
    useState<T>(initial: T | (() => T)): [T, (update: T | ((previous: T) => T)) => void]
    useRef<T>(initial: T): { current: T }
    useEffect(effect: () => Disposer, dependencies: readonly unknown[]): void
  }

  interface Settings {
    appId: string
    allowOpenIds: string
    domain: string
    logLevel: string
    ackEmoji: string
    reactionEmoji: string
    doneEmoji: string
    enableFeishuCard: boolean
    replyFooterTemplate: string
    groupReplyAll: boolean
    injectSender: boolean
    startupNotification: boolean
    groupQuestionNotifications: boolean
    groupFailureNotifications: boolean
    progressStyle: string
    progressVisibleLimit: number
    compactTimeoutSeconds: number
  }

  interface Snapshot {
    status: 'loading' | 'ready' | 'unavailable'
    value?: Partial<Settings> | null
    revision?: number
    writable: boolean
  }

  interface SetOperation {
    op: 'set'
    path: string[]
    value: string | number | boolean
  }

  interface ConfigForm {
    getSnapshot(): Snapshot
    subscribe(listener: () => void): Disposer
    mutate(ops: readonly SetOperation[], expectedRevision?: number): Promise<boolean>
  }

  interface Credentials {
    set?: (ref: string, value: string) => Promise<{ ok: boolean } | undefined>
  }

  interface ClientContext {
    effect(setup: () => Disposer, label: string): void
    locale: { register(namespace: string, dictionaries: typeof messages): Disposer }
    slots: {
      inject(name: typeof slot, setup: () => Disposer): Disposer
      register(
        options: { name: typeof slot; key: string; locale: string },
        component: (props: { t: Translate }) => Element,
      ): Disposer
    }
    configForms?: { get(id: string): ConfigForm | undefined }
    remote?: { credentials?: Credentials }
  }

  interface ModuleLoader {
    load(registration: {
      id: string
      factory(require: (id: string) => unknown): { inject: string[]; apply(ctx: ClientContext): void }
    }): void
  }

  interface Diagnostic {
    online: boolean | null
    credentialsConfigured: boolean | null
    lastInboundAt: string | null
    lastOutboundAt: string | null
  }

  type Draft = { revision?: number; changes: Partial<Settings> & { appSecret?: string } }
  type StringField = 'appId' | 'allowOpenIds'
  type EmojiField = 'ackEmoji' | 'reactionEmoji' | 'doneEmoji'
  type EmojiMessageKey = `emoji_${string}`
  type NumberField = 'progressVisibleLimit' | 'compactTimeoutSeconds'
  type ToggleField = 'enableFeishuCard' | 'groupReplyAll' | 'injectSender' | 'startupNotification' | 'groupQuestionNotifications' | 'groupFailureNotifications'
  type SelectField = 'progressStyle' | 'logLevel'
  type ValueEvent = { target: { value: string } }
  type CheckEvent = { target: { checked: boolean } }
  type SubmitEvent = { preventDefault(): void }
  type Feedback = '' | 'saving' | 'loading' | 'unavailable' | 'readOnly' | 'conflict' | 'invalidProgressLimit'
    | 'invalidCompactTimeout' | 'invalidReplyFooterTemplate' | 'noChanges' | 'credentialsUnavailable'
    | 'secretSaveFailed' | 'saveFailed' | 'saved' | 'reloaded'
  type DiagnosticFeedback = '' | 'diagnosticLoading' | 'diagnosticUpdated' | 'diagnosticFailed'

  const defaults: Settings = {
    appId: '', allowOpenIds: '', domain: 'feishu', ackEmoji: 'Get', reactionEmoji: 'OnIt', doneEmoji: 'Done',
    enableFeishuCard: true, replyFooterTemplate: DEFAULT_REPLY_FOOTER_TEMPLATE,
    groupReplyAll: true, injectSender: false, progressStyle: 'card',
    startupNotification: true, groupQuestionNotifications: false, progressVisibleLimit: 10, compactTimeoutSeconds: 300,
    groupFailureNotifications: false,
    logLevel: 'INFO',
  }
  const replyFooterVariables = REPLY_FOOTER_VARIABLES.map(name => `{${name}}`).join(' · ')

  const formStyle = { display: 'grid', gap: '16px', width: '100%', maxWidth: '48rem', minWidth: 0, overflowWrap: 'anywhere' }
  const sectionStyle = { display: 'grid', gap: '12px', minWidth: 0, margin: 0, padding: '12px', border: '1px solid currentColor', borderRadius: '8px' }
  const gridStyle = { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 12rem), 1fr))', margin: 0 }
  const labelStyle = { display: 'grid', gap: '6px', minWidth: 0 }
  const radioGroupStyle = { display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }
  const inputStyle = { boxSizing: 'border-box', width: '100%', minWidth: 0, font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '8px', padding: '8px 10px' }
  const buttonStyle = { justifySelf: 'start', font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '8px', padding: '8px 14px' }

  function timestamp(raw: unknown): string | null {
    if (typeof raw !== 'number' && typeof raw !== 'string') return null
    if (!raw) return null
    const date = new Date(raw)
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, -5).replace('T', ' ') : null
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
  }

  function flagLabel(value: boolean | null | undefined, whenTrue: MessageKey, whenFalse: MessageKey): MessageKey {
    if (value === true) return whenTrue
    if (value === false) return whenFalse
    return 'unverified'
  }

  function inRange(value: number, min: number, max: number): boolean {
    return Number.isInteger(value) && value >= min && value <= max
  }

  const en = {
    "intro": "Configure the Feishu account and message experience. Saving does not verify connectivity or delivery.",
    "account": "Account",
    "appId": "App ID",
    "appSecret": "App Secret",
    "secretHint": "The secret is never displayed. Leave blank to keep the saved secret.",
    "allowOpenIds": "Allowed open_id values",
    "allowHint": "Separate values with spaces, commas, or semicolons. If empty, the bot replies with your open_id when you message it.",
    "domain": "Feishu domain",
    "feishu": "Feishu",
    "lark": "Lark",
    "experience": "Message experience",
    "ackEmoji": "Accepted emoji",
    "ackHint": "Default: Get. Shown on acceptance and removed when execution starts.",
    "reactionEmoji": "Processing emoji",
    "reactionHint": "Default: OnIt. Shown during execution and removed at the end.",
    "doneEmoji": "Delivered emoji",
    "doneHint": "Default: Done. Added after the final reply and required attachments arrive.",
    "emojiOff": "Off",
    "emojiGuide": "View the official emoji list",
    "emojiOutsideCatalog": "Current or saved key outside this domain's catalog",
    "enableFeishuCard": "Enable Feishu cards",
    "cardHint": "Use cards for menus and messages. Final replies are sent separately from progress.",
    "replyFooterTemplate": "Final reply footer template",
    "replyFooterTemplateHint": "Leave blank to disable the footer. You can use these variables.",
    "progressVisibleLimit": "Entries per progress section",
    "progressLimitHint": "Show the latest 1–64 entries (default 10). Actual totals remain unchanged.",
    "compactTimeoutSeconds": "Maximum compact wait (seconds)",
    "compactTimeoutHint": "Only /compact. Default 300 seconds; 0 means no timeout. Enter an integer from 0 to 2147483. Reaching the limit requests cancellation; check the session for the actual result. No automatic retry.",
    "progressStyle": "Progress display",
    "card": "One progress card",
    "none": "No progress display",
    "groupReplyAll": "Respond without @ in groups",
    "groupHint": "open_id authorization still applies. Grant im:message.group_msg in Feishu and publish the app.",
    "startupNotification": "Startup private notification",
    "startupNotificationHint": "On by default. Send a private startup notice to each authorized user after 30 seconds, with a five-minute per-user cooldown across restarts.",
    "groupQuestionNotifications": "Group question notifications",
    "groupFailureNotifications": "Group failure notifications",
    "groupFailureNotificationsHint": "Notify subscribed groups when a turn fails and needs attention. Requires group question notifications.",
    "groupQuestionNotificationsHint": "Off by default. Enable pending question notifications in subscribed group chats.",
    "injectSender": "Append sender information (inject_sender)",
    "injectSenderHint": "When enabled, the sender’s Feishu Open ID (open_id, starts with ou_), chat ID and message ID are added to the model context as hints. Authorization is checked separately.",
    "scope": "Reply scope (fixed)",
    "replyToTrigger": "replyToTrigger = true. Request replies quote the original Feishu message.",
    "outputScope": "outputScope = feishu_request_only. Conversation results are returned only for requests from Feishu.",
    "save": "Save",
    "saving": "Saving data, please wait…",
    "saved": "Configuration data saved. Connectivity and message delivery still need verification.",
    "noChanges": "No changes to save. Edit the configuration before saving.",
    "invalidProgressLimit": "Not saved: progress entries must be an integer from 1 to 64 and cannot be empty. Correct the value and retry.",
    "invalidCompactTimeout": "Not saved: maximum compact wait must be an integer from 0 to 2147483 and cannot be empty. Correct the value and retry.",
    "invalidReplyFooterTemplate": `Enter up to ${REPLY_FOOTER_TEMPLATE_MAX_LENGTH} characters on one line. Use plain text with ordinary spaces, supported separators such as ·, and the listed variables in braces. Clear the field to disable the footer.`,
    "saveFailed": "Save failed. Your draft is preserved. Retry, or reload the latest configuration before editing if it changed elsewhere.",
    "conflict": "Configuration changed elsewhere. Your draft is preserved. Reload the latest configuration before editing and saving again.",
    "reloadHint": "Reloading discards all unsaved edits and clears the secret entered here. Saved credentials will not be deleted.",
    "reload": "Discard draft and reload",
    "reloaded": "Loaded the latest available configuration. Unsaved edits and the entered secret were cleared.",
    "credentialsUnavailable": "The credentials service is unavailable. Configuration was not saved. Your draft is preserved; retry later.",
    "secretSaveFailed": "Save did not fully complete. The secret may already be stored in credentials. Configuration changes are not confirmed saved. Your draft is preserved; check and retry. Reloading clears the entered secret.",
    "loading": "Loading configuration…",
    "unavailable": "Configuration is unavailable. Reopen settings later.",
    "readOnly": "This configuration is read-only and cannot be saved.",
    "logLevel": "Bridge log level",
    "WARN": "WARN (warnings only)",
    "INFO": "INFO (default, includes warnings)",
    "DEBUG": "DEBUG (detailed diagnostics)",
    "logLevelHint": "DEBUG includes INFO and WARN and adds debug.log for diagnostics and feishu-messages.log for message content, which may be sensitive. Changes take effect on save.",
    "diagnostics": "Connection and message diagnostics",
    "credentials": "Credential validity",
    "websocket": "WebSocket connection",
    "inbound": "Latest inbound message",
    "outbound": "Latest successful delivery",
    "unverified": "Unverified",
    "diagnosticHint": "Refresh to obtain a backend snapshot; there is no automatic polling. Configured credentials are not verified credentials, and being online does not verify delivery. Times are shown in UTC. Follow the steps below to verify.",
    "refreshDiagnostics": "Refresh diagnostics",
    "diagnosticLoading": "Loading diagnostics…",
    "diagnosticUpdated": "Diagnostic snapshot updated. Refresh again to see later changes.",
    "diagnosticFailed": "Diagnostics could not be loaded. Current status is unverified. Try again later.",
    "configured": "Configuration complete (credential validity unverified)",
    "notConfigured": "Not configured",
    "online": "Online (backend snapshot)",
    "offline": "Offline (backend snapshot)",
    "noRecord": "No record",
    "verifyCredentials": "Check the app ID, secret, and permissions in the Feishu developer console. Never paste secrets into messages or logs.",
    "verifySocket": "Confirm the app is published and long-connection event subscriptions are enabled; check runtime logs for actual connection status.",
    "verifyInbound": "Send a test request from an authorized open_id and check the inbound record and acceptance on the original message.",
    "verifyOutbound": "Confirm the final reply and required attachments arrive as replies to that test message. A completion emoji is not a substitute for delivery records."
  }

  type MessageKey = keyof typeof en

  const zh: Record<MessageKey, string> = {
    "intro": "配置飞书账号与消息体验。保存配置不代表连接或收发验证通过。",
    "account": "账号",
    "appId": "App ID",
    "appSecret": "App Secret",
    "secretHint": "密钥不回显；留空保留已保存密钥。",
    "allowOpenIds": "允许发言的 open_id",
    "allowHint": "多个 open_id 可用空格、逗号或分号分隔。留空后，给机器人发消息即可收到你的 open_id。",
    "domain": "飞书域名",
    "feishu": "飞书",
    "lark": "Lark",
    "experience": "消息体验",
    "ackEmoji": "已接收表情",
    "ackHint": "默认 Get，接纳时显示，开始执行后移除。",
    "reactionEmoji": "处理中表情",
    "reactionHint": "默认 OnIt，实际处理时显示，结束时移除。",
    "doneEmoji": "完成表情",
    "doneHint": "默认 Done，正式结果与必要附件送达后显示。",
    "emojiOff": "关闭",
    "emojiGuide": "查看飞书官方表情清单",
    "emojiOutsideCatalog": "当前或已保存的 Key，此域名的官方清单未收录",
    "enableFeishuCard": "启用飞书卡片",
    "cardHint": "用于菜单与消息卡片。正式答复与进度分开发送。",
    "replyFooterTemplate": "正式答复页脚模板",
    "replyFooterTemplateHint": "留空关闭页脚。可使用下列变量。",
    "progressVisibleLimit": "每个进度区展示条数",
    "progressLimitHint": "显示最近 1–64 条，默认 10 条；真实总次数不变。",
    "compactTimeoutSeconds": "压缩最大时长（秒）",
    "compactTimeoutHint": "仅用于 /compact。默认 300 秒；0 无超时。请输入 0–2147483 的整数。达到时长会请求取消，实际结果需查看会话，不自动重跑。",
    "progressStyle": "进度展示",
    "card": "单张进度卡",
    "none": "不显示进度",
    "groupReplyAll": "群聊无需 @ 触发",
    "groupHint": "仍检查 open_id 授权；需在飞书授予 im:message.group_msg 权限并发布应用。",
    "startupNotification": "启动私聊通知",
    "startupNotificationHint": "默认开启。连接启动 30 秒后向每位授权用户发送私聊通知。每位用户 5 分钟内只通知一次，重启后继续去重。",
    "groupQuestionNotifications": "群聊待答通知",
    "groupFailureNotifications": "群聊异常通知",
    "groupFailureNotificationsHint": "默认关闭。开启群聊待答通知并关注会话后，向原群发送需要人工处理的异常。",
    "groupQuestionNotificationsHint": "默认关闭。开启后，已订阅的群聊可以收到待答问题通知。",
    "injectSender": "附加发送者信息（inject_sender）",
    "injectSenderHint": "开启后，发送者的飞书 Open ID（open_id，以 ou_ 开头）、chat ID 与 message ID 会作为提示写入模型上下文。授权另行检查。",
    "scope": "回传范围（固定）",
    "replyToTrigger": "replyToTrigger = true。请求回复引用原始飞书消息。",
    "outputScope": "outputScope = feishu_request_only。只回传由飞书发起的请求结果。",
    "save": "保存",
    "saving": "正在保存数据，请稍候…",
    "saved": "配置数据已保存。连接与消息收发仍需独立验证。",
    "noChanges": "没有需要保存的修改。请先修改配置后再保存。",
    "invalidProgressLimit": "未保存：进度展示条数必须为 1–64 的整数，不能为空。请修改后重试。",
    "invalidCompactTimeout": "未保存：压缩最大时长必须为 0–2147483 的整数，不能为空。请修改后重试。",
    "invalidReplyFooterTemplate": `请输入最多 ${REPLY_FOOTER_TEMPLATE_MAX_LENGTH} 个字符的单行模板。请使用纯文本、普通空格、· 等支持的分隔符和下列带大括号的变量。清空输入框可关闭页脚。`,
    "saveFailed": "保存失败，草稿已保留。请重试；如配置已变更，请重新加载最新配置后编辑。",
    "conflict": "配置已在其他位置更新。草稿仍保留，请重新加载最新配置后再编辑保存。",
    "reloadHint": "重新加载会丢弃所有未保存修改，并清空本次输入的密钥；不会删除已保存的凭据。",
    "reload": "丢弃草稿并重新加载",
    "reloaded": "已加载最新可用配置，未保存修改与输入密钥已清空。",
    "credentialsUnavailable": "凭据服务不可用，未保存配置。草稿已保留，请稍后重试。",
    "secretSaveFailed": "保存未全部完成，密钥可能已写入凭据存储。普通配置未确认保存，草稿已保留。请检查后重试；重新加载会清空输入密钥。",
    "loading": "正在加载配置…",
    "unavailable": "配置暂不可用，请稍后重新打开配置页。",
    "readOnly": "当前配置不可写，无法保存。",
    "logLevel": "桥接日志级别",
    "WARN": "WARN（仅警告）",
    "INFO": "INFO（默认，含警告）",
    "DEBUG": "DEBUG（详细诊断）",
    "logLevelHint": "DEBUG 包含 INFO 和 WARN，另将诊断写入 debug.log，将消息内容写入 feishu-messages.log（可能含敏感信息）。保存后生效。",
    "diagnostics": "连接与消息诊断",
    "credentials": "凭据有效性",
    "websocket": "WebSocket 连接",
    "inbound": "最近入站",
    "outbound": "最近出站成功",
    "unverified": "未验证",
    "diagnosticHint": "点击刷新获取后端诊断快照，不自动轮询。凭据已配置不代表有效；连接在线不代表收发通过。时间以 UTC 显示，请结合以下步骤验证。",
    "refreshDiagnostics": "刷新诊断",
    "diagnosticLoading": "正在获取诊断…",
    "diagnosticUpdated": "已刷新诊断快照，后续状态变化需再次刷新。",
    "diagnosticFailed": "无法获取诊断，当前状态未验证。请稍后重试。",
    "configured": "配置齐全（未验证凭据有效性）",
    "notConfigured": "未配置",
    "online": "在线（后端快照）",
    "offline": "离线（后端快照）",
    "noRecord": "暂无记录",
    "verifyCredentials": "在飞书开发者后台核对应用 ID、密钥和权限；不要在消息或日志中粘贴密钥。",
    "verifySocket": "确认应用已发布、启用长连接事件订阅，并检查运行日志中的实际连接状态。",
    "verifyInbound": "使用已授权的 open_id 发起一条测试请求，检查入站记录与原消息的已接收状态。",
    "verifyOutbound": "确认正式回复及必要附件引用该测试消息并送达；完成表情不能替代收发记录。"
  }

  const emojiMessage = (key: string): EmojiMessageKey => `emoji_${key}`
  const emojiKeys: readonly string[] = REACTION_EMOJIS.map(([key]) => key)
  const larkEmojiKeys = emojiKeys.filter(key => !FEISHU_ONLY_REACTION_EMOJI_KEYS.has(key))
  const messages = {
    zh: { ...zh, ...Object.fromEntries(REACTION_EMOJIS.map(([key, description]) => [emojiMessage(key), `${key}（${description}）`])) },
    en: { ...en, ...Object.fromEntries(REACTION_EMOJIS.map(([key, , description]) => [emojiMessage(key), `${key} (${description})`])) },
  }

  const browser = window as typeof window & { __ModuleLoader__: ModuleLoader }
  browser.__ModuleLoader__.load({
    id: packageName,
    factory(require) {
      const React = require('react') as ReactApi
      const h = React.createElement

      function useSnapshot(form: ConfigForm): Snapshot {
        const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
        React.useEffect(() => {
          const update = () => setSnapshot(form.getSnapshot())
          const unsubscribe = form.subscribe(update)
          update()
          return unsubscribe
        }, [form])
        return snapshot
      }

      function FeishuConfig({ form, credentials, t }: { form: ConfigForm; credentials?: Credentials; t: Translate }): Element {
        const snapshot = useSnapshot(form)
        const [draft, setDraft] = React.useState<Draft | null>(null)
        const [status, setStatus] = React.useState<Feedback>('')
        const [busy, setBusy] = React.useState(false)
        const saving = React.useRef(false)
        const [diagnostic, setDiagnostic] = React.useState<Diagnostic | null>(null)
        const [diagnosticState, setDiagnosticState] = React.useState<DiagnosticFeedback>('')
        const refreshing = React.useRef(false)

        async function refreshDiagnostics(): Promise<void> {
          if (refreshing.current) return
          refreshing.current = true
          setDiagnosticState('diagnosticLoading')
          try {
            const response = await browser.fetch('/api/feishu-bridge/status', { credentials: 'same-origin', cache: 'no-store' })
            if (!response.ok) throw new Error('Diagnostics unavailable')
            const result: unknown = await response.json()
            if (!isRecord(result) || !result.ok || !isRecord(result.value)) throw new Error('Diagnostics unavailable')
            // Only show allowlisted, type-checked values from the Host response.
            const value = result.value
            setDiagnostic({
              online: typeof value.online === 'boolean' ? value.online : null,
              credentialsConfigured: typeof value.configured === 'boolean' ? value.configured : null,
              lastInboundAt: timestamp(value.lastInboundAt),
              lastOutboundAt: timestamp(value.lastOutboundAt),
            })
            setDiagnosticState('diagnosticUpdated')
          } catch {
            setDiagnostic(null)
            setDiagnosticState('diagnosticFailed')
          } finally {
            refreshing.current = false
          }
        }

        const diagnosticValues: readonly (readonly [MessageKey, string])[] = [
          ['credentials', t(flagLabel(diagnostic?.credentialsConfigured, 'configured', 'notConfigured'))],
          ['websocket', t(flagLabel(diagnostic?.online, 'online', 'offline'))],
          ['inbound', diagnostic ? diagnostic.lastInboundAt ?? t('noRecord') : t('unverified')],
          ['outbound', diagnostic ? diagnostic.lastOutboundAt ?? t('noRecord') : t('unverified')],
        ]

        function current<Key extends keyof Settings>(key: Key): Settings[Key] {
          return draft?.changes[key] ?? snapshot.value?.[key] ?? defaults[key]
        }

        // Never read the App Secret from the Host snapshot.
        const secret = draft?.changes.appSecret ?? ''
        const stale = draft !== null && draft.revision !== snapshot.revision
        const available = snapshot.status === 'ready' && snapshot.writable === true
        const disabled = !available || busy
        const state = busy ? 'saving' : snapshot.status === 'loading' ? 'loading'
          : snapshot.status !== 'ready' ? 'unavailable' : !snapshot.writable ? 'readOnly' : status

        async function save(event: SubmitEvent): Promise<void> {
          event.preventDefault()
          if (!available || saving.current) return
          if (stale) { setStatus('conflict'); return }
          if (!inRange(current('progressVisibleLimit'), 1, 64)) { setStatus('invalidProgressLimit'); return }
          if (!inRange(current('compactTimeoutSeconds'), 0, 2147483)) { setStatus('invalidCompactTimeout'); return }
          if (draft === null) { setStatus('noChanges'); return }
          const template = draft.changes.replyFooterTemplate
          if (template !== undefined && !isReplyFooterTemplate(template)) { setStatus('invalidReplyFooterTemplate'); return }

          const { appSecret = '', ...changes } = draft.changes
          const ops = Object.entries(changes).map(([key, value]): SetOperation => ({
            op: 'set', path: [key], value: typeof value === 'string' && key !== 'replyFooterTemplate' ? value.trim() : value,
          }))
          const hasSecret = appSecret.trim().length > 0
          if (ops.length === 0 && !hasSecret) { setStatus('noChanges'); return }

          saving.current = true
          setBusy(true)
          setStatus('')
          let secretAttempted = false
          try {
            if (hasSecret) {
              if (!credentials?.set) { setStatus('credentialsUnavailable'); return }
              secretAttempted = true
              const outcome = await credentials.set(credentialRef, appSecret)
              if (!outcome?.ok) { setStatus('secretSaveFailed'); return }
            }
            const ok = ops.length ? await form.mutate(ops, draft.revision) : true
            setStatus(ok ? 'saved' : secretAttempted ? 'secretSaveFailed' : 'saveFailed')
            if (ok) setDraft(null)
          } catch {
            // A remote error could contain credentials. Render localized feedback only.
            setStatus(secretAttempted ? 'secretSaveFailed' : 'saveFailed')
          } finally {
            setBusy(false)
            saving.current = false
          }
        }

        function change<Key extends keyof Draft['changes']>(key: Key, next: Draft['changes'][Key]): void {
          setDraft(previous => ({
            revision: previous === null ? snapshot.revision : previous.revision,
            changes: { ...previous?.changes, [key]: next },
          }))
          setStatus('')
        }

        function reload(): void {
          if (saving.current) return
          setDraft(null)
          setStatus('reloaded')
        }

        const text = (key: StringField | 'appSecret', hint?: MessageKey) => {
          const isSecret = key === 'appSecret'
          return h('label', { style: labelStyle }, t(key), h('input', {
            name: key, type: isSecret ? 'password' : 'text', autoComplete: isSecret ? 'new-password' : 'off',
            value: isSecret ? secret : current(key), disabled,
            onChange: (event: ValueEvent) => change(key, event.target.value), style: inputStyle,
          }), hint ? h('small', null, t(hint)) : null)
        }
        const number = (key: NumberField, min: number, max: number, hint: MessageKey) => {
          const value = current(key)
          return h('label', { style: labelStyle }, t(key), h('input', {
            name: key, type: 'number', min, max, step: 1, required: true,
            value: Number.isFinite(value) ? value : '', disabled,
            onChange: (event: ValueEvent) => change(key, event.target.value === '' ? NaN : Number(event.target.value)),
            style: inputStyle,
          }), h('small', null, t(hint)))
        }
        const select = (key: SelectField, options: readonly MessageKey[], hint?: MessageKey) => h('label', { style: labelStyle }, t(key),
          h('select', {
            name: key, value: current(key), disabled, style: inputStyle,
            onChange: (event: ValueEvent) => change(key, event.target.value),
          }, ...options.map(option => h('option', { key: option, value: option }, t(option)))),
          hint ? h('small', null, t(hint)) : null)
        const selectedDomain = current('domain')
        const domain = h('fieldset', { style: { ...labelStyle, border: 0, padding: 0, margin: 0 } },
          h('legend', null, t('domain')),
          h('div', { style: radioGroupStyle }, ...(['feishu', 'lark'] as const).map(value =>
            h('label', { key: value }, h('input', {
              name: 'domain', type: 'radio', value, checked: selectedDomain === value, disabled,
              onChange: (event: ValueEvent) => change('domain', event.target.value),
            }), ' ', t(value)))))
        const availableEmojiKeys = selectedDomain === 'lark' ? larkEmojiKeys : emojiKeys
        const emoji = (key: EmojiField, hint: MessageKey) => {
          const value = current(key)
          const saved = snapshot.value?.[key] ?? defaults[key]
          const retainedKeys = [...new Set([value, saved])].filter(key => key && !availableEmojiKeys.includes(key))
          return h('label', { style: labelStyle }, t(key),
            h('select', {
              name: key, value, disabled, style: inputStyle,
              onChange: (event: ValueEvent) => change(key, event.target.value),
            },
            h('option', { value: '' }, t('emojiOff')),
            ...retainedKeys.map(key => h('option', { key, value: key }, `${key}（${t('emojiOutsideCatalog')}）`)),
            ...availableEmojiKeys.map(key => h('option', { key, value: key }, t(emojiMessage(key))))),
            h('small', null, t(hint)))
        }
        const toggle = (key: ToggleField, hint: MessageKey) => h('label', { style: labelStyle },
          h('span', null, h('input', {
            name: key, type: 'checkbox', checked: current(key), disabled,
            onChange: (event: CheckEvent) => change(key, event.target.checked),
          }), ' ', t(key)), h('small', null, t(hint)))
        const section = (title: MessageKey, ...children: Child[]) => h('fieldset', { style: sectionStyle },
          h('legend', null, t(title)), ...children)
        const feedback = () => state ? h('p', {
          role: 'alert', 'aria-live': 'polite', 'aria-atomic': true, style: { margin: 0 },
        }, t(state)) : null

        return h('form', { onSubmit: save, noValidate: true, style: formStyle, 'aria-busy': busy },
          h('p', { style: { margin: 0 } }, t('intro')),
          feedback(),
          section('account', text('appId'), text('appSecret', 'secretHint'), text('allowOpenIds', 'allowHint'), domain),
          section('experience',
            h('div', { style: gridStyle }, emoji('ackEmoji', 'ackHint'), emoji('reactionEmoji', 'reactionHint'), emoji('doneEmoji', 'doneHint')),
            h('a', {
              href: 'https://open.feishu.cn/document/server-docs/im-v1/message-reaction/emojis-introduce',
              target: '_blank', rel: 'noopener noreferrer',
              style: { color: 'inherit', textDecoration: 'underline', justifySelf: 'start' },
            }, t('emojiGuide')),
            toggle('enableFeishuCard', 'cardHint'),
            h('label', { style: labelStyle }, t('replyFooterTemplate'), h('textarea', {
              name: 'replyFooterTemplate', rows: 3, disabled, style: inputStyle,
              value: current('replyFooterTemplate'),
              'aria-invalid': status === 'invalidReplyFooterTemplate',
              onChange: (event: ValueEvent) => change('replyFooterTemplate', event.target.value),
            }), h('small', null, t('replyFooterTemplateHint'), ' ', replyFooterVariables)),
            select('progressStyle', ['card', 'none']),
            number('progressVisibleLimit', 1, 64, 'progressLimitHint'),
            number('compactTimeoutSeconds', 0, 2147483, 'compactTimeoutHint'),
            toggle('groupReplyAll', 'groupHint'), toggle('injectSender', 'injectSenderHint'),
            toggle('startupNotification', 'startupNotificationHint'),
            toggle('groupQuestionNotifications', 'groupQuestionNotificationsHint'),
            toggle('groupFailureNotifications', 'groupFailureNotificationsHint')),
          section('scope', h('p', null, t('replyToTrigger')), h('p', null, t('outputScope'))),
          select('logLevel', ['WARN', 'INFO', 'DEBUG'], 'logLevelHint'),
          h('div', { style: { display: 'grid', gap: '8px' } },
            h('button', { type: 'submit', disabled, style: buttonStyle }, t(busy ? 'saving' : 'save')), feedback()),
          stale ? h('p', { role: 'alert' }, t('conflict')) : null,
          draft ? h('div', null, h('p', null, t('reloadHint')),
            h('button', { type: 'button', disabled: busy || snapshot.status !== 'ready', onClick: reload, style: buttonStyle }, t('reload'))) : null,
          section('diagnostics',
            h('dl', { style: gridStyle }, ...diagnosticValues.map(([key, value]) => h('div', { key },
              h('dt', null, t(key)), h('dd', { style: { margin: '4px 0' } }, value)))),
            h('button', {
              type: 'button', name: 'refreshDiagnostics', disabled: diagnosticState === 'diagnosticLoading',
              onClick: refreshDiagnostics, style: buttonStyle,
            }, t('refreshDiagnostics')),
            diagnosticState ? h('p', { role: diagnosticState === 'diagnosticFailed' ? 'alert' : 'status' }, t(diagnosticState)) : null,
            h('p', null, t('diagnosticHint')),
            h('ol', { style: { paddingInlineStart: '1.5rem', margin: 0 } },
              ...(['verifyCredentials', 'verifySocket', 'verifyInbound', 'verifyOutbound'] as const).map(key => h('li', { key }, t(key))))),
        )
      }

      return {
        inject: ['slots', 'configForms', 'locale', 'remote', 'remote.credentials'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(packageName, messages), 'feishu-bridge.locale')
          ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key: packageName, locale: packageName },
            function FeishuConfigSlot({ t }) {
              let form: ConfigForm | undefined
              try { form = ctx.configForms?.get(pluginId) } catch { /* Settings service unavailable. */ }
              if (!form) return h('p', { role: 'status' }, t('unavailable'))
              return h(FeishuConfig, { form, credentials: ctx.remote?.credentials, t })
            }))
        },
      }
    },
  })
})()
