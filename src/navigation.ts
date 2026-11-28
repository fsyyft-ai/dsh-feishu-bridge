// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto'
import { formatDisplayDateTime } from './display-time.js'

export type NavigationKind = 'workspaces' | 'workspace-confirmation' | 'sessions' | 'session-confirmation' | 'replay' | 'help'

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
  value?: { token?: unknown; action?: unknown } | null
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
  workspaceCard?: { id: string; sequence: number }
  confirmation?: { title: string; consumed: boolean; buttonsDisabled: boolean }
  workspaceId?: string
  chatType?: 'p2p' | 'group'
  requestId?: string
  fromHelp?: boolean
}

const pageSize = 6

// Tokens belong to this process and reconnecting clears outstanding menus.
export function createNavigation<Item extends NavigationItem = NavigationItem>({ now = Date.now, ttl = 10 * 60_000, limit = 100 } = {}) {
  const menus = new Map<string, NavigationMenu<Item>>()
  const pendingSessionConfirmations = new WeakMap<NavigationMenu<Item>, NavigationItem>()
  let generation = 0
  function confirm(menu: NavigationMenu<Item>, kind: 'workspace-confirmation' | 'session-confirmation', item: NavigationItem) {
    if (menus.get(menu.token) !== menu) return
    const workspace = kind === 'workspace-confirmation'
    const replacement: NavigationMenu<Item> = {
      ...menu, kind, items: [], expires: now() + ttl, workspaceId: workspace ? item.id : menu.workspaceId, fromHelp: false,
      confirmation: { title: item.title, consumed: false, buttonsDisabled: false },
    }
    menus.set(menu.token, replacement)
    return replacement
  }
  return {
    issue(event: NavigationEvent, kind: NavigationKind, items: Item[], page = 0, token?: string) {
      const previous = token ? menus.get(token) : undefined
      token ||= randomUUID()
      const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1)
      const menu: NavigationMenu<Item> = {
        token, owner: event.openId, chatId: event.chatId, triggerId: event.messageId,
        kind, items, page: Math.max(0, Math.min(page, lastPage)),
        expires: previous?.expires ?? now() + ttl, cardId: previous?.cardId, workspaceCard: previous?.workspaceCard,
      }
      menus.set(token, menu)
      for (const key of menus.keys()) {
        if (menus.size <= limit) break
        menus.delete(key)
      }
      return menu
    },
    get generation() { return generation },
    isCurrent(menu: NavigationMenu<Item>) {
      return menus.get(menu.token) === menu
    },
    prepareSessionConfirmation(menu: NavigationMenu<Item>, session: NavigationItem) {
      pendingSessionConfirmations.set(menu, session)
    },
    confirmWorkspace(menu: NavigationMenu<Item>, workspace: NavigationItem) {
      return confirm(menu, 'workspace-confirmation', workspace)
    },
    confirmSession(menu: NavigationMenu<Item>, session: NavigationItem) {
      return confirm(menu, 'session-confirmation', session)
    },
    bind(menu: NavigationMenu<Item>, cardId: string | undefined) {
      menu.cardId = cardId
    },
    validate(event: NavigationEvent, allowed: ReadonlySet<string>) {
      const token = event.value?.token
      const menu = typeof token === 'string' ? menus.get(token) : undefined
      if (!menu || now() >= menu.expires || !allowed.has(event.openId) || menu.owner !== event.openId
        || menu.chatId !== event.chatId || !menu.cardId || menu.cardId !== event.messageId) return undefined
      if (event.value?.action !== 'reselect') return menu
      // Keep the original confirmation available while allocating a new list.
      menus.delete(menu.token)
      menus.set(menu.token, menu)
      // A visible reselect button can prove delivery when the update response was lost.
      const pending = pendingSessionConfirmations.get(menu)
      return pending ? confirm(menu, 'session-confirmation', pending) : menu
    },
    clear() {
      generation++
      menus.clear()
    },
  }
}

function parseUpdatedAt(value: unknown): number {
  // The Date range also bounds the values accepted by Intl.DateTimeFormat.
  let milliseconds = NaN
  if (typeof value === 'number' || (typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim()))) {
    const epoch = Number(value)
    milliseconds = Math.abs(epoch) < 1e11 ? epoch * 1000 : epoch
  } else if (typeof value === 'string') {
    // Require ISO and an explicit zone on date-times.
    const iso = value.trim()
    const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/)
    if (!match) return NaN
    const [, year, month, day] = match
    const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`)
    if (!Number.isFinite(calendar.getTime()) || calendar.getUTCMonth() + 1 !== Number(month)
      || calendar.getUTCDate() !== Number(day)) return NaN
    milliseconds = Date.parse(iso)
  }
  return new Date(milliseconds).getTime()
}

export function formatUpdatedAt(value: unknown): string {
  const milliseconds = parseUpdatedAt(value)
  return Number.isFinite(milliseconds) ? formatDisplayDateTime(milliseconds, 'Asia/Shanghai') : '时间未知'
}

/** 卡片、文本列表和数字命令共用同一顺序。 */
export function orderNavigationItems<Item extends NavigationItem>(kind: 'workspaces' | 'sessions', items: readonly Item[], current?: string | null): Item[] {
  const currentRank = (item: Item) => Number(item.id === current)
  if (kind === 'workspaces') return [...items].sort((a, b) => currentRank(b) - currentRank(a))

  return items.map(item => {
    const updatedAt = parseUpdatedAt(item.updatedAt)
    return { item, current: currentRank(item), running: Number(item.status === '运行中'), updatedAt: Number.isNaN(updatedAt) ? -Infinity : updatedAt }
  }).sort((a, b) => b.current - a.current || b.running - a.running || b.updatedAt - a.updatedAt || 0)
    .map(({ item }) => item)
}

function escapeMarkdown(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()#!|~])/g, '\\$1').replace(/[\r\n]+/g, ' ')
}

interface NavigationCardContext {
  workspaceTitle?: string
  sessionTitle?: string
  fromHelp?: boolean
}

type CardText = { tag: 'plain_text' | 'lark_md'; content: string }
type CardButton = {
  tag: 'button'
  text: CardText
  value: { token: string; action: string; id?: string; page?: number }
  type?: 'primary'
}
type CardTextBlock = { tag: 'div'; text: CardText }
type CardColumn = {
  tag: 'column'
  width: 'weighted' | 'auto'
  weight?: number
  vertical_align: 'center'
  elements: (CardTextBlock | CardButton)[]
}
type CardElement = CardTextBlock | { tag: 'action'; actions: CardButton[] } | { tag: 'note'; elements: CardText[] }
  | { tag: 'column_set'; flex_mode: 'none'; columns: CardColumn[]; background_style?: 'grey' }

const plain = (content: string) => ({ tag: 'plain_text' as const, content })
const div = (content: string, tag: CardText['tag'] = 'plain_text'): CardTextBlock => ({ tag: 'div', text: { tag, content } })
const sessionStatus = (item: NavigationItem): string => item.status || '空闲'

function workspaceDisplayPath(path: string): string {
  const prefix = '/System/Volumes/Data/data'
  return path === prefix || path.startsWith(`${prefix}/`) ? `/data${path.slice(prefix.length)}` : path
}

function sessionDisplayPath(path: string): string {
  const prefix = '/System/Volumes/Data/data/document/development'
  return path === prefix || path.startsWith(`${prefix}/`) ? `/development${path.slice(prefix.length)}` : workspaceDisplayPath(path)
}

function greyText(text: string): CardTextBlock {
  return div(text.split(/\r\n|[\r\n]/).map(line => `<font color="grey">${escapeMarkdown(line)}</font>`).join('\n'), 'lark_md')
}

function card2Button(text: string, value: CardButton['value'], type: 'default' | 'primary' = 'default', disabled = false) {
  return {
    tag: 'button' as const, text: plain(text), type, disabled,
    behaviors: [{ type: 'callback' as const, value }],
  }
}

function buttonColumn(button: ReturnType<typeof card2Button>) {
  return { tag: 'column' as const, width: 'auto' as const, vertical_align: 'center' as const, elements: [button] }
}

function confirmationNameCode(title: string): string {
  const name = title.replace(/[\r\n\u2028\u2029]+/g, ' ')
  if (!name) return ''
  let fenceLength = 1
  for (const run of name.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, run[0].length + 1)
  const fence = '`'.repeat(fenceLength)
  // The Markdown parser strips one outer space from each side of a padded code span.
  const pad = name.startsWith('`') || name.endsWith('`') || (name.startsWith(' ') && name.endsWith(' ') && name.trim().length > 0)
  return pad ? `${fence} ${name} ${fence}` : `${fence}${name}${fence}`
}

function confirmationCard(summary: string, title: string, buttons: ReturnType<typeof card2Button>[]) {
  return {
    schema: '2.0' as const,
    config: { update_multi: true, summary: { content: summary } },
    body: { elements: [{
      tag: 'column_set' as const, flex_mode: 'none' as const,
      columns: [{
        tag: 'column' as const, width: 'weighted' as const, weight: 1, vertical_align: 'center' as const,
        elements: [{ tag: 'markdown' as const, content: `${summary} ${confirmationNameCode(title)}` }],
      }, ...buttons.map(buttonColumn)],
    }] },
  }
}

export function workspaceConfirmationCard(token: string, title: string, disabled = false) {
  return confirmationCard('已切换到工作区', title, [
    card2Button('重新选择', { token, action: 'reselect' }, 'default', disabled),
    card2Button('会话管理', { token, action: 'workspace-sessions' }, 'primary', disabled),
  ])
}

export function sessionConfirmationCard(token: string, title: string, disabled = false) {
  return confirmationCard('已切换到会话', title, [card2Button('重新选择', { token, action: 'reselect' }, 'default', disabled)])
}

export function navigationCard(menu: NavigationMenu, current?: string | null, isWatching?: (id: string) => boolean, context: NavigationCardContext = {}) {
  const button = (text: string, action: string, extra: { id?: string; page?: number } = {}): CardButton => ({
    tag: 'button', text: plain(text), value: { token: menu.token, action, ...extra },
  })
  const workspaces = menu.kind === 'workspaces'
  const sessions = menu.kind === 'sessions'
  const currentIndex = menu.items.findIndex(item => item.id === current)
  const currentItem = menu.items[currentIndex]
  const currentLine = (label: string, value?: string | null) => div(
    `<font color="blue">${label}</font>：**${escapeMarkdown(value || '未选择')}**`, 'lark_md',
  )
  const elements: CardElement[] = []
  if (workspaces || sessions) {
    elements.push(currentLine('当前工作区', workspaces
      ? currentItem?.title || context.workspaceTitle || current
      : context.workspaceTitle || menu.workspaceId))
  }
  const row = (item: NavigationItem, index: number, selected: boolean): CardElement => {
    const details = []
    if (sessions) details.push(`${sessionStatus(item)} · ${formatUpdatedAt(item.updatedAt)}`)
    else {
      if (item.sessionCount !== undefined) details.push(`${item.sessionCount} 个会话`)
      if (item.status) details.push(`执行状态：${item.status}`)
    }
    const location = item.path || item.cwd
    if (location) details.push(sessions ? sessionDisplayPath(location) : workspaceDisplayPath(location))
    let title = `**${index + 1}. ${escapeMarkdown(item.title)}**`
    if (selected) title = sessions ? `<font color="blue">当前会话</font>：${title}` : `${title} · <font color="blue">当前</font>`
    const columns: CardColumn[] = [{
      tag: 'column', width: 'weighted', weight: 1, vertical_align: 'center',
      elements: [div(title, 'lark_md')],
    }]
    if (details.length) columns[0].elements.push(greyText(details.join('\n')))
    const actions: CardButton[] = []
    if (!selected) actions.push({ ...button(workspaces ? '进入' : '切换', workspaces ? 'use' : 'switch', { id: item.id }), type: 'primary' })
    if (sessions && isWatching) {
      const watching = isWatching(item.id)
      actions.push(button(watching ? '取关' : '关注', watching ? 'unwatch' : 'watch', { id: item.id }))
    }
    if (actions.length) columns.push({ tag: 'column', width: 'auto', vertical_align: 'center', elements: actions })
    return { tag: 'column_set', flex_mode: 'none', columns, ...(selected ? { background_style: 'grey' } : {}) }
  }

  if (sessions && currentItem) elements.push(row(currentItem, currentIndex, true))
  else if (!workspaces) elements.push(currentLine('当前会话', context.sessionTitle || current))

  let previousStatus: string | undefined
  const start = menu.page * pageSize
  for (const [offset, item] of menu.items.slice(start, start + pageSize).entries()) {
    const selected = start + offset === currentIndex
    if (sessions) {
      if (selected) continue
      const status = sessionStatus(item)
      if (status !== previousStatus) {
        elements.push(div(`<font color="grey">**${escapeMarkdown(status)}**</font>`, 'lark_md'))
        previousStatus = status
      }
    }
    elements.push(row(item, start + offset, selected))
  }
  if (!menu.items.length) elements.push(div('暂无可用项目。'))

  const actions = []
  const pages = Math.max(1, Math.ceil(menu.items.length / pageSize))
  if (menu.page > 0) actions.push(button('上一页', 'page', { page: menu.page - 1 }))
  if (menu.page + 1 < pages) actions.push(button('下一页', 'page', { page: menu.page + 1 }))
  actions.push(button('刷新', 'refresh'))
  if (sessions) actions.push(button('新建会话', 'new'))
  if (context.fromHelp) actions.push(button('返回帮助', 'help-back'))
  elements.push({ tag: 'action', actions })
  const commands = workspaces ? '/use <序号>' : '/switch <序号> · /watch <序号> · /unwatch <序号>'
  elements.push({ tag: 'note', elements: [plain(`第 ${menu.page + 1}/${pages} 页 · 菜单仅限发起者，10 分钟有效 · ${commands}`)] })
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: plain(workspaces ? '选择工作区' : '选择会话'), template: 'blue' },
    elements,
  }
}

export function workspaceListCard(card: ReturnType<typeof navigationCard>) {
  const textBlock = (element: CardTextBlock) => element.text.tag === 'lark_md'
    ? { tag: 'markdown' as const, content: element.text.content }
    : element
  const button = (element: CardButton) => card2Button(element.text.content, element.value, element.type)
  const elements = card.elements.map(element => {
    switch (element.tag) {
      case 'div':
        return textBlock(element)
      case 'column_set':
        return { ...element, columns: element.columns.map(column => ({
          ...column, elements: column.elements.map(item => item.tag === 'button' ? button(item) : textBlock(item)),
        })) }
      case 'action':
        return { tag: 'column_set' as const, flex_mode: 'none' as const, columns: element.actions.map(item => buttonColumn(button(item))) }
      case 'note':
        return { tag: 'div' as const, text: {
          tag: 'plain_text' as const, content: element.elements.map(text => text.content).join('\n'),
          text_color: 'grey', text_size: 'notation',
        } }
    }
  })
  return {
    schema: '2.0' as const,
    config: { width_mode: 'fill', update_multi: true, summary: { content: card.header.title.content } },
    header: card.header,
    body: { elements },
  }
}
