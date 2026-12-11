<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 目录规则（写入指引）

调整 Agent 文件、项目目录或资源存放位置时查阅本文件。

## 规则

1. Agent 定义、配置、命令、规则、技能及其实现统一维护在实际目录 `.agents/`；归档、记忆等产出按技能约定放在 `docs/`。
2. 本机的 `.claude`、`.dsh` 均为整体指向 `.agents` 的目录符号链接；修改使用 `.agents/` 真实路径，不在工具入口重复维护副本。
3. 根目录 `AGENTS.md` 是指向 `.agents/AGENTS.md` 的本地软链接。新检出后按[项目初始化说明](../scripts/init-project/README.md)建立本地入口及 Python 环境。
4. 技能专用脚本及资料放在对应技能目录内，共享脚本放在 `.agents/scripts/`；Python 临时执行入口放在 `.agents/scripts/tmp/{yyMMdd-pid}/`，执行与依赖管理遵循 `.agents/rules/python-environment.md`。
5. `.agents/AGENTS.md` 仅保留最简通用要求及「触发场景 → 规则路径」索引。Agent 专属规则和技能入口放在 `.agents/rules/`，人和 Agent 共用的开发约束维护在[开发与验收规范](../../docs/development/README.md)。业务流程说明从[子系统索引](../../docs/development/subsystems/README.md#业务流程索引)查找。

## 仓库目录总览

```text
dsh-feishu-bridge/
├── .agents/                                  # 项目 Agent 指引、规则和辅助脚本
│   ├── AGENTS.md                             # 按场景索引规则
│   ├── agents/engineering-retrospective.md   # 独立工程复盘角色
│   ├── rules/
│   │   ├── agent-orchestration.md            # 主会话与子 Agent 协作
│   │   ├── directory-structure.md            # 目录总览与存放规则
│   │   ├── directory-structure-detail.md     # 文件归属、LFS 和忽略规则
│   │   ├── plugin-development.md             # 插件开发、验收与发布
│   │   ├── python-environment.md             # Python 脚本与依赖管理
│   │   ├── user-preferences.md               # 用户沟通偏好
│   │   └── worktree-workflow.md              # 工作区选择、Agent 分工与 worktree 交付
│   ├── skills/engineering-retrospective/
│   │   ├── SKILL.md                         # 工程复盘操作流程
│   │   └── scripts/                         # 复盘范围、登记、统计与隔离测试
│   └── scripts/
│       ├── check-merge.mjs                   # 本地与 PR 共用的只读合并预检
│       └── init-project/
│           ├── README.md                     # 初始化说明
│           ├── init-unix.sh                  # macOS／Linux 入口
│           ├── init-windows.ps1               # Windows PowerShell 入口
│           └── initialize.py                 # 软链接和虚拟环境的共享实现
├── .github/
│   ├── scripts/npm-version.mjs               # npm 发布版本与标签分配
│   └── workflows/ci.yml                      # 类型检查、打包测试与 npm 发布
├── assets/
│   └── icon.svg                              # DSH 插件图标，由 Git LFS 管理
├── docs/
│   ├── development/
│   │   ├── README.md                        # 人和 Agent 共用的开发与验收规范
│   │   ├── baseline-sync.md                  # 目标基线同步与重新验收
│   │   ├── feishu-integration-testing.md     # 真实飞书联调的共用准备与取证
│   │   ├── independent-review.md            # 独立 Agent 评审指南与结论模板
│   │   ├── LESSONS.md                       # 经验教训总索引
│   │   ├── lessons/                         # 教训指南、模板和独立教训
│   │   ├── retrospectives/                  # 复盘指南、模板和逐次记录
│   │   └── subsystems/                      # 子系统说明与编写模板
│   │       └── README.md                    # 编写规则与业务流程索引
│   ├── feishu-bot-setup.md                   # 面向用户的机器人创建与权限说明
│   └── feishu-send.md                        # 发送消息和附件的使用指南
├── locale/
│   ├── en.json                               # 英文插件元数据
│   └── zh.json                               # 中文插件元数据
├── src/
│   ├── index.ts                              # DSH Host 插件入口
│   ├── client.ts                             # DSH Web 配置页入口
│   └── questions/                            # 会话提问和计划评审
├── test/
│   ├── merge-check.test.js                   # 合并预检、模式一致性与隔离仓库演练测试
│   ├── npm-version.test.js                   # 发布版本与标签规则测试
│   ├── package.test.js                       # npm 归档及离线安装测试
│   └── run-scenario.mjs                      # 按业务场景编号运行指定测试文件
├── .editorconfig                             # 编码、换行和缩进约定
├── .gitattributes                            # Git LFS 等路径属性
├── .gitignore                                # 本地入口、依赖和产物忽略规则
├── cordis.patch.yml                          # DSH bundle 的插件注册配置
├── package.json                              # npm 清单、DSH bundle 和资源导出
├── package-lock.json                         # npm 依赖锁文件
├── requirements.txt                          # Python 复盘工具测试依赖的固定版本
├── tsconfig.json                             # TypeScript 编译配置
├── tsconfig.client.json                      # Web TypeScript 类型检查配置
├── CHANGELOG.md                              # 版本变更记录
├── README.md                                 # 安装、使用和源码开发入口
└── LICENSE                                   # MIT 许可证
```

## 本地入口和生成文件

| 路径 | 用途 |
| --- | --- |
| `AGENTS.md` | 初始化脚本创建的软链接，指向 `.agents/AGENTS.md` |
| `.claude`、`.dsh` | 初始化脚本创建的目录软链接，指向 `.agents/` |
| `.venv/` | 初始化脚本创建或复用的 Python 虚拟环境 |
| `.worktrees/<任务名>/` | 主工作区根目录下按需创建的[任务工作区](worktree-workflow.md#工作区与验证环境) |
| `node_modules/` | npm 安装的本地依赖 |
| `dist/` | Host ESM 文件和类型声明，以及 esbuild 生成的 Web 入口 `client.js` |
| `*.tgz` | `npm pack` 生成的发布归档 |

上表路径均受 Git 忽略规则约束。软链接映射、按需创建的目录和 Git LFS 约定见[目录规则详情](directory-structure-detail.md)。
