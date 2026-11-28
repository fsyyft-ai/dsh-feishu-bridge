/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

/**
 * 根据 Git 引用和 npm 已发布记录决定版本及 dist-tag，并等待新版本的元数据可见。
 * 版本分配可独立测试。仅直接运行脚本时读取 GitHub Actions 环境和远端 registry。
 */
import { readFile } from 'node:fs/promises'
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
  const response = await fetch(new URL(encodeURIComponent(name), registry), {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 404) return {}
  if (!response.ok) throw new Error(`Reading published versions of ${name} failed: HTTP ${response.status}`)
  return (await response.json()).versions
}

/**
 * 等待 npm 包级元数据包含本次发布，避免队列中的下一个任务读取旧记录并分配重复序号。
 * 预发布版还会核对运行 ID。此处只确认元数据，归档可能稍后才可下载。
 *
 * @param {string} name - 完整 npm 包名，包含 scope。
 * @param {string} version - 本次上传的确切版本。
 * @param {'pre' | 'latest'} tag - 本次发布时使用的 npm dist-tag。
 * @param {string} [runId] - 预发布版清单中应出现的运行 ID。
 * @returns {Promise<void>} 版本元数据可见后完成。
 * @throws {Error} 五分钟的轮询窗口内仍未确认时抛出异常。
 */
async function waitForVersion(name, version, tag, runId) {
  const deadline = Date.now() + 5 * 60_000
  let lastError
  while (Date.now() < deadline) {
    try {
      const versions = await publishedVersions(name)
      if (Object.hasOwn(versions, version) && (tag === 'latest' || versions[version].githubActionsRunId === runId)) {
        console.log(`${name}@${version} is visible in the npm package metadata`)
        return
      }
      lastError = undefined
    } catch (error) {
      lastError = error
    }
    if (Date.now() < deadline) await delay(10_000)
  }
  throw new Error(`${name}@${version} did not become visible in the npm package metadata within five minutes`, { cause: lastError })
}

// 默认向工作流输出“版本号 dist-tag”。`--wait` 模式在上传结束后确认元数据。
if (import.meta.main) {
  const { name, version: base } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  const runId = process.env.GITHUB_RUN_ID
  const [mode, version, tag] = process.argv.slice(2)
  if (mode === '--wait') {
    await waitForVersion(name, version, tag, runId)
  } else {
    const release = releaseVersion(base, process.env.GITHUB_REF, await publishedVersions(name), runId)
    if (release) console.log(`${release.version} ${release.tag}`)
  }
}
