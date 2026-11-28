/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

/**
 * 根据 Git 引用和 npm 已发布记录分配版本，并在发布时处理明确的版本冲突。
 */
import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import semver from 'semver'

export const registry = 'https://registry.npmjs.org/'

const isRunId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value)

/**
 * 为指定 Git 引用分配 npm 版本。分支在基础版本内递增预发布序号，正式标签发布清单中的确切版本。
 *
 * @param {string} base - 包清单中的稳定版本，例如 `0.1.1`。
 * @param {string} ref - GitHub Actions 提供的完整 Git 引用。
 * @param {Record<string, { githubActionsRunId?: string }>} published - npm 已发布清单，以版本号为键。
 * @param {string} [runId] - GitHub Actions 运行 ID，分支发布用它识别同一次运行的重跑。
 * @returns {{ version: string, tag: 'pre' | 'latest' } | null} 发布版本和 dist-tag。目标已发布时返回 `null`。
 * @throws {Error} 基础版本、Git 引用或运行 ID 不符合发布规则时抛出异常。
 */
export function releaseVersion(base, ref, published = {}, runId) {
  if (semver.valid(base) !== base || semver.prerelease(base)) {
    throw new Error(`Expected a stable base version in package.json, got ${base}`)
  }

  if (ref?.startsWith('refs/tags/')) {
    if (ref !== `refs/tags/v${base}`) throw new Error(`Release tag must match package.json: expected v${base}, got ${ref}`)
    return Object.hasOwn(published, base) ? null : { version: base, tag: 'latest' }
  }

  if (!/^refs\/heads\/.+/.test(ref)) throw new Error(`Expected a branch or release tag ref, got ${ref}`)
  if (!isRunId(runId)) throw new Error('Expected a positive GitHub Actions run ID')

  const prefix = `${base}-pre.r`
  let next = 1n
  for (const [version, manifest] of Object.entries(published)) {
    if (!version.startsWith(prefix) || !isRunId(manifest?.githubActionsRunId)) continue
    const suffix = version.slice(prefix.length)
    if (!/^[0-9]+$/.test(suffix)) continue
    if (manifest.githubActionsRunId === runId) return null
    const number = BigInt(suffix)
    if (number >= next) next = number + 1n
  }

  // 旧规则使用工作流全局序号。这些版本占用已有版本号，但不计入当前基础版本的新序列。
  let version = `${prefix}${String(next).padStart(3, '0')}`
  while (Object.hasOwn(published, version)) {
    next += 1n
    version = `${prefix}${String(next).padStart(3, '0')}`
  }
  return { version, tag: 'pre' }
}

/**
 * 读取完整的 npm 包元数据，以便取得预发布清单中的 `githubActionsRunId`。
 *
 * @param {string} name - 完整 npm 包名，包含 scope。
 * @returns {Promise<Record<string, { githubActionsRunId?: string }>>} 以版本号为键的已发布清单。包级接口返回 404 时按空记录处理。
 * @throws {Error} 请求失败、超时或返回其他 HTTP 错误时抛出异常。
 */
async function publishedVersions(name) {
  const packument = await registryManifest(encodeURIComponent(name))
  if (!packument) return {}
  if (!packument.versions || typeof packument.versions !== 'object' || Array.isArray(packument.versions)) {
    throw new Error(`npm metadata for ${name} has no version map`)
  }
  return packument.versions
}

async function registryManifest(path) {
  const response = await fetch(new URL(path, registry), {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`Reading npm metadata for ${path} failed: HTTP ${response.status}`)
  return response.json()
}

export function isVersionConflict(output) {
  return /^npm (?:error|ERR!) (?:code EPUBLISHCONFLICT\b|.*(?:you cannot publish over the previously published versions:|cannot publish over (?:an )?existing version\b))/im.test(output)
}

/** Publish returns an error for a version conflict, throws for other failures, and returns undefined on success. */
export async function publishRelease({ base, ref, runId }, { listVersions, getVersion, publish, sleep = delay }) {
  const occupied = {}
  let retriesLeft = 2
  for (;;) {
    const release = releaseVersion(base, ref, { ...await listVersions(), ...occupied }, runId)
    if (!release) return false
    const conflict = await publish(release)
    if (!conflict) return true

    for (;;) {
      if (retriesLeft === 0) throw conflict
      retriesLeft -= 1
      const seconds = randomInt(30, 121)
      console.log(`npm rejected ${release.version} as already published. Checking again in ${seconds}s.`)
      await sleep(seconds * 1000)
      const manifest = await getVersion(release.version)
      if (!manifest) continue
      if (release.tag === 'latest' || manifest.githubActionsRunId === runId) return false
      if (!isRunId(manifest.githubActionsRunId)) continue
      occupied[release.version] = manifest
      break
    }
  }
}

function publishPackage({ name, runId, tempDir, env }, { version, tag }) {
  const { NODE_AUTH_TOKEN: token, ...buildEnv } = env
  if (!token) throw new Error('Set the NPM_TOKEN repository secret before publishing.')
  if (!tempDir) throw new Error('RUNNER_TEMP is required for packing the release.')

  const runBuild = args => {
    const result = spawnSync('npm', args, { env: buildEnv, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`npm ${args[0]} failed (${result.signal ?? result.status})`)
  }
  if (tag === 'pre') {
    runBuild(['version', version, '--no-git-tag-version', '--ignore-scripts'])
    runBuild(['pkg', 'set', `githubActionsRunId=${runId}`])
  }
  runBuild(['pack', '--pack-destination', tempDir])

  const tarball = join(tempDir, `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`)
  const result = spawnSync('npm', [
    'publish', tarball, '--access', 'public', '--tag', tag, '--ignore-scripts', '--registry', registry,
  ], { env: { ...buildEnv, NODE_AUTH_TOKEN: token }, encoding: 'utf8' })
  if (result.error) throw result.error
  process.stdout.write(result.stdout.replaceAll(token, '***'))
  process.stderr.write(result.stderr.replaceAll(token, '***'))
  if (result.status === 0) return
  const error = new Error(`npm publish ${name}@${version} failed (${result.signal ?? result.status})`)
  if (isVersionConflict(result.stderr)) return error
  throw error
}

if (import.meta.main) {
  const { name, version: base } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  const { GITHUB_REF: ref, GITHUB_RUN_ID: runId, RUNNER_TEMP: tempDir } = process.env
  const [mode] = process.argv.slice(2)
  if (mode === '--publish') {
    const uploaded = await publishRelease({ base, ref, runId }, {
      listVersions: () => publishedVersions(name),
      getVersion: async version => {
        const manifest = await registryManifest(`${encodeURIComponent(name)}/${encodeURIComponent(version)}`)
        if (manifest?.version === version) return manifest
      },
      publish: release => publishPackage({ name, runId, tempDir, env: process.env }, release),
    })
    if (!uploaded) console.log('This release is already published.')
  } else if (mode === undefined) {
    const release = releaseVersion(base, ref, await publishedVersions(name), runId)
    if (release) console.log(`${release.version} ${release.tag}`)
  } else {
    throw new Error(`Unknown release option: ${mode}`)
  }
}
