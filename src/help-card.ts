/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { mutedWelcomeMarkdown, welcomeText } from './welcome-message.js'

const groups = {
  sessions: {
    title: '工作区与会话',
    entries: [
      ['/workspaces', '查看工作区。', 'workspaces'],
      ['/use <序号>', '进入工作区。'],
      ['/sessions', '查看会话。', 'sessions'],
      ['/switch <序号>', '切换会话。'],
      ['/new', '新建会话。', 'new'],
      ['/rename <新名称>', '给当前绑定的会话改名。'],
      ['/unbind', '解除绑定。', 'unbind'],
      ['/models', '查看可用模型并点选切换。', 'model'],
      ['/model <模型名称或序号>', '直接切换当前会话的模型。'],
    ],
  },
  questions: {
    title: '关注与待答',
    entries: [
      ['/watch [序号]', '关注会话。'],
      ['/unwatch [序号]', '取关。'],
      ['/watching', '查看关注。', 'watching'],
      ['/pending', '查看待答。', 'pending'],
      ['/back', '从题卡切换的会话返回。', 'back'],
    ],
  },
  maintenance: {
    title: '维护与恢复',
    entries: [
      ['/status', '查看当前绑定与队列。', 'status'],
      ['/stop', '停止当前会话的本轮运行。', 'stop'],
      ['/ps <补充指令>', '给当前运行中的任务补充指令。'],
      ['/follow', '在私聊同步当前轮进展和结果。'],
      ['/compact', '压缩会话历史。', 'compact'],
      ['/resend [消息ID]', '重发未送达结果。'],
    ],
  },
} as const

export type HelpGroup = keyof typeof groups

export function isHelpGroup(value: string | undefined): value is HelpGroup {
  return value === 'sessions' || value === 'questions' || value === 'maintenance'
}

const actions = {
  new: { group: 'sessions', label: '新建' },
  unbind: { group: 'sessions', label: '解除' },
  back: { group: 'questions', label: '返回' },
  stop: { group: 'maintenance', label: '停止' },
  compact: { group: 'maintenance', label: '压缩' },
} as const

export type HelpAction = keyof typeof actions

export function isHelpAction(value: string | undefined): value is HelpAction {
  return value !== undefined && Object.hasOwn(actions, value)
}

export function helpActionGroup(action: HelpAction): HelpGroup {
  return actions[action].group
}

type NamedTarget = { id: string; title: string }
export type NewSessionTarget = { workspaceId: string; cwd?: never } | { cwd: string; workspaceId?: never }
export interface HelpContext {
  newTarget?: NewSessionTarget
  workspace?: NamedTarget
  session?: NamedTarget
  bindingRevision?: symbol
  back?: { workspace?: NamedTarget; session?: NamedTarget }
}

export function helpText() {
  return ['/help  查看命令。', ...Object.values(groups).flatMap(group => [
    '', group.title, ...group.entries.map(([command, description]) => `${command}  ${description}`),
  ]), '', '普通文字、图片和文件会排队，不打断正在跑的回合。', '', welcomeText].join('\n')
}

function escapeMarkdown(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()#!|~])/g, '\\$1').replace(/[\r\n]+/g, ' ')
}

function directoryCode(directory: string): string {
  const fence = '`'.repeat(Math.max(0, ...Array.from(directory.matchAll(/`+/g), match => match[0].length)) + 1)
  return `${fence} ${directory} ${fence}`
}

function explainAction(action: HelpAction, { newTarget, workspace, session, back }: HelpContext): string {
  switch (action) {
    case 'new':
      if (workspace) return `在工作区「${escapeMarkdown(workspace.title)}」新建并绑定会话。`
      if (newTarget?.cwd) return `在当前会话目录 ${directoryCode(newTarget.cwd)} 新建并绑定会话。`
      return '暂无可用的新建位置，请先选择工作区。'
    case 'unbind': {
      const target = session ? `解除当前飞书聊天与会话「${escapeMarkdown(session.title)}」的绑定。` : '当前飞书聊天未绑定会话。'
      const kept = workspace ? `保留工作区「${escapeMarkdown(workspace.title)}」。` : '保留工作区选择。'
      return `${target}${kept}重新绑定前，新发的普通消息暂停转发。`
    }
    case 'back': {
      if (!back) return '没有可恢复的切换前状态。'
      const restored = back.session ? `恢复切换前的会话「${escapeMarkdown(back.session.title)}」。` : '恢复切换前未绑定会话的状态。'
      return back.workspace ? `${restored}同时恢复工作区「${escapeMarkdown(back.workspace.title)}」。` : restored
    }
    case 'stop':
      return session ? `停止会话「${escapeMarkdown(session.title)}」的本轮运行，保留排队消息。` : '当前飞书聊天未绑定会话。'
    case 'compact': {
      const target = session ? `压缩会话「${escapeMarkdown(session.title)}」的历史，减少上下文占用。` : '压缩当前绑定会话的历史，减少上下文占用。'
      return `${target}会话忙碌时跳过，当前任务会继续运行。`
    }
  }
}

export function helpCard(token: string, group: HelpGroup, context: HelpContext, revision: string) {
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const markdown = (content: string) => ({ tag: 'markdown', content })
  const muted = (content: string) => markdown(`<font color="grey">${content}</font>`)
  const button = (label: string, action: string, id: string, { selected = false, disabled = false } = {}) => ({
    tag: 'button', text: plain(label), type: selected ? 'primary' : 'default', disabled,
    behaviors: [{ type: 'callback', value: { token, action, id, ...(action === 'help-run' && { revision }) } }],
  })
  const buttonColumn = (element: ReturnType<typeof button>) => ({
    tag: 'column', width: 'auto', vertical_align: 'center', elements: [element],
  })
  const tabs = Object.entries(groups).map(([id, section]) => buttonColumn(button(section.title, 'help-tab', id, { selected: group === id })))
  const rows = groups[group].entries.map(([command, description, target]) => {
    const runnable = isHelpAction(target)
    const shortcut = runnable ? button(actions[target].label, 'help-run', target, { disabled: target === 'back' && !context.back })
      : target ? button(target === 'model' ? '模型' : '查看', 'help-open', target) : undefined
    return {
      tag: 'column_set', flex_mode: 'none', columns: [
        { tag: 'column', width: 'weighted', weight: 1, vertical_align: 'center', elements: [
          markdown(`\`${command}\``), muted(runnable ? explainAction(target, context) : description),
        ] },
        ...(shortcut ? [buttonColumn(shortcut)] : []),
      ],
    }
  })
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: plain('飞书会话桥 · 帮助'), template: 'blue' },
    body: { elements: [
      { tag: 'column_set', flex_mode: 'none', columns: tabs },
      ...rows,
      { tag: 'hr' },
      muted('带参数的命令可在聊天中输入。'),
      { ...markdown(mutedWelcomeMarkdown), text_size: 'notation' },
    ] },
  }
}
