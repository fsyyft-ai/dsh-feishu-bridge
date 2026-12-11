/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../.agents/scripts/check-merge.mjs', import.meta.url))
const targetRef = 'refs/heads/target'
const taskRef = 'refs/heads/task'

test('read-only merge preflight', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'merge-preflight-'))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.com' }
  const git = (args, input) => execFileSync('git', args, { cwd, env, input, encoding: 'utf8' }).trim()
  git(['init', '--bare', '--quiet', '--object-format=sha1'])
  const tree = git(['mktree'], '')
  const T = git(['commit-tree', tree, '-m', 'target'])
  const H = git(['commit-tree', tree, '-p', T, '-m', 'task'])
  const advancedTarget = git(['commit-tree', tree, '-p', T, '-m', 'new target'])
  const advancedTask = git(['commit-tree', tree, '-p', H, '-m', 'new task'])
  const missingBranch = 'refs/heads/missing'
  git(['update-ref', `refs/tags/${missingBranch}`, T])
  const build = 'fixture build'
  const record = {
    workOrder: { original: 'Fixture work order', targetRef, taskRef, requiredEvidence: ['STOP-02'] },
    review: { T, H, build, conclusion: '通过', reference: 'fixture review' },
    evidence: [{ id: 'STOP-02', T, H, build, result: '通过', reference: 'fixture evidence' }],
  }

  function check(input, { target = T, task = H, args = [targetRef, taskRef] } = {}) {
    git(['update-ref', targetRef, target])
    git(['update-ref', taskRef, task])
    const refsBefore = git(['show-ref'])
    const file = join(cwd, 'acceptance.json')
    writeFileSync(file, JSON.stringify(input))
    const run = spawnSync(process.execPath, [script, file, ...args], { cwd, env, encoding: 'utf8' })
    assert.ifError(run.error)
    assert.equal(git(['show-ref']), refsBefore)
    return run
  }

  await t.test('matching versions and evidence only authorize an application', () => {
    const run = check(record)
    assert.equal(run.status, 0)
    assert.match(run.stdout, /可以申请合并.*仍须取得明确授权/)
    assert.equal(run.stderr, '')
  })

  const cases = [
    ['advanced target', record, { target: advancedTarget }, /目标引用已变化.*重新验收/],
    ['advanced task', record, { task: advancedTask }, /任务引用已变化.*重新验证和独立评审/],
    ['missing required evidence', { ...record, evidence: [] }, {}, /缺少必需证据：STOP-02/],
    ['review did not pass', { ...record, review: { ...record.review, conclusion: '退回整改' } }, {}, /缺少独立评审「通过」/],
    ['validation failed', { ...record, evidence: [{ ...record.evidence[0], result: '失败' }] }, {}, /STOP-02 的验证未通过/],
    ['stale evidence', { ...record, evidence: [{ ...record.evidence[0], H: advancedTask }] }, {}, /STOP-02 的证据版本不匹配/],
    ['missing original work order', { ...record, workOrder: undefined }, {}, /缺少原工作单/],
    ['wrong branch selected', record, { args: [taskRef, targetRef] }, /引用与原工作单记录不一致/],
    ['a similarly named tag cannot stand in for a missing branch', {
      ...record, workOrder: { ...record.workOrder, targetRef: missingBranch },
    }, { args: [missingBranch, taskRef] }, /Git show-ref 失败/],
    ['task lacks the reviewed target', {
      ...record,
      review: { ...record.review, T: advancedTarget },
      evidence: [{ ...record.evidence[0], T: advancedTarget }],
    }, { target: advancedTarget }, /已审 H 未包含已审 T/],
  ]
  for (const [name, input, refs, message] of cases) {
    await t.test(name, () => {
      const run = check(input, refs)
      assert.equal(run.status, 1)
      assert.match(run.stderr, message)
      assert.doesNotMatch(run.stdout, /可以申请合并/)
    })
  }

  await t.test('the target already contains H', () => {
    const run = check(record, { target: advancedTask, task: advancedTask })
    assert.equal(run.status, 2)
    assert.match(run.stdout, /已合入.*无需重复合并/)
    assert.match(run.stdout, /任务引用另有新提交.*重新验证和独立评审/)
    assert.doesNotMatch(run.stdout, /可以申请合并/)
  })
})
