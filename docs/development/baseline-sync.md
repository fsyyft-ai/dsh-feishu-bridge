<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 基线同步与重新验收指南

发起正式评审前，先核实并按需同步最新目标基线，再验证任务提交，最后交给独立评审者。本指南中的同步发生在任务分支。向目标分支合入任务成果属于最终放行环节，只在最终放行时执行。

**统一触发范围。** 只要准备把一个任务分支合入目标分支，无论目标是本地分支、远端跟踪分支，还是通过 PR 合入，都使用本指南同一套基线同步、验证、独立评审、最终预检和授权后合并规则。本地入口读取显式指定的 `refs/heads/...` 和本地验收记录；PR 入口读取对应的 `refs/remotes/...` 远端跟踪引用和评审记录，两者共用同一判定，不因没有 PR 或使用本地分支而跳过任何验收。只有把最新目标 `T` 同步进任务分支时，才属于基线同步，不触发最终合入；把任务成果合入目标分支只在最终放行环节发生。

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

**PR 引用准备只适用于远程交付。** 上面的单次抓取只用于确认目标。每次预检前，核对 PR 当前的目标仓库、分支、源仓库和头分支，以及两端完整 SHA。下面以目标 `origin/feature/dev`、源 `origin/task/stop` 为例，将 `T`、`H` 设为刚核实的提交。跨仓库 PR 要把 `source_remote` 换成已核实的 fork 远端名，并在记录和命令中同步改用该远端的跟踪引用。抓取会更新本地跟踪引用，属于预检前的准备工作。

```sh
(
  set -eu
  source_remote=origin
  git fetch --no-tags --refmap= origin refs/heads/feature/dev:refs/remotes/origin/feature/dev
  git fetch --no-tags --refmap= "$source_remote" "refs/heads/task/stop:refs/remotes/$source_remote/task/stop"
  target=$(git show-ref --verify --hash refs/remotes/origin/feature/dev)
  task=$(git show-ref --verify --hash "refs/remotes/$source_remote/task/stop")
  test "$target" = "${T:?请填目标提交}"
  test "$task" = "${H:?请填头提交}"
)
```

任一步失败或 PR 已变化就停止，重新确认版本并按需复验。`--pr` 只读取本机跟踪引用，无法确认线上 PR 是否存在、归属或是否仍为最新版本。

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

开发者在获授权的任务分支上核对 `git branch --show-current`、`git status --short` 和 `git rev-parse HEAD`，确认分支正确、工作区和暂存区干净、当前 HEAD 与已记录的 `H` 一致。

上表判定需要同步时，采用 Agent worktree 流程的任务在第一次用户核对通过后运行 `git merge --no-ff --edit "$T"`，在提交说明中写明基线带来的实际变化。其他流程可运行 `git merge "$T"`。遇到需要决定业务行为的冲突，先向需求方确认，再完成合并。即使 Git 没有报告冲突，也要追查共用处理逻辑和调用方，检查相邻行为是否仍符合原单。

合并完成后，记录任务分支 HEAD 的完整 SHA 为新 `H`，重新确认 `T` 已在新 `H` 中。任务分支上新增的冲突处理和其他实际差异都纳入验收范围。

## 重新验收与交接

1. **核对补丁。** 使用 `git diff "$T" "$H"` 审阅实际差异。按原单和共用路径在[业务测试矩阵](subsystems/README.md#业务测试矩阵)里选出变更与需保持的相邻场景，包含基线更新和冲突处理可能影响的行为。
2. **验证当前版本。** 用[场景测试命令](README.md#按场景运行自动化测试)和[仓库检查命令](README.md#本仓库的检查命令)重跑适用检查。按[真实飞书联调规则](README.md#真实飞书联调)验证受影响的路径，在[联调共用指南](feishu-integration-testing.md#确认被测构建)规定的环境中核实实际加载构建与当前 `H` 对应，记录必需场景的两端证据和缺口。
3. **独立复审。** 交给未参与实现的 Agent 按[独立评审指南](independent-review.md)复审，复用[评审结论模板](independent-review.md#评审结论模板)填写版本、场景、结果和结论。没有远端 CI 记录时，在本地执行仓库规定的等效检查。已有证据仅在版本、构建和验证范围匹配且可复核时复用。未运行的必需项记为阻塞，列明场景或检查名称。
4. **交给最终放行环节。** 提供原单或 PR、目标分支与开工基线、完整 `T/H`、被测构建、场景编号、验证结果与证据、独立评审结论及任何缺口。按[最终合并预检](#最终合并预检)核对目标和任务的提交。如果任一版本已变化，从核实基线重新进入流程，更新对应证据和评审结论。

## 本地验收记录与证据入口

本地验收记录保存在仓库公共 Git 目录的 `acceptance/` 下，不放在任务提交 `H` 的工作树中，也不写入任何分支。多个 worktree 共用这个目录，记录可跨会话复查；写入评审结果不会改变已审提交 `H`、目标引用或任务引用。它是本地文件，不会随 clone 或 push 传播；需要异地复用时另行复制并说明来源，旧版本记录保留。先在仓库根目录定位并创建目录：

```sh
record_dir="$(git rev-parse --path-format=absolute --git-common-dir)/acceptance"
mkdir -p "$record_dir"
printf '%s\n' "$record_dir"
```

**生成。** 独立评审者按[评审结论模板](independent-review.md#评审结论模板)给出结论后，交接人从原始工作单、最新确认意见、独立评审记录和本次执行证据整理一个 JSON 文件，用文本编辑器保存为 `$record_dir/<可辨认名称>.json`。名称可使用工作单号、场景编号和 `H` 短 SHA，例如 `4-7-STOP-02-<H12>.json`。不得为了放入记录而修改或重新提交 `H`；版本变化时新建记录，旧记录保留。记录至少包含：

- `workOrder.original`：原始工作单原文或可核对出处，并记录最新确认意见（可放在本字段或独立评审记录中）。
- `workOrder.targetRef`、`workOrder.taskRef`：本次实际核对的完整引用。本地模式用 `refs/heads/...`，PR 模式用 `refs/remotes/...`；同一内容要在两种模式复核时，分别填写与模式一致的引用。
- `review.T`、`review.H` 为目标提交和任务提交的完整 SHA（SHA-1 为 40 位，SHA-256 为 64 位）。`review.build` 为被测构建标识，`review.reference` 指向独立评审核实记录。
- `review.conclusion`：独立评审结论，只有 `通过` 才能作为放行证据。
- `workOrder.requiredEvidence`：原单、业务测试矩阵和独立评审确认的全部必需证据编号。场景证据统一写成 `<场景编号>/自动化`、`<场景编号>/真实联调`；需要两类时分别列出。矩阵标明只能真实联调的场景，必须列出真实联调证据，不能用模拟、单测或构建代替；确实不适用时才在独立评审中写明理由且不列该项。非场景检查可使用检查名称，如 `全量测试`、`文档链接`。
- `evidence`：与必需编号对应（允许多条同类证据，但编号不可重复）的行，包含 `id`、`T`、`H`、`build`、`result`、`reference`。`result` 只写本次实际结果；缺失或未执行的不能写 `通过`，缺少必需证据会被预检阻塞。纯文档验收的构建可写 `纯文档检查` 并在独立评审说明。

### 追溯材料不得用于合并

`T/H` 仅表示本次真实目标和任务提交。早期历史的[追溯核验单](retrospectives/progress.md#历史追溯核验)与合并验收共用本地目录，分别存放。不能从合并父提交拼造 `T/H`，不能将追溯材料列为必需证据。

`--local` 和 `--pr` 共用[用途检查](../../.agents/scripts/check-merge.mjs)。合法旧格式可省略 `purpose`，显式声明时只接受 `merge-acceptance`。两种模式均拒绝 `historical-verification`、未知类型或混合格式，包括嵌入证据行的追溯专属字段。阻塞返回 `1`。正常记录仍按[最终合并预检](#最终合并预检)处理。脚本检查声明和结构，无法从一段普通文字或非空链接判定其来源、内容真伪和是否挪用了追溯结论。交接人和独立评审者须核对原件。

### 经验教训核查

在上述同一份验收 JSON 中填写 `workOrder.id` 与 `lessonChecks`。沿用原始工作单或 Issue 的稳定标识，跨开发、提交前、复验、独立评审及不同提交保持一致。按[经验教训核查](README.md#经验教训核查)选择和扩查，按[统计与核查输入](retrospectives/progress.md#统计与核查输入)核对计数。不开第二份验收文档。

- `mode` 填 `普通` 或 `严格`。在 `basis` 写明模式依据、复杂度、关键入口、补丁与调用方、检索条件、候选及选取理由，保留抽样参数、轮换依据、扩查结果或严格模式下的全库阅读范围。列出排除理由、未读或待核编号、所缺证据及下一步。无匹配时解释查询范围并保留空 `entries`。索引异常不能写成无匹配。
- `entries` 按阶段追加。每行用唯一 `id` 标识一次动作，`stage` 填 `开发`、`提交前`、`复验` 或 `独立评审`。`lessonIds` 列出该动作实际覆盖的所有 L 编号，去重但不遗漏。`action` 写输入、操作和可观察判据，`reference` 指向可复核的脱敏材料，`checkedAt` 填当次记录日期 `YYYY-MM-DD`。保留每次失败和后续复验，不能用最终结果覆盖旧记录。
- 每行 `T`、`H` 用当时的完整 SHA，`build` 用对应构建。历史版本可与最终 `review` 不同，不能借用最终版本补填。尚无固定版本或无法确认构建时，在 `basis` 留下缺口，待核实后再登记。`仅读取`、`未验证`、`跳过` 不计实际核查。实际 `失败` 和 `通过` 均保留证据，同一工作单对同一 L 只计一次核查。失败不能据此记为通过。
- 当前版本的必测项仍须按原规则填写 `workOrder.requiredEvidence` 和顶层 `evidence`，可与上述动作引用同一份输出。历史核查行不替代放行证据。未纳入正式规范的建议不自动成为合并门槛，发现实际回归时按原有验收规则处理。

以下脱敏示例展示同一工作单的阅读、失败、整改后复验及独立评审，编号、SHA、构建及位置均为示意。

```json
{
  "workOrder": {
    "id": "WO-4.7",
    "original": "工作单 4.7 原文或出处；最新确认意见……",
    "targetRef": "refs/heads/feature/dev",
    "taskRef": "refs/heads/task/stop",
    "requiredEvidence": ["STOP-02/自动化", "STOP-02/真实联调"]
  },
  "review": {
    "T": "1111111111111111111111111111111111111111",
    "H": "2222222222222222222222222222222222222222",
    "build": "review-build-01",
    "conclusion": "通过",
    "reference": "<record_dir>/4-7-STOP-02-review.md"
  },
  "lessonChecks": {
    "mode": "普通",
    "basis": "用户未指定严格模式。停止和跟进共用结束事件，跨入口异步变更。按轮次、停止和跟进检索，补丁复查确认 L000001 为同路径回归必查，唯一候选，无剩余抽样项。失败后扩查跟进入口，复验关闭缺口。",
    "entries": [
      {
        "id": "read-01", "lessonIds": ["L000001"], "stage": "开发",
        "action": "阅读结束事件教训，识别旧轮次延迟到达的条件",
        "T": "1111111111111111111111111111111111111111",
        "H": "3333333333333333333333333333333333333333",
        "build": "dev-build-00", "result": "仅读取",
        "reference": "设计记录第 2 项", "checkedAt": "2026-12-10"
      },
      {
        "id": "before-01", "lessonIds": ["L000001"], "stage": "提交前",
        "action": "B 启动后注入 A 的结束事件，断言 B 仍在运行",
        "T": "1111111111111111111111111111111111111111",
        "H": "3333333333333333333333333333333333333333",
        "build": "dev-build-00", "result": "失败",
        "reference": "旧构建回放第 3 项，B 被提前结束", "checkedAt": "2026-12-10"
      },
      {
        "id": "retest-01", "lessonIds": ["L000001"], "stage": "复验",
        "action": "用相同输入复跑，断言 B 持续运行且跟进未提前停止",
        "T": "1111111111111111111111111111111111111111",
        "H": "2222222222222222222222222222222222222222",
        "build": "review-build-01", "result": "通过",
        "reference": "修正后回放第 3、4 项", "checkedAt": "2026-12-11"
      },
      {
        "id": "review-01", "lessonIds": ["L000001"], "stage": "独立评审",
        "action": "独立复跑 A、B 交错场景，确认仅 B 的结束事件可结算 B",
        "T": "1111111111111111111111111111111111111111",
        "H": "2222222222222222222222222222222222222222",
        "build": "review-build-01", "result": "通过",
        "reference": "独立评审记录第 5 项及断言输出", "checkedAt": "2026-12-12"
      }
    ]
  },
  "evidence": [
    {
      "id": "STOP-02/自动化",
      "T": "1111111111111111111111111111111111111111",
      "H": "2222222222222222222222222222222222222222",
      "build": "review-build-01",
      "result": "通过",
      "reference": "本次定向与全量测试输出位置"
    },
    {
      "id": "STOP-02/真实联调",
      "T": "1111111111111111111111111111111111111111",
      "H": "2222222222222222222222222222222222222222",
      "build": "review-build-01",
      "result": "通过",
      "reference": "本次真实飞书与 DSH 两端证据位置"
    }
  ]
}
```

**读取。** 预检显式接收记录路径和两个引用，不读取 PR 编号或 GitHub 登录信息，也不联网：

```sh
record_dir="$(git rev-parse --path-format=absolute --git-common-dir)/acceptance"
local_record="$record_dir/4-7-STOP-02-local.json"
pr_record="$record_dir/4-7-STOP-02-pr.json"
npm run merge:check -- --local "$local_record" refs/heads/feature/dev refs/heads/task/stop
npm run merge:check -- --pr "$pr_record" refs/remotes/origin/feature/dev refs/remotes/origin/task/stop
```

两条命令按交付方式任选其一。本地模式只接受 `refs/heads/...`，省略模式沿用本地模式。PR 模式只接受 `refs/remotes/...`。记录里的 `workOrder.targetRef`、`taskRef` 必须与命令引用完全一致。相同 `T/H`、构建、证据和独立评审结论得到相同退出码。必需证据清单是否列全由独立评审者确认。

## 最终合并预检

从仓库根目录运行以下命令，显式指定模式和实际的完整引用。预检独立读取本地分支或已准备好的远端跟踪引用、提交对象和祖先关系。用于远程 PR 时，先按[核实目标与固定版本](#核实目标与固定版本)从 PR 的目标仓库和源仓库确认最新目标与头提交，并在预检前准备能对应这两笔提交的 `refs/remotes/...` 引用；任一引用无法核实时暂停。预检本身只读，不联网、不抓取、不切换分支、不提交、不清理、不合并；运行后仍需在执行合并的一侧防止引用变化。

```sh
npm run merge:check -- --local /path/to/local-acceptance.json refs/heads/feature/dev refs/heads/task/stop
npm run merge:check -- --pr /path/to/pr-acceptance.json refs/remotes/origin/feature/dev refs/remotes/origin/task/stop
```

记录结构、证据编号约定、生成方法、保存位置和读取方式见[本地验收记录与证据入口](#本地验收记录与证据入口)。预检核对 `workOrder` 的两个引用、`review.T/H` 与当前提交对象、独立评审结论，以及 `requiredEvidence` 和实际 `evidence` 的版本、构建、结果、引用；它不会自动推断未声明为必需的证据。

| 退出码 | 结论与处理 |
| --- | --- |
| `0` | **可以申请合并**。提交、评审和证据记录匹配。取得明确授权后，方可进入实际合并。 |
| `1` | **阻塞**。按报告补齐评审或必需证据。目标变化或 `H` 未包含 `T` 时，回到[基线同步和重新验收](#核实目标与固定版本)。任务引用变化时，对新提交重新验证和独立评审。 |
| `2` | **已合入**。目标已包含当前任务引用的提交，结束本次合并流程。仅包含旧 `H` 且任务已前进时返回 `1`，须重新验证和独立评审。 |

独立评审者确认工作单归属、必需清单是否完整、证据是否充分，以及证据所述构建是否确由 `H` 生成。预检只检查输入声明、版本对应和 Git 事实；CI 通过只是验证记录的一部分。`node --test test/merge-check.test.js` 覆盖本地与 PR 同组数据、模式边界、隔离仓库演练、重复合入和预检后目标变化。

## 获授权后的合并

**授权与执行前核对。** 只有明确获得本次本地合并授权后，才可执行下面的实际合并；该授权不等于推送、发布或清理授权。开始前确认原工作单、目标分支、任务分支和记录归属无歧义，当前工作区没有可能被带入本次合并的未确认变动。存在缺项、疑似带入的改动或无法确认目标时停止并报告，不猜测分支，不清理用户改动。执行合并前重新运行预检；报告 `1` 时补齐缺项或重新验收，报告 `2` 时停止并报告已包含，均不执行新的合并。

**本地目标。** 对明确要求生成合并提交的任务，用固定 `H` 和 `T`，并保持父顺序为 `T`、`H`。已确认 `T` 是 `H` 的祖先时，可在有权更新的本地裸仓库或未检出目标分支的仓库中，以 `git commit-tree "${H}^{tree}" -p "$T" -p "$H" -m "$merge_message"` 准备候选提交 `M`。若任务引用和目标引用均在该仓库，用同一笔 `git update-ref --stdin` 事务提交 `verify <任务引用> <H>` 与 `update <目标引用> <M> <T>`。Git 在更新时持锁并校验旧值，任一不符则整笔事务失败，回到预检。仅在目标未被任何工作区检出、且该操作符合仓库既有审批及钩子规则时使用此方式；可用 `git worktree list --porcelain` 核对目标是否已被检出。无法使用带旧值校验的更新或同等有效的互斥机制时，暂停操作。事前读两次 SHA 仍可能遇到检查后的变动。下面给出可在满足条件时执行的本地步骤；`T`、`H` 必须填记录中的已审完整 SHA，不能用执行前重新 `rev-parse` 的结果替代：

执行下例前设置 `merge_title` 和 `merge_body`。标题概括本单实际功能或修复，正文说明行为变化、必要的冲突处理、工作单依据、验证结果与边界。分支引用和记录路径替换为本单实际值。

```sh
(
  set -eu
  T='<已审 T 的完整 SHA>'
  H='<已审 H 的完整 SHA>'
  target_ref='refs/heads/feature/dev'
  task_ref='refs/heads/task/stop'
  record='/path/to/local-acceptance.json'

  check_status=0
  npm run merge:check -- --local "$record" "$target_ref" "$task_ref" || check_status=$?
  if [ "$check_status" -eq 2 ]; then
    exit 0
  fi
  [ "$check_status" -eq 0 ] || exit "$check_status"

  worktrees=$(git worktree list --porcelain)
  while IFS= read -r line; do
    if [ "$line" = "branch $target_ref" ]; then
      printf '目标已检出，停止直接更新 %s\n' "$target_ref" >&2
      exit 1
    fi
  done <<EOF
$worktrees
EOF
  test "$(git show-ref --verify --hash "$target_ref")" = "$T"
  test "$(git show-ref --verify --hash "$task_ref")" = "$H"
  M="$(git commit-tree "${H}^{tree}" -p "$T" -p "$H" \
    -m "${merge_title:?请填写合入标题}" -m "${merge_body:?请填写合入正文}")" || exit 1
  printf 'verify %s %s\nupdate %s %s %s\n' "$task_ref" "$H" "$target_ref" "$M" "$T" \
    | git update-ref --stdin || exit 1
  printf 'M=%s\nrecord=%s\n' "$M" "$record"
  test "$(git rev-parse --verify "$target_ref")" = "$M"
  test "$(git show -s --format=%P "$M")" = "$T $H"
  test "$(git rev-parse "$M^{tree}")" = "$(git rev-parse "$H^{tree}")"
  printf '父提交及文件树核对通过，T=%s H=%s\n' "$T" "$H"
)
```

事务失败时分支保持不变；`commit-tree` 可能留下未被引用的候选对象，停止并报告即可，不自行清理对象或用户文件。目标分支已被工作区检出时，不要用上述命令绕过索引和工作区；应在确认原单、分支和目标干净且属于本次任务的工作区中，使用同等有效的旧值校验或受控合并流程，并在合并前再次核对版本。存在未确认或可能被带入的改动、无法确认版本或保护不足时停止，不清理用户改动。

**GitHub PR。** 在支持明确合并提交的流程中，`gh pr merge <PR> --merge --match-head-commit "$H"` 的 SHA 条件只约束 PR 头部。若服务端无法保证目标仍是已审 `T`，暂停直接合并，或使用另行配置的受保护流程，例如要求队列对最新合并候选运行必需检查。流程必须核对实际目标、PR 头、候选结果树和评审记录的版本。基线变化时让检查阻塞，重新走同步、验证与独立评审。队列产物若无法满足本单要求的两个父提交及结果树条件，继续暂停。启用或修改分支保护、规则集、合并队列及必需检查属于单独的 GitHub 配置工作。 [GitHub CLI 合并选项](https://cli.github.com/manual/gh_pr_merge)

**入口边界。** 预检检查所声明的必需项、版本、结论和 Git 引用。它只要求 `reference` 非空，不打开证据文件，无法验证文件存在、内容真实或构建确由 `H` 生成。这些由独立评审者核实。执行者还须检查工作区并确保操作期间无人切换目标分支，引用事务只保护提交值。入口不能阻止绕过它手动运行 `git merge`、`git update-ref` 或在其他界面合并，也不能代替分支保护、钩子、权限和审计配置。

## 合并后核对

从实际合入结果确定合并提交 `M`。用 `git show -s --format=%P "$M"` 核对输出恰为 `T H`，顺序不变。用 `git rev-parse "$M^{tree}" "$H^{tree}"` 核对两行树 SHA 相同，前提是 `H` 已包含 `T`。保存并报告 `T/H/M`、父提交和树核对结果、验收记录及证据位置，以及实际执行的检查。发现异常时保留现场、停止后续操作并报告实际与预期差异。回滚、推送、发布和清理均需分别按授权执行。只有另获清理授权、确认工作区确属本任务并检查无待保留文件后，才清理对应工作区。
