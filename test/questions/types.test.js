/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import test from 'node:test'
import assert from 'node:assert/strict'

test('question contract only exports TypeScript types', async () => {
  const contracts = await import(`${process.env.QUESTION_BUILD ?? '../../dist/questions'}/types.js`)
  assert.deepEqual(Object.keys(contracts), [])
})
