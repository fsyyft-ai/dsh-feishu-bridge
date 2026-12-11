// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { formatDisplayDateTime } from './display-time.js'

const descriptions: Record<string, string> = {
  SERVER: '上游服务异常', TIMEOUT: '上游请求超时', TRANSPORT: '上游连接失败',
  STREAM_CLOSED: '上游流式响应中断', EMPTY_RESPONSE: '上游返回空响应',
  INVALID_RESPONSE: '上游响应无效', MALFORMED_RESPONSE: '上游响应格式错误',
  INVALID_TOOL_ARGUMENTS: '模型返回的工具参数无效', RATE_LIMIT: '请求频率超限',
  QUOTA: '上游账户额度不足', ACCOUNT_QUOTA: '账户额度不足', AUTH: '上游认证失败',
  ACCOUNT_SIGN_IN_REQUIRED: '账户需要登录', ACCOUNT_TOKEN_INVALID: '账户登录已失效',
  MISSING_CREDENTIAL: '缺少认证凭据', INVALID_CREDENTIAL: '认证凭据无效',
  UNKNOWN_MODEL: '模型不可用', MODEL_UNSUPPORTED: '不支持当前模型',
  CONTEXT_WINDOW_EXCEEDED: '上下文超出模型限制', INVALID_REQUEST: '模型请求无效',
  CONTENT_REFUSED: '模型拒绝了请求', UNKNOWN: '会话执行异常',
}

/** Only publish recognized codes and HTTP statuses. Provider messages can contain request data. */
export function failureText(reason: unknown): string {
  const error = reason && typeof reason === 'object' && 'error' in reason ? reason.error : undefined
  if (!error || typeof error !== 'object') return '会话执行异常（UNKNOWN）'
  const code = 'code' in error && typeof error.code === 'string' ? error.code : ''
  const status = /^HTTP_[45]\d{2}$/u.test(code) ? Number(code.slice(5))
    : 'status' in error && typeof error.status === 'number' && Number.isInteger(error.status)
      && error.status >= 400 && error.status < 600 ? error.status : undefined
  const known = Object.hasOwn(descriptions, code) && code !== 'UNKNOWN'
  const description = known ? descriptions[code] : status === 429 ? '请求频率超限'
    : status === 401 ? '上游认证失败' : status === 403 ? '上游拒绝访问'
    : status && status >= 500 ? '上游服务异常' : status ? '上游请求失败' : descriptions.UNKNOWN
  const detail = [known && code, status && `HTTP ${status}`].filter(Boolean).join(' · ')
  return `${description}（${detail || 'UNKNOWN'}）`
}

// Keep the failure marker at the end of a partial reply, including when the body needs clipping.
function bounded(text: string, budget: number): string {
  if (Buffer.byteLength(JSON.stringify(text)) <= budget) return text
  const points = Array.from(text)
  const marker = '…（已省略部分内容）…'
  let low = 0, high = Math.min(points.length, budget)
  const excerpt = (count: number) => {
    const tail = Math.ceil(count / 3)
    return points.slice(0, count - tail).join('') + marker + points.slice(points.length - tail).join('')
  }
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(JSON.stringify(excerpt(mid))) <= budget) low = mid
    else high = mid - 1
  }
  return excerpt(low)
}

export function failureCard(input: {
  token: string, title: string, workspace: string, model: string, time: number, reason: unknown, status?: string
  retryable?: boolean, result?: string, footer?: string
}): Record<string, unknown> {
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const line = (content: string) => ({ tag: 'div', text: plain(bounded(content, 1024)) })
  const button = (label: string, failureAction: 'retry' | 'switch' | 'model' | 'ignore') => ({
    tag: 'button', text: plain(label), type: failureAction === 'retry' ? 'primary' : 'default', width: 'fill',
    behaviors: [{ type: 'callback', value: { failureToken: input.token, failureAction } }],
  })
  const row = (...buttons: ReturnType<typeof button>[]) => ({
    tag: 'column_set', flex_mode: 'none', columns: buttons.map(item => ({
      tag: 'column', width: 'weighted', weight: 1, elements: [item],
    })),
  })
  const handled = input.status !== undefined
  return {
    schema: '2.0', config: { update_multi: true },
    header: { title: plain(handled ? '会话异常已处理' : '会话执行异常'), template: handled ? 'green' : 'red' },
    body: { elements: [
      line(`会话：${input.title || '未命名会话'}`), line(`工作区：${input.workspace || '未知'}`),
      line(`模型：${input.model || '未知'}`), line(`发生时间：${formatDisplayDateTime(input.time, 'Asia/Shanghai')}`),
      { tag: 'hr' }, line(failureText(input.reason)),
      ...(input.result ? [{ tag: 'div', text: plain(bounded(input.result, 7900)) }] : []),
      ...(handled ? [line(input.status || '已处理')] : [
        row(...(input.retryable === false ? [] : [button('重试', 'retry')]), button('切换会话', 'switch')),
        row(button('切换模型', 'model'), button('忽略', 'ignore')),
      ]),
      ...(input.footer ? [{ tag: 'hr' }, { tag: 'div', text: {
        ...plain(bounded(input.footer, 1024)), text_size: 'notation', text_color: 'grey',
      } }] : []),
    ] },
  }
}
