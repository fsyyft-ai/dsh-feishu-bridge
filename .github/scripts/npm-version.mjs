/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

/**
 * 根据 Git 引用和 npm 已发布记录分配版本，并在发布时处理明确的版本冲突。
 */
import { spawnSync } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { cp, glob, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import semver from 'semver'

export const registry = 'https://registry.npmjs.org/'

const isRunId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value)
const isLocalId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const sameAttempt = (manifest, runId, localId) => localId === undefined
  ? manifest?.githubActionsRunId === runId
  : manifest?.localReleaseId === localId

/**
 * 为指定 Git 引用分配 npm 版本。分支在基础版本内递增预发布序号，正式标签发布清单中的确切版本。
 *
 * @param {string} base - 包清单中的稳定版本，例如 `0.1.1`。
 * @param {string} ref - GitHub Actions 提供的完整 Git 引用。
 * @param {Record<string, { githubActionsRunId?: string }>} published - npm 已发布清单，以版本号为键。
 * @param {string} [runId] - GitHub Actions 运行 ID，分支发布用它识别同一次运行的重跑。
 * @param {string} [localId] - 本地发布 UUID，只用于预发布。
 * @returns {{ version: string, tag: 'pre' | 'latest' } | null} 发布版本和 dist-tag。目标已发布时返回 `null`。
 * @throws {Error} 基础版本、Git 引用或运行 ID 不符合发布规则时抛出异常。
 */
export function releaseVersion(base, ref, published = {}, runId, localId) {
  if (semver.valid(base) !== base || semver.prerelease(base)) {
    throw new Error(`Expected a stable base version in package.json, got ${base}`)
  }

  if (localId !== undefined && !isLocalId(localId)) throw new Error('Expected a local release UUID')
  if (localId === undefined && ref?.startsWith('refs/tags/')) {
    if (ref !== `refs/tags/v${base}`) throw new Error(`Release tag must match package.json: expected v${base}, got ${ref}`)
    return Object.hasOwn(published, base) ? null : { version: base, tag: 'latest' }
  }

  if (localId === undefined) {
    if (!/^refs\/heads\/.+/.test(ref)) throw new Error(`Expected a branch or release tag ref, got ${ref}`)
    if (!isRunId(runId)) throw new Error('Expected a positive GitHub Actions run ID')
  }

  const prefix = `${base}-pre.r`
  let next = 1n
  for (const [version, manifest] of Object.entries(published)) {
    if (!version.startsWith(prefix) || !(isRunId(manifest?.githubActionsRunId) || isLocalId(manifest?.localReleaseId))) continue
    const suffix = version.slice(prefix.length)
    if (!/^[0-9]+$/.test(suffix)) continue
    if (sameAttempt(manifest, runId, localId)) return null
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
export async function publishRelease({ base, ref, runId, localId }, { listVersions, getVersion, publish, sleep = delay }) {
  const occupied = {}
  let retriesLeft = 2
  for (;;) {
    const release = releaseVersion(base, ref, { ...await listVersions(), ...occupied }, runId, localId)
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
      if (release.tag === 'latest' || sameAttempt(manifest, runId, localId)) return false
      if (!isRunId(manifest.githubActionsRunId) && !isLocalId(manifest.localReleaseId)) continue
      occupied[release.version] = manifest
      break
    }
  }
}

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))

function runNpm(args, options) {
  const cli = process.env.npm_execpath
  const result = spawnSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, options)
  if (result.error) throw result.error
  return result
}

function runBuild(args, cwd, env) {
  const result = runNpm(args, { cwd, env, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`npm ${args[0]} failed (${result.signal ?? result.status})`)
}

/** Stage the current checkout for prepack without changing tracked manifests. */
export async function stageRelease(root, staging, manifest, release, { runId, localId } = {}) {
  const files = ['README.md', 'LICENSE', 'src', 'tsconfig.json', 'tsconfig.client.json', '.github/scripts/minify-dist.mjs',
    ...manifest.files.filter(path => path !== 'dist/')]
  for await (const path of glob(files, { cwd: root })) await cp(join(root, path), join(staging, path), { recursive: true })
  await symlink(join(root, 'node_modules'), join(staging, 'node_modules'), 'junction')
  const provenance = release.tag !== 'pre' ? {} : localId === undefined ? { githubActionsRunId: runId } : { localReleaseId: localId }
  await writeFile(join(staging, 'package.json'), `${JSON.stringify({ ...manifest, version: release.version, ...provenance }, null, 2)}\n`)
}

async function publishPackage({ manifest, runId, localId, token, buildEnv }, release) {
  const { version, tag } = release
  const { name } = manifest
  const tempDir = await mkdtemp(join(tmpdir(), 'dsh-npm-release-'))
  const staging = join(tempDir, 'package')
  try {
    await stageRelease(projectRoot, staging, manifest, release, { runId, localId })
    runBuild(['pack', '--pack-destination', tempDir], staging, buildEnv)
    const tarball = join(tempDir, `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`)
    const auth = join(tempDir, 'publish.npmrc')
    await writeFile(auth, '//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n', { mode: 0o600 })
    const result = runNpm(['publish', tarball, '--access', 'public', '--tag', tag, '--ignore-scripts', '--registry', registry, '--userconfig', auth], {
      cwd: staging, env: { ...buildEnv, NODE_AUTH_TOKEN: token }, encoding: 'utf8',
    })
    process.stdout.write(result.stdout.replaceAll(token, '***'))
    process.stderr.write(result.stderr.replaceAll(token, '***'))
    if (result.status === 0) return
    const error = new Error(`npm publish ${name}@${version} failed (${result.signal ?? result.status})`)
    if (isVersionConflict(result.stderr)) return error
    throw error
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

async function localToken() {
  try {
    const env = parseEnv(await readFile(join(projectRoot, '.env'), 'utf8'))
    return env.NPM_TOKEN?.trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

if (import.meta.main) {
  const manifest = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'))
  const { name, version: base } = manifest
  const { GITHUB_REF: ref, GITHUB_RUN_ID: runId, NODE_AUTH_TOKEN, NPM_TOKEN, ...buildEnv } = process.env
  const [mode, ...args] = process.argv.slice(2)
  if (mode === '--publish' || mode === '--local-pre') {
    const local = mode === '--local-pre'
    const sync = local && args.length === 1 && args[0] === '--sync'
    if (args.length && !sync) throw new Error(local ? 'Usage: npm run release:pre -- [--sync]' : 'Usage: node .github/scripts/npm-version.mjs --publish')
    const token = local ? await localToken() : NODE_AUTH_TOKEN
    if (!token) throw new Error(local ? 'Fill in NPM_TOKEN in the project .env before publishing.' : 'Set the NPM_TOKEN repository secret before publishing.')
    const localId = local ? randomUUID() : undefined
    if (local) {
      runBuild(['run', 'typecheck'], projectRoot, buildEnv)
      runBuild(['test'], projectRoot, buildEnv)
    }
    let publishedVersion
    const uploaded = await publishRelease({ base, ref, runId, localId }, {
      listVersions: () => publishedVersions(name),
      getVersion: async version => {
        const manifest = await registryManifest(`${encodeURIComponent(name)}/${encodeURIComponent(version)}`)
        if (manifest?.version === version) return manifest
      },
      publish: async release => {
        publishedVersion = release.version
        return publishPackage({ manifest, runId, localId, token, buildEnv }, release)
      },
    })
    if (!uploaded) console.log('This release is already published.')
    if (local && publishedVersion) {
      console.log(`npm release: ${name}@${publishedVersion}`)
      if (sync) {
        try {
          const { syncNpmMirror } = await import('./npm-mirror.mjs')
          await syncNpmMirror({ packageName: name, version: publishedVersion })
          console.log(`Ready to install from npmmirror: ${name}@${publishedVersion}`)
        } catch (error) {
          throw new Error(`npm release exists. Retry synchronization with npm run release:sync -- ${publishedVersion}. ${error.message}`)
        }
      }
    }
  } else if (mode === '--sync') {
    const version = process.argv[3]
    const { syncNpmMirror } = await import('./npm-mirror.mjs')
    await syncNpmMirror({ packageName: name, version })
    console.log(`Ready to install from npmmirror: ${name}@${version}`)
  } else if (mode === undefined) {
    const release = releaseVersion(base, ref, await publishedVersions(name), runId)
    if (release) console.log(`${release.version} ${release.tag}`)
  } else {
    throw new Error(`Unknown release option: ${mode}`)
  }
}
