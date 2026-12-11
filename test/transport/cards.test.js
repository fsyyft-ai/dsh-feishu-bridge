// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'

import { codeBlock, commandEnd, createProgress, formatToolResult, progressView, progressVisibleLimit, resultCard, resultChunks, toolKind, toolPresentation, updateProgress } from '../../dist/transport/cards.js'

const actionsOf = (result, action) => result.actions.filter(entry => entry.action === action).map(entry => entry.params)

test('progress snapshots merge by event ID and keep immutable cumulative rows and totals', () => {
  const input = { hostname: ' A\nB\t', workspace: 'repo', visibleLimit: 1, thinking: [{ id: 1, text: 'first' }, { id: 2, text: 'last' }], tools: 'legacy', updates: [null, { id: 'update', status: 'failed', content: 'bad' }, { id: 'notice', text: 'info' }], toolCount: 9 }
  const initial = createProgress(input)
  assert.equal(initial.json.header.title.content, 'DSH · 处理中 · A B · repo')
  assert.deepEqual(initial.json.body.elements.map(element => element.element_id), ['p_think', 'p_tools', 'p_footer'])
  assert.equal(initial.model.view.totals.tools, 9)
  assert.ok(Object.isFrozen(initial.model.data.lanes.thinking[0]))
  assert.ok(Object.isFrozen(initial.model.ids))
  assert.equal(initial.model.view.updates.length, 2)
  input.thinking[0].text = 'mutated by caller'
  assert.equal(initial.model.data.lanes.thinking[0].text, 'first')
  const next = updateProgress(initial.model, { thinking: [{ id: 2, text: 'edited' }], tools: ['legacy', false, 0, { id: 'unique' }], totals: { tools: 2 }, visibleLimit: 64 })
  assert.deepEqual(next.model.data.lanes.thinking.map(row => row.text), ['first', 'edited'])
  assert.equal(next.model.data.lanes.tools.length, 4)
  assert.equal(next.model.data.totals.tools, 9)
  assert.equal(next.model.view.updates[0].content, '')
  assert.match(next.model.view.updates[1].content, /错误.*bad/)
  assert.equal(next.model.view.updates[2].content, 'info')
  assert.equal(next.json, undefined)
  assert.deepEqual(updateProgress(next.model, { thinking: [], tools: [], updates: [] }).actions, [])
  assert.deepEqual(updateProgress(next.model, null).actions, [])
  assert.deepEqual(updateProgress(next.model).actions, [])
  assert.deepEqual(updateProgress(next.model, { thinking: false }).actions, [])
  assert.match(progressView('early summary').thinking[0].content, /early summary/)
  assert.match(progressView({ thinking: { content: '&<>"\'' } }).thinking[0].content, /&amp;&lt;&gt;&quot;&#39;/)
  assert.equal(progressView().summary, 'DSH · 处理中 · X · X')
  assert.equal(progressView({ hostname: '   ', workspace: 'h'.repeat(101) }).header.title.content.split(' · ').at(-1).length, 100)
  for (const value of [undefined, '4', 2.5, 0, 65]) assert.equal(progressVisibleLimit(value), 10)
  for (const value of [1, 42, 64]) assert.equal(progressVisibleLimit(value), value)
})

test('renders progress command and result paths before clipping while retaining the tool data', () => {
  const path = '/System/Volumes/Data/data/document/development/repo'
  const url = `file://${path}/example`
  const thinking = { text: `检查 ${path}` }
  const tool = { id: 'shell', name: 'pwsh', description: `运行 ${path}`, input: { command: `cd "${path}"` }, result: { url, output: `${path}/out` } }
  const { model, json } = createProgress({ workspace: path, thinking, tools: [tool] })
  assert.match(json.header.title.content, /\/development\/repo$/)
  assert.match(model.view.thinking[0].content, /检查 \/development\/repo/)
  assert.match(model.view.tools[0].content, /运行 \/development\/repo/)
  assert.match(model.view.tools[0].content, /```powershell\ncd "\/development\/repo"\n```/)
  const output = model.view.tools[0].content.match(/```json\n([\s\S]+)\n```/)[1]
  assert.deepEqual(JSON.parse(output), { url, output: '/development/repo/out' })
  assert.deepEqual(model.data.lanes.tools[0], tool)
  assert.equal(model.data.workspace, path)
  const next = updateProgress(model, { tools: [{ id: tool.id, result: { output: 'x'.repeat(1450) + ` ${path}` } }] })
  assert.match(next.actions[0].params.element.content, / \/development\/repo"/)
})

test('progress element IDs resolve a hash collision without changing IDs for earlier rows', t => {
  const realCreateHash = crypto.createHash
  const hash = (value, encoding) => realCreateHash('sha256').update(value).digest(encoding)
  t.mock.method(crypto, 'createHash', () => ({ update(input) {
    return { digest: encoding => String(input).endsWith(':0') ? 'a'.repeat(64) : hash(input, encoding) }
  } }))
  syncBuiltinESMExports()
  try {
    const initial = createProgress({ thinking: [{ id: 'first' }] }).model
    const next = updateProgress(initial, { thinking: [{ id: 'second' }] }).model
    assert.equal(initial.view.thinking[0].element_id, next.view.thinking[0].element_id)
    assert.equal(new Set(next.view.thinking.map(row => row.element_id)).size, 2)
    assert.ok(next.view.thinking.every(row => /^e_[a-f0-9]{16}$/.test(row.element_id)))
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('progress diffs retain panel order and produce minimal updates for visible changes', () => {
  const empty = createProgress().model
  const toolOnly = updateProgress(empty, { tools: [{ id: 't', name: 'read' }] })
  assert.equal(actionsOf(toolOnly, 'add_elements')[0].target_element_id, 'p_footer')
  const added = updateProgress(toolOnly.model, { thinking: [{ id: 'a', text: 'first' }] })
  assert.equal(actionsOf(added, 'add_elements')[0].target_element_id, 'p_tools')
  const addedNotice = updateProgress(added.model, { totals: { thinking: 5 } })
  const [notice] = actionsOf(addedNotice, 'add_elements')
  assert.equal(notice.type, 'insert_before')
  assert.equal(notice.target_element_id, added.model.view.thinking[0].element_id)
  assert.equal(actionsOf(addedNotice, 'partial_update_element').length, 1)
  const edited = updateProgress(addedNotice.model, { thinking: [{ id: 'a', text: 'edit' }, { id: 'b', text: 'new' }], totals: { thinking: 5 } })
  assert.equal(actionsOf(edited, 'add_elements')[0].type, 'insert_after')
  assert.equal(actionsOf(edited, 'update_element').length, 2)
  assert.equal(actionsOf(edited, 'partial_update_element').length, 1)
  const narrow = updateProgress(edited.model, { visibleLimit: 1 })
  assert.deepEqual(actionsOf(narrow, 'delete_elements')[0].element_ids, [added.model.view.thinking[0].element_id])
  // Exercise append when the first attachment in the view has no existing anchor.
  const restored = structuredClone(added.model)
  restored.data.lanes.thinking = []
  restored.data.totals.thinking = 0
  const appended = updateProgress(restored, { thinking: [{ id: 'unrelated', text: 'replacement' }] })
  assert.equal(actionsOf(appended, 'add_elements')[0].type, 'append')
  assert.equal(actionsOf(appended, 'add_elements')[0].target_element_id, 'p_think')
  const rebuild = updateProgress(narrow.model, { status: '已完成' })
  assert.equal(rebuild.json.header.template, 'green')
  assert.equal(actionsOf(rebuild, 'partial_update_setting').length, 1)
  assert.equal(rebuild.json.body.elements[0].expanded, false)
  assert.equal(rebuild.model.data.lanes.thinking.length, 2)
  assert.equal(actionsOf(updateProgress(rebuild.model, { status: '处理中' }), 'update_element')[0].element.content, ' ')
})

test('progress statuses and named tools render their labels', () => {
  for (const [status, label, color, footer] of [
    ['queued', '已排队', 'blue', ''], ['结果待送达', '结果发送中', 'blue', ''], ['本轮已回复', '本轮已完成', 'green', '本轮答复已送达'],
    ['等待子任务', '等待子任务', 'blue', '已知子任务'], ['结果待重发', '结果待重发', 'red', '重发按钮'], ['未回传', '未回传', 'red', '已停止更新'],
    ['failed', '处理失败', 'red', '已停止更新'], ['completed', '处理完成', 'green', '完整答复'], ['other', '处理中', 'blue', ''],
  ]) {
    const view = progressView({ status })
    assert.equal(view.header.template, color)
    assert.match(view.header.title.content, new RegExp(label))
    assert.ok(view.footer.includes(footer))
  }
  for (const [tool, title] of [
    ['suite.BASH', '执行命令'], ['read_image', '读取图片'], ['read', '读取文件'], ['write_file', '写入文件'], ['apply_patch', '修改文件'], ['grep', '搜索文本'],
    ['glob', '查找文件'], ['custom_search', '搜索信息'], ['web_fetch', '获取网页'], ['subagent', '调用子智能体'], ['feishu_send', '发送飞书内容'], ['skill', '加载技能'],
    [undefined, '工具调用'],
  ]) assert.equal(toolPresentation(tool).title, title)
  const tools = progressView({ tools: [
    { id: '1', name: 'prefix.pwsh', description: 'describe', input: { command: 'Write-Host "<x>"' }, exitCode: 12 },
    { id: '2', name: 'powershell', input: { description: 'from input' }, status: 'completed' },
    { id: '3', name: 'powershell', input: 'Write-Host 1', result: '<output>' },
    { id: '4', name: 'read', input: { path: '<file>' }, status: 'FAILED', result: { ok: false } },
    { id: '5', name: 'w*ri_te', text: 'text', status: 'running' },
    { id: '6', name: 'grep', exitCode: 0, content: 'input alias' }, {}, { id: '8', content: null },
  ] }).tools.map(row => row.content)
  assert.match(tools[0], /工具失败.*失败 · exit code: 12/)
  assert.ok(tools[0].includes('```powershell\nWrite-Host "<x>"'))
  assert.match(tools[1], /from input/)
  assert.match(tools[2], /工具结果.*完成/)
  assert.ok(tools[3].includes('```json\n{"path":"<file>"}'))
  assert.match(tools[4], /工具：write/)
  assert.match(tools[4], /blue'>running/)
  assert.match(tools[5], /input alias/)
  assert.match(tools[5], /exit code: 0/)
  assert.match(tools[6], /运行中/)
})

test('command presentation and classification agree for qualified tool names', () => {
  for (const name of ['functions.BASH', 'ns:pwsh', 'ns/powershell', 'shell', 'exec', 'exec_command', 'command', 'run_shell_command']) {
    assert.equal(toolKind(name), 'command')
    assert.equal(toolPresentation(name).title, '执行命令')
  }
  assert.equal(toolKind('  '), 'unknown')
  assert.equal(toolKind('functions/ask_user_question'), 'interaction')
  assert.equal(toolKind('ns:exit_plan_mode'), 'interaction')
  assert.equal(toolKind('read'), 'ordinary')
  assert.match(progressView({ tools: { name: 'ns:pwsh', input: { command: 'Get-Date' } } }).tools[0].content, /```powershell\nGet-Date/)
})

test('command status reads only terminal markers in host order', () => {
  for (const [text, expected] of [
    ['body', { status: '完成' }],
    ['[exit code: 0]', { status: '完成', exitCode: 0 }],
    ['[exit code: 7]\n[exit code: -1]', { status: '失败', exitCode: -1 }],
    ['body\n[killed by signal: SIGTERM]', { status: '已终止' }],
    ['[stopped: user]\n[killed by signal: SIGTERM]', { status: '已停止' }],
    ['[stopped: user]\n[exit code: 1]', { status: '已停止', exitCode: 1 }],
    ['[timed out after 30000ms]', { status: '超时' }],
    ['body\r\n[timed out after 5ms]\r\n[stopped: user]\r\n[exit code: 1]\r\n', { status: '超时', exitCode: 1 }],
    ['[timed out after 500ms]\n[killed by signal: SIGKILL]', { status: '超时' }],
    ['[stopped: user]\nbody\n[exit code: 2]', { status: '失败', exitCode: 2 }],
    ['[timed out after 1ms]\nbody [killed by signal: SIGTERM]', { status: '完成' }],
  ]) assert.deepEqual(commandEnd(text), expected, text)
})

test('interrupted commands keep their status and details on restored cards', () => {
  const tools = [
    { id: 'a', status: '已终止', result: 'before signal' },
    { id: 'b', status: '已停止', result: 'manual', exitCode: 1 },
    { id: 'c', status: '超时', result: 'partial output' },
    { id: 'd', status: '已停止' },
  ]
  const saved = JSON.parse(JSON.stringify(createProgress({ tools }).model))
  const rows = updateProgress(saved, { status: '本轮跟进结束' }).model.view.tools
  assert.match(rows[0].content, /red'>工具失败.*已终止.*before signal/s)
  assert.match(rows[1].content, /grey'>工具结果.*已停止 · exit code: 1.*manual/s)
  assert.match(rows[2].content, /red'>工具失败.*超时.*partial output/s)
  assert.match(rows[3].content, /grey'>工具结果.*已停止.*无输出/s)
})

test('tool output preserves original operators and trims large or multiline output', () => {
  assert.equal(codeBlock('`"<>`'), '```text\n`"<>`\n```')
  assert.equal(codeBlock('```', 'js'), '````js\n```\n````')
  assert.equal(formatToolResult(null), '```text\n无输出\n```')
  assert.equal(formatToolResult('null'), '```text\nnull\n```')
  assert.equal(formatToolResult(42), '```text\n42\n```')
  assert.equal(formatToolResult('[42]'), '```json\n[\n  42\n]\n```')
  assert.match(formatToolResult({ huge: '😀'.repeat(1600) }), /^```text.*已省略/s)
  assert.match(formatToolResult('a\n'.repeat(40)), /… \[已省略 21 字符\]/)
})

test('result cards preserve boundaries, escape budget and matching code fences', () => {
  assert.deepEqual(resultChunks(''), [])
  assert.deepEqual(resultChunks('```js\n'), [])
  assert.deepEqual(resultChunks('~'.repeat(201) + '\n'), ['~'.repeat(201) + '\n'])
  assert.deepEqual(resultChunks('one\n\ntwo'), ['one\n\ntwo'])
  assert.equal(resultChunks(('a'.repeat(3100) + '\n\n').repeat(3))[0].endsWith('\n\n'), true)
  const edge = '```ts\n~~~\n```wrong\n``\n```\n'
  assert.deepEqual(resultChunks(edge), [edge])
  assert.deepEqual(resultChunks('````ts\n```\nsample'), ['````ts\n```\nsample\n````'])
  const plain = '😀"\\'.repeat(5000)
  const chunks = resultChunks(plain)
  assert.equal(chunks.join(''), plain)
  assert.ok(chunks.every(chunk => Buffer.byteLength(JSON.stringify(chunk)) - 2 <= 8000))
  const fenced = resultChunks('~~~js\n' + '😀"\\'.repeat(5000) + '\n~~~\nend')
  assert.ok(fenced.length > 2)
  for (const chunk of fenced) {
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) - 2 <= 8000)
    assert.equal((chunk.match(/^~~~/gm) ?? []).length % 2, 0)
  }
  assert.deepEqual(resultCard(123).body.elements, [{ tag: 'markdown', content: '123' }])
  assert.deepEqual(resultCard('**answer**', '<footer>').body.elements, [
    { tag: 'markdown', content: '**answer**' }, { tag: 'hr' },
    { tag: 'div', text: { tag: 'plain_text', content: '<footer>', text_size: 'notation', text_color: 'grey' } },
  ])
})
