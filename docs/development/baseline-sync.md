<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 基线同步与重新验收指南

发起正式评审前，先核实并按需同步最新目标基线，再验证任务提交，最后交给独立评审者。本指南中的同步发生在任务分支。向目标分支合入属于最终放行环节。

## 核实目标与固定版本

从原始工作单或 PR 核对目标仓库和分支。记录工作单、目标分支、开工基线、最新目标 `T` 和任务提交 `H` 的完整 SHA。开工基线取开工记录。用 `git rev-parse --verify '<开工基线引用>^{commit}'` 确认提交对象。在指定任务分支上用 `git rev-parse --verify 'HEAD^{commit}'` 取得 `H`，远程 PR 还要核对 `H` 对应 PR 的待审提交。本地任务可从工作单指定的本地目标引用解析 `T`。

远程 PR 以 PR 目标仓库和分支为准，先确认远端配置指向该仓库。将 `target_remote`、`target_branch` 设为确认的远端名和分支名，再执行以下命令。`FETCH_HEAD` 应来自这次单分支抓取。若有其他抓取可能覆盖它，使用独立检出完成检查。

```sh
(
  target_ref="refs/heads/${target_branch:?请填目标分支}"
  git fetch --no-tags --refmap= "${target_remote:?请填目标远端}" "$target_ref" || exit 1
  fetched_target=$(git rev-parse --verify 'FETCH_HEAD^{commit}') || exit 1
  remote_head=$(git ls-remote --exit-code --refs "$target_remote" "$target_ref") || exit 1
  test "$remote_head" = "$(printf '%s\t%s' "$fetched_target" "$target_ref")" || exit 1
  printf 'T=%s\n' "$fetched_target"
)
```

仅在命令成功且打印 `T` 时记录该值。若抓取后远端目标再次移动，重新抓取并比对。无法取得或确认最新目标时暂停同步和验收，记录原因。

## 判断提交是否已包含

把 `T` 和 `H` 设为已确认的完整 SHA。先判断任务提交是否已在目标中，只有退出码为 `1` 才继续检查反方向。下面两段分别执行，以便捕获 Git 的原始退出码。

```sh
if git merge-base --is-ancestor "${H:?请填任务提交}" "${T:?请填目标提交}"; then
  printf 'H -> T: 0\n'
else
  printf 'H -> T: %s\n' "$?"
fi
```

```sh
if git merge-base --is-ancestor "$T" "$H"; then
  printf 'T -> H: 0\n'
else
  printf 'T -> H: %s\n' "$?"
fi
```

`0` 表示前一提交是后一提交的祖先或与其相同，`1` 表示不是。两个 SHA 不相等时也可能存在祖先关系。检查浅仓库可用 `git rev-parse --is-shallow-repository`。若浅历史可能截断祖先链，先补齐相关历史再据 `1` 作决定。

| `H` 是否已在 `T` 中 | `T` 是否已在 `H` 中 | 处理 |
| --- | --- | --- |
| `0` | 无需执行 | 记录任务提交已在目标历史中，结束同步与合入流程，避免重复合并。 |
| `1` | `0` | 任务已含最新目标，使用当前 `H`。旧验收记录若对应另一基线，按当前 `T/H` 重新验证和评审，无需生成合并提交。 |
| `1` | `1` | 由开发者把固定的最新 `T` 合入任务分支，再验收新 `H`。 |
| 任何已执行的检查返回其他退出码 | | 暂停并排查引用、提交对象和仓库状态。修复后从第一项重跑。 |

## 在任务分支同步

开发者在获授权的任务分支上核对 `git branch --show-current`、`git status --short` 和 `git rev-parse HEAD`，确认分支正确、工作区和暂存区干净、当前 HEAD 与已记录的 `H` 一致。满足条件后，在任务分支运行 `git merge "$T"`。遇到需要决定业务行为的冲突，先向需求方确认，再完成合并。即使 Git 没有报告冲突，也要追查共用处理逻辑和调用方，检查相邻行为是否仍符合原单。

合并完成后，记录任务分支 HEAD 的完整 SHA 为新 `H`，重新确认 `T` 已在新 `H` 中。任务分支上新增的冲突处理和其他实际差异都纳入验收范围。

## 重新验收与交接

1. **核对补丁。** 使用 `git diff "$T" "$H"` 审阅实际差异。按原单和共用路径在[业务测试矩阵](subsystems/README.md#业务测试矩阵)里选出变更与需保持的相邻场景，包含基线更新和冲突处理可能影响的行为。
2. **验证当前版本。** 用[场景测试命令](README.md#按场景运行自动化测试)和[仓库检查命令](README.md#本仓库的检查命令)重跑适用检查。按[真实飞书联调规则](README.md#真实飞书联调)验证受影响的路径，在[联调共用指南](feishu-integration-testing.md#确认被测构建)规定的环境中核实实际加载构建与当前 `H` 对应，记录必需场景的两端证据和缺口。
3. **独立复审。** 交给未参与实现的 Agent 按[独立评审指南](independent-review.md)复审，复用[评审结论模板](independent-review.md#评审结论模板)填写版本、场景、结果和结论。旧记录保留作为历史证据，当前结论以当前 `T/H` 为准。
4. **交给最终放行环节。** 提供原单或 PR、目标分支与开工基线、完整 `T/H`、被测构建、场景编号、验证结果与证据、独立评审结论及任何缺口。交接前再核对目标和任务的提交。如果任一版本已变化，从核实基线重新进入流程，更新对应证据和评审结论。
