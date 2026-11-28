/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { setTimeout as delay } from 'node:timers/promises'

const officialRegistry = 'https://registry.npmjs.org'
const mirrorRegistry = 'https://registry.npmmirror.com'
const syncRegistry = 'https://registry-direct.npmmirror.com'
const packagePattern = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/
const versionPattern = /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/**
 * 确认官方 npm 已提供指定版本，提交镜像同步任务，并验证镜像的 pre 标签及完整归档下载。
 * 可独立重跑。只需要公开 registry 的 HTTP 访问权限。
 *
 * @param {{ packageName: string, version: string }} release - 已发布的包名和确切版本。
 * @param {object} [options] - 请求、等待和重试参数，可用于离线测试。
 * @returns {Promise<{ logId: string, tarball: string }>} cnpm 同步任务 ID 和镜像归档 URL。
 */
export async function syncNpmMirror({ packageName, version }, {
  fetchImpl = fetch,
  sleep = delay,
  officialAttempts = 48,
  mirrorAttempts = 36,
  intervalMs = 10_000,
  requestTimeoutMs = 10_000,
} = {}) {
  if (typeof packageName !== 'string' || !packagePattern.test(packageName)) {
    throw new Error(`Expected an npm package name, got ${packageName}`)
  }
  if (typeof version !== 'string' || !versionPattern.test(version)) {
    throw new Error(`Expected an exact npm version, got ${version}`)
  }
  for (const [name, value, minimum] of [
    ['officialAttempts', officialAttempts, 1],
    ['mirrorAttempts', mirrorAttempts, 1],
    ['intervalMs', intervalMs, 0],
    ['requestTimeoutMs', requestTimeoutMs, 1],
  ]) {
    if (!Number.isSafeInteger(value) || value < minimum || value > 2_147_483_647) {
      throw new Error(`Invalid ${name}: ${value}`)
    }
  }

  const encodedName = encodeURIComponent(packageName)
  const release = `${packageName}@${version}`

  async function request(url, { headers, ...init } = {}) {
    const response = await fetchImpl(url, {
      headers: { 'cache-control': 'no-cache', ...headers },
      signal: AbortSignal.timeout(requestTimeoutMs),
      ...init,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status} for ${url}`)
    }
    return response
  }

  async function metadata(url) {
    const response = await request(url, { headers: { accept: 'application/json' } })
    return response.json()
  }

  async function checkArchive(manifest, fromMirror = false) {
    if (manifest?.name !== packageName || manifest.version !== version) {
      throw new Error(`missing metadata for exact version ${release}`)
    }
    const tarball = URL.parse(manifest.dist?.tarball)
    if (tarball?.protocol !== 'https:') throw new Error(`missing HTTPS tarball URL for ${release}`)
    if (fromMirror && tarball.origin === officialRegistry) {
      throw new Error('mirror metadata points to the official npm archive')
    }

    const response = await request(tarball.href)
    if (fromMirror && URL.parse(response.url)?.origin === officialRegistry) {
      await response.body?.cancel()
      throw new Error('mirror download redirected to the official npm archive')
    }
    if (response.status !== 200) {
      await response.body?.cancel()
      throw new Error(`tarball download returned HTTP ${response.status}, expected HTTP 200`)
    }
    let bytes = 0
    if (response.body) {
      for await (const chunk of response.body) bytes += chunk.byteLength
    }
    if (bytes === 0) throw new Error(`empty tarball for ${release}`)
    return tarball.href
  }

  async function poll(stage, attempts, probe) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await probe()
      } catch (error) {
        if (attempt === attempts) {
          throw new Error(`${stage} could not verify ${release} after ${attempts} attempts: ${error.message}`, { cause: error })
        }
      }
      await sleep(intervalMs)
    }
  }

  await poll('Official npm', officialAttempts, async () => {
    const manifest = await metadata(`${officialRegistry}/${encodedName}/${encodeURIComponent(version)}`)
    await checkArchive(manifest)
  })

  let logId
  try {
    // cnpm directs public sync requests to the separate direct registry.
    // https://github.com/cnpm/cnpm/blob/b27a21e674841ca5c11e049a25b7eb5c891019d7/bin/cnpm-sync.js#L89-L115
    const response = await request(`${syncRegistry}/${packageName}/sync?publish=false&nodeps=true`, {
      method: 'PUT',
      redirect: 'error',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    })
    const receipt = await response.json()
    if (receipt?.ok !== true) throw new Error('unexpected sync response')
    if (typeof receipt.logId !== 'string' || !receipt.logId) throw new Error('missing logId')
    logId = receipt.logId
  } catch (error) {
    throw new Error(`npmmirror sync request for ${release} failed: ${error.message}`, { cause: error })
  }

  const tarball = await poll(`npmmirror (sync task ${logId})`, mirrorAttempts, async () => {
    const packument = await metadata(`${mirrorRegistry}/${encodedName}`)
    const manifest = packument?.versions?.[version]
    if (manifest?.version !== version) throw new Error(`missing metadata for exact version ${release}`)
    const pre = packument['dist-tags']?.pre
    if (pre !== version) throw new Error(`dist-tag pre is ${pre ?? 'missing'}, expected ${version}`)
    return checkArchive(manifest, true)
  })

  return { logId, tarball }
}

if (import.meta.main) {
  const [packageName, version, ...extra] = process.argv.slice(2)
  if (!packageName || !version || extra.length) {
    console.error('Usage: node .github/scripts/npm-mirror.mjs <package> <version>')
    process.exitCode = 1
  } else {
    try {
      const { logId, tarball } = await syncNpmMirror({ packageName, version })
      console.log(`npmmirror verified ${packageName}@${version} under pre (sync task ${logId}): ${tarball}`)
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
