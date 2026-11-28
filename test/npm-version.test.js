/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseVersion } from '../.github/scripts/npm-version.mjs'

const base = '0.0.1'
const develop = 'refs/heads/develop'
const feature = 'refs/heads/feature/release'
const releaseTag = 'refs/tags/v0.0.1'

test('the first branch prerelease starts at r001', () => {
  assert.deepEqual(releaseVersion(base, feature, {}, '123456'), { version: '0.0.1-pre.r001', tag: 'pre' })
})

test('develop and feature branches increment the same prerelease sequence', () => {
  const published = {
    '0.0.1-pre.r009': { githubActionsRunId: '123450' },
    '0.0.1-pre.r002': { githubActionsRunId: '123451' },
    '0.0.1': {},
    '0.0.10-pre.r999': { githubActionsRunId: '123452' },
  }
  const expected = { version: '0.0.1-pre.r010', tag: 'pre' }

  assert.deepEqual(releaseVersion(base, develop, published, '123456'), expected)
  assert.deepEqual(releaseVersion(base, feature, published, '123457'), expected)
})

test('legacy prereleases do not advance the first locally numbered prerelease', () => {
  const published = {
    '0.1.1-pre.r006': {},
    '0.1.1-pre.r099': { githubActionsRunId: 123455 },
    '0.1.1-pre.23': { githubActionsRunId: '123456' },
  }

  assert.deepEqual(releaseVersion('0.1.1', feature, published, '123456'), {
    version: '0.1.1-pre.r001',
    tag: 'pre',
  })
})

test('the next sequence skips versions occupied by legacy prereleases', () => {
  const published = {
    '0.1.1-pre.r005': { githubActionsRunId: '123455' },
    '0.1.1-pre.r006': {},
    '0.1.1-pre.r008': {},
  }

  assert.deepEqual(releaseVersion('0.1.1', feature, published, '123456'), {
    version: '0.1.1-pre.r007',
    tag: 'pre',
  })
})

test('the prerelease sequence continues past three digits in numeric order', () => {
  const published = { '0.0.1-pre.r999': { githubActionsRunId: '123455' } }

  assert.deepEqual(releaseVersion(base, feature, published, '123456'), { version: '0.0.1-pre.r1000', tag: 'pre' })
  assert.deepEqual(releaseVersion(base, feature, {
    ...published,
    '0.0.1-pre.r1000': { githubActionsRunId: '123456' },
  }, '123457'), { version: '0.0.1-pre.r1001', tag: 'pre' })
})

test('rerunning a prerelease with the same run ID skips publishing', () => {
  const published = {
    '0.0.1-pre.r001': { githubActionsRunId: '123456' },
    '0.0.1-pre.r002': { githubActionsRunId: '123457' },
  }

  assert.equal(releaseVersion(base, develop, published, '123456'), null)
  assert.throws(() => releaseVersion(base, develop, published, 123456), /run ID/)
  assert.throws(() => releaseVersion(base, develop, published), /run ID/)
})

test('a matching run ID on a different base does not skip publishing', () => {
  const published = { '0.0.2-pre.r999': { githubActionsRunId: '123456' } }

  assert.deepEqual(releaseVersion(base, feature, published, '123456'), { version: '0.0.1-pre.r001', tag: 'pre' })
})

test('a matching Git tag publishes the exact base as latest', () => {
  const published = { '0.0.1-pre.r001': {}, '0.0.9': {} }

  assert.deepEqual(releaseVersion(base, releaseTag, published), { version: '0.0.1', tag: 'latest' })
})

test('a matching Git tag skips an already published exact version', () => {
  assert.equal(releaseVersion(base, releaseTag, { '0.0.1': {} }), null)
})

test('a Git tag for a different base throws even if the base is already published', () => {
  assert.throws(() => releaseVersion(base, 'refs/tags/v0.0.2', { '0.0.1': {} }))
})

test('noncanonical release tags throw', () => {
  for (const ref of [
    'refs/tags/0.0.1',
    'refs/tags/v0.0',
    'refs/tags/v0.0.01',
    'refs/tags/v0.0.1-pre.1',
    'refs/tags/v0.0.1+build',
    'refs/tags/releases/v0.0.1',
  ]) {
    assert.throws(() => releaseVersion(base, ref), ref)
  }
})

test('unsupported Git refs throw', () => {
  for (const ref of ['', 'develop', 'refs/heads/', 'refs/tags/', 'refs/pull/1/merge']) {
    assert.throws(() => releaseVersion(base, ref), ref)
  }
})

test('the package version must be a canonical stable base', () => {
  for (const invalidBase of ['v0.0.1', '0.0.1-pre.1', '0.0.1+build', '0.0']) {
    assert.throws(() => releaseVersion(invalidBase, develop), invalidBase)
  }
})
