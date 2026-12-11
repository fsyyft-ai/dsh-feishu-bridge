/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import files, { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os, { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createBridge } from '../dist/bridge.js'
import { bridgeStoragePaths, migrateBridgeStorage } from '../dist/bridge/storage.js'

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-storage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { statePath, legacyDirectory } = bridgeStoragePaths(home)
  const destination = dirname(statePath)
  return { home, statePath, legacyDirectory, destination, parent: dirname(destination) }
}

function mockBuiltin(t, target, name, replacement) {
  const method = t.mock.method(target, name, replacement)
  syncBuiltinESMExports()
  return () => {
    method.mock.restore()
    syncBuiltinESMExports()
  }
}

test('bridge storage paths are scoped by the package name', () => {
  const home = join('users', 'example')
  assert.deepEqual(bridgeStoragePaths(home), {
    statePath: join(home, '.dsh', 'fsyyft-ai', 'dsh-feishu-bridge', 'state.json'),
    legacyDirectory: join(home, '.dsh', 'feishu-bridge'),
  })
})

test('migration leaves the destination parent absent when the old directory is absent', async t => {
  const { statePath, legacyDirectory, parent } = await setup(t)
  await migrateBridgeStorage(statePath, legacyDirectory)
  await assert.rejects(readdir(parent), { code: 'ENOENT' })
})

test('migration preserves an existing destination, including an empty directory', async t => {
  const { statePath, legacyDirectory, destination } = await setup(t)
  await mkdir(legacyDirectory, { recursive: true })
  await writeFile(join(legacyDirectory, 'state.json'), 'old state')
  await writeFile(join(legacyDirectory, 'activity.log'), 'old activity')
  await mkdir(destination, { recursive: true })

  await migrateBridgeStorage(statePath, legacyDirectory)
  assert.deepEqual(await readdir(destination), [])
  await writeFile(statePath, 'new state')
  await migrateBridgeStorage(statePath, legacyDirectory)
  assert.deepEqual(await readdir(destination), ['state.json'])
  assert.equal(await readFile(statePath, 'utf8'), 'new state')
  assert.equal(await readFile(join(legacyDirectory, 'state.json'), 'utf8'), 'old state')
})

test('migration publishes all committed bridge files together and keeps the old files', async t => {
  const { statePath, legacyDirectory, destination, parent } = await setup(t)
  const persisted = [
    'state.json', 'activity.log', 'activity.log.1', 'unauthorized.log', 'unauthorized.log.1',
    'diagnostics.json', 'connection.json',
  ]
  const excluded = ['state.json.tmp', 'activity.log.2', 'unauthorized.log.tmp', 'archive.json']
  await mkdir(legacyDirectory, { recursive: true })
  for (const file of [...persisted, ...excluded]) await writeFile(join(legacyDirectory, file), `contents of ${file}`)
  await mkdir(join(legacyDirectory, 'other-directory'))

  const copy = files.copyFile
  const copied = []
  const restore = mockBuiltin(t, files, 'copyFile', async (source, target) => {
    await copy(source, target)
    copied.push(target)
    await assert.rejects(readdir(destination), { code: 'ENOENT' })
  })
  try {
    await migrateBridgeStorage(statePath, legacyDirectory)
  } finally {
    restore()
  }

  assert.equal(copied.length, persisted.length)
  assert.deepEqual(await readdir(parent), ['dsh-feishu-bridge'])
  assert.deepEqual((await readdir(destination)).sort(), persisted.toSorted())
  assert.deepEqual((await readdir(legacyDirectory)).sort(), [...persisted, ...excluded, 'other-directory'].sort())
  for (const file of persisted) {
    const oldContents = await readFile(join(legacyDirectory, file))
    assert.deepEqual(await readFile(join(destination, file)), oldContents)
  }
})

test('migration skips directories and symlinks bearing known names', async t => {
  const { statePath, legacyDirectory, destination } = await setup(t)
  const directory = join(legacyDirectory, 'diagnostics.json')
  await mkdir(directory, { recursive: true })
  await symlink(directory, join(legacyDirectory, 'connection.json'), 'junction')
  await migrateBridgeStorage(statePath, legacyDirectory)
  assert.deepEqual(await readdir(destination), [])
})

test('migration propagates errors that prevent reading the old directory', async t => {
  const { statePath, legacyDirectory, parent } = await setup(t)
  await mkdir(dirname(legacyDirectory), { recursive: true })
  await writeFile(legacyDirectory, 'not a directory')
  await assert.rejects(migrateBridgeStorage(statePath, legacyDirectory), { code: 'ENOTDIR' })
  await assert.rejects(readdir(parent), { code: 'ENOENT' })
})

test('migration cleans up after a copy fails and a later attempt can migrate', async t => {
  const { statePath, legacyDirectory, parent } = await setup(t)
  await mkdir(legacyDirectory, { recursive: true })
  await writeFile(join(legacyDirectory, 'state.json'), 'old state')
  const copy = files.copyFile
  const restore = mockBuiltin(t, files, 'copyFile', async (source, target) => {
    await copy(source, target)
    throw new Error('copy failed')
  })
  try {
    await assert.rejects(migrateBridgeStorage(statePath, legacyDirectory), /copy failed/)
  } finally {
    restore()
  }
  assert.deepEqual(await readdir(parent), [])
  assert.equal(await readFile(join(legacyDirectory, 'state.json'), 'utf8'), 'old state')
  await migrateBridgeStorage(statePath, legacyDirectory)
  assert.equal(await readFile(statePath, 'utf8'), 'old state')
})

test('migration preserves a destination created while the legacy data is being copied', async t => {
  const { statePath, legacyDirectory, destination, parent } = await setup(t)
  await mkdir(legacyDirectory, { recursive: true })
  await writeFile(join(legacyDirectory, 'state.json'), 'old state')
  const copy = files.copyFile
  const restore = mockBuiltin(t, files, 'copyFile', async (source, target) => {
    await copy(source, target)
    await mkdir(destination)
  })
  try {
    await migrateBridgeStorage(statePath, legacyDirectory)
  } finally {
    restore()
  }
  assert.deepEqual(await readdir(destination), [])
  assert.deepEqual(await readdir(parent), ['dsh-feishu-bridge'])
})

for (const code of ['EEXIST', 'ENOTEMPTY', 'EPERM']) {
  test(`migration preserves a competing destination when publish reports ${code}`, async t => {
    const { statePath, legacyDirectory, destination, parent } = await setup(t)
    await mkdir(legacyDirectory, { recursive: true })
    await writeFile(join(legacyDirectory, 'state.json'), 'old state')
    const error = Object.assign(new Error('publish failed'), { code })
    const restore = mockBuiltin(t, files, 'rename', async () => {
      await mkdir(destination)
      await writeFile(statePath, 'concurrent state')
      throw error
    })
    try {
      await migrateBridgeStorage(statePath, legacyDirectory)
    } finally {
      restore()
    }
    assert.equal(await readFile(statePath, 'utf8'), 'concurrent state')
    assert.deepEqual(await readdir(parent), ['dsh-feishu-bridge'])
  })
}

for (const code of ['EPERM', 'EIO']) {
  test(`migration propagates ${code} when publishing fails without a competing destination`, async t => {
    const { statePath, legacyDirectory, parent } = await setup(t)
    await mkdir(legacyDirectory, { recursive: true })
    await writeFile(join(legacyDirectory, 'state.json'), 'old state')
    const error = Object.assign(new Error('publish failed'), { code })
    const restore = mockBuiltin(t, files, 'rename', async () => { throw error })
    try {
      await assert.rejects(migrateBridgeStorage(statePath, legacyDirectory), error)
    } finally {
      restore()
    }
    assert.deepEqual(await readdir(parent), [])
  })
}

test('[CONFIG-10] a staged copy failure blocks connection and startup restores legacy deduplication after retry', async t => {
  const { home, statePath, legacyDirectory, destination, parent } = await setup(t)
  const src = join(legacyDirectory, 'state.json')
  await mkdir(legacyDirectory, { recursive: true })
  const oldState = JSON.stringify({ seen: ['already-seen'] })
  await writeFile(src, oldState)
  const restoreHome = mockBuiltin(t, os, 'homedir', () => home)
  const warnings = []
  const replies = []
  let connects = 0
  const bridge = createBridge({ get() {}, logger: { info() {}, warn: text => warnings.push(text) } }, {
    appId: 'app', appSecret: 'migration-credential', allowOpenIds: 'ou_operator', enableFeishuCard: false, startupNotification: false,
  }, {
    async connectFeishu() {
      connects++
      return {
        client: { im: { message: { async reply(request) { replies.push(request); return { code: 0 } } } } },
        getConnectionStatus: () => ({ state: 'open', online: true }),
        async stop() {},
      }
    },
  })
  const copy = files.copyFile
  const failure = Object.assign(new Error('private copy failure'), { code: 'EACCES' })
  const restoreCopy = mockBuiltin(t, files, 'copyFile', async (source, target) => {
    await copy(source, target)
    throw failure
  })
  try {
    try { await assert.rejects(bridge.start(), failure) } finally { restoreCopy() }
    assert.equal(connects, 0)
    assert.deepEqual(warnings, ['[feishu-bridge] STATE_MIGRATION_FAILED'])
    assert.deepEqual(await readdir(parent), [])
    assert.equal(await readFile(src, 'utf8'), oldState)

    await bridge.start()
    const message = { chatId: 'chat', openId: 'ou_operator', messageType: 'text', content: { text: '/help' } }
    await bridge.receive({ ...message, messageId: 'already-seen' })
    await bridge.receive({ ...message, messageId: 'fresh' })
    await bridge.idle()
    assert.equal(connects, 1)
    assert.equal(bridge.diagnostics().online, true)
    assert.deepEqual(replies.map(reply => reply.path.message_id), ['fresh'])
    assert.deepEqual(JSON.parse(await readFile(statePath, 'utf8')).seen, ['already-seen', 'fresh'])
    assert.equal(JSON.parse(await readFile(join(destination, 'diagnostics.json'), 'utf8')).lastEvent, 'reply')
    assert.equal(await readFile(src, 'utf8'), oldState)
  } finally {
    restoreHome()
    await bridge.stop()
  }
})

test('[CONFIG-09] migration keeps historical startup notifications and debug logs in the legacy directory', async t => {
  const { statePath, legacyDirectory, destination } = await setup(t)
  const excluded = ['debug.log', 'debug.log.1', 'feishu-messages.log', 'feishu-messages.log.1', 'startup-notifications.json']
  await mkdir(legacyDirectory, { recursive: true })
  for (const file of ['state.json', ...excluded]) await writeFile(join(legacyDirectory, file), `previous ${file}`)
  await migrateBridgeStorage(statePath, legacyDirectory)
  assert.deepEqual(await readdir(destination), ['state.json'])
  assert.equal(await readFile(statePath, 'utf8'), 'previous state.json')
  for (const file of excluded) assert.equal(await readFile(join(legacyDirectory, file), 'utf8'), `previous ${file}`)
})

for (const change of ['missing directory', 'replacement directory', 'missing file', 'modified file']) {
  test(`[CONFIG-09] a ${change} after publish stops startup and prompts manual recovery`, async t => {
    const { home, statePath, legacyDirectory, destination, parent } = await setup(t)
    const previousState = JSON.stringify({ seen: ['already-seen'] })
    await mkdir(legacyDirectory, { recursive: true })
    await writeFile(join(legacyDirectory, 'state.json'), previousState)
    const warnings = []
    const connectFeishu = t.mock.fn(async () => ({
      client: {}, getConnectionStatus: () => ({ state: 'open', online: true }), async stop() {},
    }))
    const restoreHome = mockBuiltin(t, os, 'homedir', () => home)
    const bridge = createBridge({ get() {}, logger: { info() {}, warn: text => warnings.push(text) } }, {
      appId: 'app', appSecret: 'synthetic-secret', allowOpenIds: 'ou_operator',
    }, { connectFeishu })
    const rename = files.rename
    const moved = join(parent, 'moved-migration')
    const restoreRename = mockBuiltin(t, files, 'rename', async (source, target) => {
      assert.equal(target, destination)
      await rename(source, target)
      if (change === 'missing directory') await rename(target, moved)
      if (change === 'replacement directory') {
        await rename(target, moved)
        await mkdir(target)
        await writeFile(statePath, previousState)
      }
      if (change === 'missing file') await rm(statePath)
      if (change === 'modified file') await writeFile(statePath, '{}')
    })
    try {
      await assert.rejects(bridge.start(), /迁移发布后校验失败.*检查运行目录.*重新启动/)
      assert.equal(connectFeishu.mock.callCount(), 0)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /STATE_MIGRATION_VERIFICATION_FAILED.*检查运行目录.*重新启动/)
      assert.equal(await readFile(join(legacyDirectory, 'state.json'), 'utf8'), previousState)
      assert.ok((await readdir(parent)).every(name => name === 'moved-migration' || name === basename(destination)))
      if (change === 'missing directory') await assert.rejects(readdir(destination), { code: 'ENOENT' })
      if (change === 'replacement directory') assert.equal(await readFile(statePath, 'utf8'), previousState)
      if (change === 'missing file') assert.deepEqual(await readdir(destination), [])
      if (change === 'modified file') assert.equal(await readFile(statePath, 'utf8'), '{}')
    } finally {
      restoreRename()
      restoreHome()
      await bridge.stop()
    }
  })
}
