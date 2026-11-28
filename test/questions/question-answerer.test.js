/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'

const { raceQuestionAnswer, questionErrorCode } = await import(
  `${process.env.QUESTION_BUILD ?? '../../dist/questions'}/question-answerer.js`
)

for (const winner of ['local', 'desktop']) {
  test(`${winner} gets the sole answer and aborts the losing input`, async () => {
    const original = new AbortController()
    const request = { signal: original.signal }
    const desktop = Promise.withResolvers()
    const local = Promise.withResolvers()
    let attempt
    let observed
    const answer = raceQuestionAnswer(request, async () => {
      await Promise.resolve()
      observed = request.signal
      return desktop.promise
    }, input => {
      attempt = input
      return local.promise
    }, new AbortController().signal)
    const derived = request.signal
    assert.notEqual(derived, original.signal)
    await setImmediate()
    assert.equal(observed, derived)
    if (winner === 'local') {
      assert.equal(attempt.tryAnswer(winner), true)
      assert.equal(await answer, winner)
      assert.equal(request.signal, derived)
      desktop.resolve('too late')
      local.resolve('also late')
    } else {
      desktop.resolve(winner)
      assert.equal(await answer, winner)
      local.reject(Error('aborted'))
    }
    assert.equal(attempt.tryAnswer('twice'), false)
    assert.equal(attempt.signal.aborted, true)
    assert.equal(derived.aborted, true)
    assert.equal(original.signal.aborted, false)
    await setImmediate()
    assert.equal(request.signal, original.signal)
  })
}

test('locally resolved promises and downstream sync results are accepted', async () => {
  const stop = new AbortController().signal
  assert.equal(await raceQuestionAnswer({}, () => 42, () => 43, stop), 42)
  assert.equal(await raceQuestionAnswer({}, () => Promise.reject('provider absent'), () => 43, stop), 43)
})

for (const code of ['ASK_ABORTED', 'ASK_CANCELLED', 'ASK_TIMED_OUT']) {
  test(`desktop ${code} is an explicit terminal failure`, async () => {
    const error = Object.assign(Error('cancelled'), { code })
    await assert.rejects(raceQuestionAnswer({}, () => { throw error }, () => new Promise(() => {}), new AbortController().signal), error)
  })
}

test('a provider may fail on either side without preventing the other from answering', async () => {
  const stop = new AbortController().signal
  const desktop = Promise.withResolvers()
  const remoteWins = raceQuestionAnswer({}, () => desktop.promise, () => { throw Error('no local') }, stop)
  await setImmediate()
  desktop.resolve('desk')
  assert.equal(await remoteWins, 'desk')
  const local = Promise.withResolvers()
  const localWins = raceQuestionAnswer({}, () => { throw Error('no desktop') }, () => local.promise, stop)
  await setImmediate()
  local.resolve('local')
  assert.equal(await localWins, 'local')
})

for (const first of ['local', 'desktop']) {
  test(`if both inputs fail (${first} first), preserve local error`, async () => {
    const local = Promise.withResolvers()
    const desktop = Promise.withResolvers()
    const failed = raceQuestionAnswer({}, () => desktop.promise, () => local.promise, new AbortController().signal)
    const expected = Error('local unavailable')
    const failLocal = () => local.reject(expected)
    const failDesktop = () => desktop.reject(null)
    const checked = assert.rejects(failed, expected)
    ;(first === 'local' ? failLocal : failDesktop)()
    await setImmediate()
    ;(first === 'local' ? failDesktop : failLocal)()
    await checked
  })
}

for (const early of [true, false]) {
  test(`original host signal aborts the race (${early ? 'before' : 'after'} entry)`, async () => {
    const original = new AbortController()
    const requested = { signal: original.signal }
    const reason = Error('cancel')
    const ignored = new Promise(() => {})
    let started = false
    if (early) original.abort(reason)
    const answer = raceQuestionAnswer(requested, () => { started = true; return ignored }, () => ignored, new AbortController().signal)
    const checked = assert.rejects(answer, reason)
    if (!early) {
      await setImmediate()
      original.abort(reason)
      assert.equal(requested.signal.aborted, true)
    }
    await checked
    assert.equal(started, !early)
  })
}

test('bridge already stopped delegates without installing a derived signal', async () => {
  const request = {}
  const result = await raceQuestionAnswer(request, () => 'desktop', () => assert.fail('stopped input called'), AbortSignal.abort())
  assert.equal(result, 'desktop')
  assert.equal(request.signal, undefined)
})

test('bridge stop disables the local provider and keeps the downstream waterfall active', async () => {
  const stop = new AbortController()
  const requested = {}
  const desktop = Promise.withResolvers()
  const local = Promise.withResolvers()
  let attempt
  const result = raceQuestionAnswer(requested, () => desktop.promise, input => { attempt = input; return local.promise }, stop.signal)
  await setImmediate()
  stop.abort(new Error('reload'))
  assert.equal(attempt.signal.aborted, true)
  assert.equal(requested.signal.aborted, false)
  assert.equal(attempt.tryAnswer('local'), false)
  local.resolve('too late')
  desktop.resolve('desktop')
  assert.equal(await result, 'desktop')
})

for (const early of [true, false]) {
  test(`desktop rejection is preserved after bridge stops (${early ? 'provider first' : 'stop first'})`, async () => {
    const stop = new AbortController()
    const desktop = Promise.withResolvers()
    const result = raceQuestionAnswer({}, () => desktop.promise, () => new Promise(() => {}), stop.signal)
    const expected = Error('no desktop provider')
    const checked = assert.rejects(result, expected)
    if (early) desktop.reject(expected)
    await setImmediate()
    stop.abort()
    if (!early) desktop.reject(expected)
    await checked
  })
}

test('typed no-provider failure allows DSH to apply its own fallback', async () => {
  const reason = Object.assign(Error('no provider'), { code: 'NO_PROVIDER' })
  await assert.rejects(raceQuestionAnswer({}, () => { throw reason }, () => { throw Error('card unavailable') },
    new AbortController().signal), reason)
})

test('downstream leaves a newer waterfall signal intact', async () => {
  const request = {}
  const replacement = new AbortController().signal
  await raceQuestionAnswer(request, () => { request.signal = replacement }, () => new Promise(() => {}), new AbortController().signal)
  assert.equal(request.signal, replacement)
  assert.equal(questionErrorCode(null), undefined)
  assert.equal(questionErrorCode('oops'), undefined)
  assert.equal(questionErrorCode(Error('oops')), undefined)
  assert.equal(questionErrorCode({ code: 7 }), 7)
})
