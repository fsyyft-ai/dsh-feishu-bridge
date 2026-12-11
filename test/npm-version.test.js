/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isVersionConflict, publishRelease, releaseVersion } from '../.github/scripts/npm-version.mjs'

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
  assert.deepEqual(releaseVersion(base, develop, {}, runId), { version: '0.0.1-pre.r001', tag: 'pre' })
  for (const ref of ['', 'develop', 'refs/heads/', 'refs/pull/1/merge']) {
    assert.throws(() => releaseVersion(base, ref, {}, runId), /Expected a branch or release tag ref/, `ref=${ref}`)
  }

  assert.deepEqual(releaseVersion(base, releaseTag, {}, runId), { version: base, tag: 'latest' })
  assert.throws(() => releaseVersion(base, 'refs/tags/', {}, runId), /Release tag must match package\.json/)
})

test('the package version must be a canonical stable base', () => {
  assert.deepEqual(releaseVersion(base, develop, {}, runId), { version: '0.0.1-pre.r001', tag: 'pre' })
  for (const invalidBase of ['v0.0.1', '0.0.1-pre.1', '0.0.1+build', '0.0']) {
    assert.throws(() => releaseVersion(invalidBase, develop, {}, runId), /Expected a stable base version/, invalidBase)
  }
})

const runId = '123456'
const first = `${base}-pre.r001`
const second = `${base}-pre.r002`
const request = { base, ref: feature, runId }
const conflict = new Error('npm rejected an existing version')
const localId = 'f4ac1227-b38d-4bfe-9418-b398be47c159'
const otherLocalId = '9bbbf6de-1184-4949-a97d-9de616d7263e'

test('local and GitHub prereleases advance the same sequence', () => {
  const published = { [first]: { githubActionsRunId: runId }, [second]: { localReleaseId: localId } }
  const expected = { version: `${base}-pre.r003`, tag: 'pre' }
  assert.deepEqual(releaseVersion(base, releaseTag, published, undefined, otherLocalId), expected)
  assert.deepEqual(releaseVersion(base, feature, published, '123457'), expected)
  assert.equal(releaseVersion(base, undefined, published, undefined, localId), null)
  assert.equal(releaseVersion(base, feature, published, runId), null)
  assert.throws(() => releaseVersion(base, undefined, published, undefined, 'invalid'), /local release UUID/)
})

test('both publishers can recover from a collision with the other publisher', async () => {
  const github = recordRelease({ outcomes: [conflict], manifests: [{ localReleaseId: otherLocalId }] })
  assert.equal(await publishRelease(request, github.dependencies), true)
  assert.deepEqual(github.calls, ['list', ['publish', first], 'sleep', ['get', first], 'list', ['publish', second]])
  const local = recordRelease({ outcomes: [conflict], manifests: [{ githubActionsRunId: runId }] })
  assert.equal(await publishRelease({ base, localId }, local.dependencies), true)
  assert.deepEqual(local.calls, github.calls)
})

function recordRelease({ outcomes = [], manifests = [], listed = {} } = {}) {
  const calls = []
  return { calls, dependencies: {
    listVersions: async () => { calls.push('list'); return listed },
    getVersion: async version => { calls.push(['get', version]); return manifests.shift() },
    publish: async ({ version }) => {
      calls.push(['publish', version])
      const outcome = outcomes.shift()
      if (outcome !== undefined && outcome !== conflict) throw outcome
      return outcome
    },
    sleep: async milliseconds => {
      assert.ok(milliseconds >= 30_000 && milliseconds <= 120_000)
      assert.equal(milliseconds % 1000, 0)
      calls.push('sleep')
    },
  } }
}

test('publish success returns without a follow-up query or delay, and reruns skip published versions', async () => {
  const fresh = recordRelease()
  assert.equal(await publishRelease(request, fresh.dependencies), true)
  assert.deepEqual(fresh.calls, ['list', ['publish', first]])

  const rerun = recordRelease({ listed: { [first]: { githubActionsRunId: runId } } })
  assert.equal(await publishRelease(request, rerun.dependencies), false)
  assert.deepEqual(rerun.calls, ['list'])
})

test('a duplicate from another run is excluded even when the refreshed version list is stale', async () => {
  const { calls, dependencies } = recordRelease({ outcomes: [conflict], manifests: [{ githubActionsRunId: '123455' }] })
  assert.equal(await publishRelease(request, dependencies), true)
  assert.deepEqual(calls, ['list', ['publish', first], 'sleep', ['get', first], 'list', ['publish', second]])
})

test('a temporarily invisible duplicate is checked again and skipped if it belongs to the current run', async () => {
  const { calls, dependencies } = recordRelease({ outcomes: [conflict], manifests: [undefined, { githubActionsRunId: runId }] })
  assert.equal(await publishRelease(request, dependencies), false)
  assert.deepEqual(calls, ['list', ['publish', first], 'sleep', ['get', first], 'sleep', ['get', first]])
})

test('the retry budget limits confirmed collisions to three total publish attempts', async () => {
  const { calls, dependencies } = recordRelease({
    outcomes: [conflict, conflict, conflict],
    manifests: [{ githubActionsRunId: '123454' }, { githubActionsRunId: '123455' }],
  })
  await assert.rejects(publishRelease(request, dependencies), error => error === conflict)
  assert.deepEqual(calls.filter(call => Array.isArray(call) && call[0] === 'publish'), [
    ['publish', first], ['publish', second], ['publish', `${base}-pre.r003`],
  ])
  assert.equal(calls.filter(call => call === 'sleep').length, 2)
})

test('an unresolved collision eventually reports the original error without another upload', async () => {
  const { calls, dependencies } = recordRelease({ outcomes: [conflict], manifests: [{}, undefined] })
  await assert.rejects(publishRelease(request, dependencies), error => error === conflict)
  assert.deepEqual(calls, ['list', ['publish', first], 'sleep', ['get', first], 'sleep', ['get', first]])
})

test('ordinary errors fail immediately, and a confirmed stable version collision skips the upload', async () => {
  const denied = new Error('403: no permission to publish')
  const failed = recordRelease({ outcomes: [denied] })
  await assert.rejects(publishRelease(request, failed.dependencies), error => error === denied)
  assert.deepEqual(failed.calls, ['list', ['publish', first]])

  const stable = recordRelease({ outcomes: [conflict], manifests: [{}] })
  assert.equal(await publishRelease({ ...request, ref: releaseTag }, stable.dependencies), false)
  assert.deepEqual(stable.calls, ['list', ['publish', base], 'sleep', ['get', base]])
})

test('only explicit npm version conflicts qualify for retry', () => {
  assert.equal(isVersionConflict(`npm error You cannot publish over the previously published versions: ${first}.`), true)
  assert.equal(isVersionConflict('npm error 403 Forbidden - PUT https://registry.npmjs.org/pkg - Cannot publish over existing version'), true)
  assert.equal(isVersionConflict('npm error code EPUBLISHCONFLICT'), true)
  for (const output of [
    'npm error code E403\nnpm error 403 You do not have permission to publish',
    'npm error code E409\nnpm error 409 Conflict',
    'npm error code ECONNRESET',
  ]) assert.equal(isVersionConflict(output), false, output)
})
