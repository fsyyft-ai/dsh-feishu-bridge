<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 目录规则（写入指引）

本文件仅在新增、修改或删除 Agent 相关文件时生效，常规读取时可忽略。

## 规则

1. Agent 定义、配置、命令、规则、技能及其实现统一维护在实际目录 `.agents/`；归档、记忆等产出按技能约定放在 `docs/`。
2. 本机的 `.claude`、`.dsh` 均为整体指向 `.agents` 的目录符号链接；修改使用 `.agents/` 真实路径，不在工具入口重复维护副本。
3. 根目录 `AGENTS.md` 指向 `.agents/AGENTS.md`。
4. 技能专用脚本及资料放在对应技能目录内，共享脚本放在 `.agents/scripts/`；Python 临时执行入口放在 `.agents/scripts/tmp/{yyMMdd-pid}/`，执行与依赖管理遵循 `.agents/rules/python-environment.md`。
5. `.agents/AGENTS.md` 仅保留最简通用要求及「触发场景 → 规则路径」索引；具体约束和技能入口写入 `.agents/rules/`，按需读取，不全量展开。

## 目录结构

```
.agents/                # Agent 配置与实现的实际存放地
├── AGENTS.md
└── rules/
.claude                # 本机符号链接 → .agents
.dsh                   # 本机符号链接 → .agents
AGENTS.md              # 符号链接 → .agents/AGENTS.md
.venv/                 # 项目共享 Python 环境（不入库）
```

需要链接映射、文件归属或运行期文件说明时，再阅读 `.agents/rules/directory-structure-detail.md`。
