import { readFile } from 'node:fs/promises'
import semver from 'semver'

export const registry = 'https://registry.npmjs.org/'

export function releaseVersion(base, stable, runNumber, published = []) {
  if (semver.valid(base) !== base || semver.prerelease(base)) {
    throw new Error(`Expected a stable base version in package.json, got ${base}`)
  }

  if (!stable) {
    if (!/^[1-9][0-9]*$/.test(runNumber)) throw new Error('Expected a positive GitHub Actions run number')
    return `${base}-pre.r${String(runNumber).padStart(3, '0')}`
  }

  const latest = published.reduce((highest, version) => {
    if (!semver.valid(version) || semver.prerelease(version)) return highest
    return highest === undefined || semver.gt(version, highest) ? version : highest
  }, undefined)

  return latest === undefined || semver.gt(base, latest) ? base : semver.inc(latest, 'patch')
}

async function publishedVersions(name) {
  const response = await fetch(new URL(encodeURIComponent(name), registry), {
    headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 404) return []
  if (!response.ok) throw new Error(`Reading published versions of ${name} failed: HTTP ${response.status}`)
  return Object.keys((await response.json()).versions)
}

if (import.meta.main) {
  const { name, version: base } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  const stable = process.env.GITHUB_REF === 'refs/heads/develop'
  const published = await publishedVersions(name)
  const version = releaseVersion(base, stable, process.env.GITHUB_RUN_NUMBER, published)
  console.log(published.includes(version) ? '' : version)
}
