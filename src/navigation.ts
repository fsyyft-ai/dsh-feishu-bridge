// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto'

export type NavigationKind = 'workspaces' | 'sessions' | 'replay'

export interface NavigationItem {
  id: string
  title: string
  path?: string
  cwd?: string
  status?: string
  sessionCount?: number
  updatedAt?: unknown
}

interface NavigationEvent {
  openId: string
  chatId: string
  messageId: string
  value?: { token?: unknown } | null
}

export interface NavigationMenu<Item extends NavigationItem = NavigationItem> {
  token: string
  owner: string
  chatId: string
  triggerId: string
  kind: NavigationKind
  items: Item[]
  page: number
  expires: number
  cardId?: string
  workspaceId?: string
  chatType?: 'p2p' | 'group'
  requestId?: string
}

const pageSize = 6

// Tokens belong to this process and reconnecting clears outstanding menus.
export function createNavigation<Item extends NavigationItem = NavigationItem>({ now = Date.now, ttl = 10 * 60_000, limit = 100 } = {}) {
  const menus = new Map<string, NavigationMenu<Item>>()
  return {
    issue(event: NavigationEvent, kind: NavigationKind, items: Item[], page = 0, token?: string) {
      const previous = token ? menus.get(token) : undefined
      token ||= randomUUID()
      const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1)
      const menu: NavigationMenu<Item> = {
        token, owner: event.openId, chatId: event.chatId, triggerId: event.messageId,
        kind, items, page: Math.max(0, Math.min(page, lastPage)),
        expires: previous?.expires ?? now() + ttl, cardId: previous?.cardId,
      }
      menus.set(token, menu)
      for (const key of menus.keys()) {
        if (menus.size <= limit) break
        menus.delete(key)
      }
      return menu
    },
    bind(menu: NavigationMenu<Item>, cardId: string | undefined) {
      menu.cardId = cardId
    },
    validate(event: NavigationEvent, allowed: ReadonlySet<string>) {
      const token = event.value?.token
      const menu = typeof token === 'string' ? menus.get(token) : undefined
      if (!menu || now() >= menu.expires || !allowed.has(event.openId) || menu.owner !== event.openId
        || menu.chatId !== event.chatId || !menu.cardId || menu.cardId !== event.messageId) return undefined
      return menu
    },
    clear() {
      menus.clear()
    },
  }
}

const shanghaiTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: '2-digit', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

export function formatUpdatedAt(value: unknown): string {
  let milliseconds = NaN
  if (typeof value === 'number' || (typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim()))) {
    const epoch = Number(value)
    milliseconds = Math.abs(epoch) < 1e11 ? epoch * 1000 : epoch
  } else if (typeof value === 'string') {
    // Require ISO and an explicit zone on date-times.
    const iso = value.trim()
    const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/)
    if (!match) return '时间未知'
    const [, year, month, day] = match
    const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`)
    if (!Number.isFinite(calendar.getTime()) || calendar.getUTCMonth() + 1 !== Number(month)
      || calendar.getUTCDate() !== Number(day)) return '时间未知'
    milliseconds = Date.parse(iso)
  }
  const date = new Date(milliseconds)
  if (!Number.isFinite(date.getTime())) return '时间未知'
  const parts = Object.fromEntries(shanghaiTime.formatToParts(date).map(part => [part.type, part.value]))
  return ['year', 'month', 'day', 'hour', 'minute', 'second'].map(key => parts[key]).join('')
}

function escapeMarkdown(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()#!|~])/g, '\\$1').replace(/[\r\n]+/g, ' ')
}

interface NavigationCardElement {
  tag: string
  text?: { tag: string; content: string }
  actions?: unknown[]
  elements?: { tag: string; content: string }[]
}

export function navigationCard(menu: NavigationMenu, current?: string | null, isWatching?: (id: string) => boolean) {
  const button = (text: string, action: string, extra: { id?: string; page?: number } = {}) => ({
    tag: 'button', text: { tag: 'plain_text', content: text }, value: { token: menu.token, action, ...extra },
  })
  const workspaces = menu.kind === 'workspaces'
  const currentLabel = workspaces ? '当前工作区' : '当前会话'
  const selectedItem = menu.items.find(item => item.id === current)
  const elements: NavigationCardElement[] = [{ tag: 'div', text: {
    tag: 'lark_md', content: `<font color="blue">▶ ${currentLabel}</font>：**${escapeMarkdown(selectedItem?.title || current || '未选择')}**`,
  } }]
  for (const item of menu.items.slice(menu.page * pageSize, (menu.page + 1) * pageSize)) {
    const selected = item.id === current
    if (selected) elements.push({ tag: 'div', text: { tag: 'lark_md', content: `<font color="blue">▶ ${currentLabel}</font>` } })
    const location = item.path || item.cwd || ''
    const status = item.status ? ` · 执行状态：${item.status}` : ''
    const count = item.sessionCount !== undefined ? ` · ${item.sessionCount} 个会话` : ''
    const updated = menu.kind === 'sessions' ? ` · ${formatUpdatedAt(item.updatedAt)}` : ''
    elements.push({ tag: 'div', text: { tag: 'plain_text', content: `${selected ? '▶ ' : ''}${item.title}\n${location}${status}${count}${updated}` } })
    const actions = [{
      ...button(selected ? '当前选择' : workspaces ? '进入' : '继续', workspaces ? 'use' : 'switch', { id: item.id }),
      type: selected ? 'primary' : 'default',
    }]
    if (menu.kind === 'sessions' && isWatching) {
      const watching = isWatching(item.id)
      actions.push({ ...button(watching ? '取消关注' : '关注', watching ? 'unwatch' : 'watch', { id: item.id }), type: 'default' })
    }
    elements.push({ tag: 'action', actions })
  }
  if (!menu.items.length) elements.push({ tag: 'div', text: { tag: 'plain_text', content: '暂无可用项目。' } })
  const actions = []
  if (menu.page > 0) actions.push(button('上一页', 'page', { page: menu.page - 1 }))
  if ((menu.page + 1) * pageSize < menu.items.length) actions.push(button('下一页', 'page', { page: menu.page + 1 }))
  actions.push(button('刷新', 'refresh'))
  if (menu.kind === 'sessions') actions.push(button('新建会话', 'new'))
  elements.push({ tag: 'action', actions })
  elements.push({ tag: 'note', elements: [{
    tag: 'plain_text', content: `第 ${menu.page + 1}/${Math.max(1, Math.ceil(menu.items.length / pageSize))} 页 · 菜单仅限发起者，10 分钟有效 · /workspace /sessions /switch /new`,
  }] })
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: workspaces ? '选择工作区' : '选择会话' }, template: 'blue' },
    elements,
  }
}
