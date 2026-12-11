/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const nonempty = value => typeof value === 'string' && value.trim().length > 0
const gitOptions = ['--no-replace-objects', '--no-lazy-fetch']
const modePrefixes = {
  local: 'refs/heads/',
  pr: 'refs/remotes/',
}

function git(args, allowed = [0]) {
  const run = spawnSync('git', [...gitOptions, ...args], { encoding: 'utf8' })
  if (!allowed.includes(run.status)) {
    const reason = run.error?.message || run.stderr?.trim() || `退出码 ${run.status}`
    throw new Error(`Git ${args[0]} 失败（${reason}）。请核对仓库、引用和对象后重跑。`)
  }
  return { status: run.status, value: run.stdout.trim() }
}

function resolveCommit(ref) {
  return git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).value
}

function readBranch(ref, mode) {
  const prefix = modePrefixes[mode]
  if (!ref.startsWith(prefix)) {
    throw new Error(`${mode === 'local' ? '本地' : 'PR'}模式请使用完整引用，必须以 ${prefix} 开头，收到 ${ref}`)
  }
  git(['check-ref-format', ref])
  const sha = git(['show-ref', '--verify', '--hash', ref]).value
  if (git(['symbolic-ref', '-q', ref], [0, 1]).status === 0) {
    throw new Error(`请指定实际分支，不能使用符号引用：${ref}`)
  }
  if (resolveCommit(sha) !== sha) throw new Error(`分支引用未指向提交：${ref}`)
  return sha
}

function isAncestor(older, newer) {
  return git(['merge-base', '--is-ancestor', older, newer], [0, 1]).status === 0
}

// 追溯单、核验条目和 R/L 引用的专属字段。只检查结构，不推断链接或文字的来源。
const historicalFields = new Set([
  'verification', 'snapshots', 'recheck', 'snapshot', 'method', 'observation', 'source', 'finding', 'proofDigest',
])

function checkAcceptancePurpose(record) {
  // 旧记录可省略用途。遍历整个 JSON，防止从嵌套的必需证据混入追溯材料。
  const pending = [record]
  while (pending.length) {
    const item = pending.pop()
    if (item === null || typeof item !== 'object') continue
    for (const [key, value] of Object.entries(item)) {
      const discriminator = key === 'purpose' || key === 'type' || key === 'recordType'
      if (historicalFields.has(key) || (discriminator && value === 'historical-verification')) {
        throw new Error(`发现历史追溯记录或混合证据（${key}），不能用于申请合并。`)
      }
      if (discriminator && !(key === 'purpose' && value === 'merge-acceptance')) {
        throw new Error(`未知验收记录类型（${key}），请核对合并验收格式。`)
      }
      pending.push(value)
    }
  }
}

function evidenceGaps(record, T, H) {
  const gaps = []
  if (record.review?.conclusion !== '通过') gaps.push('缺少独立评审「通过」结论，请按 4.4 复审。')
  if (!nonempty(record.review?.reference)) gaps.push('缺少独立评审记录位置。')
  if (!nonempty(record.review?.build)) gaps.push('缺少被评审的构建标识。')

  const required = record.workOrder?.requiredEvidence
  if (!Array.isArray(required) || required.length === 0 || !required.every(nonempty)) {
    gaps.push('缺少必需证据编号清单，请从原工作单和评审记录提取。')
  }

  const evidence = new Map()
  if (Array.isArray(record.evidence)) {
    for (const row of record.evidence) {
      if (!nonempty(row?.id)) {
        gaps.push('证据条目缺少编号。')
        continue
      }
      if (evidence.has(row.id)) gaps.push(`证据编号重复：${row.id}。`)
      evidence.set(row.id, row)
      if (row.result !== '通过') gaps.push(`${row.id} 的验证未通过，请复验。`)
      if (!nonempty(row.reference)) gaps.push(`${row.id} 缺少证据位置。`)
      if (row.T !== T || row.H !== H || row.build !== record.review?.build) {
        gaps.push(`${row.id} 的证据版本不匹配，请用对应 T/H 的构建复验。`)
      }
    }
  }
  if (Array.isArray(required)) {
    for (const id of new Set(required.filter(nonempty))) {
      if (!evidence.has(id)) gaps.push(`缺少必需证据：${id}。`)
    }
  }
  return gaps
}

function check(record, targetRef, taskRef, mode) {
  checkAcceptancePurpose(record)
  if (!nonempty(record?.workOrder?.original)) throw new Error('缺少原工作单，请填写 workOrder.original。')
  if (targetRef !== record.workOrder.targetRef || taskRef !== record.workOrder.taskRef) {
    throw new Error('命令中的目标或任务引用与原工作单记录不一致，请核对目标和任务归属。')
  }
  const { T, H } = record.review ?? {}
  const hashLength = { sha1: 40, sha256: 64 }[git(['rev-parse', '--show-object-format']).value]
  const fullHash = new RegExp(`^[0-9a-f]{${hashLength}}$`)
  if (!hashLength || ![T, H].every(sha => typeof sha === 'string' && fullHash.test(sha) && resolveCommit(sha) === sha)) {
    throw new Error('缺少有效的已评审 T/H，请填写完整提交 SHA 并确认对象可读。')
  }

  const target = readBranch(targetRef, mode)
  const task = readBranch(taskRef, mode)
  if (isAncestor(task, target)) {
    console.log(`已合入：目标 ${target} 已包含当前任务 ${task}，无需重复合并。`)
    if (task !== H) console.log(`任务引用另有新提交 ${task}，如需合入须重新验证和独立评审。`)
    return 2
  }
  const gaps = evidenceGaps(record, T, H)
  if (task !== H) gaps.push(`任务引用已变化（${task}），请对新提交重新验证和独立评审。`)
  if (target !== T) gaps.push(`目标引用已变化（${target}），请回到基线同步与重新验收。`)
  if (git(['rev-parse', '--is-shallow-repository']).value === 'true') {
    gaps.push('历史为浅检出，请补齐祖先链后重跑预检。')
  } else if (!isAncestor(T, H)) {
    gaps.push('已审 H 未包含已审 T，请回到基线同步与重新验收。')
  }
  if (gaps.length > 0) throw new Error(gaps.join('\n'))

  console.log(`可以申请合并（T=${T}，H=${H}）。执行前仍须取得明确授权。`)
  return 0
}

function parseArgs(args) {
  let mode = 'local'
  if (args[0] === '--local' || args[0] === '--pr') {
    mode = args.shift().slice(2)
  }
  if (args.length !== 3) {
    throw new Error('用法：npm run merge:check -- [--local|--pr] <验收记录.json> <完整目标引用> <完整任务引用>')
  }
  return { mode, file: args[0], targetRef: args[1], taskRef: args[2] }
}

try {
  const { mode, file, targetRef, taskRef } = parseArgs(process.argv.slice(2))
  process.exitCode = check(JSON.parse(readFileSync(file, 'utf8')), targetRef, taskRef, mode)
} catch (error) {
  console.error(`阻塞：${error.message}`)
  process.exitCode = 1
}
