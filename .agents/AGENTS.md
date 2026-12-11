<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

## 用户偏好

与用户沟通时，先阅读 `.agents/rules/user-preferences.md`。

## Agent 协作约束

执行任务或协调子 Agent 时，先阅读 `.agents/rules/agent-orchestration.md`。

交付时查[复盘提醒条件](../docs/development/retrospectives/README.md#交付时何时提醒)。用户询问、预览或发起复盘时，按[用户引导](../docs/development/retrospectives/README.md#一句话发起)区分意图，明确发起且范围清楚后按[独立复盘派发规则](rules/agent-orchestration.md#独立工程复盘)执行。

## 开发工作流

开始或接续任务、安排并行开发、交付或清理工作区前，先阅读并执行 [Git worktree 工作流](rules/worktree-workflow.md)。

处理仓库变更、代码评审或分支合并（包括本地合并和 GitHub PR 合并）前，必须阅读并执行[开发与验收规范](../docs/development/README.md)。

## 目录规则

调整 Agent 文件、项目目录或资源存放位置时，先阅读 `.agents/rules/directory-structure.md`。

## Python 脚本与依赖

需要编写或执行脚本、管理 Python 环境或依赖时，先阅读 `.agents/rules/python-environment.md`。

## 插件开发、验收与发布

开发、构建、打包、验收 DSH 插件，或处理 CI、npm 发布及发布凭据时，先阅读 `.agents/rules/plugin-development.md`。
