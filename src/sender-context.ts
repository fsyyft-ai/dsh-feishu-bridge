// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

function quotedId(value: unknown): string {
  return JSON.stringify(typeof value === 'string' ? value : '')
    .replace(/\[/g, '\\u005b').replace(/\]/g, '\\u005d')
    .replace(/\u0085/g, '\\u0085').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

// Use trusted normalized IDs after admission. This context is exclusively for the model.
export function senderContext(
  event: { senderType?: unknown; openId?: unknown; chatId?: unknown; messageId?: unknown },
  config: { injectSender?: unknown; domain?: unknown },
): string {
  if (config.injectSender !== true || event.senderType !== 'user') return ''
  const platform = config.domain === 'lark' ? 'lark' : 'feishu'
  return `[feishu-bridge platform=${platform} sender_id=${quotedId(event.openId)} chat_id=${quotedId(event.chatId)} message_id=${quotedId(event.messageId)}]\n\n`
}
