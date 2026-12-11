/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { randomUUID } from 'node:crypto'

import { hostService, record, stringValue, type BridgeContext } from './bridge/host.js'

/** Match the desktop's continuation projection against this exact failed turn/end event. */
export function canRetryFailure(ctx: BridgeContext, session: object, seq: number): boolean {
  if (!Number.isSafeInteger(seq) || seq < 0) return false
  try {
    const snapshot = hostService(ctx, 'sessionProjections', 'snapshot')?.snapshot(session, ['conversationContinuation'])
    // A failed projection may still expose the last value it successfully computed.
    return !!snapshot && !('error' in snapshot) && snapshot.values?.conversationContinuation === seq
  } catch {
    return false
  }
}

/** Submit only an empty retry. DSH checks the inbox and continuation eligibility again at admission. */
export async function retryFailure(ctx: BridgeContext, session: object, seq: number, signal: AbortSignal): Promise<boolean> {
  try {
    const sessionId = stringValue(record(session)?.id)
    if (!sessionId || signal.aborted) return false
    const agent = hostService(ctx, 'agents', 'get')?.get(sessionId)
    if (agent?.session !== session || agent.status !== 'idle' || !canRetryFailure(ctx, session, seq)) return false
    const receipt = await hostService(ctx, 'sessionController', 'prompt')?.prompt({
      sessionId, requestId: randomUUID(), content: [], mode: 'queue', clientTimeZone: 'Asia/Shanghai',
    }, signal)
    return record(receipt)?.accepted === true
  } catch {
    return false
  }
}
