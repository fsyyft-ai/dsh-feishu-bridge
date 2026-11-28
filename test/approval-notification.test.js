// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'

import * as approvalNotification from '../dist/approval-notification.js'

const { runApprovalNotification, waitForApprovalPending } = approvalNotification
const uuid = 'approval-uuid'

function task(options) {
  return runApprovalNotification({
    signal: new AbortController().signal,
    uuid,
    isEligible: () => true,
    retryDelayMs: 0,
    ...options,
  })
}

test('retries a transient approval send once with the same UUID after checking eligibility again', async () => {
  const steps = []
  await task({
    isEligible() { steps.push('eligible'); return true },
    async send(request) {
      assert.ok(request.signal instanceof AbortSignal)
      assert.equal(request.signal.aborted, false)
      steps.push(request.uuid)
      if (steps.length === 2) throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
    },
  })
  assert.deepEqual(steps, ['eligible', uuid, 'eligible', uuid])
})

test('polls until the host confirms that approval is pending', async () => {
  let checks = 0
  const result = await waitForApprovalPending(async signal => {
    assert.equal(signal.aborted, false)
    return ++checks === 2
  }, new AbortController().signal, { intervalMs: 0 })
  assert.equal(result, true)
  assert.equal(checks, 2)
})

test('bounds pending checks even when the host ignores cancellation', async () => {
  let checkSignal
  const result = await waitForApprovalPending(signal => {
    checkSignal = signal
    return new Promise(() => {})
  }, new AbortController().signal, { timeoutMs: 5 })
  assert.equal(result, false)
  assert.equal(checkSignal.reason.name, 'TimeoutError')
})

test('does not send if previous eligibility was revoked, including after the first failure', async () => {
  let eligible = false
  let attempts = 0
  const options = {
    isEligible: () => eligible,
    async send() {
      attempts++
      eligible = false
      throw { status: 429 }
    },
  }
  await task(options)
  assert.equal(attempts, 0)
  eligible = true
  await task(options)
  assert.equal(attempts, 1)
})

test('only retries recognized transient failures and never makes a third attempt', async () => {
  const transient = [
    { response: { status: 429 } }, { status: 503 }, { statusCode: 408 },
    { code: 230020 }, { code: 503 }, { response: { data: { code: 99991400 } } },
    { response: { status: 400, data: { code: 99991400 } } },
  ]
  const permanent = [
    { permanent: true, code: 'ETIMEDOUT' }, { response: { status: 403, data: { code: 99991400 } } },
    { status: 401 }, { code: 230001 }, { code: 'ERR_CANCELED' }, { code: 0 }, new Error('unknown'), null,
  ]
  for (const [errors, expectedAttempts] of [[transient, 2], [permanent, 1]]) {
    for (const error of errors) {
      let attempts = 0
      await assert.rejects(task({
        send() { attempts++; throw error },
      }), reason => reason === error)
      assert.equal(attempts, expectedAttempts)
    }
  }
})

test('times out both send attempts and aborts their request signals even when the adapter hangs', async () => {
  const signals = []
  await assert.rejects(task({
    timeoutMs: 5,
    send({ signal }) {
      signals.push(signal)
      return new Promise(() => {})
    },
  }), { name: 'TimeoutError' })
  assert.equal(signals.length, 2)
  assert.notEqual(signals[0], signals[1])
  for (const signal of signals) assert.equal(signal.reason.name, 'TimeoutError')
})

test('stopping the task aborts an in-flight send, skips retry, and prevents a new send', async () => {
  const controller = new AbortController()
  const reason = new Error('bridge stopped')
  const sent = Promise.withResolvers()
  const late = Promise.withResolvers()
  let attempts = 0
  const options = {
    signal: controller.signal,
    send({ signal }) {
      attempts++
      sent.resolve(signal)
      return late.promise
    },
  }
  const pending = task(options)
  const requestSignal = await sent.promise
  controller.abort(reason)
  await pending
  assert.equal(requestSignal.reason, reason)
  late.reject({ code: 'ECONNRESET' })
  await task(options)
  assert.equal(attempts, 1)
})

test('stopping during backoff cancels the scheduled retry', async () => {
  const controller = new AbortController()
  const scheduled = Promise.withResolvers()
  let attempts = 0
  const pending = runApprovalNotification({
    signal: controller.signal, uuid,
    isEligible: () => true,
    async send() {
      attempts++
      setImmediate(scheduled.resolve)
      throw { code: 'ECONNRESET' }
    },
  })
  await scheduled.promise
  controller.abort()
  await pending
  assert.equal(attempts, 1)
})

test('pending check errors and cancellation return false', async () => {
  const controller = new AbortController()
  await assert.doesNotReject(async () => {
    assert.equal(await waitForApprovalPending(() => { throw new Error('host unavailable') }, controller.signal), false)
  })
  const started = Promise.withResolvers()
  const pending = waitForApprovalPending(signal => {
    started.resolve(signal)
    return new Promise(() => {})
  }, controller.signal)
  const signal = await started.promise
  controller.abort()
  assert.equal(await pending, false)
  assert.equal(signal.aborted, true)
  assert.equal(await waitForApprovalPending(() => assert.fail('pre-aborted check ran'), controller.signal), false)
})
