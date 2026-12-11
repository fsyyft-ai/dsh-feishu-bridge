/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../.agents/scripts/check-merge.mjs', import.meta.url))
const localRefs = { target: 'refs/heads/feature/dev', task: 'refs/heads/task/stop' }
const prRefs = { target: 'refs/remotes/origin/feature/dev', task: 'refs/remotes/origin/task/stop' }
const build = 'fixture build'

function createFixture({ bare = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'merge-preflight-'))
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
  }
  const git = (args, input) => execFileSync('git', args, { cwd, env, input, encoding: 'utf8' }).trim()
  const makeTree = files => {
    const entries = Object.entries(files).map(([path, content]) => {
      const blob = git(['hash-object', '-w', '--stdin'], content)
      return `100644 blob ${blob}\t${path}`
    })
    return git(['mktree'], entries.length > 0 ? `${entries.join('\n')}\n` : '')
  }

  if (bare) {
    git(['init', '--bare', '--quiet', '--object-format=sha1'])
  } else {
    git(['init', '--quiet', '--object-format=sha1', '--initial-branch=scratch'])
  }
  const baseTree = bare ? makeTree({ 'state.txt': 'target\n', 'shared.txt': 'base\n' }) : null
  if (!bare) {
    writeFileSync(join(cwd, 'state.txt'), 'target\n')
    writeFileSync(join(cwd, 'shared.txt'), 'base\n')
    git(['add', 'state.txt', 'shared.txt'])
    git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'target'])
  }
  const T = bare ? git(['commit-tree', baseTree, '-m', 'target']) : git(['rev-parse', 'HEAD'])
  const targetNextTree = makeTree({ 'state.txt': 'target next\n', 'target-only.txt': 'target next\n' })
  const T2 = git(['commit-tree', targetNextTree, '-p', T, '-m', 'target advanced'])
  const taskTree = makeTree({
    'state.txt': 'task\n',
    'shared.txt': 'base\n',
    'task-only.txt': 'task\n',
  })
  const H = git(['commit-tree', taskTree, '-p', T, '-m', 'task'])
  const taskNextTree = makeTree({ 'state.txt': 'task next\n', 'task-only.txt': 'task next\n' })
  const H2 = git(['commit-tree', taskNextTree, '-p', H, '-m', 'task advanced'])

  function setRefs({ target = T, task = H } = {}) {
    git(['update-ref', localRefs.target, target])
    git(['update-ref', localRefs.task, task])
    git(['update-ref', prRefs.target, target])
    git(['update-ref', prRefs.task, task])
  }
  setRefs()

  return { cwd, env, git, T, H, T2, H2, setRefs }
}

function makeRecord(T, H, refs, { workOrder = {}, review = {}, evidence } = {}) {
  const defaultEvidence = [
    {
      id: 'STOP-02/自动化',
      T,
      H,
      build,
      result: '通过',
      reference: 'fixture test output',
    },
    {
      id: 'STOP-02/真实联调',
      T,
      H,
      build,
      result: '通过',
      reference: 'fixture feishu evidence',
    },
  ]
  return {
    workOrder: {
      original: 'Fixture work order',
      targetRef: refs.target,
      taskRef: refs.task,
      requiredEvidence: ['STOP-02/自动化', 'STOP-02/真实联调'],
      ...workOrder,
    },
    review: {
      T,
      H,
      build,
      conclusion: '通过',
      reference: 'fixture review',
      ...review,
    },
    evidence: evidence ?? defaultEvidence,
  }
}

function writeRecord(fixture, record, name = 'acceptance.json') {
  const common = fixture.git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const directory = join(common, 'acceptance')
  mkdirSync(directory, { recursive: true })
  const file = join(directory, name)
  writeFileSync(file, JSON.stringify(record))
  return file
}

function runCheck(fixture, file, refs, mode) {
  const args = mode ? [mode, file, refs.target, refs.task] : [file, refs.target, refs.task]
  return spawnSync(process.execPath, [script, ...args], { cwd: fixture.cwd, env: fixture.env, encoding: 'utf8' })
}

function checkRecord(fixture, record, refs, mode) {
  return runCheck(fixture, writeRecord(fixture, record), refs, mode)
}

async function runValidationCases() {
  const fixture = createFixture()
  const { T, H, T2, H2 } = fixture

  await test('read-only merge preflight', async t => {
    const record = makeRecord(T, H, localRefs)
    const check = (input, { target = T, task = H, args = [localRefs.target, localRefs.task] } = {}) => {
      fixture.setRefs({ target, task })
      const refsBefore = fixture.git(['show-ref'])
      const file = writeRecord(fixture, input)
      const run = spawnSync(process.execPath, [script, file, ...args], {
        cwd: fixture.cwd,
        env: fixture.env,
        encoding: 'utf8',
      })
      assert.ifError(run.error)
      assert.equal(fixture.git(['show-ref']), refsBefore)
      return run
    }

    await t.test('matching versions and evidence only authorize an application', () => {
      const run = check(record)
      assert.equal(run.status, 0)
      assert.match(run.stdout, /可以申请合并.*仍须取得明确授权/)
      assert.equal(run.stderr, '')
    })

    const cases = [
      ['advanced target', record, { target: T2 }, /目标引用已变化.*重新验收/],
      ['advanced task', record, { task: H2 }, /任务引用已变化.*重新验证和独立评审/],
      ['missing required evidence', { ...record, evidence: [] }, {}, /缺少必需证据：STOP-02\/自动化/],
      ['review did not pass', { ...record, review: { ...record.review, conclusion: '退回整改' } }, {}, /缺少独立评审「通过」/],
      ['validation failed', {
        ...record,
        evidence: [{ ...record.evidence[0], result: '失败' }, record.evidence[1]],
      }, {}, /STOP-02\/自动化 的验证未通过/],
      ['stale evidence', {
        ...record,
        workOrder: { ...record.workOrder, requiredEvidence: ['STOP-02/自动化'] },
        evidence: [{ ...record.evidence[0], H: H2 }],
      }, {}, /STOP-02\/自动化 的证据版本不匹配/],
      ['missing original work order', {
        ...record,
        workOrder: { ...record.workOrder, original: undefined },
      }, {}, /缺少原工作单/],
      ['missing real integration evidence', {
        ...record,
        evidence: [record.evidence[0]],
      }, {}, /缺少必需证据：STOP-02\/真实联调/],
      ['wrong branch selected', record, { args: [localRefs.task, localRefs.target] }, /引用与原工作单记录不一致/],
      ['a similarly named tag cannot stand in for a missing branch', {
        ...record,
        workOrder: { ...record.workOrder, targetRef: 'refs/heads/missing' },
      }, {
        args: ['refs/heads/missing', localRefs.task],
      }, /Git show-ref 失败/],
      ['task lacks the reviewed target', (() => {
        const next = makeRecord(T2, H, localRefs, {
          workOrder: { targetRef: localRefs.target, taskRef: localRefs.task },
          review: { T: T2, H },
          evidence: [
            { ...record.evidence[0], T: T2, H },
            { ...record.evidence[1], T: T2, H },
          ],
        })
        return next
      })(), { target: T2 }, /已审 H 未包含已审 T/],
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
      const run = check(record, { target: H, task: H })
      assert.equal(run.status, 2)
      assert.match(run.stdout, /已合入.*无需重复合并/)
      assert.doesNotMatch(run.stdout, /可以申请合并/)
    })

    await t.test('the target contains both H and the advanced task', () => {
      const run = check(record, { target: H2, task: H2 })
      assert.equal(run.status, 2)
      assert.match(run.stdout, /已合入.*无需重复合并/)
      assert.match(run.stdout, /任务引用另有新提交.*重新验证和独立评审/)
      assert.doesNotMatch(run.stdout, /可以申请合并/)
    })
  })

  await test('local and PR modes share one decision', async t => {
    const localRecord = makeRecord(T, H, localRefs)
    const prRecord = makeRecord(T, H, prRefs)
    const scenarios = [
      ['ready', localRecord, prRecord, { target: T, task: H }, 0],
      ['target advanced', localRecord, prRecord, { target: T2, task: H }, 1],
      ['task advanced', localRecord, prRecord, { target: T, task: H2 }, 1],
      ['missing independent review', {
        ...localRecord,
        review: { ...localRecord.review, conclusion: '阻塞' },
      }, {
        ...prRecord,
        review: { ...prRecord.review, conclusion: '阻塞' },
      }, { target: T, task: H }, 1],
      ['required test failed', {
        ...localRecord,
        evidence: [{ ...localRecord.evidence[0], result: '失败' }, localRecord.evidence[1]],
      }, {
        ...prRecord,
        evidence: [{ ...prRecord.evidence[0], result: '失败' }, prRecord.evidence[1]],
      }, { target: T, task: H }, 1],
      ['missing real integration evidence', {
        ...localRecord,
        evidence: [localRecord.evidence[0]],
      }, {
        ...prRecord,
        evidence: [prRecord.evidence[0]],
      }, { target: T, task: H }, 1],
      ['already contained', localRecord, prRecord, { target: H, task: H }, 2],
      ['only the old task is contained', localRecord, prRecord, { target: H, task: H2 }, 1],
      ['current task already included despite stale review', localRecord, prRecord, { target: T2, task: T }, 2],
      ['no independent conclusion', { ...localRecord, review: { ...localRecord.review, conclusion: undefined } },
        { ...prRecord, review: { ...prRecord.review, conclusion: undefined } }, { target: T, task: H }, 1],
    ]
    for (const [name, localInput, prInput, refs, expected] of scenarios) {
      await t.test(name, () => {
        fixture.setRefs(refs)
        const before = fixture.git(['show-ref'])
        const local = checkRecord(fixture, localInput, localRefs, '--local')
        assert.equal(fixture.git(['show-ref']), before)
        const pr = checkRecord(fixture, prInput, prRefs, '--pr')
        assert.equal(fixture.git(['show-ref']), before)
        assert.equal(local.status, expected)
        assert.equal(pr.status, expected)
        const normalize = run => `${run.stdout}\n${run.stderr}`.replaceAll(T, '<T>').replaceAll(H, '<H>').replaceAll(T2, '<T2>').replaceAll(H2, '<H2>')
        assert.equal(normalize(local), normalize(pr))
      })
    }
  })

  await test('local and PR modes reject references from the other namespace', () => {
    const local = checkRecord(fixture, makeRecord(T, H, prRefs), prRefs, '--local')
    assert.equal(local.status, 1)
    assert.match(local.stderr, /本地模式请使用完整引用/)
    const pr = checkRecord(fixture, makeRecord(T, H, localRefs), localRefs, '--pr')
    assert.equal(pr.status, 1)
    assert.match(pr.stderr, /PR模式请使用完整引用/)
  })

  await test('legacy local reference form stays compatible', () => {
    fixture.setRefs()
    const run = checkRecord(fixture, makeRecord(T, H, localRefs), localRefs)
    assert.equal(run.status, 0)
  })

  await test('implicit local mode rejects mixed references', () => {
    const refs = { target: localRefs.target, task: prRefs.task }
    const run = checkRecord(fixture, makeRecord(T, H, refs), refs)
    assert.equal(run.status, 1)
    assert.match(run.stderr, /本地模式.*refs\/heads\//)
  })
}

await runValidationCases()

test('merge record purpose is checked in both modes', async t => {
  const fixture = createFixture()
  const { T, H } = fixture
  const history = 'historical-verification'
  const acceptance = 'merge-acceptance'
  const blocked = /阻塞：.*追溯.*不能用于申请合并/
  const unknown = /阻塞：.*未知.*类型/
  // 从可放行的同一版本出发，每个反例只改变一处，避免被无关的缺证校验挡住。
  const cases = [
    ['explicit acceptance', { purpose: acceptance }, { lessonIds: ['L000001'] }, 0, /可以申请合并/],
    ['historical record with valid review and evidence', { purpose: history }, {}, 1, blocked],
    ['historical required row', { purpose: acceptance }, { purpose: history }, 1, blocked],
    ['nested historical record', {}, { attachments: [{ recordType: history }] }, 1, blocked],
    ['historical metadata in review', { review: { type: history } }, {}, 1, blocked],
    ['unknown purpose', { purpose: null }, {}, 1, unknown],
    ['unknown type with valid purpose', { purpose: acceptance, type: 'future' }, {}, 1, unknown],
    ['unknown row recordType', {}, { recordType: 'future' }, 1, unknown],
    ['missing required row', { purpose: acceptance }, null, 1, /缺少必需证据：STOP-02\/真实联调/],
  ]
  for (const key of ['verification', 'snapshots', 'recheck']) {
    cases.push([`unmarked record with ${key}`, { [key]: {} }, {}, 1, blocked])
  }
  for (const key of ['snapshot', 'method', 'source', 'observation', 'finding', 'proofDigest']) {
    cases.push([`unmarked required row with ${key}`, {}, { details: [{ [key]: null }] }, 1, blocked])
  }
  const before = fixture.git(['show-ref'])
  for (const [name, fields, row, expected, reason] of cases) {
    await t.test(name, () => {
      for (const [mode, refs] of [['--local', localRefs], ['--pr', prRefs]]) {
        const record = makeRecord(T, H, refs)
        Object.assign(record, fields, { review: { ...record.review, ...fields.review } })
        if (row) Object.assign(record.evidence[1], row)
        else record.evidence.pop()
        const run = checkRecord(fixture, record, refs, mode)
        assert.equal(run.status, expected, `${mode} ${run.stdout} ${run.stderr}`)
        assert.match(expected ? run.stderr : run.stdout, reason)
        assert.equal(expected ? run.stdout : run.stderr, '')
      }
    })
  }
  assert.equal(fixture.git(['show-ref']), before)
})

test('local merge drill uses only Git references and a local record', () => {
  const fixture = createFixture({ bare: false })
  const { T, H } = fixture
  fixture.setRefs()
  const record = makeRecord(T, H, localRefs)
  const recordFile = writeRecord(fixture, record, 'drill.json')
  const recordBefore = readFileSync(recordFile, 'utf8')
  const hashesBefore = fixture.git(['show-ref'])
  assert.equal(fixture.git(['remote']), '')
  assert.equal(fixture.git(['status', '--porcelain']), '')
  assert.match(recordFile, /\/\.git\/acceptance\/drill\.json$/)
  assert.equal(fixture.git(['ls-tree', '-r', '--name-only', H]).split('\n').includes('acceptance'), false)

  const preflight = runCheck(fixture, recordFile, localRefs, '--local')
  assert.equal(preflight.status, 0)
  assert.match(preflight.stdout, /可以申请合并.*仍须取得明确授权/)
  assert.equal(fixture.git(['show-ref']), hashesBefore)
  assert.equal(readFileSync(recordFile, 'utf8'), recordBefore)

  const M = fixture.git(['commit-tree', `${H}^{tree}`, '-p', T, '-p', H, '-m', 'Merge reviewed task'])
  fixture.git([
    'update-ref',
    '--stdin',
  ], `verify ${localRefs.task} ${H}\nupdate ${localRefs.target} ${M} ${T}\n`)

  assert.equal(fixture.git(['rev-parse', localRefs.target]), M)
  assert.equal(fixture.git(['show', '-s', '--format=%P', M]), `${T} ${H}`)
  assert.equal(fixture.git(['rev-parse', `${M}^{tree}`]), fixture.git(['rev-parse', `${H}^{tree}`]))
  assert.equal(fixture.git(['rev-parse', localRefs.task]), H)
  assert.equal(fixture.git(['status', '--porcelain']), '')
  assert.equal(readFileSync(recordFile, 'utf8'), recordBefore)

  const commitsBefore = fixture.git(['rev-list', '--all', '--count'])
  const repeated = runCheck(fixture, recordFile, localRefs, '--local')
  assert.equal(repeated.status, 2)
  assert.match(repeated.stdout, /已合入.*无需重复合并/)
  assert.equal(fixture.git(['rev-parse', localRefs.target]), M)
  assert.equal(fixture.git(['rev-list', '--all', '--count']), commitsBefore)
  assert.equal(readFileSync(recordFile, 'utf8'), recordBefore)
})

test('a target changed after preflight is rejected without rewriting it', () => {
  const fixture = createFixture()
  const { T, H, T2 } = fixture
  fixture.setRefs()
  const record = makeRecord(T, H, localRefs)
  const recordFile = writeRecord(fixture, record)
  const preflight = runCheck(fixture, recordFile, localRefs, '--local')
  assert.equal(preflight.status, 0)

  fixture.git(['update-ref', localRefs.target, T2])
  const rerun = runCheck(fixture, recordFile, localRefs, '--local')
  assert.equal(rerun.status, 1)
  assert.match(rerun.stderr, /目标引用已变化.*重新验收/)
  assert.equal(fixture.git(['rev-parse', localRefs.target]), T2)

  const M = fixture.git(['commit-tree', `${H}^{tree}`, '-p', T, '-p', H, '-m', 'Merge reviewed task'])
  const update = spawnSync('git', ['update-ref', '--stdin'], {
    cwd: fixture.cwd,
    env: fixture.env,
    input: `verify ${localRefs.task} ${H}\nupdate ${localRefs.target} ${M} ${T}\n`,
    encoding: 'utf8',
  })
  assert.notEqual(update.status, 0)
  assert.equal(fixture.git(['rev-parse', localRefs.target]), T2)
  assert.equal(fixture.git(['rev-parse', localRefs.task]), H)
})

test('a task changed after preflight aborts the entire reference transaction', () => {
  const fixture = createFixture()
  const { T, H, H2 } = fixture
  assert.equal(checkRecord(fixture, makeRecord(T, H, localRefs), localRefs, '--local').status, 0)
  const M = fixture.git(['commit-tree', `${H}^{tree}`, '-p', T, '-p', H, '-m', 'Merge reviewed task'])
  fixture.git(['update-ref', localRefs.task, H2])
  const result = spawnSync('git', ['update-ref', '--stdin'], {
    cwd: fixture.cwd, env: fixture.env, encoding: 'utf8',
    input: `verify ${localRefs.task} ${H}\nupdate ${localRefs.target} ${M} ${T}\n`,
  })
  assert.ifError(result.error)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /refs\/heads\/task\/stop/)
  assert.equal(fixture.git(['rev-parse', localRefs.target]), T)
  assert.equal(fixture.git(['rev-parse', localRefs.task]), H2)
})
