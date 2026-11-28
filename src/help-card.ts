/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

const groups = {
  sessions: {
    title: '工作区与会话',
    entries: [
      ['/workspaces', '查看工作区', 'workspaces'],
      ['/use <序号>', '进入工作区'],
      ['/sessions', '查看会话', 'sessions'],
      ['/switch <序号>', '切换会话'],
      ['/new', '新建会话'],
      ['/unbind', '解除绑定'],
    ],
  },
  questions: {
    title: '关注与待答',
    entries: [
      ['/watch [序号]', '关注会话'],
      ['/unwatch [序号]', '取关'],
      ['/watching', '查看关注', 'watching'],
      ['/pending', '查看待答', 'pending'],
      ['/back', '从题卡切换的会话返回'],
    ],
  },
  maintenance: {
    title: '维护与恢复',
    entries: [
      ['/status', '查看当前绑定与队列', 'status'],
      ['/compact', '压缩会话历史'],
      ['/resend [消息ID]', '重发未送达结果'],
    ],
  },
} as const

export type HelpGroup = keyof typeof groups

export function isHelpGroup(value: string | undefined): value is HelpGroup {
  return value === 'sessions' || value === 'questions' || value === 'maintenance'
}

export function helpText() {
  return ['/help  查看命令', ...Object.values(groups).flatMap(group => [
    '', group.title, ...group.entries.map(([command, description]) => `${command}  ${description}`),
  ]), '', '普通文字、图片和文件会排队，不打断正在跑的回合。'].join('\n')
}

export function helpCard(token: string, group: HelpGroup) {
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const button = (label: string, action: string, id: string, selected = false) => ({
    tag: 'button', text: plain(label), type: selected ? 'primary' : 'default', value: { token, action, id },
  })
  const tabs = Object.entries(groups).map(([id, section]) => button(section.title, 'help-tab', id, group === id))
  const rows = groups[group].entries.map(([command, description, target]) => ({
    tag: 'column_set', flex_mode: 'none', columns: [
      { tag: 'column', width: 'weighted', weight: 5, elements: [
        { tag: 'markdown', content: `\`${command}\`\n${description}` },
      ] },
      ...(target ? [{ tag: 'column', width: 'auto', vertical_align: 'center', elements: [button('查看', 'help-open', target)] }] : []),
    ],
  }))
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: plain('飞书会话桥 · 帮助'), template: 'blue' },
    elements: [{ tag: 'action', actions: tabs }, ...rows, { tag: 'note', elements: [plain('带参数的命令可在聊天中输入。')] }],
  }
}
