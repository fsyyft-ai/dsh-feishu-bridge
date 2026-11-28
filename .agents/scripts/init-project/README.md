<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 项目初始化

克隆仓库后，用这里的脚本建立本地 Agent 入口并准备 Python 虚拟环境。脚本根据自身位置定位仓库根目录，可以重复运行。

## 运行方式

需要 Python 3.8 或更新版本。以下命令从仓库根目录运行。

### macOS 和 Linux

确保 `python3` 在 `PATH` 中，用 Bash 运行 [init-unix.sh](init-unix.sh)。

```bash
bash .agents/scripts/init-project/init-unix.sh
```

### Windows

在 PowerShell 中运行 [init-windows.ps1](init-windows.ps1)。脚本优先尝试 `py -3`，不可用时尝试 `PATH` 中的 `python`。

```powershell
.\.agents\scripts\init-project\init-windows.ps1
```

Windows 提示缺少创建软链接的权限时，启用 **开发者模式**，或使用具备该权限的 PowerShell 后重试。

## 初始化结果

两个入口共用 [initialize.py](initialize.py)。成功时会输出 `项目初始化完成` 和虚拟环境的 Python 解释器路径。

| 路径 | 初始化行为 |
| --- | --- |
| `AGENTS.md` | 创建指向 `.agents/AGENTS.md` 的软链接 |
| `.claude`、`.dsh` | 分别创建指向 `.agents/` 的软链接 |
| `.venv/` | 创建虚拟环境，或复用已有且有效的环境 |
| `requirements.txt` | 根目录已有此文件时，用 `.venv` 的 Python 安装其中声明的依赖 |

脚本保留目标正确的软链接。旧工作区中，内容恰好是 `.agents/AGENTS.md` 的 Git 占位文件会转换为软链接。遇到其他普通文件、实体目录、错误链接或不可用的 `.venv` 时，脚本会报告冲突路径并停止。检查该路径，保留所需内容后再重试。

本地 Agent 入口和 `.venv/` 的布局见 [目录规则](../../rules/directory-structure-detail.md)。初始化脚本只准备 Agent 入口和 Python 环境。获取 Git LFS 资源、安装 Node.js 依赖以及构建插件，见 [插件开发规则](../../rules/plugin-development.md)。
