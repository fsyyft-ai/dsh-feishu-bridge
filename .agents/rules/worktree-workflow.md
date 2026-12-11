<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# Git worktree 工作流

## 1. 确认工作单

以用户原始工作单或关联 Issue 为准，开工前明确要做什么、不做什么和如何验收。用户直接给出的工作单即可作为依据，无需另建 Issue。AI 拟写的提交标题只概括补丁，不能代替原始工作单。

## 2. 隔离工作

每张会修改仓库的工作单使用一个专属 Git worktree 和分支，单 Agent 执行也一样。新任务先用 `git status --short` 和 `git worktree list` 确认现状，记录任务分支起点的提交 SHA 作为基线。保留原工作目录的未提交改动，只在任务 worktree 内修改和提交。无法创建 worktree 时，说明原因并停止。

继续同一张工作单时，复用该 worktree 和分支。该工作单的所有提交都在同一个 worktree 完成，并沿用开工时记录的基线。

## 3. 提交前检查

只暂存本工作单的改动，运行 `git diff --cached` 阅读暂存补丁。逐项对照原始工作单，检查是否有遗漏、无关改动或未经确认的行为变化。发现必须扩大范围时，先向用户确认，再修改范围外的内容。

## 4. 提交后、推送前自查

1. 先运行 `git show --stat HEAD` 核对本次提交的文件清单，再运行 `git show HEAD` 阅读实际补丁。
2. 一张工作单有多个提交时，再运行 `git diff <基线SHA> HEAD` 阅读整单改动。
3. 对照原始工作单的范围和验收标准，用实际补丁和验证结果判断是否完成。检查工作区是否还留有应属于本单的改动。发现不符时暂停推送，先修正，再重复检查，全部符合后才可推送。
