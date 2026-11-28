<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 插件开发、验收与发布

## 开发与验收

使用 `package.json` 声明的 Node.js 版本和 npm。首次在本机使用 Git LFS 时运行 `git lfs install`。检出后若图标仍是 LFS 指针，在仓库根目录运行 `git lfs pull` 获取资源本体，再执行 `npm ci`、`npm run typecheck` 和 `npm test`。TypeScript 源码位于 `src/`，构建将 ESM 和类型声明输出到 `dist/`。

移动发布资源时，同步更新 [包清单](../../package.json) 的 `exports`、`files` 与 [打包测试](../../test/package.test.js) 的路径。图标对外导出名为 `./icon`，当前指向 `./assets/icon.svg`。CI 的检查和发布任务在检出时获取 LFS 资源。

修改入口、Cordis patch 或显示资源时，以目标 DSH 版本的官方插件手册为准。`npm test` 对可读构建检查覆盖率，并在临时目录压缩、打包及离线安装，核对包入口、类型声明、patch 和导出资源。`npm pack` 通过 `prepack` 自动构建，然后用 Terser 逐文件压缩 `dist/` 下的 JavaScript，仅缩短局部绑定并保留公开名称、对象属性和许可证注释。需要本地挂载验收时，执行 `npm run build` 后在 DSH 插件管理器选择仓库根目录，并单独记录实际挂载结果。

## CI 与 npm 发布

发布流程见 [CI 工作流](../../.github/workflows/ci.yml)，版本分配见 [版本脚本](../../.github/scripts/npm-version.mjs)。分支推送和正式 Git tag 推送通过 CI 后排队发布到官方 npm registry。Pull Request 和手动运行只执行 CI。

| 触发方式 | 版本规则 | npm dist-tag |
| --- | --- | --- |
| 分支推送，包括 `develop` | 每个清单版本独立从 `pre.r001` 计数，例如切到 `0.1.4` 后，首个预发布是 `0.1.4-pre.r001` | `pre` |
| 推送 Git tag `vX.Y.Z` | tag 必须与所指提交里的清单版本一致，例如推送 `v0.1.4` 时发布 `0.1.4` | `latest` |

切换规则前以全局编号发布的版本保留在 npm 上。新序列跳过已占用的版本号。预发布序号只写入 Actions 工作目录，重跑已发布的同一预发布任务或正式版本会跳过。打正式 tag 前，确认目标提交已包含当前发布工作流。

### 配置发布凭据

本地开发、测试和打包无需 `NPM_TOKEN`。GitHub Actions 在发布步骤将仓库 Secret `NPM_TOKEN` 注入为 `NODE_AUTH_TOKEN`。

1. 确认 npm 账号在 `@fsyyft-ai` scope 下具有创建包和发布版本的权限。
2. 在 npm 创建 [Granular Access Token](https://docs.npmjs.com/creating-and-viewing-access-tokens/)。首次发布时选择 `@fsyyft-ai` scope，授予 **Read and write (publish and stage)** 权限并启用 **Bypass 2FA**。
3. 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 创建 `NPM_TOKEN` repository secret。将 token 存在该 secret 中，配置完成后通过分支推送触发发布。
