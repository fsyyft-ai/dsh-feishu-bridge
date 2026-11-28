<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 目录规则（详细版）

仓库现有目录和文件见[目录总览](directory-structure.md#仓库目录总览)。需要确认软链接、文件归属、按需创建的路径或 Git LFS 规则时查阅本文件。

## 符号链接映射

| 入口 | 链接目标（相对入口所在目录） |
| --- | --- |
| `AGENTS.md` | `.agents/AGENTS.md` |
| `.claude`（本机） | `.agents` |
| `.dsh`（本机） | `.agents` |

现有工具目录通过父目录链接访问真实子目录。不要将现有工具目录链接替换为实体目录。各工具实际加载哪些文件，由其自身加载规则决定。

## 文件归属与按需路径

自定义 Agent、命令、技能、归档和共享 Python 依赖清单按任务需要创建，路径约定如下。

| 内容 | 实际维护位置 |
| --- | --- |
| 项目指引 | `.agents/AGENTS.md`；仅保留最简通用要求及一句话场景索引 |
| 专项约束 | `.agents/rules/<name>.md`；承载具体规则及所需技能入口 |
| 自定义 Agent | `.agents/agents/<name>.md` |
| 自定义命令 | `.agents/commands/<name>.md`；沿用现有命名约定 |
| 技能 | `.agents/skills/<name>/SKILL.md` |
| 技能脚本与资料 | 对应技能下的 `scripts/`、`assets/`、`reference/` 或 `references/`；沿用技能现有约定 |
| 共享脚本 | `.agents/scripts/` |
| 本地初始化脚本 | `.agents/scripts/init-project/`，参见[项目初始化](../scripts/init-project/README.md) |
| 插件静态资源 | 根目录 `assets/`，例如 [插件图标](../../assets/icon.svg) |
| 用户指南 | 根目录 `docs/`，例如[飞书机器人创建与权限配置](../../docs/feishu-bot-setup.md)。随插件发布的指南逐项加入 [npm 打包清单](../../package.json) |
| Python 临时执行入口 | `.agents/scripts/tmp/{yyMMdd-pid}/<name>.py` |
| Python 环境与依赖清单 | 根目录 `.venv/`；需要共享 Python 依赖时维护根目录 `requirements.txt`，详见 `.agents/rules/python-environment.md` |
| 归档与记忆 | `docs/archive/`、`docs/memory/`；按相应技能管理 |

主入口不展开专项规则、技能流程或历史记录；先按任务读取规则，再按需要加载技能或详细文档。新增索引项时确认目标文件存在。

## 静态资源与 Git LFS

- SVG／SVGZ、PDF、Office、OpenDocument 和 iWork 等格式按根目录 [`.gitattributes`](../../.gitattributes) 由 Git LFS 管理。精确覆盖范围以属性规则为准。可用 `git check-attr filter -- <路径>` 查看路径是否匹配 LFS，用 `git lfs ls-files` 查看已纳入 LFS 的文件。
- Git 忽略规则独立生效。`.key` 仍受 [`.gitignore`](../../.gitignore) 的密钥文件规则保护。
- 获取 LFS 文件本体、调整包内资源路径及验证 npm 归档，见[插件开发与验收](plugin-development.md#开发与验收)。

## 运行期文件与版本管理

- 修改配置和实现使用 `.agents/` 真实路径；工具别名入口不另存副本。
- 根 `.gitignore` 已忽略本地入口 `AGENTS.md`、`.claude`、`.dsh`，以及 `.venv/`、`node_modules/` 和 Python 缓存。`.agents/scripts/tmp/` 当前未被忽略，暂存变更时须排除临时脚本。
- `package.json`、`package-lock.json`、`bun.lock` 等元数据并未被上述目录规则统一忽略；是否跟踪应核实 `.gitignore` 与 `git ls-files`，不能笼统认定所有运行期文件都已忽略，也不要删除已有文件。
