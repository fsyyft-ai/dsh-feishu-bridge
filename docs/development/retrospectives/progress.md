<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 复盘范围、登记与统计

从工作树根目录使用 [Python 工具](../../../.agents/skills/engineering-retrospective/scripts/retrospective.py)。仅需 Git 和 Python 3.9 以上标准库，写入使用 macOS／Linux 的 `fcntl` 文件锁。遵循[脚本与依赖规则](../../../.agents/rules/python-environment.md)，复用根虚拟环境。下面的函数每次在忽略目录落盘一个临时入口，`-B` 禁止写字节码。预览和统计不修改正式文档、进度或 Git 引用。

```bash
run_engineering_retrospective() {
  local entry_dir=".agents/scripts/tmp/$(date +%y%m%d)-$$"
  mkdir -p "$entry_dir" || return 1
  local entry
  entry=$(mktemp -d "$entry_dir/retro.XXXXXX") || return 1
  printf '%s\n' 'import runpy, sys, unittest' \
    'base = ".agents/skills/engineering-retrospective/scripts"' \
    'sys.path.insert(0, base)' \
    'if sys.argv[1:] == ["--test"]:' \
    '    unittest.main(module=None, argv=["tests", "discover", "-v", "-s", base])' \
    'elif sys.argv[1:] == ["--coverage"]:' \
    '    import coverage, glob' \
    '    files = sorted(glob.glob(base + "/*.py"))' \
    '    cov = coverage.Coverage(config_file=False, branch=True, data_file=None, include=files)' \
    '    cov.clear_exclude()' \
    '    with cov.collect():' \
    '        suite = unittest.defaultTestLoader.discover(base)' \
    '        result = unittest.TextTestRunner(verbosity=2).run(suite)' \
    '    score = cov.report(morfs=files, show_missing=True, precision=2)' \
    '    sys.exit(int(not result.wasSuccessful() or not result.testsRun or bool(result.skipped) or score < 100))' \
    'else:' \
    '    runpy.run_path(base + "/retrospective.py", run_name="__main__")' > "$entry/run.py" || return 1
  .venv/bin/python -B "$entry/run.py" "$@"
}
run_engineering_retrospective --test
```

## 复查测试覆盖率

在同一终端加载上面的函数。仅测覆盖率时需要安装[测试依赖](../../../requirements.txt)。工具本身及 `--test` 保持标准库运行。覆盖率从测试发现前开始采集，逐一检查脚本目录下所有 Python 文件，包含测试模块、独立入口和异常处理。未运行用例、有失败或跳过、语句或分支未全覆盖时命令返回非零。根据 `Missing` 列定位未执行的行和分支，保留结果供评估。

```bash
.venv/bin/python -m pip install -r requirements.txt
run_engineering_retrospective --coverage
```

## 先预览，再核查

在 `.agents/scripts/tmp/request.json` 写请求。下例仅展示格式，引用、标识、SHA 和数量由操作者确认。用 `git rev-parse --verify 'refs/heads/main^{commit}'` 等命令取得完整 SHA 后固定值，勿把移动引用填入 SHA 字段。

```json
{
  "run": "review-a",
  "mode": "incremental",
  "branch": "refs/heads/main",
  "start": "<首次确认的完整 SHA>",
  "end": "<本次确认的完整 SHA>",
  "newLessons": 1
}
```

```bash
run_engineering_retrospective .agents/scripts/tmp/request.json
```

`incremental` 对应“增量”，首轮明确 `start`，以后省略或与上次完整增量截止一致。`special`、`range`、`replay` 分别对应“专项”“指定区间”“回放”，独立指定两端，不改变进度。分支使用实际 `refs/heads/` 或 `refs/remotes/` 引用。历史不完整、分支更换或不可达时先核实并恢复历史，禁止改用新起点绕过。工具不自动拉取。

`commits` 是按拓扑正序排列的 `start..end`，包括合入侧支，不含起点及其祖先。增量为空或每个提交都只改动总索引生成区时返回 `skip`，不分号、不推进。混合改动保留完整范围。`ids` 首项为 R，随后是新增 L，复用旧 L 不占号。预览不锁号。编号按正式目录、Git 可达历史和登记记录取最大值加一。

## 历史追溯核验

按[早期历史分工](README.md#早期历史怎么查)核实授权。沿用 Git 公共目录 `acceptance/` 的直属 JSON 文件名和证据行编号，以便复用定位与统计。每份追溯单独立命名，例如 `history-demo-v1.json`，用 `purpose` 区分用途，以 `verification`、`snapshots`、`recheck` 分别保存本次依据、实际范围和独立复核。不要混入 `workOrder`、`review` 或 `T/H/build` 等合并字段。演练只用临时仓库及其隔离目录，真实版本只读对照。追溯单[不能用于合并](../baseline-sync.md#追溯材料不得用于合并)。

### 固定清单

在上节请求中选择 `special`、`range` 或 `replay`，填好跟踪引用及两端完整 SHA。将成功预览的输出原样传给 `snapshots`，核对输出数组后放入核验单的 `snapshots`。以下命令只在忽略目录保存临时结果，任一步失败即停止。

```bash
run_engineering_retrospective .agents/scripts/tmp/request.json > .agents/scripts/tmp/preview.json &&
run_engineering_retrospective snapshots --plan .agents/scripts/tmp/preview.json
```

[清单工具](../../../.agents/skills/engineering-retrospective/scripts/historical_range.py)重算 `commits`，再按相同拓扑正序列出 `sha` 和原顺序的 `parents`，保留区间外的父提交。两端相同只核对该快照。两端不同时，只有从唯一根开始的 `special` 才在证据数组前拼入根快照，根的 `parents` 为 `[]`。区间引入其他根时停止。原请求 `commits` 始终保持预览值，增量不接受追溯清单。

核对单根全历史时，将 `git rev-list --topo-order --parents <截止完整SHA>` 的**行序**反转，逐行比较提交及全部父提交，不反转父序。初始化至 `v0.1.1` 的只读对照应为根 `b91ae981d7939a3b361b941534f70d04b8581fe8` 加后续 14 笔，截止 `bc44fe5e22dcfa77c26e3d12de726882c7c06001`，共 15 笔，含两次合并。每笔至少绑定一行实际证据，不能用末次构建覆盖整个区间。

### 制证与复核

下面是隔离单点样例。替换全部占位值、时间和示例文字。`basis` 给出本次核验授权或依据的出处。`original`、`confirmation`、`review`、`impact` 分别记录当年原单、用户确认、评审及事故后果的出处，找不到就写“未知”。`gap` 写具体缺口及下一步，确无缺口填“无”。

```json
{
  "purpose": "historical-verification",
  "verification": {
    "id": "demo-v1", "basis": "演练单 DEMO 第 2 项", "question": "负例能否区分参数错误来源？",
    "author": "核验甲", "time": "2026-12-15T10:00:00+08:00",
    "original": "未知", "confirmation": "未知", "review": "未知", "impact": "未知",
    "gap": "无当年评审记录，待查归档"
  },
  "snapshots": [{"sha": "<根提交完整SHA>", "parents": []}],
  "evidence": [
    {
      "id": "ci", "snapshot": "<根提交完整SHA>", "method": "original",
      "source": {"file": "demo-ci.txt", "sha256": "<附件完整SHA256>", "runId": "123"},
      "reference": "演练运行 123 任务 456 测试汇总第 8 至 10 行",
      "observation": "日志显示 14 项通过、0 失败、0 跳过", "result": "通过"
    },
    {
      "id": "assertion", "snapshot": "<根提交完整SHA>", "method": "static",
      "source": {"path": "test/demo.js", "blob": "<文件对象完整SHA>"},
      "reference": "test/demo.js 第 8 至 12 行",
      "observation": "用例同时传错两个参数，断言只检查抛错", "result": "失败",
      "finding": {"eventId": "demo-args", "failure": "断言未隔离错误来源", "prevention": "每例只改一个参数，并断言该参数的错误码"}
    }
  ],
  "recheck": {
    "reviewer": "复核乙", "time": "2026-12-15T11:00:00+08:00",
    "result": "通过", "reference": "演练复核记录第 1 至 2 项", "digest": "<复核摘要>"
  }
}
```

每行 `id` 在文件内唯一。`observation` 只写该行 `reference` 可复查的事实，`result` 记录对应检查的“通过”或“失败”。源码与测试分属不同文件时分别列行。未证实的判断放入 R 的未决项。`finding` 只用于能还原事件、确认工程缺口并给出可验证预防动作的行。

- `static` 为今天的静态核查。用 `git rev-parse --verify '<完整SHA>:<仓库相对路径>'` 取得 `blob`，逐行核实文件内容，不执行历史命令。
- `original` 为历史原始运行，`replay` 为本次隔离复跑。分别保存同目录的普通 UTF-8 文本附件，文件名仅用英文字母、数字、下划线和连字符加 `.txt`。首行用单个空格连接快照完整 SHA 与正整数字符串 `runId`，以 LF 换行，随后保留必要的脱敏原始输出。`source.sha256` 取整个附件字节的 SHA-256 小写十六进制值。只有任务状态时只能写任务状态，不能补写用例数。
- 涉及发布包时，核对运行、快照、包版本和摘要，在 `source` 加 `"artifact":{"version":"0.1.1","sha1":"5415b91a289997bc1e0fb6efb2b0c4e47402b3f4"}`，首行同步追加空格、版本、空格和 SHA-1。此处仅示范 [npm 元数据](https://registry.npmjs.org/@fsyyft-ai%2Fdsh-feishu-bridge/0.1.1)的对照值，文件数 9 也须有原始摘录支持。仅有元数据不能声称重新校验过包体，发布成功也不能证明异常路径有效。

核验 Agent 完成草稿后，独立复核者逐项回查原件、版本、反例、结论和缺口，核实附件首行与原始运行相符，再计算摘要。

```bash
run_engineering_retrospective fingerprint --plan .agents/scripts/tmp/history-demo-v1.json
```

输出 `digest` 为去掉顶层 `recheck` 后的 JSON 按键排序、保留非 ASCII 字符、去掉排版空白并按 UTF-8 编码所得的 SHA-256。命令只算摘要。复核者独立填写 `recheck`，记录实际带时区时间、结论和可复查出处。复核通过可包含核实过的失败事实。制证内容改变须重新复核并保留旧版。获授权后在本地证据目录保存核验单及附件。[登记校验](../../../.agents/skills/engineering-retrospective/scripts/historical_evidence.py)检查字段、对象、附件和摘要，不能证明人员独立、外部来源真实或结论正确。只给外部链接不足以登记。

### 引用追溯证据

R 的 `evidence` 对每份核验单的**全部**证据行各引用一次。文件清单必须与本轮重算的快照和父链完全一致。每项 `proofDigest` 等于该单 `recheck.digest`。例如上例在 R 中引用两项。

```json
[
  {"file":"history-demo-v1.json","id":"ci","proofDigest":"<复核摘要>"},
  {"file":"history-demo-v1.json","id":"assertion","proofDigest":"<复核摘要>"}
]
```

本轮使用追溯单时，新 L 的每项 `eventEvidence` 从 R 复制对应发现行的三个字段，另加 `"eventId":"demo-args"`，与该行 `finding.eventId` 和 L 的 `eventIds` 对齐。仅有 CI 通过或来源不明时保留未决项。重叠专项、跨版本仍存在的同一缺口、补证和重试沿用稳定事件标识，不能按提交数生成新事件。复用已有 L，按下文重算统计，追溯单本身不算开发核查。后续开发按[经验教训核查](../README.md#经验教训核查)另行执行并留证。

## 登记与续跑

先按[本地检索](../lessons/README.md#本地检索)查询可能复用的教训，核对正式索引。新增 L 的授权须包含受管索引区域。登记工具在发布新记录后重建并校验索引，成功后才保存完成状态及适用的增量进度。更新已有 L 后按[更新和校验](../lessons/README.md#更新和校验)操作。

1. 将预览的 `ids`、`commits` 原样加入请求。按[复盘模板](_template.md)和[教训模板](../lessons/_template.md)在忽略目录填写草稿，保留各二级标题。将 `run`、`branch`、`start`、`end` 同步到 R，`type` 用前述中文名称。`lessonIds` 包括所有新条目及实质复用的旧条目。
2. 追溯单按[引用追溯证据](#引用追溯证据)处理。对[已有验收记录](../baseline-sync.md#本地验收记录与证据入口)，R 的 `evidence` 每项引用直属文件名与 `evidence.id`。核对 `workOrder.original`、`review` 和证据行的 `T/H/build`。`H` 应在本轮提交列表内，单点复查用该快照。每项需有实际通过或失败结果及非空 `reference`。已有 L 的事件依据可来自之前的工作单。缺证先补证，不能编造。
3. 逐项确认提交已核查、证据确实支持结论、无遗留占位内容，再加入 `"complete": true` 和 `"files": {"R00001":".agents/scripts/tmp/r.md","L000001":".agents/scripts/tmp/l.md"}`。键使用实际预览编号，值是相对工作树根的草稿路径。没有新教训时只提供 R。工具验证清单、结构和关联，无法代替人工判断正文或外部证据的真实性。

```bash
run_engineering_retrospective .agents/scripts/tmp/request.json
run_engineering_retrospective .agents/scripts/tmp/request.json --write
```

首次显式写入在 Git 公共目录的 `engineering-retrospective.json` 保存 `pending` 运行、内容摘要与编号。先创建 L 再创建 R，逐项复核后原子更新为 `done`，同一次更新中仅完整增量改变 `cursor`。已发布文件不覆盖。正式文档仍须按工作单另行提交。进度与验收文件在本机各工作树间共享，不随克隆传播。迁移时一并保留并核实来源，缺失时须重新确认起点。不能按编号、时间或条数恢复进度。

锁冲突时等待原进程退出再预览。中断后在原工作树用原请求和原草稿重复写入，已完成的同一 `run` 不再登记。遇到异名内容占号、文件被改或缺失时先核查来源，恢复原样后续跑，不覆盖、不删除进度。尚未登记的编号冲突重新预览，更新所有引用。主动重查使用新 `run` 和独立范围。保留未完成运行时暂停其他写入和统计。

## 统计与核查输入

```bash
run_engineering_retrospective stats
```

统计每次从本工作树和公共 `acceptance/` 重算。新记录按[经验教训核查示例](../baseline-sync.md#经验教训核查)使用同一份验收 JSON 的 `workOrder.id` 和 `lessonChecks.entries`。各阶段的动作、实际版本、结果、日期和出处保留在 `checkSources`。核查行编号在章节内唯一，不充当事件来源的 `evidence.id`。旧版 `evidence[].lessonIds` 仍可读取，新旧来源按相同工作单和 L 去重。日期未知不推测，选择时按[轮换规则](../README.md#模式与抽样)处理。顶层 `evidence` 继续按合并验收规则填写。

| 每条 L 的输出 | 去重依据 |
| --- | --- |
| `occurrences` | `eventEvidence` 可定位到实际执行结果的独立 `eventId`。修复链、多 Issue、区间重叠不自动产生新事件。同一证据归属多个事件时暂不使用该依据。无法判定独立性时不分配新号，在未决项标待确认。缺依据的标识见 `pendingEvents`。 |
| `references` | 仅按实质引用该 L 的不同 R 编号计算，见 `retrospectiveIds`。 |
| `checks` | 按 `workOrder.id` 与 L 组合去重。仅 `通过` 或 `失败` 且有出处才计入。仅读取、跳过、未验证均不计。`checkSources` 保留各阶段结果和出处，`counted` 表示满足计入条件。 |

没有可确认的事件或没有核查来源时对应值为 `null`。仅有明确跳过等记录时核查为 0。查看 `warnings`、`pendingEvents` 和来源清单，缺失的本地记录可能使统计不完整，不能把未知当成零。
