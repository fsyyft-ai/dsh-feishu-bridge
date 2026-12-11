// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { hostname } from 'node:os'
import { captureReplyFooter, formatReplyFooter, formatTemplatedReplyFooter, latestReplyUsage, normalizeFooterData } from '../../dist/reply-footer.js'
import { DEFAULT_REPLY_FOOTER_TEMPLATE } from '../../dist/reply-footer-template.js'

const latest = { model: 'actual-model', provider: 'actual-provider', inputTokens: 40 }
const session = { id: 's' }
const agent = { session }

test('uses only one model call with additive cache use and bounds scalar metadata', () => {
  const data = {
    usage: { inputTokens: 10, outputTokens: 900, cacheReadTokens: 20, cacheWriteTokens: 30 },
    message: { source: { model: ' model\tline ', provider: 'P'.repeat(1100), replayState: { secret: 'hide' } } },
  }
  const usage = latestReplyUsage(data)
  assert.deepEqual(usage, { model: 'model line', provider: 'P'.repeat(1024), inputTokens: 60 })
  assert.ok(Object.isFrozen(usage))
  assert.deepEqual(latestReplyUsage(undefined), { model: null, provider: null, inputTokens: null })
  assert.equal(latestReplyUsage({ usage: { inputTokens: 0 } }).inputTokens, 0)
  for (const bad of [null, '100', 1.5, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
      assert.equal(latestReplyUsage({ usage: { ...data.usage, [key]: bad } }).inputTokens, null)
    }
  }
  assert.equal(latestReplyUsage({ usage: { inputTokens: Number.MAX_SAFE_INTEGER, cacheReadTokens: 1 } }).inputTokens, null)
  const normalized = normalizeFooterData({ model: '   ', hostname: ' host ', cwd: '/x\ny', inputTokens: 1, contextWindow: 3, secret: 'hide' })
  assert.deepEqual(normalized, {
    model: null, provider: null, hostname: 'host', cwd: '/x y', inputTokens: 1, contextWindow: 3,
    contextPercent: 33.3, usageNote: '最近一次调用输入，含缓存读写；非整轮累计',
  })
  assert.ok(Object.isFrozen(normalized))
  for (const value of [undefined, null, {}, 42]) assert.equal(normalizeFooterData(value).usageNote, '最近一次调用未报告用量')
  for (const contextWindow of [Infinity, 0, -1]) assert.equal(normalizeFooterData({ contextWindow, inputTokens: 4 }).contextPercent, null)
  assert.equal(formatReplyFooter(null), 'X · X · X · X')
  assert.equal(formatReplyFooter({ ...latest, contextWindow: 100, cwd: '/cwd', hostname: 'host' }), 'actual-model · 40% · /cwd · host')
})

test('shortens footer cwd using the longest matching directory prefix', () => {
  const data = '/System/Volumes/Data/data'
  const development = `${data}/document/development`
  const fields = { model: 'codex/gpt-6.2-sol', inputTokens: 591, contextWindow: 1000, hostname: 'mbp.ppno.net' }
  for (const [cwd, displayed] of [
    [`${development}/github.com/fsyyft-ai/dsh-feishu-bridge`, '/development/github.com/fsyyft-ai/dsh-feishu-bridge'],
    [`${data}/archive`, '/data/archive'],
    [`${development}-backup/repo`, '/data/document/development-backup/repo'],
    [`${data}base/repo`, `${data}base/repo`],
  ]) {
    const normalized = normalizeFooterData({ ...fields, cwd })
    assert.equal(formatReplyFooter(normalized), `codex/gpt-6.2-sol · 59.1% · ${displayed} · mbp.ppno.net`)
    assert.equal(normalized.cwd, cwd)
  }
})

test('captures session cwd, bounded model info, and hostname through contextual services', async () => {
  const seen = []
  const services = {
    agents: { get(id) { assert.equal(id, session.id); return agent } },
    workingDirectory: {
      get(owner) { assert.equal(owner, session); return '/previous' },
      async ensure(owner, signal) { assert.equal(this, services.workingDirectory); assert.equal(owner, agent); seen.push(signal); return '/current' },
    },
    llm: { async resolveModelInfo(provider, model, signal) {
      assert.equal(this, services.llm)
      assert.equal(provider, latest.provider)
      assert.equal(model, latest.model)
      seen.push(signal)
      return { context: { contextWindow: 100 }, secret: 'hide' }
    } },
  }
  const controller = new AbortController()
  const footer = await captureReplyFooter({ agents: services.agents, get: name => services[name] }, { sessionId: session.id, latest, signal: controller.signal })
  assert.equal(footer.cwd, '/current')
  assert.equal(footer.contextPercent, 40)
  assert.equal(footer.hostname, hostname())
  assert.equal(seen.length, 2)
  assert.equal(seen[0], seen[1])
  assert.ok(seen[0].aborted)
  assert.doesNotMatch(JSON.stringify(footer), /hide/)
})

test('timeout and abort bound uncooperative adapters and discard late settlements', async () => {
  for (const abort of [false, true]) {
    const model = Promise.withResolvers(), cwd = Promise.withResolvers(), ready = Promise.withResolvers()
    const controller = new AbortController()
    let internal
    const services = {
      agents: { get: () => agent },
      workingDirectory: { get: () => '/committed', ensure: (_agent, signal) => { internal = signal; ready.resolve(); return cwd.promise } },
      llm: { resolveModelInfo: () => model.promise },
    }
    const work = captureReplyFooter(services, { latest, signal: controller.signal, timeoutMs: abort ? 300 : 5 })
    await ready.promise
    if (abort) controller.abort()
    const footer = await work
    assert.equal(footer.contextWindow, null)
    assert.equal(footer.cwd, '/committed')
    assert.ok(internal.aborted)
    model.resolve({ context: { contextWindow: 200 } })
    cwd.resolve('/late')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(footer.contextWindow, null)
    assert.equal(footer.cwd, '/committed')
  }
  const controller = new AbortController()
  controller.abort()
  const result = await captureReplyFooter({ agents: { get: () => agent }, llm: { resolveModelInfo: () => assert.fail() }, workingDirectory: { ensure: () => assert.fail() } }, { latest, signal: controller.signal })
  assert.equal(result.contextWindow, null)
})

test('missing metadata and service failures degrade to safe snapshots', async () => {
  const throws = () => { throw Error('secret') }
  assert.equal((await captureReplyFooter(undefined)).hostname, hostname())
  assert.equal((await captureReplyFooter({ get: throws })).cwd, null)
  assert.equal((await captureReplyFooter({ agents: { get: throws } })).contextWindow, null)
  const failing = { agents: { get: () => agent }, workingDirectory: { get: throws, ensure: throws }, llm: { resolveModelInfo: throws } }
  assert.equal((await captureReplyFooter(failing, { latest })).contextWindow, null)
  const minimal = { agents: { get: () => agent }, llm: {} }
  assert.equal((await captureReplyFooter(minimal, { latest })).cwd, null)
  for (const partial of [{ ...latest, model: null }, { ...latest, provider: null }]) {
    assert.equal((await captureReplyFooter({ llm: { resolveModelInfo: () => assert.fail() } }, { latest: partial })).contextWindow, null)
  }
})

test('renders actual fields in the approved order and leaves substitutions as plain text', () => {
  const data = normalizeFooterData({
    model: 'codex/gpt-6.2-sol', inputTokens: 36864, contextWindow: 204800,
    cwd: '/System/Volumes/Data/data/document/development/repo', hostname: 'host',
  })
  const metadata = { sessionId: 'full-session-id', sessionTitle: '{MODEL}\n$文本', completedAt: new Date(2026, 11, 12, 18, 7).getTime(), durationMs: 83315 }
  assert.equal(formatTemplatedReplyFooter(DEFAULT_REPLY_FOOTER_TEMPLATE, data, metadata),
    'codex/gpt-6.2-sol · 18%  · 204,800 · 《{MODEL} $文本》  · full-session-id · /development/repo · 12121807 · 1分23秒  · host')
  const custom = '{WORKSPACENAME} · {INPUTTOKENS} · {DURATION}'
  assert.equal(formatTemplatedReplyFooter(custom, data, { ...metadata, durationMs: 3600000, workspaceName: '正式名称' }), '正式名称 · 36,864 · 1小时0分0秒')
  assert.equal(formatTemplatedReplyFooter(custom, data, { ...metadata, durationMs: 0 }), 'repo · 36,864 · 0秒')
  assert.equal(formatTemplatedReplyFooter(custom, normalizeFooterData({ cwd: '/' }), { ...metadata, durationMs: -5 }), 'X · X · X')
  assert.equal(formatTemplatedReplyFooter(custom, normalizeFooterData(), { ...metadata, durationMs: undefined }), 'X · X · X')
})

test('reads the finishing session directory and model window without changing the working directory', async () => {
  const source = {
    header: { cwd: '/initial' },
    requestContext() { return { provider: latest.provider, model: latest.model, contextWindow: 200 } },
  }
  let cwd = '/at-end'
  const services = {
    agents: { get: () => assert.fail('must not look up another session') },
    workingDirectory: { get: s => { assert.equal(s, source); return cwd }, ensure: () => assert.fail('must not change cwd') },
    llm: { resolveModelInfo: () => assert.fail('the matching request context is authoritative') },
  }
  const capture = captureReplyFooter(services, { session: source, latest })
  cwd = '/next-turn'
  const footer = await capture
  assert.equal(footer.cwd, '/at-end')
  assert.equal(footer.contextWindow, 200)
  assert.equal(footer.contextPercent, 20)

  const fallback = { workingDirectory: { get() { throw Error('Directory lookup unavailable') } }, llm: { resolveModelInfo: () => ({ context: { contextWindow: 100 } }) } }
  for (const requestContext of [
    () => ({ provider: 'other-provider', model: latest.model, contextWindow: 200 }),
    () => ({ provider: latest.provider, model: 'other-model', contextWindow: 200 }),
    () => ({ provider: latest.provider, model: latest.model, contextWindow: 0 }),
    () => { throw Error('Request context unavailable') },
  ]) {
    const metadata = await captureReplyFooter(fallback, { session: { ...source, requestContext }, latest })
    assert.equal(metadata.cwd, '/initial')
    assert.equal(metadata.contextWindow, 100)
  }
  assert.equal((await captureReplyFooter({}, { session: source })).cwd, '/initial')
})
