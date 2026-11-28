/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncNpmMirror } from '../.github/scripts/npm-mirror.mjs'

const packageName = '@fsyyft-ai/dsh-feishu-bridge'
const version = '0.1.5-pre.r004'
const previousVersion = '0.1.5-pre.r003'
const encodedName = encodeURIComponent(packageName)
const official = 'https://registry.npmjs.org'
const mirror = 'https://registry.npmmirror.com'
const officialMetadata = `${official}/${encodedName}/${version}`
const mirrorMetadata = `${mirror}/${encodedName}`
const syncUrl = `https://registry-direct.npmmirror.com/${packageName}/sync?publish=false&nodeps=true`
const archivePath = `/${packageName}/-/dsh-feishu-bridge-${version}.tgz`
const officialArchive = `${official}${archivePath}`
const mirrorArchive = `${mirror}${archivePath}`
const release = { packageName, version }
const officialManifest = { name: packageName, version, dist: { tarball: officialArchive } }
const mirrorManifest = { name: packageName, version, dist: { tarball: mirrorArchive } }

function packument(pre = version, manifest = mirrorManifest) {
  return Response.json({ name: packageName, 'dist-tags': { pre }, versions: { [version]: manifest } })
}

const success = () => Response.json({ ok: true, logId: 'task-123' }, { status: 201 })
const tarball = () => new Response(new Uint8Array([0x1f, 0x8b, 0x08]))
const missing = () => new Response(null, { status: 404 })

function mockRequests(t, requests) {
  const fetchImpl = t.mock.fn(async (url, options) => {
    const expected = requests.shift()
    assert.ok(expected, `Unexpected ${options.method ?? 'GET'} ${url}`)
    const [method, expectedUrl, respond] = expected
    assert.equal(options.method ?? 'GET', method)
    assert.equal(String(url), expectedUrl)
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(options.headers.authorization, undefined)
    if (method === 'PUT') assert.deepEqual(JSON.parse(options.body), {})
    return respond()
  })
  const sleep = t.mock.fn(async () => {})
  t.after(() => assert.equal(requests.length, 0, 'Every expected request was made'))
  return { fetchImpl, sleep, officialAttempts: 3, mirrorAttempts: 5, intervalMs: 25 }
}

const sourceReady = () => [
  ['GET', officialMetadata, () => Response.json(officialManifest)],
  ['GET', officialArchive, tarball],
]

test('waits for the exact official download before sync and requires mirror metadata, pre and tarball', async t => {
  const options = mockRequests(t, [
    ['GET', officialMetadata, () => Response.json({ ...officialManifest, version: previousVersion })],
    ['GET', officialMetadata, () => Response.json(officialManifest)],
    ['GET', officialArchive, missing],
    ...sourceReady(),
    ['PUT', syncUrl, success],
    ['GET', mirrorMetadata, missing],
    ['GET', mirrorMetadata, () => packument(version, { ...mirrorManifest, version: previousVersion })],
    ['GET', mirrorMetadata, () => packument(previousVersion)],
    ['GET', mirrorMetadata, () => packument()],
    ['GET', mirrorArchive, missing],
    ['GET', mirrorMetadata, () => packument()],
    ['GET', mirrorArchive, tarball],
  ])

  assert.deepEqual(await syncNpmMirror(release, options), { logId: 'task-123', tarball: mirrorArchive })
  assert.deepEqual(options.sleep.mock.calls.map(call => call.arguments), Array.from({ length: 6 }, () => [25]))
})

test('never requests sync if the official archive is empty or unavailable within the attempt budget', async t => {
  const options = mockRequests(t, Array.from({ length: 3 }, () => [
    ['GET', officialMetadata, () => Response.json(officialManifest)],
    ['GET', officialArchive, () => new Response(null)],
  ]).flat())

  await assert.rejects(syncNpmMirror(release, options), /Official npm.*3 attempts.*empty tarball/)
  assert.equal(options.sleep.mock.callCount(), 2)
})

test('success requires reading the archive through to the end', async t => {
  const interruptedArchive = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([0x1f, 0x8b, 0x08]))
      controller.error(new Error('archive transfer interrupted'))
    },
  }))
  const options = mockRequests(t, [
    ...sourceReady(),
    ['PUT', syncUrl, success],
    ['GET', mirrorMetadata, () => packument()],
    ['GET', mirrorArchive, interruptedArchive],
  ])

  await assert.rejects(syncNpmMirror(release, { ...options, mirrorAttempts: 1 }), /archive transfer interrupted/)
})

test('a rejected sync request reports the HTTP failure without polling the mirror', async t => {
  const options = mockRequests(t, [
    ...sourceReady(),
    ['PUT', syncUrl, () => Response.json({ ok: false }, { status: 403 })],
  ])

  await assert.rejects(syncNpmMirror(release, options), /npmmirror sync request.*HTTP 403/)
  assert.equal(options.sleep.mock.callCount(), 0)
})

test('an HTTP success without the cnpm task receipt is rejected', async t => {
  const options = mockRequests(t, [...sourceReady(), ['PUT', syncUrl, () => Response.json({ ok: true })]])

  await assert.rejects(syncNpmMirror(release, options), /npmmirror sync request.*missing logId/)
})

test('mirror poll reports the sync task and last mismatch when its attempt budget runs out', async t => {
  const options = mockRequests(t, [
    ...sourceReady(),
    ['PUT', syncUrl, success],
    ['GET', mirrorMetadata, () => packument(previousVersion)],
    ['GET', mirrorMetadata, () => packument(previousVersion)],
  ])

  await assert.rejects(syncNpmMirror(release, { ...options, mirrorAttempts: 2 }), /npmmirror.*task-123.*2 attempts.*pre.*0\.1\.5-pre\.r003/)
  assert.equal(options.sleep.mock.callCount(), 1)
})

test('the mirror cannot satisfy the download check with the official archive URL', async t => {
  const options = mockRequests(t, [
    ...sourceReady(),
    ['PUT', syncUrl, success],
    ['GET', mirrorMetadata, () => packument(version, officialManifest)],
  ])

  await assert.rejects(syncNpmMirror(release, { ...options, mirrorAttempts: 1 }), /npmmirror.*official npm archive/)
})

test('rejects a tag or missing package before any network request', async t => {
  const options = mockRequests(t, [])

  await assert.rejects(syncNpmMirror({ packageName, version: 'pre' }, options), /exact npm version/)
  await assert.rejects(syncNpmMirror({ packageName: '', version }, options), /npm package name/)
})
