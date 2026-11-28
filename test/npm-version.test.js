import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseVersion } from '../.github/scripts/npm-version.mjs'

const base = '0.0.1'

test('non-develop pushes pad the prerelease sequence to at least three digits', () => {
  assert.equal(releaseVersion(base, false, '2'), '0.0.1-pre.r002')
  assert.equal(releaseVersion(base, false, '12'), '0.0.1-pre.r012')
  assert.equal(releaseVersion(base, false, '123', ['0.0.5']), '0.0.1-pre.r123')
  assert.equal(releaseVersion(base, false, '1000'), '0.0.1-pre.r1000')
  assert.throws(() => releaseVersion(base, false, '001'), /run number/)
  assert.throws(() => releaseVersion(base, false), /run number/)
})

test('develop starts at the base version and increments past published stable versions', () => {
  assert.equal(releaseVersion(base, true, '5', ['0.0.1-pre.1']), '0.0.1')
  assert.equal(releaseVersion(base, true, '6', ['0.0.9', '0.0.1', '0.0.10', '0.1.0-pre.2']), '0.0.11')
  assert.equal(releaseVersion('0.1.0', true, '7', ['0.0.11']), '0.1.0')
  assert.throws(() => releaseVersion('0.0.1-pre.1', true, '7'), /stable base version/)
})
