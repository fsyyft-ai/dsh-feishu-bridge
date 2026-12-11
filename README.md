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

### 桥接日志级别

在设置中选择 `WARN`（警告）、`INFO`（默认，含警告）或 `DEBUG`（含 INFO 和 WARN），保存后即时生效。日志目录为 `~/.dsh/fsyyft-ai/dsh-feishu-bridge/`。

- `activity.log` 记录处理摘要，条目标记为 `INFO` 或 `WARN`。未授权访问单独记入 `unauthorized.log`，运行诊断状态继续更新。
- `debug.log` 在 DEBUG 下按 `traceId` 串联导航回调、工作区保存、卡片更新和应答，包含 UTC 时间、耗时及 SDK 提供的业务码、HTTP 状态和请求 ID。该文件只记录诊断字段，超过 256 KiB 时轮转，保留一份 `.1`。
- `feishu-messages.log` 在 DEBUG 下逐条记录飞书入站事件、回调应答、出站 API 请求和结果。它包含消息正文、卡片内容及附件元数据，排除结构化凭据、回调令牌和附件二进制内容。文件以 `0600` 权限创建，超过 10 MiB 时轮转，保留一份 `.1`。切回 INFO 或 WARN 后停止写入，已有日志留在本机。

## 飞书导航与帮助

发送 `/help` 查看分类帮助。工作区、会话和待答等查看入口可直接从帮助卡打开。卡片关闭或发送失败时，机器人会回复文字帮助。

`/workspaces` 将当前工作区置顶。`/sessions` 在顶部显示当前工作区和会话，其他会话先列运行中，再列未运行，各组按更新时间从新到旧。`/use`、`/switch` 和 `/watch` 使用列表显示的序号。会话卡上的「取关」可以取消关注。

发送 `/stop` 或点击帮助卡「维护与恢复」页的「停止」，可停止当前绑定会话的本轮运行。会话空闲时，机器人会提示当前没有正在运行的任务。排队消息会保留，之后仍可执行。

会话空闲时，发送 `/models` 或点击帮助卡的「模型」打开独立的模型选择卡。下拉框显示每个模型的序号，点选后原卡显示结果。也可以用 `/model 3` 切换到这个聊天为当前会话最近打开的列表中的第 3 项，或用 `/model <模型名称>` 直接切换。遇到同名模型时，可按提示输入 `/model <提供方ID>/<模型ID>`。选择卡需要启用飞书卡片，按名称切换可直接使用文字命令。切换仅用于当前会话后续请求。

飞书卡片以北京时间显示完整时间，例如 `2026-11-10 10:10:18`。插件配置页的 Web 诊断使用相同格式，时区为 UTC。

## 正式回复签名

在 Web 插件设置中编辑「回复签名模板」(`replyFooterTemplate`)。未配置时使用以下模板。保存空文本或纯空格会隐藏签名和分隔线。签名使用原有回复样式，长回复只在最后一段显示签名。重发使用原回复生成时的签名。

```text
{MODEL} · {USAGE}  · {CONTEXTWINDOW} · 《{SESSION}》  · {SESSIONID} · {WORKSPACE} · {TIME} · {DURATION}  · {HOSTNAME}
```

| 变量 | 取值 |
| --- | --- |
| `{MODEL}` | 本轮最近一次模型调用的模型标识 |
| `{USAGE}` | 该次调用的输入 token 占模型上下文窗口的百分比，含 `%` |
| `{CONTEXTWINDOW}` | 该模型上下文窗口的 token 数 |
| `{INPUTTOKENS}` | 该次调用的输入 token 数，含缓存读写 |
| `{SESSION}` | 本轮结束时的会话名 |
| `{SESSIONID}` | 完整的 DSH 会话 ID |
| `{WORKSPACE}` | 本轮会话的工作目录，按现有路径规则显示 |
| `{WORKSPACENAME}` | 工作区显示名称，缺失时使用工作目录最后一级 |
| `{TIME}` | 本轮结束时的宿主本地时间，格式为 `MMddHHmm` |
| `{DURATION}` | 从本轮开始到结束的耗时，不含排队时间 |
| `{HOSTNAME}` | 插件运行所在主机的名称 |

缺失的变量值显示 `X`。变量区分大小写。模板字面文本仅可使用字母、数字、普通空格和 `·｜：:()《》、，。-`，花括号只能用于上表变量。网页会拒绝保存无效模板。手工配置了无效模板时，回复使用内置默认模板。

## 启动通知与会话待答

- **启动私聊通知**默认开启。桥接启动连接约 30 秒后，向配置中的每位授权用户发送一张启动卡，展示桌面 App、DSH 和插件的版本，以及主机、启动时间、进程编号和可核实的入口命令。Windows、macOS 和 Linux 均可发送，无法核实的字段显示「未确认」。同一用户 5 分钟内的成功通知记录跨重启有效。
- **启动通知页脚**可通过当前 profile 的插件配置项 `startupFooterMarkdown` 自定义，支持 Markdown 链接。插件首次启用时将默认欢迎语和反馈链接写入缺少该项的配置。空值或纯空白使用默认文案。Web 配置表单隐藏该项，`/help` 的文案独立于此配置。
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
