/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'

const { createQuestionHub } = await import(`${process.env.QUESTION_BUILD ?? '../../dist/questions'}/question-hub.js`)

const privateRoute = { chatId: 'private', openId: 'user', chatType: 'p2p', sessionId: 'session', sessionTitle: 'Title' }
const groupRoute = { ...privateRoute, chatId: 'original-group', chatType: 'group' }
const otherRoute = { ...privateRoute, chatId: 'other-private', openId: 'other' }
const questions = [{ id: 'q', question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }]
const answer = { answers: [{ id: 'q', selected: ['B'], custom: 'desktop' }] }
const agent = { session: { id: 'session' } }
const continued = (callId = 'call') => ({ callId, state: 'continued', questions })
const request = (callId = 'call') => ({ agent, questions, wait: { callId } })
const receipt = message_id => ({ code: 0, data: { message_id } })
const interaction = (record, extra = {}) => ({
  chatId: record.chatId, openId: record.openId, messageId: record.messageId,
  value: { action: 'question-answer', token: record.token }, formValue: { q0_choice: '0' }, ...extra,
})
const message = (route = privateRoute) => ({ ...route, messageId: 'inbound' })
const buttons = card => card.body.elements.filter(element => element.tag === 'button').map(button => button.behaviors[0].value)

function fixture(options = {}) {
  const state = {
    group: false, allow: new Set(['user', 'other']), view: { active: [] }, agent,
    sent: [], patched: [], replied: [], switched: [], answers: [], reports: [], persisted: 0,
  }
  const defaults = {
    allowed: () => state.allow, groupEnabled: () => state.group,
    getAgent: id => id === state.agent?.session.id ? state.agent : undefined,
    projection: () => state.view, answer: (...args) => { state.answers.push(args); return true },
    metadata: () => ({ hostname: 'host', workspace: '/workspace' }),
    send: (route, card, id) => { state.sent.push([route, card, id]); return receipt(`card-${state.sent.length}`) },
    patch: (id, card) => { state.patched.push([id, card]); return undefined },
    reply: (event, card) => { state.replied.push([event, card]); return receipt(`list-${state.replied.length}`) },
    switchSession: (...args) => state.switched.push(args),
    persist: () => { state.persisted++ }, report: code => state.reports.push(code),
  }
  const deps = { ...defaults, ...options }
  const hub = createQuestionHub(deps)
  return { hub, state, deps, defaults, current: () => hub.snapshot().records.at(-1) }
}

test('live Feishu answer races actual next, wins once, and closes all watchers', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  const waiting = request()
  const upstream = Promise.withResolvers()
  let nextSignal
  const result = f.hub.onQuestion(waiting, async () => {
    await Promise.resolve()
    nextSignal = waiting.signal
    return upstream.promise
  })
  await setImmediate()
  await f.hub.idle()
  const [first, second] = f.hub.snapshot().records
  assert.ok(nextSignal instanceof AbortSignal)
  assert.equal(nextSignal.aborted, false)
  assert.equal(f.state.sent.length, 2)
  assert.equal(f.state.sent[0][2], first.token.replaceAll('-', ''))
  assert.deepEqual(f.state.sent[1][0], otherRoute)
  const [selected, late] = await Promise.all([
    f.hub.action(interaction(first, { formValue: { q0_choice: '1', q0_custom: '  fly  ' } })), f.hub.action(interaction(second)),
  ])
  assert.equal(selected.toast.type, 'success')
  assert.equal(late.toast.type, 'error')
  assert.deepEqual(await result, { answers: [{ id: 'q', selected: ['B'], custom: 'fly' }] })
  assert.equal(nextSignal.aborted, true)
  upstream.resolve(answer)
  await f.hub.idle()
  assert.deepEqual(f.hub.snapshot().records.map(record => record.state), ['answered', 'answered'])
  assert.equal(f.state.patched.length, 2)
  assert.match(JSON.stringify(f.state.patched[0][1]), /fly/)
  assert.equal(f.state.answers.length, 0)
  assert.equal(f.state.switched.length, 0)
})

test('desktop result keeps answer history across projection overlap, restore and empty updates', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const remote = Promise.withResolvers()
  const result = f.hub.onQuestion(request(), () => remote.promise)
  await setImmediate()
  await f.hub.idle()
  assert.equal(f.current().state, 'pending')
  remote.resolve(answer)
  assert.equal(await result, answer)
  f.state.view = { active: [continued()], settled: [{ callId: 'call', answers: [] }] }
  f.hub.sync(agent)
  await f.hub.idle()
  const snapshot = f.hub.snapshot()
  assert.equal(snapshot.records.length, 1)
  const restored = fixture()
  restored.hub.restore(snapshot)
  await restored.hub.resume()
  assert.deepEqual(restored.current().answers, answer.answers)
  assert.match(JSON.stringify(f.state.patched[0][1]), /desktop/)
})

test('continued restore expires old tokens, reissues original routes and answers only after projection acceptance', async () => {
  const f = fixture()
  f.state.view = { active: [continued(), { ...continued('open'), state: 'open' }] }
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  await f.hub.idle()
  const old = f.hub.snapshot()
  assert.equal(old.records.length, 2)
  const restored = fixture()
  restored.hub.restore(old)
  restored.state.view = { active: [continued()], settled: [] }
  await restored.hub.resume()
  const [firstOld, secondOld, first, second] = restored.hub.snapshot().records
  assert.equal(firstOld.state, 'expired')
  assert.equal(secondOld.state, 'expired')
  assert.notEqual(first.token, firstOld.token)
  assert.equal(restored.state.patched.length, 2)
  assert.equal((await restored.hub.action(interaction(firstOld))).toast.type, 'error')
  assert.match((await restored.hub.action(interaction(first))).toast.content, /进入提交队列/)
  assert.equal((await restored.hub.action(interaction(second))).toast.type, 'error')
  await restored.hub.idle()
  assert.equal(restored.hub.snapshot().records[2].state, 'submitting')
  assert.equal(restored.hub.snapshot().records[2].answers, undefined)
  assert.equal(restored.state.answers.length, 1)
  assert.deepEqual(restored.state.answers[0], [agent, 'call', { answers: [{ id: 'q', selected: ['A'] }] }])
  restored.state.view = { active: [continued()], settled: [{ callId: 'call' }] }
  restored.hub.sync(agent)
  restored.state.view = { settled: [{ callId: 'call', answers: answer.answers }] }
  restored.hub.sync(agent)
  await restored.hub.idle()
  assert.deepEqual(restored.hub.snapshot().records.slice(2).map(record => [record.state, record.answers]), [
    ['answered', answer.answers], ['answered', answer.answers],
  ])
  assert.match(JSON.stringify(restored.state.patched.at(-1)[1]), /desktop/)
})

test('group feature defaults off and checks original group in every operation', async () => {
  const disabled = fixture({ groupEnabled: undefined })
  assert.equal(disabled.hub.watch(groupRoute), undefined)
  assert.equal(await disabled.hub.pending(message(groupRoute)), '没有待回答的问题。')
  const f = fixture()
  f.state.group = true
  f.hub.watch(groupRoute)
  f.hub.watch(privateRoute)
  f.state.view = { active: [continued()] }
  f.hub.sync(agent)
  await f.hub.idle()
  const [group, privateCard] = f.hub.snapshot().records
  assert.deepEqual(f.state.sent.map(([route]) => [route.chatType, route.chatId]), [['group', groupRoute.chatId], ['p2p', privateRoute.chatId]])
  assert.equal(f.hub.isWatching(groupRoute.chatId, groupRoute.openId, groupRoute.sessionId), true)
  await f.hub.pending(message(groupRoute))
  const [switchAction] = buttons(f.state.replied[0][1])
  const switchEvent = interaction(group, { messageId: 'list-1', value: switchAction })
  assert.equal((await f.hub.action(switchEvent)).toast.type, 'success')
  f.state.group = false
  assert.equal(f.hub.isWatching(groupRoute.chatId, groupRoute.openId, groupRoute.sessionId), false)
  assert.deepEqual(f.hub.watching(groupRoute.chatId, groupRoute.openId), [])
  assert.equal(f.hub.unwatch(groupRoute), false)
  assert.equal((await f.hub.action(switchEvent)).toast.type, 'error')
  assert.equal((await f.hub.action(interaction(group))).toast.type, 'error')
  assert.equal(await f.hub.pending(message(groupRoute)), '没有待回答的问题。')
  f.state.view = { active: [], settled: [{ callId: 'call', answers: answer.answers }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.deepEqual(f.state.patched.map(([id]) => id), [privateCard.messageId])
  assert.equal(f.state.switched.length, 1)
  f.state.group = true
  assert.equal((await f.hub.action(switchEvent)).toast.type, 'success')
  assert.deepEqual(f.state.switched, [[groupRoute.chatId, 'session'], [groupRoute.chatId, 'session']])
})

test('card tokens bind chat, original message, user, authorization and control', async () => {
  const f = fixture()
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  await f.hub.idle()
  const record = f.current()
  const switchValue = { action: 'question-switch', token: record.token }
  const denied = [
    { chatId: otherRoute.chatId }, { openId: otherRoute.openId }, { chatType: 'group' }, { messageId: 'forwarded' },
    { value: { token: 'unknown' } }, { value: { token: 12 } }, { value: undefined },
  ]
  for (const extra of denied) assert.match((await f.hub.action(interaction(record, extra))).toast.content, /无权/)
  assert.equal((await f.hub.action(interaction(record, { value: { ...switchValue, action: 'unknown' } }))).toast.content, '操作不可用。')
  assert.match((await f.hub.action(interaction(record, { formValue: { q9_custom: 'forged' } }))).toast.content, /格式不正确/)
  assert.match((await f.hub.action(interaction(record, { formValue: undefined }))).toast.content, /请选择/)
  f.state.allow.clear()
  assert.equal((await f.hub.action(interaction(record))).toast.type, 'error')
  assert.equal(await f.hub.pending(message()), '没有待回答的问题。')
  f.state.allow.add('user')
  assert.equal((await f.hub.action(interaction(record, { value: switchValue, chatType: 'p2p' }))).toast.type, 'success')
  assert.deepEqual(f.state.switched, [['private', 'session']])
})

test('pending list is receipt-scoped and lists only the authorized route', async () => {
  const f = fixture()
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  await f.hub.idle()
  const [first] = f.hub.snapshot().records
  assert.match(await f.hub.pending(message()), /待回答：1 个/)
  assert.equal(await f.hub.pending(message({ ...privateRoute, chatType: 'group' })), '没有待回答的问题。')
  const [value] = buttons(f.state.replied[0][1])
  assert.notEqual(value.token, first.token)
  const event = interaction(first, { messageId: 'list-1', value })
  for (const extra of [
    { messageId: first.messageId }, { chatId: 'another' }, { openId: 'other' }, { chatType: 'group' },
    { value: { action: 'question-answer', token: value.token } },
  ]) assert.equal((await f.hub.action({ ...event, ...extra })).toast.type, 'error')
  assert.equal((await f.hub.action(event)).toast.type, 'success')
  assert.equal(f.state.switched.length, 1)
  assert.equal(await f.hub.pending(message({ ...privateRoute, chatId: 'unknown' })), '没有待回答的问题。')
})

test('list keeps recent receipts and rejects evicted tokens', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  f.state.view = { active: Array.from({ length: 21 }, (_, index) => continued(String(index))) }
  for (let n = 0; n < 11; n++) await f.hub.pending(message())
  assert.equal(f.state.sent.length, 21)
  assert.equal(buttons(f.state.replied[0][1]).length, 20)
  let [value] = buttons(f.state.replied[0][1])
  const record = f.hub.snapshot().records[0]
  assert.equal((await f.hub.action(interaction(record, { value, messageId: 'list-1' }))).toast.type, 'error')
  ;[value] = buttons(f.state.replied[10][1])
  assert.equal((await f.hub.action(interaction(record, { value, messageId: 'list-11' }))).toast.type, 'success')
})

test('unwatch persistently suppresses automatic watch and explicit watch clears it', async () => {
  const f = fixture()
  assert.equal(f.hub.unwatch(privateRoute), false)
  assert.equal(f.hub.isAutoWatchSuppressed(privateRoute.chatId, privateRoute.openId, privateRoute.sessionId), true)
  const restored = fixture()
  restored.hub.restore(f.hub.snapshot())
  assert.equal(restored.hub.isAutoWatchSuppressed(privateRoute.chatId, privateRoute.openId, privateRoute.sessionId), true)
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  f.state.view = { active: [continued()] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.equal(f.hub.isAutoWatchSuppressed(privateRoute.chatId, privateRoute.openId, privateRoute.sessionId), false)
  assert.deepEqual(f.hub.watching(privateRoute.chatId, privateRoute.openId), [privateRoute])
  assert.equal(f.hub.unwatch(privateRoute), true)
  await f.hub.idle()
  assert.equal(f.hub.isAutoWatchSuppressed(privateRoute.chatId, privateRoute.openId, privateRoute.sessionId), true)
  assert.equal(f.hub.snapshot().records[0].state, 'cancelled')
  assert.equal(f.hub.snapshot().records[1].state, 'pending')
  assert.equal((await f.hub.action(interaction(f.hub.snapshot().records[0]))).toast.type, 'error')
})

test('delivery failures do not authorize cards without receipt and manual pending retries', async () => {
  const f = fixture({ send: () => undefined })
  f.hub.watch(privateRoute)
  const remote = Promise.withResolvers()
  const result = f.hub.onQuestion(request(), () => remote.promise)
  await setImmediate()
  await f.hub.idle()
  const first = f.current()
  assert.equal(first.messageId, '')
  assert.equal((await f.hub.action(interaction(first))).toast.type, 'error')
  f.deps.send = () => ({ code: 42 })
  assert.match(await f.hub.pending(message()), /暂未送达/)
  f.deps.send = f.defaults.send
  f.deps.reply = () => ({ data: {} })
  await assert.rejects(f.hub.pending(message()), /QUESTION_LIST_NOT_DELIVERED/)
  f.deps.reply = f.defaults.reply
  assert.match(await f.hub.pending(message()), /待回答：1/)
  assert.equal(f.current().token, first.token)
  assert.equal(f.state.sent.length, 1)
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'success')
  await result
  remote.resolve(answer)
  assert.equal(f.state.reports.length, 2)
})

test('continued failures release the claim; unknown sessions and projection mismatches expire cards', async () => {
  const f = fixture()
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  await f.hub.idle()
  f.deps.answer = () => false
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'error')
  assert.equal(f.current().state, 'pending')
  f.deps.answer = () => { throw Error('upstream failed') }
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'error')
  assert.equal(f.current().state, 'pending')
  f.deps.answer = () => { throw Object.assign(Error('already queued'), { code: 'REPLY_QUEUED' }) }
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'error')
  assert.equal(f.current().state, 'submitting')
  for (const reason of ['missing agent', 'missing view', 'missing call', 'not continued']) {
    const another = fixture()
    another.state.view = { active: [continued()] }
    another.hub.watch(privateRoute)
    await another.hub.idle()
    if (reason === 'missing agent') another.state.agent = undefined
    if (reason === 'missing view') another.state.view = undefined
    if (reason === 'missing call') another.state.view = { active: [continued('other')] }
    if (reason === 'not continued') another.state.view = { active: [{ ...continued(), state: 'open' }] }
    assert.match((await another.hub.action(interaction(another.current()))).toast.content, /失效/)
    assert.equal(another.current().state, 'expired')
  }
})

test('ineligible, subagent, unobserved and stopped requests delegate to next', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const subagent = { session: { id: 'session', header: { origin: 'subagent' } } }
  for (const modified of [
    { agent: undefined }, { agent: { session: { id: '' } } }, { agent: subagent }, { agent: { session: { id: 'unwatched' } } },
    { questions: [] }, { questions: null }, { questions: [null] }, { questions: Array(11).fill(questions[0]) },
    { questions: [{ ...questions[0], intent: 'confirmation' }] },
  ]) assert.equal(await f.hub.onQuestion({ ...request(), ...modified }, () => answer), answer)
  f.state.view = { active: [{ ...continued(), questions: [] }] }
  f.hub.sync(agent)
  f.hub.sync(undefined)
  f.hub.sync(subagent)
  f.hub.stop()
  f.hub.sync(agent)
  assert.equal(await f.hub.onQuestion(request(), () => answer), answer)
  assert.equal(f.hub.snapshot().records.length, 0)
})

test('duplicate waterfall request delegates; stopping the bridge leaves desktop active and prevents late persistence', async () => {
  const f = fixture()
  const delivered = Promise.withResolvers()
  f.deps.send = () => delivered.promise
  f.hub.watch(privateRoute)
  const desktop = Promise.withResolvers()
  const waiting = request()
  const result = f.hub.onQuestion(waiting, () => desktop.promise)
  await setImmediate()
  assert.equal(await f.hub.onQuestion(request(), () => answer), answer)
  const persisted = f.state.persisted
  f.hub.stop()
  assert.equal(waiting.signal.aborted, false)
  delivered.resolve(receipt('last-card'))
  desktop.resolve(answer)
  assert.equal(await result, answer)
  assert.equal(f.current().state, 'pending')
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'error')
  await f.hub.idle()
  assert.equal(f.state.persisted, persisted)
})

test('race refuses a click after desktop settlement even before the card patches', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const waiting = request()
  const remote = Promise.withResolvers()
  const result = f.hub.onQuestion(waiting, () => remote.promise)
  await setImmediate()
  await f.hub.idle()
  const click = Promise.withResolvers()
  waiting.signal.addEventListener('abort', () => click.resolve(f.hub.action(interaction(f.current()))), { once: true })
  remote.resolve(answer)
  assert.equal((await click.promise).toast.type, 'error')
  assert.equal(await result, answer)
  assert.deepEqual(f.current().answers, answer.answers)
})

test('gate is rechecked after scheduling and during pending delivery', async () => {
  const f = fixture()
  f.state.group = true
  f.state.view = { active: [continued()] }
  f.hub.watch(groupRoute)
  f.state.group = false
  await f.hub.idle()
  assert.equal(f.state.sent.length, 0)
  f.state.group = true
  const sent = Promise.withResolvers()
  f.deps.send = () => sent.promise
  const pending = f.hub.pending(message(groupRoute))
  await setImmediate()
  f.state.group = false
  sent.resolve(receipt('group-card'))
  assert.equal(await pending, '没有待回答的问题。')
  assert.equal(f.state.replied.length, 0)
  assert.equal((await f.hub.action(interaction(f.current()))).toast.type, 'error')
})

test('patch and persistence failures are reported, and job completion remains waitable', async () => {
  const f = fixture()
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  await f.hub.idle()
  f.deps.patch = () => false
  f.deps.persist = () => { throw Error('disk full') }
  await f.hub.action(interaction(f.current()))
  await f.hub.idle()
  assert.equal(f.state.reports.length, 2)
  f.deps.patch = () => ({ code: 9 })
  f.deps.persist = f.defaults.persist
  f.state.view = { settled: [{ callId: 'call' }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.equal(f.state.reports.length, 3)
  f.deps.patch = () => ({ code: 0 })
  f.state.view = { settled: [{ callId: 'call', answers: answer.answers }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.equal(f.state.reports.length, 3)
})

test('the host keeps its no-provider fallback when all Feishu deliveries fail', async () => {
  const f = fixture({ send: () => undefined })
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  const noProvider = Object.assign(new Error('no desktop provider'), { code: 'NO_PROVIDER' })
  await assert.rejects(f.hub.onQuestion(request(), () => Promise.reject(noProvider)), noProvider)
  await f.hub.idle()
  assert.equal(f.state.reports.length, 2)
  assert.deepEqual(f.hub.snapshot().records.map(record => record.state), ['cancelled', 'cancelled'])
})

test('one remote delivery succeeds even when another delivery fails', async () => {
  const f = fixture()
  f.deps.send = (route, ...args) => route.openId === otherRoute.openId ? undefined : f.defaults.send(route, ...args)
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  const noProvider = Object.assign(new Error('no desktop provider'), { code: 'NO_PROVIDER' })
  const result = f.hub.onQuestion(request(), () => Promise.reject(noProvider))
  await setImmediate()
  await f.hub.idle()
  assert.equal(f.state.reports.length, 1)
  assert.equal((await f.hub.action(interaction(f.hub.snapshot().records[0]))).toast.type, 'success')
  assert.equal((await result).answers[0].selected[0], 'A')
})

test('pending refresh recovers a discarded queue entry and leaves actual queue deduplication in the host', async () => {
  const f = fixture()
  let inQueue = false
  let accepted = 0
  f.deps.answer = () => {
    if (inQueue) throw Object.assign(Error('already queued'), { code: 'REPLY_QUEUED' })
    inQueue = true
    accepted++
    return true
  }
  f.state.view = { active: [continued(), continued('another')] }
  f.deps.send = f.defaults.send
  f.hub.watch(privateRoute)
  await f.hub.idle()
  const record = f.hub.snapshot().records[0]
  assert.equal((await f.hub.action(interaction(record))).toast.type, 'success')
  assert.equal((await f.hub.action(interaction(record))).toast.type, 'error')
  assert.match(await f.hub.pending(message()), /待回答：2 个/)
  assert.match((await f.hub.action(interaction(record))).toast.content, /已有答案/)
  assert.equal(accepted, 1)
  inQueue = false
  await f.hub.pending(message())
  assert.equal((await f.hub.action(interaction(record))).toast.type, 'success')
  assert.equal(accepted, 2)
})

test('pending lists successful and failed cards independently', async () => {
  const f = fixture()
  f.state.view = { active: [continued(), continued('second')] }
  f.deps.send = (route, card, id) => {
    if (!f.state.sent.length) return f.defaults.send(route, card, id)
    return undefined
  }
  f.hub.watch(privateRoute)
  const result = await f.hub.pending(message())
  assert.match(result, /待回答：1 个/)
  assert.match(result, /另有 1 个.*暂未送达/)
  assert.equal(buttons(f.state.replied[0][1]).length, 1)
})

for (const cause of ['unwatch', 'allowlist', 'group']) {
  test(`loss of the final route releases Feishu waiting (${cause})`, async () => {
    const f = fixture()
    f.state.group = true
    const route = cause === 'group' ? groupRoute : privateRoute
    f.hub.watch(route)
    const noProvider = Object.assign(new Error('no desktop provider'), { code: 'NO_PROVIDER' })
    const result = f.hub.onQuestion(request(), () => Promise.reject(noProvider))
    const rejected = assert.rejects(result, noProvider)
    await setImmediate()
    await f.hub.idle()
    assert.equal(f.current().state, 'pending')
    if (cause === 'unwatch') f.hub.unwatch(route)
    if (cause === 'allowlist') f.state.allow.clear()
    if (cause === 'group') f.state.group = false
    await f.hub.resume()
    await rejected
    assert.equal(f.current().state, 'cancelled')
  })
}

test('host timeout preserves continued recovery and group re-enable refreshes a previously gated closed card', async () => {
  const f = fixture()
  f.state.group = true
  f.hub.watch(groupRoute)
  const desktop = Promise.withResolvers()
  const result = f.hub.onQuestion(request(), () => desktop.promise)
  const error = Object.assign(new Error('expired wait'), { code: 'ASK_TIMED_OUT' })
  const rejected = assert.rejects(result, error)
  await setImmediate()
  await f.hub.idle()
  const old = f.current()
  f.state.view = { active: [continued()] }
  desktop.reject(error)
  await rejected
  await f.hub.idle()
  assert.equal(f.hub.snapshot().records[0].state, 'cancelled')
  assert.notEqual(f.current().token, old.token)
  assert.equal(f.current().state, 'pending')
  const latestMessage = f.current().messageId
  f.state.group = false
  f.state.view = { settled: [{ callId: 'call', answers: answer.answers }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.ok(f.state.patched.every(([id]) => id !== latestMessage))
  f.state.group = true
  await f.hub.resume()
  const latest = f.state.patched.find(([id]) => id === latestMessage)
  assert.match(JSON.stringify(latest[1]), /desktop/)
})

test('synchronous publication errors do not displace a downstream answer', async () => {
  const f = fixture({ metadata() { throw Error('metadata unavailable') } })
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  assert.deepEqual(f.state.reports, ['QUESTION_DELIVERY_FAILED'])
  const desktop = Promise.withResolvers()
  const result = f.hub.onQuestion(request(), () => desktop.promise)
  await setImmediate()
  desktop.resolve(answer)
  assert.equal(await result, answer)
})

test('request without a call ID still competes and delegates an undefined result', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const desktop = Promise.withResolvers()
  const result = f.hub.onQuestion({ agent, questions }, () => desktop.promise)
  await setImmediate()
  await f.hub.idle()
  assert.match(f.current().callId, /^[0-9a-f-]{36}$/)
  desktop.resolve(undefined)
  assert.equal(await result, undefined)
})

test('already cancelled host signal skips registering live callbacks', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const signal = AbortSignal.abort(new Error('HOST_CANCELLED'))
  await assert.rejects(f.hub.onQuestion({ ...request(), signal }, () => assert.fail('cancelled next ran')), /HOST_CANCELLED/)
  assert.equal(f.hub.snapshot().records.length, 0)
})

test('abort between waterfall registration and the local turn skips publication', async () => {
  const f = fixture()
  const original = new AbortController()
  f.hub.watch(privateRoute)
  const result = f.hub.onQuestion({ ...request(), signal: original.signal }, () => {
    original.abort(new Error('ASK_ABORTED'))
    return undefined
  })
  await assert.rejects(result, /ASK_ABORTED/)
  await f.hub.idle()
  assert.equal(f.state.sent.length, 0)
})

test('live delivery observes revoked subscriptions and previously answered call IDs', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  assert.equal(await f.hub.onQuestion(request(), () => {
    f.state.allow.clear()
    return undefined
  }), undefined)
  assert.equal(f.hub.snapshot().records.length, 0)
  f.state.allow.add('user')
  f.state.view = { active: [continued()] }
  f.hub.sync(agent)
  await f.hub.idle()
  f.state.view = { settled: [{ callId: 'call', answers: answer.answers }] }
  f.hub.sync(agent)
  f.state.view = { active: [continued()] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.equal(f.hub.snapshot().records.length, 1)
  assert.equal(f.state.sent.length, 1)
})

test('unavailable projection and continued entries superseded by settled never publish', async () => {
  const f = fixture()
  f.state.view = undefined
  f.hub.watch(privateRoute)
  f.state.view = { active: [continued()], settled: [{ callId: 'call' }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.equal(f.state.sent.length, 0)
})

test('unwatching after enqueue preserves the claim and prevents later review delivery', async () => {
  const f = fixture()
  f.state.view = { active: [continued()] }
  f.hub.watch(privateRoute)
  f.hub.watch(otherRoute)
  await f.hub.idle()
  const [first, second] = f.hub.snapshot().records
  await f.hub.action(interaction(first))
  await f.hub.idle()
  f.hub.unwatch(privateRoute)
  assert.equal((await f.hub.action(interaction(second))).toast.type, 'error')
  f.state.view = { settled: [{ callId: 'call', answers: answer.answers }] }
  f.hub.sync(agent)
  await f.hub.idle()
  assert.deepEqual(f.state.patched.map(([id]) => id), [first.messageId, second.messageId])
})

const planQuestion = {
  id: 'plan-review', question: 'Approve this plan and leave plan mode?', detail: '# Rollout plan\n\n1. Verify staging.',
  options: [{ label: 'Approve' }, { label: 'Keep planning' }], intent: { kind: 'plan-review', approve: 'Approve', callId: 'plan-call' },
}
const planRequest = { agent, questions: [planQuestion] }
const planAction = (record, command, formValue, extra = {}) => interaction(record, {
  value: { action: `question-plan-${command}`, token: record.token }, formValue, ...extra,
})
const dismissal = { name: 'UserQuestionError', code: 'ASK_CANCELLED', message: /dismissed/ }

test('resuming refreshes a private plan card whose terminal patch previously failed', async () => {
  const first = fixture({ patch: async () => false })
  first.hub.watch(privateRoute)
  const native = Promise.withResolvers()
  const result = first.hub.onQuestion({ ...planRequest }, () => native.promise)
  await first.hub.idle()
  const card = first.current()
  native.resolve({ answers: [{ id: 'plan-review', selected: ['Approve'] }] })
  await result
  await first.hub.idle()

  const restarted = fixture()
  restarted.hub.restore(first.hub.snapshot())
  await restarted.hub.resume()
  assert.equal(restarted.state.patched.length, 1)
  const [[messageId, patched]] = restarted.state.patched
  assert.equal(messageId, card.messageId)
  assert.match(JSON.stringify(patched), /已批准并执行/)
  assert.doesNotMatch(JSON.stringify(patched), /question-plan-/)
})

test('a transient native plan settlement update is retried on the same private card', async () => {
  const patches = []
  const f = fixture({ patch: async (...args) => {
    patches.push(args)
    return patches.length === 1 ? { code: 230020 } : true
  } })
  f.hub.watch(privateRoute)
  const native = Promise.withResolvers()
  const result = f.hub.onQuestion({ ...planRequest }, () => native.promise)
  await f.hub.idle()
  const card = f.current()
  native.resolve({ answers: [{ id: 'plan-review', selected: ['Approve'] }] })
  await result
  assert.equal((await f.hub.action(planAction(card, 'close'))).toast.type, 'error')
  await f.hub.idle()
  assert.equal(patches.length, 2)
  assert.deepEqual(patches[0], patches[1])
  assert.equal(patches[1][0], card.messageId)
  assert.match(JSON.stringify(patches[1][1]), /已批准并执行/)
})

for (const [command, form, expected] of [
  ['approve', { plan_feedback: 'ignored' }, { id: 'plan-review', selected: ['Approve'] }],
  ['continue', { plan_feedback: '  check the tests  ' }, { id: 'plan-review', selected: ['Keep planning'], custom: 'check the tests' }],
  ['continue', undefined, { id: 'plan-review', selected: ['Keep planning'] }],
  ['close', undefined, undefined],
]) {
  test(`plan review ${command} settles the blocking ask from Feishu and patches both cards after the toast`, async () => {
    const f = fixture()
    f.hub.watch(privateRoute)
    f.hub.watch(otherRoute)
    const downstream = Promise.withResolvers()
    const waiting = { ...planRequest }
    const result = f.hub.onQuestion(waiting, () => downstream.promise)
    const dismissed = expected === undefined ? assert.rejects(result, dismissal) : undefined
    await f.hub.idle()
    const [first, second] = f.hub.snapshot().records
    const signal = waiting.signal
    assert.equal(first.callId, 'plan-call')
    assert.equal((await f.hub.action(planAction(first, command, form, { openId: 'other' }))).toast.type, 'error')
    assert.equal((await f.hub.action(interaction(first))).toast.type, 'error')
    if (command === 'continue') {
      assert.equal((await f.hub.action(planAction(first, command, { plan_feedback: ['forged'] }))).toast.type, 'error')
      assert.equal(f.current().state, 'pending')
    }
    const [selected, late] = await Promise.all([
      f.hub.action(planAction(first, command, form)), f.hub.action(planAction(second, 'close')),
    ])
    assert.equal(selected.toast.type, 'success')
    assert.equal(late.toast.type, 'error')
    assert.equal(f.state.patched.length, 0)
    assert.equal(signal.aborted, true)
    if (expected) assert.deepEqual(await result, { answers: [expected] })
    else await dismissed
    downstream.resolve(answer)
    await f.hub.idle()
    assert.deepEqual(f.hub.snapshot().records.map(record => record.state), Array(2).fill(expected ? 'answered' : 'cancelled'))
    assert.deepEqual(f.state.patched.map(([id]) => id), [first.messageId, second.messageId])
    for (const [, card] of f.state.patched) assert.doesNotMatch(JSON.stringify(card), /question-plan-/)
    assert.equal(f.state.answers.length, 0)
  })
}

for (const command of ['approve', 'close', 'abort', 'no-answer']) {
  test(`native plan ${command} wins the race against a later Feishu click and closes the card`, async () => {
    const f = fixture()
    f.hub.watch(privateRoute)
    const native = Promise.withResolvers()
    const waiting = { ...planRequest }
    const result = f.hub.onQuestion(waiting, () => native.promise)
    await f.hub.idle()
    const signal = waiting.signal
    const click = Promise.withResolvers()
    signal.addEventListener('abort', () => click.resolve(f.hub.action(planAction(f.current(), 'close'))), { once: true })
    if (command === 'approve' || command === 'no-answer') {
      const approved = command === 'approve' ? { answers: [{ id: 'plan-review', selected: ['Approve'] }] } : undefined
      native.resolve(approved)
      assert.equal(await result, approved)
    } else {
      const error = Object.assign(Error('native review ended'), { code: command === 'close' ? 'ASK_CANCELLED' : 'ASK_ABORTED' })
      native.reject(error)
      await assert.rejects(result, error)
    }
    assert.equal((await click.promise).toast.type, 'error')
    await f.hub.idle()
    assert.equal(f.state.patched.length, 1)
    assert.doesNotMatch(JSON.stringify(f.state.patched[0][1]), /question-plan-/)
    assert.match(f.current().resultText, command === 'approve' ? /已批准/ : command === 'close' ? /本轮结束/ : /已结束/)
  })
}

for (const condition of ['failed send', 'unloaded']) {
  test(`the native plan review remains available when Feishu is ${condition}`, async () => {
    const f = fixture(condition === 'failed send' ? { send: () => { throw Error('offline') } } : {})
    f.hub.watch(privateRoute)
    const native = Promise.withResolvers()
    const waiting = { ...planRequest }
    const result = f.hub.onQuestion(waiting, () => native.promise)
    await f.hub.idle()
    if (condition === 'unloaded') f.hub.stop()
    assert.equal(waiting.signal.aborted, false)
    assert.equal((await f.hub.action(planAction(f.current(), 'approve'))).toast.type, 'error')
    const approved = { answers: [{ id: 'plan-review', selected: ['Approve'] }] }
    native.resolve(approved)
    assert.equal(await result, approved)
    await f.hub.idle()
    assert.equal(f.state.patched.length, 0)
  })
}

test('plans share ordinary watch authorization and cannot be resumed from the continued-question projection', async () => {
  const f = fixture()
  assert.equal(await f.hub.onQuestion({ ...planRequest }, () => answer), answer)
  f.hub.watch(privateRoute)
  f.state.group = true
  f.hub.watch(groupRoute)
  const native = Promise.withResolvers()
  const result = f.hub.onQuestion({ ...planRequest }, () => native.promise)
  await f.hub.idle()
  const group = f.current()
  f.state.group = false
  assert.equal((await f.hub.action(planAction(group, 'close'))).toast.type, 'error')
  assert.match(await f.hub.pending(message(privateRoute)), /待回答：1 个/)
  assert.match(JSON.stringify(f.state.replied[0][1]), /Rollout plan/)
  const snapshot = JSON.parse(JSON.stringify(f.hub.snapshot()))
  const restored = fixture()
  restored.hub.restore(snapshot)
  restored.state.view = { active: [{ ...continued('plan-call'), questions: planRequest.questions }] }
  await restored.hub.resume()
  assert.equal(restored.state.sent.length, 0)
  assert.equal(restored.current().state, 'expired')
  assert.match((await restored.hub.action(planAction(restored.hub.snapshot().records[0], 'close'))).toast.content, /已结束/)
  assert.equal(restored.state.answers.length, 0)
  native.resolve(answer)
  await result
  await f.hub.idle()
})

test('unsupported plan-shaped requests and other intents delegate without creating Feishu records', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  for (const review of [
    { ...planRequest, wait: { callId: 'unexpected' } },
    { ...planRequest, questions: [planQuestion, questions[0]] },
    { ...planRequest, questions: [{ ...planQuestion, intent: { kind: 'approval', approve: 'Approve' } }] },
    { ...planRequest, questions: [{ ...planQuestion, intent: null }] },
    { ...planRequest, questions: [{ ...planQuestion, multiSelect: true }] },
  ]) assert.equal(await f.hub.onQuestion(review, () => answer), answer)
  assert.equal(f.hub.snapshot().records.length, 0)
})

test('forged Feishu approval of a truncated plan is rejected and desktop can still approve', async () => {
  const f = fixture()
  f.hub.watch(privateRoute)
  const native = Promise.withResolvers()
  const result = f.hub.onQuestion({ ...planRequest, questions: [{ ...planQuestion, detail: '# Plan\n' + '长'.repeat(20_000) }] }, () => native.promise)
  await f.hub.idle()
  assert.doesNotMatch(JSON.stringify(f.state.sent[0][1]), /question-plan-approve/)
  assert.match((await f.hub.action(planAction(f.current(), 'approve'))).toast.content, /原会话查看完整计划/)
  assert.equal(f.current().state, 'pending')
  const approved = { answers: [{ id: 'plan-review', selected: ['Approve'] }] }
  native.resolve(approved)
  assert.equal(await result, approved)
  await f.hub.idle()
})
