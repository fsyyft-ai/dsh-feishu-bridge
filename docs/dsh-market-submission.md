<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书会话桥的 DSH 插件市场投稿指南

`fsyyft-ai/dsh-feishu-bridge` 通过 `awesome-dsh-plugin` 收录。PR 合并后，社区市场会同步条目。用户也可以在 DSH 原生「插件 → 发现」添加该社区索引，搜索并安装同步后的 npm 包。本文以 [首次投稿 #20724](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20724) 为例。

## 上架入口

| 入口 | 收录和展示方式 |
| --- | --- |
| `dsh-market` 社区市场 | 以 `awesome-dsh-plugin` 为目录数据源，按其说明通常在合并后一天内同步。 [市场投稿说明](https://github.com/dsh-market/dsh-market#submit-your-plugin) |
| DSH 原生「插件 → 发现」 | 在 DSH `0.2.2-rc.5` 中，先打开「插件 → 实验性插件 → 自定义插件索引」，然后到「发现 → 添加索引源」填入 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`。社区目录允许通过 GitHub 源码或 Release `.tgz` 收录，发布 npm 包属于推荐项。这个供原生「发现」读取的社区索引则要求 npm 映射、确切版本和发布时间。 [DSH 插件索引指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md#turn-on) · [dsh-market README](https://github.com/dsh-market/dsh-market#readme) · [索引生成器](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/scripts/lib/market-index.mjs) |
| DeepSeek 随版本发布的「官方」标识 | 由 DeepSeek 团队维护内置清单。官方主仓目前暂不接受外部 PR。官方 GitHub 的 **Show Your Plugins!** 可以另行分享社区插件，帖子需注明项目由社区独立开发和维护。 [官方内置清单](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/util/official-bundles) · [官方贡献指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/CONTRIBUTING.zh.md) · [官方插件分享规则](https://github.com/deepseek-ai/deepseek-harness/discussions/2004) |

## 投稿前检查

| PR 模板必勾项 | 本项目的核对结果 |
| --- | --- |
| 只新增一个 `data/plugins/<owner>__<repo>.yml` | PR #20724 只新增 `data/plugins/fsyyft-ai__dsh-feishu-bridge.yml`。README 由上游工作流生成。 [PR 文件差异](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20724/files) |
| 声明 `dsh.bundle` | 匿名请求能读取公开默认分支 `develop` 的根清单。`dsh.bundle.patch` 指向可公开读取的 patch。 [公开清单](https://github.com/fsyyft-ai/dsh-feishu-bridge/blob/develop/package.json) · [公开 patch](https://github.com/fsyyft-ai/dsh-feishu-bridge/blob/develop/cordis.patch.yml) |
| 仓库创建满一天 | GitHub `created_at` 为 `2026-12-02T01:02:01Z`，即北京时间 12 月 2 日 09:02:01，12 月 3 日提 PR 时已满一天。 [仓库 API](https://api.github.com/repos/fsyyft-ai/dsh-feishu-bridge) |
| 分类有效 | `remote` 对应从飞书或 Lark 远程操作 DSH。目录已有相近的桥接插件，所以投稿描述明确写出工作区导航、继续与关注会话、通过卡片作答。 [贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) · [同类条目](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/shizihu7-create__dsh-feishu-bridge.yml) |
| 描述准确 | 英文是必填的单行简介，以句号结束。中文可选，本项目也已提供。所述功能可在稳定版文档中核对。 [0.1.4 README](https://cdn.jsdelivr.net/npm/@fsyyft-ai/dsh-feishu-bridge@0.1.4/README.md) |
| 有 `dsh-plugin` 话题 | GitHub 已显示 `dsh-plugin`，仓库可见性也已改为 `public`。添加话题在仓库首页 **About → 齿轮 → Topics** 操作，可见性在仓库 Settings 单独修改。 [仓库 API](https://api.github.com/repos/fsyyft-ai/dsh-feishu-bridge) |

本项目选择从 npm 安装。投稿时官方源和国内镜像的 `latest` 均为 `0.1.4`，官方源的 `pre` 指向 `0.1.5-pre.r001`。稳定包的 `repository` 指回项目仓库，下载归档已核对，包含 Host、Web 入口、patch、locale、图标和文档。包声明 Node.js `>=24`、DSH `>=0.2.2-rc.5 <0.3.0-0`，覆盖当时检查所用的 `0.2.2-rc.5`。本次投稿核对未涵盖干净 profile 安装、插件激活和飞书实际收发。项目自己的发版操作见[插件开发、验收与发布](../.agents/rules/plugin-development.md#ci-与-npm-发布)。 [官方 dist-tags](https://registry.npmjs.org/-/package/@fsyyft-ai%2Fdsh-feishu-bridge/dist-tags) · [稳定包元数据](https://registry.npmjs.org/@fsyyft-ai%2Fdsh-feishu-bridge/0.1.4) · [国内镜像](https://registry.npmmirror.com/@fsyyft-ai%2Fdsh-feishu-bridge/latest)

模板还建议将官方 `@deepseek-ai/*` 包列为 `peerDependencies`。投稿时 `@deepseek-ai/schemastery` 仍列在 `dependencies`。市场卡片图标可选，要求使用 GitHub 托管的位图，条目省略 `icon` 时回退到作者头像。截图也可选，放在插件仓库中，通过与清单同级的 `screenshots.json` 声明。 [PR 模板](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/.github/pull_request_template.md) · [图标和截图规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md#icon--图标optional--可选)

## 创建并提交 PR

1. Fork `awesome-dsh-plugin/awesome-dsh-plugin`，把 Fork 的 `main` 同步到上游 `main`，再克隆 Fork。首次投稿使用 `fsyyft-ai/awesome-dsh-plugin`。
2. 从 Fork 的 `main` 创建 `add-dsh-feishu-bridge` 分支，新增 `data/plugins/fsyyft-ai__dsh-feishu-bridge.yml`。条目使用项目仓库的根 URL。npm 映射由目录自动识别，YAML 无需声明 `npm` 字段。

   ```yaml
   url: https://github.com/fsyyft-ai/dsh-feishu-bridge
   name: fsyyft-ai/dsh-feishu-bridge
   category: remote
   description:
     en: Browse DSH workspaces, resume and follow sessions, and answer DSH prompts in interactive cards from Feishu or Lark.
     zh: 在飞书或 Lark 中浏览 DSH 工作区、继续和关注会话，并通过交互卡片回答 DSH 提问。
   ```

3. 可在目录 Fork 内运行 `npm ci && node scripts/generate-readme.mjs`，在本地校验条目并预览生成的 README。完整 CI 仍由上游 PR 触发。提交时用 `git add -- data/plugins/fsyyft-ai__dsh-feishu-bridge.yml` 只暂存条目，再用 `git diff --cached --name-status` 确认暂存区只有这一份新增文件。
4. 提交并推送分支，打开 [PR 比较页](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/compare/main...fsyyft-ai:add-dsh-feishu-bridge?expand=1)。确认 **base** 为 `awesome-dsh-plugin/awesome-dsh-plugin:main`，**head** 为 `fsyyft-ai:add-dsh-feishu-bridge`。填写 PR 模板的六项勾选，可在正文补充用途和 npm 包名。
5. 查看 **PR check** 和之后的 **Submission gate**。前者执行格式检查、测试及站点构建，后者读取目标仓库的 bundle 声明和创建时间等信息。两项通过后仍需维护者评审。如果收到 `held: author`，按评论在原分支推送修复，再留一条评论说明改动，等维护者复审。 [PR 检查工作流](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/.github/workflows/pr-check.yml) · [Submission gate 工作流](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/.github/workflows/pr-gate.yml) · [评审和复审规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)

## 合并和上架验收

1. PR 页面显示 **Merged** 后，检查上游 `main` 是否已包含条目，再到社区市场按 `fsyyft-ai/dsh-feishu-bridge` 搜索。当目录已经收录但原生「发现」暂时搜不到时，确认 npm 映射已生成且格式 1 索引已经更新。 [社区目录](https://awesome-dsh-plugin.com/) · [原生「发现」索引](https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json)
2. 在兼容的干净 profile 中，从市场条目安装 `@fsyyft-ai/dsh-feishu-bridge`。记录解析到的版本、来源和插件加载状态。如需验收完整链路，按[机器人配置指南](feishu-bot-setup.md)配置测试机器人，再在授权聊天中验证工作区列表、继续会话和卡片作答。 [稳定包元数据](https://registry.npmjs.org/@fsyyft-ai%2Fdsh-feishu-bridge/latest)

## 首次投稿记录（2026-12-03，Asia/Shanghai）

- 用户先添加 `dsh-plugin`，随后将仓库从 Private 改为 Public。匿名 API 复查确认话题、可见性、默认分支和清单。公开前，匿名仓库 API 返回 404。 [公开仓库 API](https://api.github.com/repos/fsyyft-ai/dsh-feishu-bridge)
- 本地从 Fork 的 `main` 建立 `add-dsh-feishu-bridge`。目录自带的条目解析与 `validateEntries` 在临时目录验证通过。本地提交 `afe01d857`，消息为 `chore(plugins): 添加 fsyyft-ai/dsh-feishu-bridge`，只新增一份 YAML。用户随后推送分支并创建非草稿 PR #20724，正文勾选了全部六项并附英文介绍。 [提交](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20724/commits/afe01d8576ebc76beef4909e97137b9184c4bd39) · [PR 正文](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20724)
- 整理本文时，PR 为 **Open**，未合并。已看到首轮 **PR check** 启动，**Submission gate** 尚未出结果，也未看到评审请求修订。社区目录和格式 1 索引当时均未查到该条目。合并、市场可见及实际安装留待后续确认。 [PR 状态](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20724) · [当次 CI](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/actions/runs/47023834183)
