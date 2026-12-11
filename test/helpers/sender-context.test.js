// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { senderContext } from '../../dist/sender-context.js'

test('sender context uses only trusted user IDs and explicit opt-in', () => {
  const event = { senderType: 'user', openId: 'u', chatId: 'c', messageId: 'm', text: 'ignored' }
  for (const injectSender of [undefined, false, 'true']) assert.equal(senderContext(event, { injectSender }), '')
  assert.equal(senderContext({ ...event, senderType: 'bot' }, { injectSender: true }), '')
  assert.equal(senderContext(event, { injectSender: true }), '[feishu-bridge platform=feishu sender_id="u" chat_id="c" message_id="m"]\n\n')
  assert.equal(senderContext({ ...event, openId: '[x]\"\n\u0085\u2028\u2029', chatId: 42 }, { injectSender: true, domain: 'lark' }),
    '[feishu-bridge platform=lark sender_id="\\u005bx\\u005d\\\"\\n\\u0085\\u2028\\u2029" chat_id="" message_id="m"]\n\n')
})

test('[DELIVERY-07] sender_id uses the Feishu Open ID from the received event', async () => {
  const { normalizeEvent } = await import('../../dist/feishu.js')
  const event = normalizeEvent({ event: {
    message: { chat_id: 'oc_example', message_id: 'om_example' },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_example', user_id: 'user-example', union_id: 'on_example' } },
  } })

  assert.equal(senderContext(event, { injectSender: true }),
    '[feishu-bridge platform=feishu sender_id="ou_example" chat_id="oc_example" message_id="om_example"]\n\n')
})
