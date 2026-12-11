/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

interface AnswerAttempt<Answer> {
  signal: AbortSignal
  tryAnswer(answer: Answer): boolean
  tryReject(reason: unknown): boolean
}

export function questionErrorCode(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'code' in error) return error.code
  return undefined
}

/** Keep the derived request signal installed until downstream actually settles. */
export function raceQuestionAnswer<Answer>(
  request: { signal?: AbortSignal },
  next: () => Answer | PromiseLike<Answer>,
  accept: (attempt: AnswerAttempt<Answer>) => Answer | PromiseLike<Answer>,
  stopSignal: AbortSignal,
): Promise<Answer> {
  const original = request.signal
  if (original?.aborted) return Promise.reject(original.reason)
  if (stopSignal.aborted) return Promise.resolve().then(next)
  const downstream = new AbortController()
  const local = new AbortController()
  request.signal = downstream.signal

  return new Promise((resolve, reject) => {
    let settled = false
    let downstreamFailure: { reason: unknown } | undefined
    let localFailure: { reason: unknown } | undefined

    function finish(settle: () => void): boolean {
      if (settled) return false
      settled = true
      original?.removeEventListener('abort', abort)
      stopSignal.removeEventListener('abort', stop)
      settle()
      downstream.abort(new Error('QUESTION_SETTLED'))
      local.abort(new Error('QUESTION_SETTLED'))
      return true
    }

    function rejectBoth(localError: unknown, downstreamError: unknown) {
      const error = questionErrorCode(downstreamError) === 'NO_PROVIDER' ? downstreamError : localError
      finish(() => reject(error))
    }

    const abort = () => finish(() => reject(original?.reason))
    const stop = () => {
      local.abort(stopSignal.reason)
      if (downstreamFailure) finish(() => reject(downstreamFailure?.reason))
    }
    const succeed = (answer: Answer) => finish(() => resolve(answer))
    const acceptLocal = (answer: Answer) => !local.signal.aborted && succeed(answer)
    const rejectLocal = (reason: unknown) => !local.signal.aborted && finish(() => reject(reason))
    const restore = () => {
      if (request.signal === downstream.signal) request.signal = original
    }

    original?.addEventListener('abort', abort, { once: true })
    stopSignal.addEventListener('abort', stop, { once: true })
    Promise.resolve().then(next).then(answer => {
      restore()
      succeed(answer)
    }, error => {
      restore()
      downstreamFailure = { reason: error }
      const code = questionErrorCode(error)
      if (stopSignal.aborted || code === 'ASK_ABORTED' || code === 'ASK_CANCELLED' || code === 'ASK_TIMED_OUT') {
        finish(() => reject(error))
      } else if (localFailure) {
        rejectBoth(localFailure.reason, error)
      }
    })
    Promise.resolve().then(() => accept({ signal: local.signal, tryAnswer: acceptLocal, tryReject: rejectLocal })).then(acceptLocal, error => {
      localFailure = { reason: error }
      if (downstreamFailure) rejectBoth(error, downstreamFailure.reason)
    })
  })
}
