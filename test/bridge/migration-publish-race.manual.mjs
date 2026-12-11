/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import files, { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { bridgeStoragePaths, migrateBridgeStorage } from '../../dist/bridge/storage.js'

// Opt-in reproducer: node --test test/bridge/migration-publish-race.manual.mjs
test('[CONFIG-09] migration preserves an empty destination appearing immediately before publication', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-publish-race-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { statePath, legacyDirectory } = bridgeStoragePaths(home)
  const destination = dirname(statePath)
  const sourceFile = join(legacyDirectory, 'state.json')
  await mkdir(legacyDirectory, { recursive: true })
  await writeFile(sourceFile, 'legacy state')

  const rename = files.rename
  let competingInode
  const mock = t.mock.method(files, 'rename', async (source, target) => {
    assert.equal(target, destination)
    await mkdir(target)
    competingInode = (await stat(target, { bigint: true })).ino
    return rename(source, target)
  })
  syncBuiltinESMExports()
  try {
    await migrateBridgeStorage(statePath, legacyDirectory)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }

  assert.equal(mock.mock.callCount(), 1)
  assert.equal(await readFile(sourceFile, 'utf8'), 'legacy state')
  assert.deepEqual(await readdir(destination), [], 'a competing empty destination must remain empty')
  assert.equal((await stat(destination, { bigint: true })).ino, competingInode)
})
