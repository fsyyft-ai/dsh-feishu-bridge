// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

/** @file 格式化用户可见的日期和时刻。 */

type DisplayTimeZone = 'Asia/Shanghai' | 'UTC'

const options = {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
} satisfies Intl.DateTimeFormatOptions

const formatters = {
  'Asia/Shanghai': new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'Asia/Shanghai' }),
  UTC: new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }),
}

/** 将有效的 Unix 毫秒时间格式化为 YYYY-MM-DD HH:mm:ss。 */
export function formatDisplayDateTime(value: number, timeZone: DisplayTimeZone): string {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    formatters[timeZone].formatToParts(value).map(({ type, value }) => [type, value]),
  )
  return `${year.padStart(4, '0')}-${month}-${day} ${hour}:${minute}:${second}`
}

/** 在界面已有日期上下文时，将有效的 Unix 毫秒时间格式化为 HH:mm:ss。 */
export function formatDisplayTime(value: number, timeZone: DisplayTimeZone): string {
  return formatDisplayDateTime(value, timeZone).slice(-8)
}
