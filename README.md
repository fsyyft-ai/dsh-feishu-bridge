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
| 飞书会话绑定、待处理队列和可重发结果 | `~/.dsh/fsyyft-ai/dsh-feishu-bridge/state.json` |
| 消息处理及未授权访问日志 | `~/.dsh/fsyyft-ai/dsh-feishu-bridge/` 下的 `activity.log` 和 `unauthorized.log`。未授权日志可能包含发送者标识和正文摘要。 |
| 连接与诊断快照 | 同目录下的 `connection.json` 和 `diagnostics.json`。实时连接状态可在插件配置页刷新。 |

升级后首次启动时，如果新目录尚未创建，插件会从旧目录 `~/.dsh/feishu-bridge/` 复制已有的状态、日志和诊断文件。旧目录会保留，后续写入新目录。已有新目录时，插件直接使用其中的数据。Windows 上的 `~` 对应当前用户主目录。

## 通过插件发送飞书消息

**发送或重试必须有有效的飞书请求。** 从私聊发起就发回同一个私聊，从群聊发起就发回原群。从 DSH 桌面端、DSH CLI 或其他非飞书入口发起的新任务没有飞书收件目标，即使该会话以前绑定过飞书，也不会发给任何飞书用户或群。插件未提供本机命令行发送入口。 [使用条件](docs/feishu-send.md#使用条件)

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
