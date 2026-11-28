<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 变更日志

本文件记录项目的主要变更，格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.4]

### 新增

- **在飞书跟进 DSH 会话的待答问题。** 与已绑定会话交互可自动关注，也可用会话卡或 `/watch` 手动关注。用「取关」或 `/unwatch` 取消后，需再次手动关注才会恢复通知。用 `/watching` 查看关注，用 `/pending` 查看待答。可直接在题卡作答并回顾结果，或切到提问会话后用 `/back` 返回。桌面与飞书同时作答时，以先被接受的答案为准。重启后，宿主仍允许作答的问题会在会话恢复时生成新卡。
- **可选的群聊待答通知。** 私聊关注会将题卡发给关注者。群聊待答默认关闭，在插件设置中开启后，题卡发到原群，群成员可查看，只有关注者能操作。通过题卡切换会话会更新该群的共享绑定。 [配置与使用说明](README.md#启动通知与会话待答)
- **桥接启动私聊通知。** 默认开启，可在插件设置中关闭。桥接连接启动约 30 秒后向允许名单中的用户发送启动卡，显示主机、已安装的插件版本、启动时间和 PID。支持在 Windows、macOS 和 Linux 上核验桌面主进程，无法核实的字段显示「未确认」。同一用户的成功通知在 5 分钟内跨重启去重。
- **分类帮助卡。** `/help` 按工作区与会话、关注与待答、维护与恢复展示命令，可直接查看工作区、会话、状态、待答与关注列表。卡片关闭或发送失败时回复文字帮助。

### 变更

- **工作区和会话列表改用双列操作。** 工作区列表将当前工作区置顶。会话卡顶部先显示当前工作区和当前会话，再依次列出运行中、未运行的其他会话，各组按更新时间倒序。卡片与文字列表使用相同序号，可直接用于 `/use`、`/switch`、`/watch` 和 `/unwatch`。
- **统一时间格式。** 飞书启动通知和会话列表使用北京时间，DSH 插件配置页的 Web 诊断使用 UTC，均显示为 `YYYY-MM-DD HH:mm:ss`。
- **允许名单支持中文标点。** 配置多个 `open_id` 时，可使用中文逗号 `，` 和中文分号 `；` 分隔。

## [0.1.3]

### 新增

- **在飞书或 Lark 中使用 DSH。** 在私聊或群聊里向机器人发送文字、图片或文件，在原聊天中接收答复和附件。机器人通过长连接接收消息和卡片操作，按发送者的 `open_id` 允许名单授权。群聊免 `@` 需要飞书应用开通 `im:message.group_msg` 权限。 [飞书机器人配置指南](docs/feishu-bot-setup.md)
- **在聊天里管理 DSH 会话。** 用命令或卡片选择工作区、继续已有会话或新建会话。用 `/compact` 压缩上下文、`/status` 查看当前绑定和队列、`/unbind` 解除绑定。发往同一会话的普通消息会排队，正在执行的回合可以继续完成。
- **跟踪执行进度并重发结果。** 可通过表情和进度卡查看请求接收、执行进度及工具状态，最终答复引用原消息。结果未送达时，可通过按钮或 `/resend` 重发已有结果，无需重新运行模型。
- **让 Agent 回传指定内容。** 在有飞书来源的会话中，Agent 可按用户授权通过 `feishu_send` 发送文本、图片或文件，也可查询送达状态和重试。
- **在 DSH 插件页配置和排查连接。** 中英文界面支持配置机器人凭据、允许名单、状态表情和卡片，并查看连接状态与最近收发时间。App Secret 由 DSH 凭据服务管理。 [配置位置](README.md#插件配置页保存的位置)
- **重启后接续会话绑定。** 保留会话绑定、消息去重记录、待处理队列和可重发结果。重启前已提交但状态不明的请求会标记为中断，避免重复执行。日志和诊断可在本地查看。 [日志与运行状态](README.md#日志与运行状态)

## [0.1.2]

### 新增

- 在 npm 包中提供飞书机器人配置指南，覆盖应用创建、权限申请、事件订阅、卡片回调和发布设置。

### 变更

- 将插件图标迁至 `assets/` 并用 Git LFS 管理，保留原 npm 图标导出入口。

## [0.1.1]

### 新增

- 新增 macOS、Linux 和 Windows 的项目初始化入口及使用说明。

### 变更

- 分支推送自动发布 npm 预发布版，匹配的 `vX.Y.Z` Git 标签触发正式版发布。

## [0.1.0]

### 新增

- 首次发布可安装的 DSH Host 插件基础结构，提供图标和中英文元数据。

[未发布]: https://github.com/fsyyft-ai/dsh-feishu-bridge/compare/v0.1.4...develop
[0.1.4]: https://github.com/fsyyft-ai/dsh-feishu-bridge/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/fsyyft-ai/dsh-feishu-bridge/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/fsyyft-ai/dsh-feishu-bridge/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/fsyyft-ai/dsh-feishu-bridge/compare/9161cde...v0.1.1
[0.1.0]: https://www.npmjs.com/package/@fsyyft-ai/dsh-feishu-bridge/v/0.1.0
