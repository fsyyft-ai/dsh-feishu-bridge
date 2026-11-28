// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict'
import test from 'node:test'
import { formatDisplayDateTime, formatDisplayTime } from '../dist/display-time.js'

test('formats the same instant in each display time zone, including midnight and date rollover', () => {
  const value = Date.parse('2026-12-31T16:00:03.987Z')
  assert.equal(formatDisplayDateTime(value, 'Asia/Shanghai'), '2027-01-01 00:00:03')
  assert.equal(formatDisplayDateTime(value, 'UTC'), '2026-12-31 16:00:03')
  assert.equal(formatDisplayTime(value, 'Asia/Shanghai'), '00:00:03')
  assert.equal(formatDisplayTime(value, 'UTC'), '16:00:03')
})

test('pads years and all variable-width date and time fields', () => {
  const value = Date.parse('0008-02-03T04:05:06Z')
  assert.equal(formatDisplayDateTime(value, 'UTC'), '0008-02-03 04:05:06')
})
