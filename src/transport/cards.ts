// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { Buffer } from 'node:buffer'
import { splitTables, tableRanges } from './table-chunks.js'
import { createHash } from 'node:crypto'
import type { ToolKind } from '../bridge/types.js'
import { displayPathProjection, displayPathText } from '../display-path.js'

const LANES = [['thinking', '思考摘要'], ['tools', '工具'], ['updates', '更新']] as const
const DISPLAY_LANES = [LANES[0], LANES[1]] as const
const PANEL = { thinking: 'p_think', tools: 'p_tools', updates: 'p_updates' }
type Lane = keyof typeof PANEL

export interface ProgressRow {
  id?: string | number
  text?: unknown
  content?: unknown
  name?: string
  description?: string
  input?: unknown
  result?: unknown
  exitCode?: number | string | null
  status?: string
}

type RowInput = ProgressRow | string | number | boolean | null
type ProgressRows = RowInput | readonly RowInput[]

export interface ProgressUpdate {
  hostname?: string
  workspace?: string
  status?: string
  summary?: string
  visibleLimit?: number
  thinking?: ProgressRows
  tools?: ProgressRows
  updates?: ProgressRows
  totals?: Partial<Record<Lane, number>>
  toolCount?: number
}

export type ProgressPayload = ProgressUpdate | string | null | undefined
type SavedRow = Omit<ProgressRow, 'id'> & { id: string }

interface ProgressData {
  hostname?: string
  workspace?: string
  status: string
  visibleLimit: number
  totals: Record<Lane, number>
  lanes: Record<Lane, SavedRow[]>
}

interface PlainText { tag: 'plain_text'; content: string }
interface Markdown { tag: 'markdown'; element_id: string; content: string; icon?: { tag: 'standard_icon'; token: string } }
interface Header { template: string; title: PlainText }
interface ProgressView extends Record<Lane, Markdown[]> {
  /** Models persisted before the card title was introduced have no header. */
  header?: Header
  status: string
  summary: string
  footer: string
  counts: Record<Lane, number>
  totals: Record<Lane, number>
}

export interface ProgressModel {
  data: ProgressData
  view: ProgressView
  ids: Record<string, string>
}

type RenderedView = ProgressView & { header: Header }
type RenderedModel = ProgressModel & { view: RenderedView }

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

const stringify = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value ?? '')
function bounded(value: unknown, max = 1500, lines = 15) {
  return clipText(displayPathText(stringify(value)), max, lines)
}
function clipText(text: string, max: number, lines: number) {
  const chars = Array.from(text)
  const head = chars.slice(0, max).join('').split('\n').slice(0, lines).join('\n')
  const omitted = chars.length - Array.from(head).length
  return head + (omitted > 0 ? `\n… [已省略 ${omitted} 字符]` : '')
}
const escape = (value: string | number) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const plain = (value: string | number) => escape(displayPathText(String(value))).replace(/[*_`\[\]]/g, '')
const isRowList = (value: ProgressRows | undefined): value is readonly RowInput[] => Array.isArray(value)
const rows = (value: ProgressRows | undefined): readonly RowInput[] => isRowList(value) ? value : value ? [value] : []
export const progressVisibleLimit = (value: unknown): number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 64 ? value : 10

function snapshot(previous: ProgressData | undefined, payload: ProgressPayload): ProgressData {
  const value = typeof payload === 'string' ? { thinking: payload } : (payload ?? {})
  const next: ProgressData = {
    hostname: value.hostname ?? previous?.hostname,
    workspace: value.workspace ?? previous?.workspace,
    status: value.status ?? previous?.status ?? '处理中',
    visibleLimit: progressVisibleLimit(value.visibleLimit === undefined ? previous?.visibleLimit : value.visibleLimit),
    totals: { thinking: 0, tools: 0, updates: 0 },
    lanes: { thinking: [], tools: [], updates: [] },
  }
  for (const [key] of LANES) {
    const items = clone(previous?.lanes[key] ?? [])
    for (const raw of rows(value[key])) {
      const item = clone(typeof raw === 'object' && raw !== null ? raw : { text: raw })
      // Legacy entries without ids are content-addressed. Callers should supply a call id for each invocation.
      const id = String(item.id ?? `legacy_${createHash('sha256').update(JSON.stringify(item)).digest('hex')}`)
      const at = items.findIndex(old => old.id === id)
      if (at < 0) items.push({ ...item, id })
      else items[at] = { ...items[at], ...item, id }
    }
    next.lanes[key] = items
    next.totals[key] = Math.max(items.length, Number(previous?.totals?.[key]) || 0, Number(value.totals?.[key] ?? (key === 'tools' ? value.toolCount : 0)) || 0)
  }
  return freeze(next)
}

function elementIds(data: ProgressData) {
  const ids: Record<string, string> = {}
  const used = new Set<string>([...Object.values(PANEL), 'p_status', 'p_footer'])
  for (const [key] of LANES) for (const row of data.lanes[key]) {
    const source = JSON.stringify([key, row.id])
    let salt = 0
    let id: string
    do { id = 'e_' + createHash('sha256').update(`${source}:${salt++}`).digest('hex').slice(0, 16) } while (used.has(id))
    used.add(id)
    ids[source] = id
  }
  return ids
}

function toolName(name: unknown) {
  return String(name ?? '').trim().toLowerCase().split(/[./:]/).at(-1)!
}

function classify(tool: string): ToolKind {
  if (!tool) return 'unknown'
  if (tool === 'ask_user_question' || tool === 'exit_plan_mode') return 'interaction'
  return /^(pwsh|powershell|bash|shell|exec|exec_command|run_shell_command|command)$/.test(tool) ? 'command' : 'ordinary'
}

export function toolKind(name: string): ToolKind {
  return classify(toolName(name))
}

/** DSH appends timeout, stop and signal or exit markers in that order. Keep the original output for display. */
export function commandEnd(text: string): { status: '完成' | '失败' | '已停止' | '已终止' | '超时'; exitCode?: number } {
  const lines = text.trimEnd().split(/\r?\n/)
  const last = lines.at(-1)!
  const exit = /^\[exit code: *(-?\d+)\]$/i.exec(last)
  const signal = /^\[killed by signal: [^\]]+\]$/.test(last)
  if (exit || signal) lines.pop()
  const stopped = /^\[stopped: [^\]]+\]$/.test(lines.at(-1) ?? '')
  if (stopped) lines.pop()
  const timeout = /^\[timed out after \d+ms\]$/.test(lines.at(-1) ?? '')
  const exitCode = exit ? Number(exit[1]) : undefined
  const status = timeout ? '超时' : stopped ? '已停止' : signal ? '已终止' : exitCode ? '失败' : '完成'
  return exitCode === undefined ? { status } : { status, exitCode }
}

export function toolPresentation(name: unknown) {
  const tool = toolName(name)
  if (classify(tool) === 'command') return { title: '执行命令', icon: 'command_outlined' }
  if (/^(read|read_file|read_image|open)$/.test(tool)) return { title: tool === 'read_image' ? '读取图片' : '读取文件', icon: 'file-link-text_outlined' }
  if (/^(edit|write|write_file|patch|apply_patch)$/.test(tool)) return { title: /write/.test(tool) ? '写入文件' : '修改文件', icon: 'edit_outlined' }
  if (tool === 'grep') return { title: '搜索文本', icon: 'doc-search_outlined' }
  if (/^(glob|file_search)$/.test(tool)) return { title: '查找文件', icon: 'folder_outlined' }
  if (/search/.test(tool)) return { title: '搜索信息', icon: 'search_outlined' }
  if (/^(web_fetch|fetch)$/.test(tool)) return { title: '获取网页', icon: 'language_outlined' }
  if (/agent/.test(tool)) return { title: '调用子智能体', icon: 'robot_outlined' }
  if (tool === 'feishu_send') return { title: '发送飞书内容', icon: 'app-default_outlined' }
  if (tool === 'skill') return { title: '加载技能', icon: 'app-default_outlined' }
  return { title: '工具调用', icon: 'app-default_outlined' }
}

// Keep code literal. A longer fence protects any backticks in the payload.
export function codeBlock(text: unknown, language = 'text') {
  const content = String(text)
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${content}\n${fence}`
}

export function formatToolResult(value: unknown) {
  let text = stringify(value ?? '无输出')
  let structured = false
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object') {
      text = JSON.stringify(parsed, null, 2)
      structured = true
    }
  } catch { /* A truncated or non-JSON result remains readable plain text. */ }
  const displayed = displayPathText(text)
  const clipped = clipText(displayed, 1500, 30)
  const language = structured && clipped === displayed ? 'json' : 'text'
  return codeBlock(clipped, language)
}

const markdown = (id: string, content: string): Markdown => ({ tag: 'markdown', element_id: id, content })
const objectFields = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
function rowElement(key: Lane, row: SavedRow, id: string): Markdown {
  if (key !== 'tools') {
    const text = escape(bounded(row.text ?? row.content ?? '', 600))
    if (key === 'thinking') return markdown(id, `<font color='grey'>${text}</font>`)
    return markdown(id, `${/^(失败|failed|error)$/.test(String(row.status)) ? "<text_tag color='red'>错误</text_tag> " : ''}${text}`)
  }
  const stopped = row.status === '已停止'
  const failed = !stopped && (/^(失败|已终止|超时|failed|error)$/i.test(String(row.status)) || (row.exitCode != null && Number(row.exitCode) !== 0))
  const done = stopped || failed || /^(完成|completed|success|succeeded|ok)$/i.test(String(row.status)) || row.result !== undefined || row.exitCode != null
  const presentation = toolPresentation(row.name)
  let content = `<text_tag color='blue'>工具调用</text_tag> **${presentation.title}**`
  if (row.name) content += `\n工具：${plain(bounded(row.name, 80, 1))}`
  const description = row.description || objectFields(row.input)?.description
  if (description) content += '\n\n说明：\n\n' + codeBlock(bounded(description, 240, 2), 'text')
  const input = row.input ?? row.text ?? row.content
  if (input !== undefined) {
    const pwsh = /^(pwsh|powershell)$/.test(toolName(row.name))
    const language = pwsh ? 'powershell' : typeof input === 'object' ? 'json' : 'text'
    const detail = pwsh ? objectFields(input)?.command ?? input : input
    content += '\n\n调用参数：\n\n' + codeBlock(bounded(detail), language)
  }
  if (done) {
    const detail = formatToolResult(row.result)
    const color = stopped ? 'grey' : failed ? 'red' : 'turquoise'
    content += `\n\n<text_tag color='${color}'>${failed ? '工具失败' : '工具结果'}</text_tag> ${plain(row.status || (failed ? '失败' : '完成'))}` +
      (row.exitCode != null ? ` · exit code: ${plain(row.exitCode)}` : '') + `\n\n${detail}`
  } else content += `\n<font color='blue'>${plain(row.status || '运行中')}</font>`
  return { tag: 'markdown', element_id: id, icon: { tag: 'standard_icon', token: presentation.icon }, content }
}

function stateMeta(state: string) {
  if (state === '本轮跟进结束') return { label: state, color: 'green', footer: '本轮结果已送达。发送 /follow 可跟进新的运行轮次。' }
  if (state === '已结束跟进' || state === '已停止') return { label: state, color: 'grey', footer: '' }
  if (state === '跟进中' || state === '等待回答' || state === '等待权限审批') return { label: state, color: 'blue', footer: '' }
  if (['已完成', '处理完成', 'completed'].includes(state)) return { label: '处理完成', color: 'green', footer: '本过程卡片已停止更新，完整答复见正式回复消息。' }
  if (['失败', '处理失败', '处理未完成', '结果待重发', '未回传', 'failed'].includes(state)) return {
    label: state === '结果待重发' ? '结果待重发' : state === '未回传' ? '未回传' : '处理失败',
    color: 'red',
    footer: state === '结果待重发' ? '结果尚未完整送达，请使用重发按钮或 /resend。' : '本过程卡片已停止更新，请查看对应状态说明。',
  }
  if (['已排队', 'queued'].includes(state)) return { label: '已排队', color: 'blue', footer: '' }
  if (state === '结果待送达') return { label: '结果发送中', color: 'blue', footer: '' }
  if (state === '本轮已回复') return { label: '本轮已完成', color: 'green', footer: '本轮答复已送达；后续仍会回传，自动续作时继续更新此卡。此状态不代表整个任务已完成。' }
  if (state === '等待子任务') return { label: '等待子任务', color: 'blue', footer: '已知子任务仍在运行；后续进展会继续回传。' }
  return { label: '处理中', color: 'blue', footer: '' }
}

function render(data: ProgressData): RenderedModel {
  const state = stateMeta(data.status)
  const ids = elementIds(data)
  const field = (value: unknown) => typeof value === 'string' && value.trim() ? displayPathText(value).replace(/[\r\n\t\x00-\x1f]/g, ' ').trim().slice(0, 100) : 'X'
  const title = `DSH · ${state.label} · ${field(data.hostname)} · ${field(data.workspace)}`
  const view: RenderedView = {
    header: { template: state.color, title: { tag: 'plain_text', content: title } },
    status: `<font color='${state.color}'>**DSH · ${state.label}**</font>`, summary: title, footer: state.footer,
    counts: { thinking: 0, tools: 0, updates: 0 }, totals: { ...data.totals }, thinking: [], tools: [], updates: [],
  }
  for (const [key] of LANES) {
    const visible = data.lanes[key].slice(-data.visibleLimit)
    view.counts[key] = visible.length
    view[key] = visible.map(row => rowElement(key, row, ids[JSON.stringify([key, row.id])]))
    const hidden = data.totals[key] - visible.length
    if (hidden > 0) view[key].unshift(markdown(`n_${key}`, `<font color='grey'>… 已省略 ${hidden} 条较早记录；显示最近 ${visible.length} 条</font>`))
  }
  return freeze({ data, view, ids })
}

export function progressView(payload: ProgressPayload = undefined) { return render(snapshot(undefined, payload)).view }

const panelTitle = (title: string, view: ProgressView, key: Lane) => `${title}（共 ${view.totals[key]} 次 · 展示 ${view.counts[key]} 次）`
function panel(key: Lane, title: string, view: ProgressView) {
  return { tag: 'collapsible_panel', element_id: PANEL[key], expanded: false,
    background_color: 'grey', border: { color: 'grey' }, vertical_spacing: '8px', padding: '4px 8px',
    header: { title: { tag: 'plain_text' as const, content: panelTitle(title, view, key) } },
    elements: clone(view[key]) }
}
function progressJSON({ view }: RenderedModel) {
  return { schema: '2.0', config: { wide_screen_mode: true, update_multi: true, summary: { content: view.summary } },
    header: clone(view.header),
    body: { elements: [...DISPLAY_LANES.filter(([key]) => view[key].length).map(([key, title]) => panel(key, title, view)), markdown('p_footer', view.footer || ' ')] } }
}
export function createProgress(payload: ProgressPayload = undefined) {
  const model = render(snapshot(undefined, payload))
  return { model, json: progressJSON(model) }
}

type ProgressAction =
  | { action: 'update_element'; params: { element_id: string; element: Markdown } }
  | { action: 'partial_update_setting'; params: { settings: { config: { summary: { content: string } } } } }
  | { action: 'add_elements'; params: { type: 'insert_before' | 'insert_after' | 'append'; target_element_id: string; elements: (Markdown | ReturnType<typeof panel>)[] } }
  | { action: 'delete_elements'; params: { element_ids: string[] } }
  | { action: 'partial_update_element'; params: { element_id: string; partial_element: { header: { title: PlainText } } } }

export function updateProgress(model: ProgressModel, payload: ProgressPayload = undefined) {
  const next = render(snapshot(model.data, payload))
  const { view } = next
  const actions: ProgressAction[] = []
  if (view.footer !== model.view.footer) actions.push({ action: 'update_element', params: { element_id: 'p_footer', element: markdown('p_footer', view.footer || ' ') } })
  if (view.summary !== model.view.summary) actions.push({ action: 'partial_update_setting', params: { settings: { config: { summary: { content: view.summary } } } } })
  for (const [key, title] of DISPLAY_LANES) {
    const before = model.view[key], after = view[key]
    if (!before.length) {
      // Keep lane order when tools arrive before the first thinking row.
      const anchor = key === 'thinking' && model.view.tools.length ? PANEL.tools : 'p_footer'
      if (after.length) actions.push({ action: 'add_elements', params: { type: 'insert_before', target_element_id: anchor, elements: [panel(key, title, view)] } })
      continue
    }
    const oldIds = new Set(before.map(element => element.element_id))
    const newIds = new Set(after.map(element => element.element_id))
    const removed = before.filter(element => !newIds.has(element.element_id)).map(element => element.element_id)
    if (removed.length) actions.push({ action: 'delete_elements', params: { element_ids: removed } })
    for (let index = 0; index < after.length; index++) {
      const element = after[index], id = element.element_id
      if (oldIds.has(id)) {
        const previous = before.find(item => item.element_id === id)
        if (JSON.stringify(previous) !== JSON.stringify(element)) actions.push({ action: 'update_element', params: { element_id: id, element: clone(element) } })
      } else {
        // Anchor insertion preserves order when the truncation notice first appears.
        const anchor = index ? after[index - 1].element_id : after.slice(1).find(item => oldIds.has(item.element_id))?.element_id
        actions.push({ action: 'add_elements', params: { type: anchor ? (index ? 'insert_after' : 'insert_before') : 'append', target_element_id: anchor || PANEL[key], elements: [clone(element)] } })
      }
    }
    if (view.counts[key] !== model.view.counts[key] || view.totals[key] !== model.view.totals[key]) {
      actions.push({ action: 'partial_update_element', params: { element_id: PANEL[key], partial_element: { header: { title: { tag: 'plain_text', content: panelTitle(title, view, key) } } } } })
    }
  }
  // Batch has no card header action. Rebuild the full card from the merged history.
  const headerChanged = JSON.stringify(view.header) !== JSON.stringify(model.view.header)
  return { actions, model: next, ...(headerChanged ? { json: progressJSON(next) } : {}) }
}

interface Fence { marker: string; open: string }
const originalRange = (text: string) => (start: number, end: number) => text.slice(start, end)

interface ResultPart { original: string; display: string; index: number; child?: number; plain?: boolean }

// Keep the old ordinal for unaffected cards, including cards after a split.
export function resultDeliveryChunks(text: string, legacy: boolean) {
  const source = legacy ? text : displayPathText(text)
  const base = splitResultText(source, legacy ? displayPathProjection(text) : originalRange(source))
  const ranges = tableRanges(source)
  const chunks: ResultPart[] = []
  let next = 0
  for (let i = 0; i < base.length; i++) {
    const index = i
    let { original, display } = base[i]
    // Rejoin only boundaries inside a table before choosing whole-row breaks.
    while (i + 1 < base.length) {
      const edge = base[i].end
      while (next < ranges.length && ranges[next].end <= edge) next++
      if (next === ranges.length || ranges[next].start >= edge) break
      i++
      original += base[i].original
      display += base[i].display
    }
    const parts = splitTables(display, 4)
    if (index === i && parts.length === 1) chunks.push({ original, display, index })
    else {
      let child = 0
      for (const part of parts) {
        // An extra line ending can push a complete row past the byte budget.
        if (Buffer.byteLength(JSON.stringify(part)) - 2 > 7968 && tableRanges(part).length) {
          const compact = part.trim()
          const plain = Buffer.byteLength(JSON.stringify(compact)) - 2 > 7968
          chunks.push({ original, display: plain ? part : compact, index, child: child++, plain })
          continue
        }
        for (const piece of splitResultText(part, originalRange(part))) {
          if (piece.display.trim()) chunks.push({ original, display: piece.display, index, child: child++ })
        }
      }
    }
  }
  return { chunks, changed: source !== text }
}

export function resultChunks(text: unknown) {
  return resultDeliveryChunks(String(text), false).chunks.map(chunk => chunk.display)
}

// Prefer complete paragraphs and lines. Close and reopen code fences across cards.
function splitResultText(text: string, project: (start: number, end: number) => string) {
  const chunks: { original: string; display: string; end: number }[] = []
  let chunk = ''
  let fence: Fence | null = null
  let start = 0, end = 0
  let reopening = ''
  const size = (value: string) => Buffer.byteLength(JSON.stringify(value)) - 2
  const flush = () => {
    const closing = fence ? `\n${fence.marker}` : ''
    chunks.push({ original: chunk + closing, display: reopening + project(start, end) + closing, end })
    reopening = fence ? `${displayPathText(fence.open)}\n` : ''
    chunk = fence ? `${fence.open}\n` : ''
    start = end
  }
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  for (const line of lines) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)/)
    const closing = fence && match && match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length && !match[2].trim()
    const opening: Fence | null = !fence && match && size(line) <= 200 ? { marker: match[1], open: line.trimEnd() } : null
    const reserve = size(fence?.open ?? opening?.open ?? '') + 32
    const limit = Math.max(1000, 8000 - reserve)
    if (chunk && size(chunk + line) > limit) flush()
    let chunkSize = size(chunk)
    for (const char of line) {
      const charSize = size(char)
      if (chunkSize + charSize > limit) { flush(); chunkSize = size(chunk) }
      chunk += char
      chunkSize += charSize
      end += char.length
    }
    if (closing) fence = null
    else if (opening) fence = opening
    if (!fence && /^\s*$/.test(line) && size(chunk) >= 6000) flush()
  }
  if (chunk && !(fence && chunk === `${fence.open}\n`)) flush()
  return chunks
}

type ResultElement = { tag: 'markdown'; content: string } | { tag: 'hr' } | { tag: 'div'; text: PlainText & { text_size: string; text_color: string } }
export function resultCard(text: unknown, footer = '') {
  const elements: ResultElement[] = [{ tag: 'markdown', content: String(text) }]
  if (footer) elements.push({ tag: 'hr' }, { tag: 'div', text: { tag: 'plain_text', content: String(footer), text_size: 'notation', text_color: 'grey' } })
  return { schema: '2.0', config: { update_multi: true, summary: { content: '正式答复' } }, body: { elements } }
}
