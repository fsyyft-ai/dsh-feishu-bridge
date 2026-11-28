<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# dsh-feishu-bridge

面向飞书桥接的 DeepSeek Harness（DSH）Host 插件。当前版本提供可安装的插件骨架，飞书接入将在后续版本实现。

## 安装

需要 DSH `>=0.2.2-rc.5 <0.3.0`。在 DSH 中打开 **插件 → 添加插件**，按需输入以下 npm 安装标识。

| 版本 | 安装标识 |
| --- | --- |
| 稳定版 | `@fsyyft-ai/dsh-feishu-bridge` |
| 预发布版 | `@fsyyft-ai/dsh-feishu-bridge@pre` |

安装后，可在已安装插件列表中查看 `dsh-feishu-bridge`。当前版本无需填写飞书凭据。

## 飞书机器人配置

[飞书机器人创建与权限配置](docs/feishu-bot-setup.md)已整理应用创建、权限、事件、回调和发布设置，供后续接入时参考。当前版本安装后即可查看插件，无需创建或配置飞书机器人。

## 从源码开发

克隆仓库后，按[项目初始化说明](.agents/scripts/init-project/README.md)建立本地 Agent 入口和 Python 环境。准备 Node.js 24 或更新版本及 Git LFS，获取 LFS 资源后，在仓库根目录安装依赖并运行检查。构建、本地挂载和发布步骤见[插件开发规则](.agents/rules/plugin-development.md)。

```bash
git lfs install
git lfs pull
npm ci
npm run typecheck
npm test
```

## 许可证

本项目采用 [MIT 许可证](LICENSE)，允许商用。分发副本或软件的重要部分时，须保留版权声明和许可证文本。
