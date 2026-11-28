/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'

const { createQuestionStore } = await import(
  `${process.env.QUESTION_BUILD ?? '../../dist/questions'}/question-store.js`
)

const watcher = { chatId: 'chat', openId: 'user', chatType: 'p2p', sessionId: 'session', sessionTitle: 'Title' }
const otherUser = { ...watcher, openId: 'other' }
const anotherChat = { ...watcher, chatId: 'group', chatType: 'group' }
const input = { sessionId: 'session', callId: 'call', questions: [
  { id: 'q', question: 'Pick one', header: 'head', detail: 'details', multiSelect: true, options: [{ label: 'A', description: 'first' }] },
  { id: 'open', question: 'Tell me' },
], hostname: 'host', workspace: '/workspace' }

function fixture(maxRecords = 200) {
  let clock = 0
  let sequence = 0
  return createQuestionStore({ maxRecords, now: () => ++clock, token: () => `token-${++sequence}` })
}

test('watches are keyed by chat, user and session, and suppressions survive restore', () => {
  const store = fixture(1)
  assert.equal(store.isWatching(watcher.chatId, watcher.openId, watcher.sessionId), false)
  assert.equal(store.unwatch(watcher), false)
  assert.equal(store.isAutoWatchSuppressed(watcher.chatId, watcher.openId, watcher.sessionId), true)
  const newStore = fixture()
  newStore.restore(store.exportState())
  assert.equal(newStore.isAutoWatchSuppressed(watcher.chatId, watcher.openId, watcher.sessionId), true)
  store.unwatch(otherUser)
  assert.equal(store.isAutoWatchSuppressed(watcher.chatId, watcher.openId, watcher.sessionId), true)
  assert.equal(store.isAutoWatchSuppressed(otherUser.chatId, otherUser.openId, otherUser.sessionId), true)
  newStore.restore(store.exportState())
  assert.equal(newStore.isAutoWatchSuppressed(watcher.chatId, watcher.openId, watcher.sessionId), true)
  assert.equal(newStore.isAutoWatchSuppressed(otherUser.chatId, otherUser.openId, otherUser.sessionId), true)
  store.watch({ ...otherUser, sessionTitle: undefined, secret: 'ignored' })
  assert.equal(store.isAutoWatchSuppressed(otherUser.chatId, otherUser.openId, otherUser.sessionId), false)
  store.watch(watcher)
  store.watch(anotherChat)
  store.watch({ ...watcher, sessionId: 'different' })
  const updated = store.watch({ ...watcher, sessionTitle: 'new title' })
  updated.sessionTitle = 'external edit'
  assert.deepEqual(store.subscriptions('session'), [
    { ...otherUser, sessionTitle: '' }, { ...watcher, sessionTitle: 'new title' }, anotherChat,
  ])
  assert.equal(store.subscriptions().length, 4)
  assert.equal(store.unwatch({ ...watcher, chatType: 'group' }), false)
  assert.equal(store.unwatch(watcher), true)
  assert.equal(store.isWatching(watcher.chatId, watcher.openId, watcher.sessionId), false)
  assert.equal(store.isWatching(otherUser.chatId, otherUser.openId, otherUser.sessionId), true)
})

test('watch capacity applies atomically during add and restore', () => {
  const store = fixture()
  for (let i = 0; i < 100; i++) store.watch({ ...watcher, sessionId: String(i) })
  assert.throws(() => store.watch(watcher), { code: 'QUESTION_STORE_CAPACITY' })
  store.watch({ ...watcher, sessionId: '0', sessionTitle: 'updated' })
  const state = store.exportState()
  assert.throws(() => store.restore({ ...state, subscriptions: [...state.subscriptions, watcher] }), { code: 'QUESTION_STORE_CAPACITY' })
  assert.deepEqual(store.exportState(), state)
  for (const [value, error] of [[null, /question store object/], [{ ...watcher, chatType: undefined }, /chat type/], [
    { ...watcher, chatId: ' ' }, /chatId must be/,
  ]]) assert.throws(() => store.watch(value), error)
})

test('per-route record dedupe and global claim enforce a single answer per call', () => {
  const store = fixture()
  assert.throws(() => store.add({ ...input, sessionId: 'invalid' }, watcher), /must match/)
  assert.throws(() => store.add({ ...input, questions: null }, watcher), /must be an array/)
  const record = store.add(input, watcher)
  assert.equal(store.add(input, watcher), record)
  const other = store.add(input, otherUser)
  const group = store.add(input, anotherChat)
  const anotherCall = store.add({ ...input, callId: 'another' }, watcher)
  assert.equal(store.get('unknown'), undefined)
  assert.equal(store.get(record.token), record)
  assert.deepEqual(store.callRecords('session', 'call'), [record, other, group])
  assert.deepEqual(store.routeRecords('chat', 'user'), [record, anotherCall])
  assert.equal(store.claim(record), true)
  assert.equal(store.claim(record), false)
  assert.equal(store.claim(other), false)
  assert.equal(store.release(record), true)
  assert.equal(store.release(record), false)
  assert.equal(store.claim(group), true)
  assert.equal(store.settle(group, 'answered', 'from group'), true)
  assert.equal(store.settle(group, 'expired', 'cannot overwrite'), false)
  assert.equal(group.resultText, 'from group')
})

test('card identity requires assigned message ID and matches all supplied route fields', () => {
  const store = fixture()
  const record = store.add(input, watcher)
  assert.equal(store.authorize(record, { ...watcher, messageId: '' }), false)
  record.messageId = 'message'
  const event = { ...watcher, messageId: 'message' }
  assert.equal(store.authorize(record, event), true)
  assert.equal(store.authorize(record, { ...event, chatType: undefined }), true)
  for (const patch of [{ chatId: 'other' }, { openId: 'other' }, { messageId: 'wrong' }, { chatType: 'group' }]) {
    assert.equal(store.authorize(record, { ...event, ...patch }), false)
  }
})

test('invalid and duplicate answers are ignored, existing answers remain immutable', () => {
  const store = fixture()
  const record = store.add(input, watcher)
  assert.equal(store.recordAnswers(record, []), false)
  store.settle(record, 'answered', 'answered')
  assert.equal(store.recordAnswers(record, undefined), false)
  assert.equal(store.recordAnswers(record, [null, 0, { selected: [] }, { id: 'q' }, { id: 'q', selected: [1] }]), false)
  const first = { id: 'q', selected: ['A'], custom: 'first' }
  assert.equal(store.recordAnswers(record, [first, { ...first, custom: 'overwrite' }, { id: 'wrong', selected: [] }]), true)
  first.selected[0] = 'external mutation'
  assert.equal(store.recordAnswers(record, [{ id: 'open', selected: [], custom: 1 }]), true)
  assert.deepEqual(record.answers, [{ id: 'q', selected: ['A'], custom: 'first' }, { id: 'open', selected: [] }])
  assert.equal(store.recordAnswers(record, [first]), false)
})

test('failed adds retain all active records and evict terminal records first', () => {
  for (const maximum of [0, 1.5, Infinity]) assert.throws(() => createQuestionStore({ maxRecords: maximum }), /positive safe integer/)
  const store = fixture(2)
  const first = store.add(input, watcher)
  const second = store.add(input, otherUser)
  assert.throws(() => store.add(input, anotherChat), { code: 'QUESTION_STORE_CAPACITY' })
  assert.equal(store.settle(second, 'expired', ''), true)
  assert.throws(() => store.add({ ...input, questions: [null] }, anotherChat), /question store object/)
  assert.equal(store.get(second.token), second)
  const third = store.add({ ...input, hostname: undefined, workspace: 30 }, anotherChat)
  assert.equal(third.hostname, '')
  assert.equal(third.workspace, '')
  assert.equal(store.get(second.token), undefined)
  assert.equal(store.get(first.token), first)
  const collision = createQuestionStore({ token: () => 'same' })
  collision.add(input, watcher)
  assert.throws(() => collision.add(input, otherUser), /token collision/)
})

test('snapshot restoration expires active cards, retains bounded history, and copies plain data', () => {
  const store = fixture()
  store.watch(watcher)
  const pending = store.add(input, watcher)
  pending.messageId = 'pending-card'
  const completed = store.add(input, otherUser)
  store.settle(completed, 'answered', 'done')
  store.recordAnswers(completed, [{ id: 'q', selected: ['A'] }])
  const snapshot = store.exportState()
  const restored = fixture(2)
  delete snapshot.autoWatchSuppressions
  snapshot.records[1].createdAt = Infinity
  snapshot.records[1].updatedAt = undefined
  snapshot.records[1].secret = 'ignored'
  restored.restore(snapshot)
  snapshot.records[1].answers[0].selected[0] = 'mutation'
  snapshot.records[0].questions[0].options[0].label = 'mutation'
  assert.equal(pending.questions[0].options[0].label, 'A')
  assert.equal(restored.get(pending.token).questions[0].options[0].label, 'A')
  assert.deepEqual(restored.get(completed.token).answers[0].selected, ['A'])
  assert.equal(restored.get(completed.token).state, 'answered')
  assert.equal(restored.get(completed.token).createdAt, 0)
  assert.equal(restored.get(completed.token).updatedAt, 0)
  assert.equal(restored.get(completed.token).secret, undefined)
  assert.equal(restored.get(pending.token).state, 'expired')
  assert.equal(restored.get(pending.token).messageId, 'pending-card')
  const shorter = fixture(1)
  shorter.restore(snapshot)
  assert.equal(shorter.get(pending.token), undefined)
  assert.equal(shorter.get(completed.token).token, completed.token)
  const current = restored.exportState()
  const wrongState = { ...snapshot, records: [{ ...snapshot.records[0], state: 'unknown' }] }
  const duplicate = { ...snapshot, records: [snapshot.records[0], snapshot.records[0]] }
  for (const value of [{}, { subscriptions: [], records: null }, wrongState, duplicate]) assert.throws(() => restored.restore(value))
  assert.deepEqual(restored.exportState(), current)
})
