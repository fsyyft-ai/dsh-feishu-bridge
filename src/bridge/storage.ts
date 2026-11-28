/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const persistedFiles = new Set([
  'state.json',
  'activity.log', 'activity.log.1',
  'unauthorized.log', 'unauthorized.log.1',
  'diagnostics.json', 'connection.json',
])

export function bridgeStoragePaths(home: string): { statePath: string; legacyDirectory: string } {
  const dshDirectory = join(home, '.dsh')
  return {
    statePath: join(dshDirectory, 'fsyyft-ai', 'dsh-feishu-bridge', 'state.json'),
    legacyDirectory: join(dshDirectory, 'feishu-bridge'),
  }
}

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code === 'ENOENT') return undefined
  throw error
}

export async function migrateBridgeStorage(statePath: string, legacyDirectory: string): Promise<void> {
  const destination = dirname(statePath)
  if (await lstat(destination).catch(ignoreMissing)) return

  const entries = await readdir(legacyDirectory, { withFileTypes: true }).catch(ignoreMissing)
  if (!entries) return

  const parent = dirname(destination)
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(join(parent, '.dsh-feishu-bridge-migration-'))
  try {
    for (const entry of entries) {
      if (!persistedFiles.has(entry.name) || !entry.isFile()) continue
      await copyFile(join(legacyDirectory, entry.name), join(staging, entry.name))
    }
    // A sibling directory lets rename publish every copied file at once.
    if (await lstat(destination).catch(ignoreMissing)) return
    try {
      await rename(staging, destination)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM') throw error
      if (!(await lstat(destination).catch(ignoreMissing))) throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
