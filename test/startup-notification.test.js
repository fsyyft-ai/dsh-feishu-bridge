// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import files, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { hostname, tmpdir, uptime } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createBridge } from '../dist/bridge.js'
import { STARTUP_COOLDOWN_MS, STARTUP_DELAY_MS, createStartupNotification, startupCard, startupFacts } from '../dist/startup-notification.js'

const config = { appId: 'sample-app', appSecret: 'private-app-secret', domain: 'feishu', allowOpenIds: 'ou_a, ou_b；ou_a，oc_group;wrong' }
const client = {}
const receipt = { code: 0, data: { message_id: 'sample-message' } }
const currentTime = 1_766_000_000_000
const fixtureFacts = { hostname: 'sample-host', hostPid: 15, hostStartedAt: currentTime - 1000, systemStartedAt: currentTime - 4000 }
const processReports = []
const once = { ...config, allowOpenIds: 'ou_a' }

test('[STARTUP-02] bridge schedules after credentials arrive and skips late changes after an ineligible round', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [ineligible, update] of [
    [undefined, { allowOpenIds: 'ou_b' }],
    [{ startupNotification: false }, { startupNotification: true }],
    [{ allowOpenIds: 'oc_group;ou_bad-id' }, { allowOpenIds: 'ou_b' }],
  ]) {
    const { statePath } = await setup(t)
    const options = { allowOpenIds: 'ou_a', enableFeishuCard: false, ...ineligible }
    const requests = []
    let connected = 0
    const bridge = createBridge({ get() {}, logger: { info() {}, warn() {}, error() {} } }, options, {
      statePath,
      async connectFeishu() {
        connected++
        return {
          getConnectionStatus: () => ({ state: 'reconnecting', online: false }),
          client: { im: { message: { async create(request) { requests.push(request); return receipt } } } },
          async stop() {},
        }
      },
    })
    try {
      await bridge.start()
      t.mock.timers.tick(30_000)
      await bridge.idle()
      assert.equal(connected, 0)
      assert.deepEqual(requests, [])

      Object.assign(options, { appId: 'app', appSecret: 'example-secret' })
      await bridge.reconfigure()
      assert.equal(connected, 1)
      assert.equal(bridge.diagnostics().online, false)
      t.mock.timers.tick(29_999)
      assert.deepEqual(requests, [])
      t.mock.timers.tick(1)
      await bridge.idle()

      const recipients = ineligible ? [] : ['ou_a']
      assert.deepEqual(requests.map(request => request.data.receive_id), recipients)
      if (ineligible) {
        await assert.rejects(readFile(join(dirname(statePath), 'startup-notifications.json')), { code: 'ENOENT' })
      } else {
        assert.equal(requests[0].params.receive_id_type, 'open_id')
        assert.equal(requests[0].data.msg_type, 'interactive')
        const saved = JSON.parse(await readFile(join(dirname(statePath), 'startup-notifications.json'), 'utf8'))
        assert.equal(typeof saved.recipients.ou_a.sentAt, 'number')
      }

      Object.assign(options, update)
      await bridge.reconfigure()
      t.mock.timers.tick(30_000)
      await bridge.idle()
      assert.equal(connected, 1)
      assert.deepEqual(requests.map(request => request.data.receive_id), recipients)
    } finally {
      await bridge.stop()
    }
  }
})

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-startup-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const statePath = join(dir, 'subdir', 'state.json')
  const calls = []
  const logs = []
  const make = (options = {}) => createStartupNotification({
    statePath, version: '0.9.1-pre.r001', now: () => currentTime, facts: async () => fixtureFacts,
    send: async (client, id, card, uuid) => { calls.push({ client, id, card, uuid }); return receipt },
    report: message => logs.push(message), ...options,
  })
  return { statePath, calls, logs, make }
}

function mockBuiltin(t, target, method, implementation) {
  const mock = t.mock.method(target, method, implementation)
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
}

const rows = card => Object.fromEntries(card.elements.filter(row => row.tag === 'column_set').map(row => row.columns.map(cell => cell.elements[0].text.content)))
const failure = code => Object.assign(new Error('private system detail'), { code })

function mockProcess(t, lookup) {
  mockBuiltin(t, childProcess, 'execFile', (file, args, options, callback) => {
    assert.equal(options.windowsHide, true)
    assert.ok(options.signal instanceof AbortSignal)
    lookup(file, args, options, callback)
  })
}

function inspectWindows(record) {
  return (file, args, options, callback) => {
    assert.equal(file, 'powershell.exe')
    assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command'])
    const pid = Number(/ProcessId=(\d+)/.exec(args[3])?.[1])
    const process = record[pid]
    assert.ok(process, `unexpected query for ${pid}`)
    callback(null, JSON.stringify(process))
  }
}

const collect = (runtime, options = {}) => startupFacts(currentTime, { runtime, report: message => processReports.push(message), delay: async () => {}, ...options })

test('uses actual package version and pure text, preserving independent process and system times', () => {
  const card = startupCard({ ...fixtureFacts, hostname: '', dshPid: 42, dshStartedAt: 0 }, NaN, '2.3.4-pre.r005')
  const data = rows(card)
  const issues = 'https://github.com/fsyyft-ai/dsh-feishu-bridge/issues'
  assert.deepEqual(card.elements.slice(-2), [
    { tag: 'hr' },
    { tag: 'note', elements: [{ tag: 'lark_md', content: `欢迎使用 @fsyyft-ai/dsh-feishu-bridge 飞书桥接插件，有需求或问题可到 [${issues}](${issues}) 反馈。` }] },
  ])
  assert.equal(data['插件版本'], '2.3.4-pre.r005')
  assert.equal(data['主机'], '未确认')
  assert.equal(data['APP 进程编号'], '42')
  assert.equal(data['APP 启动时间'], '1970-01-01 08:00:00')
  assert.equal(data['DSH 进程编号'], '15')
  assert.equal(data['插件进程编号'], '15')
  assert.equal(data['插件启动时间'], '未确认')
  const unknown = rows(startupCard(fixtureFacts, currentTime, '2.3.4'))
  assert.equal(unknown['APP 进程编号'], '未确认')
  assert.equal(unknown['APP 启动时间'], '未确认')
})

test('verifies a Windows ancestor without mistaking a same-executable utility process for the desktop', async t => {
  processReports.length = 0
  const execPath = 'C:\\Program Files\\DSH NEXT.exe'
  mockProcess(t, inspectWindows({
    10: { executable: execPath.toUpperCase(), command: '"C:\\Program Files\\DSH NEXT.exe" C:\\DSH\\app.asar', parentPid: 9, startedAt: currentTime - 100 },
    9: { executable: execPath, command: '"C:\\Program Files\\DSH NEXT.exe" --type=utility', parentPid: 8, startedAt: currentTime - 200 },
    8: { executable: execPath, command: '"C:\\Program Files\\DSH NEXT.exe"', parentPid: 1, startedAt: currentTime - 300 },
  }))
  const facts = await collect({ platform: 'win32', execPath, pid: 10 })
  assert.equal(facts.hostname, hostname())
  assert.equal(facts.hostPid, 10)
  assert.ok(Math.abs(facts.systemStartedAt - (currentTime - uptime() * 1000)) < 5_000)
  assert.ok(Math.abs(facts.hostStartedAt - (currentTime - process.uptime() * 1000)) < 5_000)
  assert.equal(facts.dshPid, 8)
  assert.equal(facts.dshStartedAt, currentTime - 300)
  assert.deepEqual(processReports, ['STARTUP_DESKTOP_CONFIRMED attempt=1'])
})

test('on macOS checks the executable of a parent in the same app bundle', async t => {
  processReports.length = 0
  const bundle = '/Applications/DSH NEXT.app/Contents'
  const main = `${bundle}/MacOS/DSH NEXT`
  const helper = `${bundle}/Frameworks/DSH NEXT Helper.app/Contents/MacOS/DSH NEXT Helper`
  mockProcess(t, (file, args, options, callback) => {
    assert.equal(file, 'ps')
    assert.deepEqual(args.slice(0, 3), ['-ww', '-p', args[2]])
    const isHost = args[2] === '30'
    if (args[4] === 'comm=') callback(null, isHost ? helper : main)
    else callback(null, isHost ? `  29   00:03 ${helper} ${bundle}/Resources/app.asar/host.js` : `  1  1-02:03:04 ${main}`)
  })
  const facts = await collect({ platform: 'darwin', execPath: helper, pid: 30 })
  assert.equal(facts.hostPid, 30)
  assert.equal(facts.dshPid, 29)
  assert.ok(Math.abs(Date.now() - facts.dshStartedAt - 93_784_000) < 1_000)
  assert.deepEqual(processReports, ['STARTUP_DESKTOP_CONFIRMED attempt=1'])
})

test('on Linux uses procfs for identity and refuses a same-named executable from a different location', async t => {
  processReports.length = 0
  const execPath = '/opt/DSH NEXT'
  mockProcess(t, (file, args, options, callback) => {
    assert.equal(file, 'ps')
    callback(null, args[2] === '30' ? `29 00:03 ${execPath} --expose-internals` : `1 00:04 /another/DSH NEXT`)
  })
  let path = '/another/DSH NEXT'
  mockBuiltin(t, files, 'readlink', async source => {
    if (source === '/proc/30/exe') return execPath
    if (path) return path
    throw failure('EACCES')
  })
  const runtime = { platform: 'linux', execPath, pid: 30 }
  assert.equal((await collect(runtime)).dshPid, undefined)
  assert.deepEqual(processReports, [1, 2, 3].map(index => `STARTUP_DESKTOP_NOT_FOUND attempt=${index}`))
  processReports.length = 0
  path = execPath
  assert.equal((await collect(runtime)).dshPid, 29)
  path = ''
  assert.equal((await collect(runtime)).dshPid, undefined)
})

test('desktop query handles unavailable tools, unconfirmed hosts, malformed output and sanitized failures', async t => {
  processReports.length = 0
  const execPath = 'C:\\DSH.exe'
  const runtime = { platform: 'win32', execPath, pid: 10 }
  let mode = 'invalid'
  mockProcess(t, (file, args, options, callback) => {
    if (mode === 'invalid') callback(null, 'null')
    if (mode === 'bad time') callback(null, JSON.stringify({ executable: execPath, command: 'app.asar', parentPid: 1, startedAt: 'private' }))
    if (mode === 'failed') callback(failure('EACCES'))
    if (mode === 'unavailable') callback(failure('ENOENT'))
    if (mode === 'identity') callback(null, JSON.stringify({ executable: execPath, command: 'arbitrary', parentPid: 1, startedAt: currentTime }))
    if (mode === 'entry') callback(null, JSON.stringify({ executable: 'C:\\other.exe', command: 'app.asar', parentPid: 1, startedAt: currentTime }))
    if (mode === 'orphan') callback(null, JSON.stringify({ executable: execPath, command: 'app.asar', parentPid: 1, startedAt: currentTime }))
  })
  for (const [value, expected, count] of [
    ['invalid', 'INVALID_RESULT', 3], ['bad time', 'INVALID_RESULT', 3], ['failed', 'QUERY_FAILED', 3],
    ['unavailable', 'QUERY_UNAVAILABLE', 1], ['identity', 'IDENTITY_UNCONFIRMED', 1], ['entry', 'IDENTITY_UNCONFIRMED', 1],
    ['orphan', 'NOT_FOUND', 3],
  ]) {
    mode = value
    processReports.length = 0
    assert.equal((await collect(runtime)).dshPid, undefined)
    assert.deepEqual(processReports, Array.from({ length: count }, (_, i) => `STARTUP_DESKTOP_${expected} attempt=${i + 1}`))
  }
  processReports.length = 0
  assert.equal((await collect({ ...runtime, execPath: 'C:\\node.exe' })).dshPid, undefined)
  assert.equal((await collect({ ...runtime, platform: 'freebsd' })).dshPid, undefined)
  assert.equal((await collect({ ...runtime, pid: 0 })).dshPid, undefined)
  assert.equal((await collect({ ...runtime, pid: 1.5 })).dshPid, undefined)
  assert.deepEqual(processReports, ['STARTUP_DESKTOP_IDENTITY_UNCONFIRMED attempt=1', ...Array(3).fill('STARTUP_DESKTOP_UNSUPPORTED_ENV attempt=0')])
})

test('rejects reused Windows parent PIDs and unrecognized POSIX bundle names or process output', async t => {
  const execPath = 'C:\\DSH.exe'
  let mode = 'windows'
  mockProcess(t, (file, args, options, callback) => {
    if (mode === 'windows') inspectWindows({
      10: { executable: execPath, command: 'app.asar', parentPid: 9, startedAt: currentTime },
      9: { executable: execPath, command: execPath, parentPid: 1, startedAt: currentTime + 1 },
    })(file, args, options, callback)
    else callback(null, mode)
  })
  assert.equal((await collect({ platform: 'win32', execPath, pid: 10 })).dshPid, undefined)
  const runtime = { platform: 'darwin', execPath: '/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT', pid: 30 }
  mode = 'malformed output'
  assert.equal((await collect(runtime)).dshPid, undefined)
  mode = '1 unparseable command'
  assert.equal((await collect(runtime)).dshPid, undefined)
  assert.equal((await collect({ ...runtime, execPath: '/Applications/Fake.app/Contents/MacOS/Fake' })).dshPid, undefined)
  assert.equal((await collect({ ...runtime, execPath: '/bin/node' })).dshPid, undefined)
})

test('desktop timeout retries with a two-second gap and abort interrupts both lookup and retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runtime = { platform: 'win32', execPath: 'C:\\DSH.exe', pid: 30 }
  let entered = Promise.withResolvers()
  const reports = []
  const delays = []
  let calls = 0
  mockProcess(t, (file, args, options, callback) => {
    calls++
    entered.resolve(options.signal)
    if (calls === 2) callback(failure('ENOENT'))
  })
  const first = collect(runtime, { report: message => reports.push(message), delay: async ms => delays.push(ms) })
  const timed = await entered.promise
  t.mock.timers.tick(10_000)
  await first
  assert.ok(timed.aborted)
  assert.deepEqual(reports, ['STARTUP_DESKTOP_TIMEOUT attempt=1', 'STARTUP_DESKTOP_QUERY_UNAVAILABLE attempt=2'])
  assert.deepEqual(delays, [2000])
  entered = Promise.withResolvers()
  const control = new AbortController()
  const aborted = collect(runtime, { signal: control.signal, report: message => reports.push(message) })
  const querying = await entered.promise
  control.abort()
  await aborted
  assert.ok(querying.aborted)
  assert.equal(reports.at(-1), 'STARTUP_DESKTOP_ABORTED attempt=1')
  await collect(runtime, { signal: control.signal, report: message => reports.push(message) })
  assert.equal(reports.at(-1), 'STARTUP_DESKTOP_ABORTED attempt=0')

  entered = Promise.withResolvers()
  const duringDelay = new AbortController()
  const delayed = startupFacts(currentTime, { runtime, signal: duringDelay.signal, report(message) {
    reports.push(message)
    entered.resolve()
  } })
  t.mock.timers.tick(10_000)
  await entered.promise
  duringDelay.abort()
  await delayed
  assert.equal(reports.at(-1), 'STARTUP_DESKTOP_ABORTED attempt=1')
})

test('defaults can report safely and an unexpected retry delay failure degrades to unknown', async t => {
  assert.equal((await startupFacts()).hostPid, process.pid)
  await startupFacts(currentTime, { runtime: { platform: 'freebsd', execPath: '', pid: 1 } })
  mockProcess(t, () => { throw 'private error value' })
  const reports = []
  const traits = { platform: 'win32', execPath: 'C:\\DSH.exe', pid: 30 }
  const result = await collect(traits, {
    report: message => reports.push(message), delay: async () => { throw new Error('private error') },
  })
  assert.equal(result.dshPid, undefined)
  assert.deepEqual(reports, ['STARTUP_DESKTOP_QUERY_FAILED attempt=1', 'STARTUP_DESKTOP_QUERY_FAILED attempt=1'])
})

test('persistently deduplicates each user independently, including concurrently started instances', async t => {
  const { statePath, calls, make } = await setup(t)
  let at = currentTime
  const create = () => make({ now: () => at })
  const first = create()
  await Promise.all([first.ready(config, client), first.ready(config, client), create().ready(config, client)])
  assert.deepEqual(calls.map(call => call.id), ['ou_a', 'ou_b'])
  assert.strictEqual(calls[0].client, client)
  assert.match(calls[0].uuid, /^[a-f0-9]{32}$/)
  assert.notEqual(calls[0].uuid, calls[1].uuid)
  assert.equal(rows(calls[0].card)['插件版本'], '0.9.1-pre.r001')
  at += STARTUP_COOLDOWN_MS - 1
  await create().ready({ ...config, allowOpenIds: 'ou_a ou_b ou_new' }, client)
  assert.deepEqual(calls.map(call => call.id), ['ou_a', 'ou_b', 'ou_new'])
  at += 1
  await create().ready(config, client)
  assert.deepEqual(calls.map(call => call.id), ['ou_a', 'ou_b', 'ou_new', 'ou_a', 'ou_b'])
  assert.notEqual(calls[0].uuid, calls[3].uuid)
  const state = await readFile(statePath, 'utf8')
  assert.ok(!state.includes(config.appSecret))
  assert.equal(JSON.parse(state).recipients.ou_a.sentAt, at)
  assert.deepEqual(await readdir(dirname(statePath)), ['state.json'])
})

test('reuses the persisted pending card and UUID following a failed send across a restart', async t => {
  const { statePath, logs, calls, make } = await setup(t)
  const seen = []
  const first = make({ send: async (...request) => {
    seen.push(request)
    if (request[1] === 'ou_a') throw new Error('private send failure')
    return { code: 0, data: {} }
  } })
  await first.ready(config, client)
  assert.deepEqual(logs, ['STARTUP_SEND_FAILED', 'STARTUP_SEND_FAILED'])
  await make({ facts: async () => assert.fail('pending card should be reused') }).ready(config, client)
  assert.deepEqual(calls.map(call => call.uuid), seen.map(request => request[3]))
  assert.deepEqual(calls.map(call => call.card), seen.map(request => request[2]))
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_b.sentAt, currentTime)
})

test('an upgrade retains the ambiguous delivery window without sending an old-version card', async t => {
  const { calls, make } = await setup(t)
  let now = currentTime
  await make({ now: () => now, send: async () => { throw new Error('no receipt') } }).ready(once, client)
  await make({ version: '0.9.2', now: () => now }).ready(once, client)
  assert.deepEqual(calls, [])
  now += STARTUP_COOLDOWN_MS
  await make({ version: '0.9.2', now: () => now }).ready(once, client)
  assert.equal(rows(calls[0].card)['插件版本'], '0.9.2')
})

test('reports an invalid send response and preserves a successful receipt when logging fails', async t => {
  const { statePath, logs, make } = await setup(t)
  const outcomes = []
  const notify = make({
    send: async (_client, recipient) => ({
      ou_a: undefined, ou_b: receipt, ou_c: { code: 10014 }, ou_d: { code: 1.5 },
    })[recipient],
    recordDelivery(result) {
      outcomes.push(result)
      if (result.messageId) throw new Error('private logging error')
    },
  })
  await notify.ready({ ...config, allowOpenIds: 'ou_a ou_b ou_c ou_d' }, client)
  assert.deepEqual(outcomes, [{ errorCode: 'STARTUP_RESPONSE_INVALID' }, { messageId: 'sample-message' }, { errorCode: 10014 }, { errorCode: 'STARTUP_RESPONSE_INVALID' }])
  assert.deepEqual(logs, ['STARTUP_SEND_FAILED', 'STARTUP_DELIVERY_LOG_FAILED', 'STARTUP_SEND_FAILED', 'STARTUP_SEND_FAILED'])
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_b.sentAt, currentTime)
})

test('send timeout retries exactly once with the same UUID and leaves a pending record after exhaustion', async t => {
  const { statePath, logs, make } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const never = new Promise(() => {})
  const requests = []
  const notify = make({ timeoutMs: 10, send: (...request) => { requests.push(request); (requests.length === 1 ? first : second).resolve(); return never } })
  const work = notify.ready(once, client)
  await first.promise
  t.mock.timers.tick(10)
  await second.promise
  t.mock.timers.tick(10)
  await work
  assert.deepEqual(requests[0], requests[1])
  assert.deepEqual(logs, ['STARTUP_SEND_TIMEOUT', 'STARTUP_SEND_TIMEOUT'])
  const pending = JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a
  assert.equal(pending.sentAt, undefined)
  assert.equal(pending.uuid, requests[0][3])
})

test('returns without sending if disabled, unconfigured, clientless or lacking valid recipients', async t => {
  const { calls, make } = await setup(t)
  const notify = make()
  await notify.ready({ ...config, startupNotification: false }, client)
  await notify.ready({ ...config, appId: '' }, client)
  await notify.ready({ ...config, appSecret: '' }, client)
  await notify.ready(config, undefined)
  await notify.ready(config, null)
  await notify.ready({ ...config, allowOpenIds: 'oc_a ou_bad-id' }, client)
  await notify.ready({ ...config, allowOpenIds: undefined }, client)
  notify.stop()
  await notify.ready(config, client)
  assert.equal(calls.length, 0)
})

test('scheduling reads the latest config and client after 30 seconds and cancels on stop', async t => {
  const { make, logs, calls } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = Promise.withResolvers()
  const latest = { label: 'latest' }
  let live = config
  const notify = make({ send: async (client, id) => { sent.resolve({ client, id }); return receipt } })
  let reads = 0
  notify.schedule(() => { reads++; return live }, () => latest)
  notify.schedule(() => assert.fail('duplicate schedule'), () => latest)
  t.mock.timers.tick(STARTUP_DELAY_MS - 1)
  assert.equal(reads, 0)
  live = { ...once, allowOpenIds: 'ou_latest' }
  t.mock.timers.tick(1)
  assert.deepEqual(await sent.promise, { client: latest, id: 'ou_latest' })
  await make().ready(live, latest)
  assert.deepEqual(calls, [])
  notify.stop()
  const stopped = make()
  stopped.schedule(() => assert.fail('after stop'), () => assert.fail('after stop'))
  stopped.stop()
  stopped.schedule(() => assert.fail('stopped schedule'), () => latest)
  t.mock.timers.tick(STARTUP_DELAY_MS)
  const due = make()
  due.schedule(() => assert.fail('after stopping the due timer'), () => latest)
  t.mock.timers.tick(STARTUP_DELAY_MS)
  due.stop()
  await due.idle()
  const failed = make()
  failed.schedule(() => { throw new Error('private config error') }, () => latest)
  t.mock.timers.tick(STARTUP_DELAY_MS)
  await new Promise(setImmediate)
  assert.deepEqual(logs, ['STARTUP_NOTIFICATION_FAILED'])
  const reconnect = make()
  reconnect.schedule(() => assert.fail('connection unavailable'), () => undefined)
  t.mock.timers.tick(STARTUP_DELAY_MS)
  await reconnect.idle()
  reconnect.schedule(() => once, () => latest)
  t.mock.timers.tick(STARTUP_DELAY_MS)
  await reconnect.idle()
  assert.equal(calls[0].id, 'ou_a')
})

test('stop during process collection or on a pending send cancels the wait and prevents subsequent sends', async t => {
  const { make, calls } = await setup(t)
  const started = Promise.withResolvers()
  const facts = make({ facts: async (_, { signal }) => {
    const stopped = Promise.withResolvers()
    signal.addEventListener('abort', () => stopped.resolve(fixtureFacts), { once: true })
    started.resolve(signal)
    return stopped.promise
  } })
  const factsWork = facts.ready(config, client)
  const signal = await started.promise
  facts.stop()
  await factsWork
  assert.ok(signal.aborted)
  const entered = Promise.withResolvers()
  const sending = make({ send: (_, id) => { entered.resolve(id); return new Promise(() => {}) } })
  const sendWork = sending.ready(config, client)
  assert.equal(await entered.promise, 'ou_a')
  sending.stop()
  await sendWork
  assert.equal(calls.length, 0)
})

test('checks authorization after facts, state save and before each send', async t => {
  const { make, statePath, calls } = await setup(t)
  let latest = config
  const changed = make({ facts: async () => { latest = { ...config, allowOpenIds: 'ou_b' }; return fixtureFacts } })
  await changed.ready(config, client, () => latest)
  assert.deepEqual(calls.map(call => call.id), ['ou_b'])
  let patch = {}
  const original = files.rename
  mockBuiltin(t, files, 'rename', async (...args) => { await original(...args); latest = { ...once, ...patch } })
  for (const action of [{ startupNotification: false }, { appId: 'different' }, { appSecret: 'different' }, { domain: 'lark' }, { allowOpenIds: '' }]) {
    await rm(statePath)
    patch = action
    latest = once
    await make().ready(once, client, () => latest)
  }
  assert.deepEqual(calls.map(call => call.id), ['ou_b'])
})

test('an instance stopped before its queued work runs leaves state and transport untouched', async t => {
  const { make, statePath } = await setup(t)
  const notify = make({ report: undefined, send: async () => assert.fail('queued send after stop') })
  const work = notify.ready(once, client)
  notify.stop()
  await work
  await assert.rejects(readFile(statePath), { code: 'ENOENT' })
  await make({ report: undefined, send: async () => undefined }).ready(once, client)
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a.sentAt, undefined)
})

test('[STARTUP-04] rejects a whitespace-only receipt ID and retains the pending delivery', async t => {
  const { make, statePath } = await setup(t)
  const requests = []
  const outcomes = []
  await make({
    send: async (_client, id, card, uuid) => {
      requests.push({ id, card, uuid })
      return { code: 0, data: { message_id: ' \t\n' } }
    },
    recordDelivery: outcome => outcomes.push(outcome),
  }).ready(once, client)
  assert.equal(requests.length, 1)
  assert.deepEqual(outcomes, [{ errorCode: 'STARTUP_RECEIPT_MISSING' }])
  const saved = JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a
  assert.equal(saved.sentAt, undefined)
  assert.equal(saved.uuid, requests[0].uuid)
  assert.deepEqual(saved.card, requests[0].card)
})

test('[STARTUP-05] waits the default ten seconds before each timeout and retries only once', async t => {
  const { make, logs, statePath } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const entered = [Promise.withResolvers(), Promise.withResolvers()]
  const never = new Promise(() => {})
  const requests = []
  const notify = make({ send: (...request) => {
    entered[requests.length]?.resolve()
    requests.push(request)
    return never
  } })
  t.after(() => notify.stop())
  const work = notify.ready(once, client)
  const finished = work.then(() => true)
  await entered[0].promise
  for (const attempt of [1, 2]) {
    t.mock.timers.tick(9_999)
    assert.equal(await Promise.race([finished, new Promise(resolve => setImmediate(resolve, false))]), false)
    assert.equal(requests.length, attempt)
    assert.equal(logs.length, attempt - 1)
    t.mock.timers.tick(1)
    if (attempt === 1) await entered[1].promise
  }
  await work
  assert.deepEqual(requests, [requests[0], requests[0]])
  assert.deepEqual(logs, ['STARTUP_SEND_TIMEOUT', 'STARTUP_SEND_TIMEOUT'])
  const saved = JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a
  assert.equal(saved.uuid, requests[0][3])
  assert.equal(saved.sentAt, undefined)
})

test('[STARTUP-06] replays the original footer before upgrade cooldown expires and generates a new card afterward', async t => {
  const { make, calls, statePath } = await setup(t)
  const old = { ...once, startupFooterMarkdown: '**old**\n[help](https://example.test/old)' }
  const fresh = { ...once, startupFooterMarkdown: '**new**' }
  let at = currentTime
  const clock = { now: () => at }
  await make({ ...clock, send: async () => undefined }).ready(old, client)
  const saved = JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a
  assert.equal(saved.card.elements.at(-1).elements[0].content, old.startupFooterMarkdown)
  await make({ ...clock, send: async (client, id, card, uuid) => {
    calls.push({ client, id, card, uuid })
    return undefined
  } }).ready(fresh, client)
  assert.equal(calls.length, 1)
  assert.deepEqual({ card: calls[0].card, uuid: calls[0].uuid }, { card: saved.card, uuid: saved.uuid })

  at += 299_999
  await make({ ...clock, version: '0.9.2' }).ready(fresh, client)
  assert.equal(calls.length, 1)
  at++
  await make({ ...clock, version: '0.9.2' }).ready(fresh, client)
  assert.equal(calls.length, 2)
  assert.notEqual(calls[1].uuid, saved.uuid)
  assert.equal(rows(calls[1].card)['插件版本'], '0.9.2')
  assert.equal(calls[1].card.elements.at(-1).elements[0].content, fresh.startupFooterMarkdown)
})

test('[STARTUP-07] checks live authorization and app identity again before retrying a timed-out send', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [change, expected] of [
    [{ allowOpenIds: 'ou_b' }, ['ou_a', 'ou_b']],
    [{ startupNotification: false }, ['ou_a']],
    [{ appId: 'other-app' }, ['ou_a']],
    [{ appSecret: 'other-secret' }, ['ou_a']],
    [{ domain: 'lark' }, ['ou_a']],
  ]) {
    const { make, statePath } = await setup(t)
    const first = Promise.withResolvers()
    const recipients = []
    let latest = config
    const notify = make({
      timeoutMs: 10,
      send: async (_client, id) => {
        recipients.push(id)
        if (recipients.length === 1) { first.resolve(id); await new Promise(() => {}) }
        return receipt
      },
      recordDelivery: outcome => {
        if (outcome.errorCode === 'STARTUP_SEND_TIMEOUT') latest = { ...config, ...change }
      },
    })
    t.after(() => notify.stop())
    const work = notify.ready(config, client, () => latest)
    assert.equal(await first.promise, 'ou_a')
    t.mock.timers.tick(10)
    await work
    assert.deepEqual(recipients, expected)
    const saved = JSON.parse(await readFile(statePath, 'utf8')).recipients
    assert.equal(saved.ou_a.sentAt, undefined)
    assert.equal(saved.ou_b?.sentAt, expected.length === 2 ? currentTime : undefined)
  }
})

test('[STARTUP-09] fails closed on an inaccessible cooldown file and can read it after recovery', async t => {
  const { make, logs, statePath, calls } = await setup(t)
  await make().ready(once, client)
  const original = await readFile(statePath, 'utf8')
  let denied = true
  const read = files.readFile
  mockBuiltin(t, files, 'readFile', async (path, ...args) => {
    if (denied && path === statePath) throw failure('EACCES')
    return read(path, ...args)
  })
  const updated = { ...config, allowOpenIds: 'ou_a ou_new' }
  await make().ready(updated, client)
  assert.deepEqual(calls.map(call => call.id), ['ou_a'])
  assert.deepEqual(logs, ['STARTUP_STATE_UNREADABLE'])
  denied = false
  assert.equal(await readFile(statePath, 'utf8'), original)
  assert.deepEqual(await readdir(dirname(statePath)), ['state.json'])
  await make().ready(updated, client)
  assert.deepEqual(calls.map(call => call.id), ['ou_a', 'ou_new'])
})

test('fails closed on corrupt state and sanitizes write errors, even when the reporter throws', async t => {
  const { make, logs, statePath, calls } = await setup(t)
  await mkdir(dirname(statePath))
  for (const data of [
    'private malformed JSON', 'null', '{"recipients":"private"}', '{"recipients":[]}',
    '{"recipients":{"wrong":{}}}', '{"recipients":{"ou_a":null}}', '{"recipients":{"ou_a":{"uuid":"bad"}}}',
    '{"recipients":{"ou_a":{"uuid":"12345678901234567890123456789012","attemptAt":null}}}',
    '{"recipients":{"ou_a":{"uuid":"12345678901234567890123456789012","attemptAt":10,"sentAt":"bad"}}}',
    '{"recipients":{"ou_a":{"uuid":"12345678901234567890123456789012","attemptAt":10,"card":{}}}}',
  ]) {
    await writeFile(statePath, data)
    await make().ready(config, client)
    assert.equal(logs.at(-1), 'STARTUP_STATE_UNREADABLE')
    assert.equal(await readFile(statePath, 'utf8'), data)
  }
  await rm(statePath)
  mockBuiltin(t, files, 'rename', async () => { throw new Error('private rename failure') })
  await make({ report(message) { logs.push(message); throw new Error('private reporter error') } }).ready(config, client)
  assert.equal(logs.at(-1), 'STARTUP_NOTIFICATION_FAILED')
  assert.deepEqual(await readdir(dirname(statePath)), [])
  assert.equal(calls.length, 0)
})

test('displays runtime fields in the final order and keeps CLI or unavailable APP fields unknown', () => {
  const card = startupCard({ ...fixtureFacts, appName: 'DSH NEXT', appVersion: '2.0.25-next', dshVersion: '0.2.3-alpha.4',
    dshPid: 42, dshStartedAt: 0, appCommand: 'desktop executable', dshCommand: 'runtime command',
  }, currentTime, '2.3.4-pre.r005')
  assert.deepEqual(Object.entries(rows(card)), [
    ['APP 名称', 'DSH NEXT'], ['APP 版本', '2.0.25-next'], ['DSH 版本', '0.2.3-alpha.4'], ['插件版本', '2.3.4-pre.r005'],
    ['操作系统启动时间', '2025-12-18 03:33:16'], ['APP 启动时间', '1970-01-01 08:00:00'],
    ['DSH 启动时间', '2025-12-18 03:33:19'], ['插件启动时间', '2025-12-18 03:33:20'],
    ['APP 进程编号', '42'], ['DSH 进程编号', '15'], ['插件进程编号', '15'],
    ['APP 入口命令', 'desktop executable'], ['DSH 入口命令', 'runtime command'],
    ['主机', 'sample-host'], ['进程关系', '插件与宿主同进程运行'],
  ])
  const unknown = rows(startupCard(fixtureFacts, currentTime, '2.3.4'))
  for (const label of ['APP 名称', 'APP 版本', 'DSH 版本', 'APP 启动时间', 'APP 进程编号', 'APP 入口命令', 'DSH 入口命令']) {
    assert.equal(unknown[label], '未确认')
  }
})

test('sends the configured startup footer and uses the default for missing or blank text', async t => {
  const { calls, make } = await setup(t)
  const content = '团队公告\n[查看帮助](https://example.com/help)'
  await make().ready({ ...once, startupFooterMarkdown: content }, client)
  assert.deepEqual(calls[0].card.elements.slice(-2), [
    { tag: 'hr' }, { tag: 'note', elements: [{ tag: 'lark_md', content }] },
  ])
  const defaultFooter = startupCard(fixtureFacts, currentTime, '2.3.4').elements.at(-1)
  for (const footer of ['', ' \t\n']) {
    assert.deepEqual(startupCard(fixtureFacts, currentTime, '2.3.4', footer).elements.at(-1), defaultFooter)
  }
})

test('reads desktop product and runtime versions from the current ASAR and never forwards host arguments', async t => {
  const contents = '/Applications/DSH NEXT.app/Contents'
  const resourcesPath = `${contents}/Resources`
  const archive = `${resourcesPath}/app.asar`
  const execPath = `${contents}/MacOS/DSH NEXT`
  const entry = `${archive}/lib/host.js`
  const packageFiles = {
    [`${archive}/package.json`]: JSON.stringify({ name: 'dsh-desktop-next', version: '2.0.25-next' }),
    [`${archive}/node_modules/@deepseek-ai/dsh-app-boot/package.json`]: JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.2.3-alpha.4' }),
    [`${contents}/Info.plist`]: '<plist><dict><key>CFBundleName</key><string>DSH NEXT</string></dict></plist>',
  }
  mockBuiltin(t, files, 'readFile', async path => {
    assert.ok(Object.hasOwn(packageFiles, path), `unexpected metadata path ${path}`)
    return packageFiles[path]
  })
  mockProcess(t, (file, args, options, callback) => {
    assert.equal(file, 'ps')
    if (args[4] === 'comm=') callback(null, execPath)
    else callback(null, args[2] === '30'
      ? `29 00:03 ${execPath} --expose-internals ${entry} --private-token=host-secret`
      : `1 00:04 ${execPath} --profile-desktop=desktop-secret`)
  })
  const runtime = { platform: 'darwin', execPath, pid: 30, resourcesPath, versions: { electron: '44.0.0' },
    argv: [execPath, entry, '--private-token=host-secret'], execArgv: ['--expose-internals', '--inspect=127.0.0.1:10001'],
  }
  const card = startupCard(await collect(runtime), currentTime, '0.1.7')
  const data = rows(card)
  assert.equal(data['APP 名称'], 'DSH NEXT')
  assert.equal(data['APP 版本'], '2.0.25-next')
  assert.equal(data['DSH 版本'], '0.2.3-alpha.4')
  assert.equal(data['APP 入口命令'], `"${execPath}"`)
  assert.equal(data['DSH 入口命令'], `"${execPath}" --expose-internals "${entry}"`)
  for (const value of ['host-secret', 'desktop-secret', '--inspect', config.appSecret]) assert.ok(!JSON.stringify(card).includes(value))

  delete packageFiles[`${contents}/Info.plist`]
  // Missing optional macOS display metadata falls back to the verified product name.
  assert.equal(rows(startupCard(await collect(runtime), currentTime, '0.1.7'))['APP 名称'], 'DSH NEXT')
})

test('checks Windows and Linux packaged layouts and omits unverifiable metadata', async t => {
  const windows = 'C:\\Program Files\\DSH NEXT'
  const linux = '/opt/dsh-desktop-next'
  const winExec = `${windows}\\DSH NEXT.exe`
  const linuxExec = `${linux}/dsh-desktop-next`
  const winResources = `${windows}\\resources`
  const linuxResources = `${linux}/resources`
  const windowsEntry = `${winResources}\\app.asar\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js`
  const linuxEntry = `${linuxResources}/app.asar/lib/host.js`
  const pkg = '\\app.asar\\package.json'
  const runtimeVersion = { name: '@deepseek-ai/dsh-app-boot', version: '0.2.3-alpha.4' }
  const manifests = {
    [`${winResources}${pkg}`]: { name: '@deepseek-ai/dsh-desktop', version: '2.0.0' },
    [`${winResources}\\app.asar\\node_modules\\@deepseek-ai\\dsh-app-boot\\package.json`]: runtimeVersion,
    [`${linuxResources}/app.asar/package.json`]: { name: 'dsh-desktop-next', version: 'unknown-version' },
    [`${linuxResources}/app.asar/node_modules/@deepseek-ai/dsh-app-boot/package.json`]: runtimeVersion,
  }
  mockBuiltin(t, files, 'readFile', async path => {
    if (!Object.hasOwn(manifests, path)) throw failure('ENOENT')
    return JSON.stringify(manifests[path])
  })
  mockBuiltin(t, files, 'readlink', async () => linuxExec)
  mockProcess(t, (file, args, options, callback) => {
    if (file === 'ps') callback(null, args[2] === '30' ? `29 00:03 ${linuxExec} ${linuxEntry}` : `1 00:04 ${linuxExec}`)
    else inspectWindows({
      30: { executable: winExec, command: `"${winExec}" "${windowsEntry}"`, parentPid: 29, startedAt: currentTime - 100 },
      29: { executable: winExec, command: `"${winExec}"`, parentPid: 1, startedAt: currentTime - 300 },
    })(file, args, options, callback)
  })
  const runtime = (platform, execPath, resourcesPath, entry) => ({ platform, execPath, pid: 30, resourcesPath,
    argv: [execPath, entry], versions: { electron: '44.0.0' }, execArgv: [],
  })
  const card = async runtime => rows(startupCard(await collect(runtime), currentTime, '0.1.7'))
  const win = runtime('win32', winExec, winResources, windowsEntry)
  const winData = await card(win)
  assert.equal(winData['APP 名称'], 'DSH')
  assert.equal(winData['APP 版本'], '2.0.0')
  assert.equal(winData['DSH 版本'], '0.2.3-alpha.4')
  assert.equal(winData['DSH 入口命令'], `"${winExec}" "${windowsEntry}"`)
  const linuxData = await card(runtime('linux', linuxExec, linuxResources, linuxEntry))
  assert.equal(linuxData['APP 名称'], 'DSH NEXT')
  assert.equal(linuxData['APP 版本'], '未确认')
  assert.equal(linuxData['DSH 入口命令'], `${linuxExec} ${linuxEntry}`)
  const cliEntry = `${linuxResources}/app.asar/lib/desktop-cli.js`
  const shim = await card(runtime('linux', linuxExec, linuxResources, cliEntry))
  assert.equal(shim['APP 名称'], '未确认')
  assert.equal(shim['DSH 版本'], '0.2.3-alpha.4')
  assert.equal(shim['DSH 入口命令'], `${linuxExec} ${cliEntry}`)
  for (const value of [{ ...win, resourcesPath: 'C:\\other\\resources' }, { ...win, argv: [winExec, './app.asar/lib/host.js'] }]) {
    assert.equal((await card(value))['DSH 版本'], '未确认')
  }
  delete manifests[`${winResources}${pkg}`]
  const unknown = await card(win)
  assert.equal(unknown['APP 名称'], '未确认')
  assert.equal(unknown['DSH 版本'], '未确认')
})

test('identifies npm CLI and Web hosts by their real entry and preserves an entry when app-boot is missing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cli-entry-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entry = join(root, 'lib', 'bin.js')
  const startupPackage = join(root, 'package.json')
  const bootRoot = join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot')
  const bootManifest = join(bootRoot, 'package.json')
  const manifest = { name: '@deepseek-ai/dsh', version: '9.8.7', bin: { dsh: 'lib/bin.js' }, dependencies: { '@deepseek-ai/dsh-app-boot': '^0.2.2' } }
  await mkdir(dirname(entry), { recursive: true })
  await mkdir(bootRoot, { recursive: true })
  await writeFile(entry, '')
  await writeFile(startupPackage, JSON.stringify(manifest))
  await writeFile(bootManifest, JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.2.3-alpha.4' }))
  const execPath = process.platform === 'win32' ? 'C:\\verified\\node.exe' : '/verified/node'
  const command = path => `${execPath} ${/\s/.test(path) ? `"${path}"` : path}`
  const runtime = { platform: process.platform, execPath, pid: 31, argv: [execPath, entry, 'web', '--token', 'cli-secret'] }
  const card = async () => rows(startupCard(await collect(runtime), currentTime, '0.1.7'))
  const data = await card()
  assert.equal(data['APP 名称'], '未确认')
  assert.equal(data['APP 进程编号'], '未确认')
  assert.equal(data['DSH 进程编号'], '31')
  assert.equal(data['DSH 版本'], '0.2.3-alpha.4')
  assert.equal(data['DSH 入口命令'], command(entry))
  await writeFile(bootManifest, JSON.stringify({ name: '@fixture/other', version: '9.9.9' }))
  assert.equal((await card())['DSH 版本'], '未确认')
  await writeFile(startupPackage, JSON.stringify({ ...manifest, dependencies: undefined }))
  assert.equal((await card())['DSH 入口命令'], command(entry))
  await writeFile(startupPackage, JSON.stringify({ ...manifest, name: '@fixture/other' }))
  assert.equal((await card())['DSH 入口命令'], '未确认')
  await writeFile(startupPackage, JSON.stringify(manifest))
  await writeFile(bootManifest, 'null')
  assert.equal((await card())['DSH 版本'], '未确认')
  // Use a distinct package root so Node's successful package resolution cache cannot hide the missing app-boot.
  const other = join(root, 'other')
  const otherEntry = join(other, 'lib', 'bin.js')
  await mkdir(dirname(otherEntry), { recursive: true })
  await writeFile(otherEntry, '')
  await writeFile(join(other, 'package.json'), JSON.stringify(manifest))
  await rm(bootManifest)
  runtime.argv = [execPath, otherEntry]
  const missing = await card()
  assert.equal(missing['DSH 入口命令'], command(otherEntry))
  assert.equal(missing['DSH 版本'], '未确认')
})

test('[STARTUP-08] stopping an in-flight send leaves its attempt pending and bars the next recipient', async t => {
  const { make, statePath } = await setup(t)
  const entered = Promise.withResolvers()
  const lateReceipt = Promise.withResolvers()
  const attempts = []
  const notify = make({ send: (_client, id) => {
    attempts.push(id)
    entered.resolve(id)
    return lateReceipt.promise
  } })
  const work = notify.ready(config, client)
  try {
    assert.equal(await entered.promise, 'ou_a')
    notify.stop()
    await work
    assert.deepEqual(attempts, ['ou_a'])
    const pending = await readFile(statePath, 'utf8')
    const { recipients } = JSON.parse(pending)
    assert.deepEqual(Object.keys(recipients), ['ou_a'])
    assert.equal(recipients.ou_a.sentAt, undefined)

    lateReceipt.resolve(receipt)
    await new Promise(setImmediate)
    assert.deepEqual(attempts, ['ou_a'])
    assert.equal(await readFile(statePath, 'utf8'), pending)
  } finally {
    notify.stop()
    lateReceipt.resolve(receipt)
    await work
  }
})

test('[STARTUP-10] sends and persists a card even when desktop process metadata is unavailable', async t => {
  const { make, calls, logs, statePath } = await setup(t)
  mockProcess(t, (_file, _args, _options, callback) => callback(failure('ENOENT')))
  const runtime = { platform: 'win32', execPath: 'C:\\DSH.exe', pid: 42 }
  await make({ facts: (now, options) => startupFacts(now, { ...options, runtime }) }).ready(once, client)
  assert.deepEqual(logs, ['STARTUP_DESKTOP_QUERY_UNAVAILABLE attempt=1'])
  assert.deepEqual(calls.map(call => call.id), ['ou_a'])
  const values = rows(calls[0].card)
  assert.equal(values['APP 版本'], '未确认')
  assert.equal(values['APP 入口命令'], '未确认')
  assert.equal(values['DSH 进程编号'], '42')
  assert.equal(values['插件进程编号'], '42')
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).recipients.ou_a.sentAt, currentTime)
})
