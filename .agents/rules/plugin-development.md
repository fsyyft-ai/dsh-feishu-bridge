# 插件开发、验收与发布

## 开发与验收

使用 `package.json` 声明的 Node.js 版本和 npm。在仓库根目录执行 `npm ci`、`npm run typecheck` 和 `npm test`。TypeScript 源码位于 `src/`，构建将 ESM 和类型声明输出到 `dist/`。

修改入口、Cordis patch 或显示资源时，以目标 DSH 版本的官方插件手册为准。`npm test` 会实际打包并在临时目录离线安装，核对包入口、类型声明、patch 和导出资源。需要交付归档时执行 `npm pack`，它会在打包前自动构建。需要本地挂载验收时，执行 `npm run build` 后在 DSH 插件管理器选择仓库根目录，并单独记录实际挂载结果。

## CI 与 npm 发布

发布流程见 [CI 工作流](../../.github/workflows/ci.yml)，版本分配见 [版本脚本](../../.github/scripts/npm-version.mjs)。分支推送通过 CI 后排队发布到官方 npm registry。Pull Request 和手动运行只执行 CI。

| 分支 | 版本规则 | npm dist-tag |
| --- | --- | --- |
| `develop` | 清单版本高于所有已发布稳定版时使用清单版本，否则在最高稳定版上递增补丁号 | `latest` |
| 其他分支 | 清单版本加 `-pre.r<GitHub Actions 运行编号>`。编号不足三位时左侧补零，例如 `0.1.1-pre.r002` | `pre` |

发布版本只写入 Actions 工作目录。重跑已发布的预发布构建会跳过发布，重跑稳定版发布会分配新的补丁号。

### 配置发布凭据

本地开发、测试和打包无需 `NPM_TOKEN`。GitHub Actions 在发布步骤将仓库 Secret `NPM_TOKEN` 注入为 `NODE_AUTH_TOKEN`。

1. 确认 npm 账号在 `@fsyyft-ai` scope 下具有创建包和发布版本的权限。
2. 在 npm 创建 [Granular Access Token](https://docs.npmjs.com/creating-and-viewing-access-tokens/)。首次发布时选择 `@fsyyft-ai` scope，授予 **Read and write (publish and stage)** 权限并启用 **Bypass 2FA**。
3. 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 创建 `NPM_TOKEN` repository secret。将 token 存在该 secret 中，配置完成后通过分支推送触发发布。
