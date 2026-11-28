<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 目录规则（详细版）

本文件补充 `.agents/rules/directory-structure.md`，仅在需要目录细节时读取。以下展示稳定的目录职责，不维护完整文件清单或实时 Git 状态。

## 目录结构

```text
dsh-feishu-bridge/
├── AGENTS.md -> .agents/AGENTS.md
├── .claude -> .agents             # 本机链接
├── .dsh -> .agents                # 本机链接
├── .agents/                       # 配置与实现的真实目录
│   ├── AGENTS.md                  # 最简通用要求及场景索引
│   └── rules/                     # 按场景加载的规则
└── .venv/                         # 共享 Python 环境（不入库）
```

## 符号链接映射

| 入口 | 链接目标（相对入口所在目录） |
| --- | --- |
| `AGENTS.md` | `.agents/AGENTS.md` |
| `.claude`（本机） | `.agents` |
| `.dsh`（本机） | `.agents` |

现有工具目录通过父目录链接访问真实子目录。不要将现有工具目录链接替换为实体目录。各工具实际加载哪些文件，由其自身加载规则决定。

## 文件归属与按需加载

| 内容 | 实际维护位置 |
| --- | --- |
| 项目指引 | `.agents/AGENTS.md`；仅保留最简通用要求及一句话场景索引 |
| 专项约束 | `.agents/rules/<name>.md`；承载具体规则及所需技能入口 |
| 自定义 Agent | `.agents/agents/<name>.md` |
| 自定义命令 | `.agents/commands/<name>.md`；沿用现有命名约定 |
| 技能 | `.agents/skills/<name>/SKILL.md` |
| 技能脚本与资料 | 对应技能下的 `scripts/`、`assets/`、`reference/` 或 `references/`；沿用技能现有约定 |
| 共享脚本 | `.agents/scripts/` |
| Python 临时执行入口 | `.agents/scripts/tmp/{yyMMdd-pid}/<name>.py` |
| Python 环境与依赖清单 | 根目录 `.venv/`；需要共享 Python 依赖时维护根目录 `requirements.txt`，详见 `.agents/rules/python-environment.md` |
| 归档与记忆 | `docs/archive/`、`docs/memory/`；按相应技能管理 |

主入口不展开专项规则、技能流程或历史记录；先按任务读取规则，再按需要加载技能或详细文档。新增索引项时确认目标文件存在。

## 运行期文件与版本管理

- 修改配置和实现使用 `.agents/` 真实路径；工具别名入口不另存副本。
- 根 `.gitignore` 已忽略 `.claude`、`.dsh`、`.venv/`、`node_modules/` 和 Python 缓存。`.agents/scripts/tmp/` 当前未被忽略，暂存变更时须排除临时脚本。
- `package.json`、`package-lock.json`、`bun.lock` 等元数据并未被上述目录规则统一忽略；是否跟踪应核实 `.gitignore` 与 `git ls-files`，不能笼统认定所有运行期文件都已忽略，也不要删除已有文件。
