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

## 登记与续跑

先按[本地检索](../lessons/README.md#本地检索)查询可能复用的教训，核对正式索引。新增 L 的授权须包含受管索引区域。登记工具在发布新记录后重建并校验索引，成功后才保存完成状态及适用的增量进度。更新已有 L 后按[更新和校验](../lessons/README.md#更新和校验)操作。

1. 将预览的 `ids`、`commits` 原样加入请求。按[复盘模板](_template.md)和[教训模板](../lessons/_template.md)在忽略目录填写草稿，保留各二级标题。将 `run`、`branch`、`start`、`end` 同步到 R，`type` 用前述中文名称。`lessonIds` 包括所有新条目及实质复用的旧条目。
2. R 的 `evidence` 每项引用[已有验收记录](../baseline-sync.md#本地验收记录与证据入口)的直属文件名与 `evidence.id`。核对 `workOrder.original`、`review` 和证据行的 `T/H/build`。`H` 应在本轮提交列表内，单点复查用该快照。每项需有实际通过或失败结果及非空 `reference`。L 的事件依据可来自之前的工作单。缺证先补证，不能编造。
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
