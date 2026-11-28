<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# dsh-feishu-bridge

将飞书或 Lark 聊天接入 DeepSeek Harness（DSH）会话的插件。

## 安装

需要 DSH `>=0.2.2-rc.5 <0.3.0`。在 DSH 中打开 **插件 → 添加插件**，按需输入以下 npm 安装标识。

| 版本 | 安装标识 |
| --- | --- |
| 稳定版 | `@fsyyft-ai/dsh-feishu-bridge` |
| 预发布版 | `@fsyyft-ai/dsh-feishu-bridge@pre` |

## 飞书机器人配置

按[飞书机器人创建与权限配置](docs/feishu-bot-setup.md)创建并发布应用，然后在 DSH 的 **插件 → 飞书会话桥** 配置页填写 App ID、App Secret 和允许发言的 `open_id`。保存后点击「刷新诊断」查看连接状态。

### 插件配置页保存的位置

在 DSH 的 **插件 → 飞书会话桥** 配置页点击「保存」时，DSH 按以下方式保存你填入的值。

- **普通设置**（App ID、允许发言的 `open_id`、飞书或 Lark、消息与卡片选项等）保存在当前 DSH profile 的 `cordis.patch.yml` 中，条目 ID 为 `dsh-feishu-bridge`。桌面默认路径是 `~/.dsh/profiles/desktop/cordis.patch.yml`。
- **App Secret** 由 DSH 凭据服务保存，默认文件是 `~/.dsh/.credentials.yaml`，引用名为 `DSH_FEISHU_BRIDGE_APP_SECRET`。保存时留空会保留已存储的密钥。

### 日志与运行状态

| 内容 | 位置 |
| --- | --- |
| 飞书会话绑定、待处理队列、可重发结果、会话关注与待答记录 | `~/.dsh/fsyyft-ai/dsh-feishu-bridge/state.json` |
| 启动通知去重记录 | 同目录下的 `startup-notifications.json` |
| 消息处理及未授权访问日志 | `~/.dsh/fsyyft-ai/dsh-feishu-bridge/` 下的 `activity.log` 和 `unauthorized.log`。未授权日志可能包含发送者标识和正文摘要。 |
| 连接与诊断快照 | 同目录下的 `connection.json` 和 `diagnostics.json`。实时连接状态可在插件配置页刷新。 |

升级后首次启动时，如果新目录尚未创建，插件会从旧目录 `~/.dsh/feishu-bridge/` 复制已有的状态、日志和诊断文件。旧目录会保留，后续写入新目录。已有新目录时，插件直接使用其中的数据。Windows 上的 `~` 对应当前用户主目录。

### DEBUG 诊断日志

在飞书会话桥设置中将「桥接日志级别」切换为 `DEBUG` 并保存，即可在 `activity.log` 同目录查看 `debug.log`。默认 `INFO`。DEBUG 按 `traceId` 串联导航卡片回调、工作区保存、卡片发送或 PATCH、回调答复。每条记录包含 UTC 时间和耗时。发送结果记录飞书业务码，HTTP 状态和请求 ID 仅在 SDK 暴露时记录。日志不写入密钥、按钮令牌、聊天正文或卡片载荷。单文件超过 256 KiB 时轮转，保留一个旧文件 `debug.log.1`。复现结束后可以切回 `INFO`。

## 飞书导航与帮助

发送 `/help` 查看分类帮助。工作区、会话和待答等查看入口可直接从帮助卡打开。卡片关闭或发送失败时，机器人会回复文字帮助。

`/workspaces` 将当前工作区置顶。`/sessions` 在顶部显示当前工作区和会话，其他会话先列运行中，再列未运行，各组按更新时间从新到旧。`/use`、`/switch` 和 `/watch` 使用列表显示的序号。会话卡上的「取关」可以取消关注。

飞书卡片以北京时间显示完整时间，例如 `2026-11-10 10:10:18`。插件配置页的 Web 诊断使用相同格式，时区为 UTC。

## 启动通知与会话待答

- **启动私聊通知**默认开启。桥接启动连接约 30 秒后，向配置中的每位授权用户发送一张启动卡，展示主机、实际安装的插件版本、启动时间和 PID。Windows、macOS 和 Linux 均可发送，无法核实的桌面主进程字段显示「未确认」。同一用户 5 分钟内的成功通知记录跨重启有效。
- **关注会话**后，DSH 会通过飞书卡片发送该会话的显式提问。使用飞书消息或导航卡与已绑定会话交互会自动关注。用 `/watch [序号]` 或会话列表上的按钮也可以手动关注。`/unwatch [序号]` 会取消关注并保留该选择，直到你再次手动关注。
- **群聊待答**默认关闭。在配置页开启「群聊待答通知」后，从群聊关注的会话会把题卡发到原群，从桌面或飞书提交的答案也会更新到该群卡。群成员可以查看卡片，只有关注者能操作。私聊关注会把题卡发给本人。通过题卡切换会话会改变当前聊天绑定，在群里这是共享绑定。
- 用 `/watching` 查看当前聊天中的关注会话，用 `/pending` 查看待答。可在原题卡提交答案并在已答卡回顾结果，也可点击切换会话，再用 `/back` 返回。桌面和飞书同时作答时，已结算的题目会关闭提交入口。重启后，DSH 仍保留并允许继续作答的题目会在会话恢复时生成新卡。
- **工具权限审批提醒**会在 DSH 确认飞书发起的任务有待处理审批时私发给原发起人，同一目标的自动续轮也适用。请打开 DSH 中对应的会话完成审批。飞书 `/pending` 继续用于查看显式提问。

## 通过插件发送飞书消息

**`feishu_send` 发送或重试必须有有效的飞书请求。** 从私聊发起就发回同一个私聊，从群聊发起就发回原群。由桌面、CLI 或其他入口发起的任务可以通过已关注会话发送显式提问卡，其普通回复留在原会话。 [使用条件](docs/feishu-send.md#使用条件)

打开飞书客户端里与 DSH 机器人的聊天，在消息输入框发一句「请调用 `feishu_send`，把『飞书发送测试』作为一条单独的消息发到这个聊天」。发送成功后，同一聊天里会出现一条引用你请求的测试消息。 [操作步骤与附件示例](docs/feishu-send.md#先发一条测试消息) · [完整指南](docs/feishu-send.md)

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
