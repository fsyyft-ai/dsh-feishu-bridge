<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 启动私聊通知

## 职责与边界

桥接启动连接后，向配置允许的个人发送一张「DSH · 飞书桥已启动」私聊卡，并记录发送结果，供重启后继续去重。凭据、平台和允许发言名单由[桥接配置与运行诊断](bridge-configuration.md)维护。通知来自启动时机，用户无需进入私聊或发命令。

## 入口与行为

### 发送时机与收件人

- **插件 → 飞书会话桥 → 启动私聊通知**默认开启。桥接取得连接客户端后安排一次 30 秒延迟，到时读取当时的客户端和设置。客户端已存在就可尝试发送，WebSocket 的「在线」状态无须先成立。启动时凭据缺失，可在稍后补齐并建立连接后安排。
- 收件人从 `allowOpenIds` 取，支持空白和半角、全角逗号与分号。按用户去重，仅接受 `ou_` 后接英文字母或数字的个人 `open_id`。到点时开关关闭、名单无有效值或没有可用客户端会跳过。到点后再打开开关或修改名单，单独保存这些设置不会发起一轮新的通知。卡片发给个人私聊，独立于菜单和消息卡片开关。
- 一轮开始后，逐个发送前和超时重试前均复查开关、收件人授权及应用凭据与平台。取消授权会跳过该收件人，应用 ID、密钥、平台或通知开关变化会阻止与旧设置相关的后续发送。插件停用或宿主关闭时会取消计时和本插件正在等待的查询或发送结果，并停止后续发送。已经交给飞书的请求仍可能送达。

### 冷却、重启与回执

| 情况 | 通知行为 |
| --- | --- |
| 获得成功回执 | 只有返回成功码且携带非空消息 ID 才记为成功。同一 `open_id` 在 5 分钟内再次启动或热加载时跳过。各用户独立计时，名单新增用户仍可收到。 |
| 发送超时 | 默认等待 10 秒，超时后在仍满足发送条件时用原卡片和同一 UUID 重试一次。其他发送失败在本轮记为待确认。 |
| 带着待确认记录重启 | 发送前已保留卡片、发送时间、UUID 和插件版本。5 分钟内同版本再次启动可用原卡片和 UUID 补发。如果版本改变，在窗口内跳过这条旧卡，窗口到期后的下一次符合条件的启动可发当前版本的新卡。 |
| 冷却文件损坏或不可读 | 保留原文件，本次跳过发送。无法保存待发送记录时也会中止此轮。 |

记录位于运行目录内的 `startup-notifications.json`。5 分钟是去重窗口，窗口经过后仍需新的启动轮次触发发送。`activity.log` 按级别记录成功消息 ID 或失败码，启动通知的卡片正文和收件人不写入这份活动摘要。DEBUG 消息日志的内容范围见[桥接配置与运行诊断](bridge-configuration.md#诊断与运行数据)。

### 卡片与页脚

卡片分别显示 APP 名称与版本、DSH 运行时版本和桥接插件已安装包的版本。桌面产品版本来自当前桌面安装，DSH 版本来自当前宿主安装中核实的运行时包。卡片还展示主机、操作系统／APP／DSH／插件的启动时间、后三者的进程编号和可核实的 APP／DSH 入口命令。插件与 DSH 宿主同进程，使用相同的进程编号，启动时间分别记录。时间使用北京时间。命令仅展示核实的可执行路径和入口等固定信息，额外启动参数不会透传。CLI 或独立 Web 宿主可以显示已核实的 DSH 信息，APP 字段通常显示「未确认」。各环境中无法核实的字段均显示「未确认」，卡片仍可发送。

页脚位于分隔线下方。通过当前 profile 的 `startupFooterMarkdown` 设置飞书 Markdown，可写多行文字和链接。Web 表单只提供通知开关。配置缺少页脚时，插件启用后会尝试写入内置欢迎语和反馈链接，已有设置及由整条表达式提供的配置优先。未设置、空值、纯空白或无法写入 profile 时，生成新卡会使用内置文案。待确认记录补发原卡片时保留其原有页脚。`/help` 和正式答复使用各自的文案配置。[启动通知与会话待答](../../../README.md#启动通知与会话待答)

## 实现依据

- `activateHost()`、`needsStartupFooter()` · 传入安装包版本，初始化缺失的 profile 页脚并保留已有内容。[index.ts](../../../src/index.ts#L65)
- `createBridge()` 内的 `start()`、`stop()` · 在取得连接后安排通知，关闭桥接时取消等待，并通过启动活动记录报告结果。[bridge.ts](../../../src/bridge.ts#L330)
- `createStartupNotification()` 内的 `schedule()`、`ready()`、`sendAttempt()`、`stop()` · 按实时名单发送、持久化冷却记录、复用 UUID、识别回执和停止后续发送。[startup-notification.ts](../../../src/startup-notification.ts#L432)
- `startupFacts()`、`runtimeMetadata()`、`startupCard()` · 核实当前安装、桌面进程和运行时信息，生成含版本与 Markdown 页脚的卡片。[startup-notification.ts](../../../src/startup-notification.ts#L243)
- `sendStartupPrivate()` · 以 `open_id` 为目标发送私聊卡。[feishu.ts](../../../src/feishu.ts#L473)

## 如何验证

下表引用现有自动化测试的断言，本文编写时未运行测试。

| 测试文件与用例名 | 前置条件、触发动作与关键断言 |
| --- | --- |
| `bridge.test.js` · [`startup sends a private card after 30 seconds using the installed version`](../../../test/bridge/bridge.test.js#L879) | 模拟有客户端但 WebSocket 正重连，推进计时到 29,999 ms 时没有发送，再推进 1 ms 后检查卡片目标、实际版本字段及持久化成功时间。 |
| `startup-notification.test.js` · [`scheduling reads the latest config and client after 30 seconds and cancels on stop`](../../../test/startup-notification.test.js#L359) | 用假时钟在延迟期间改变名单，到点只发给新名单用户。重复安排无效，停止前后排入计时的回调均可取消。无客户端跳过后可再次安排。 |
| `startup-notification.test.js` · [`persistently deduplicates each user independently, including concurrently started instances`](../../../test/startup-notification.test.js#L254) | 并发启动实例，名单包含重复 ID、群 ID 和无效值。首次仅向两名有效用户各发一次，冷却中只发新增用户，达到 5 分钟后原用户收到使用新 UUID 的通知。 |
| `startup-notification.test.js` · [`reuses the persisted pending card and UUID following a failed send across a restart`](../../../test/startup-notification.test.js#L278) · [`an upgrade retains the ambiguous delivery window without sending an old-version card`](../../../test/startup-notification.test.js#L294) | 模拟发送失败或缺失回执，再使用同一状态文件启动。相同版本复用卡和 UUID，版本变化时在窗口内无发送，窗口到期后再次启动显示新版本。 |
| `startup-notification.test.js` · [`send timeout retries exactly once with the same UUID and leaves a pending record after exhaustion`](../../../test/startup-notification.test.js#L323) | 模拟不返回的发送 Promise，分别推进两次发送超时，断言两次调用参数相同，记录仍缺少 `sentAt`。 |
| `startup-notification.test.js` · [`stop during process collection or on a pending send cancels the wait and prevents subsequent sends`](../../../test/startup-notification.test.js#L402) · [`checks authorization after facts, state save and before each send`](../../../test/startup-notification.test.js#L425) | 查询或发送挂起时停止实例，断言退出等待且停止后续发送。另在采集时撤销第一位收件人授权，断言只发第二位，再在持久化后改动开关、凭据或名单，断言不再发送。 |
| `startup-notification.test.js` · [`displays runtime fields in the final order and keeps CLI or unavailable APP fields unknown`](../../../test/startup-notification.test.js#L477) · [`sends the configured startup footer and uses the default for missing or blank text`](../../../test/startup-notification.test.js#L495) | 输入独立的启动时间和版本，验证完整字段顺序、时区及「未确认」占位。模拟发送时检查多行 Markdown 紧跟分隔线，空白与未配置时使用同一内置页脚。 |
| `startup-notification.test.js` · [`reads desktop product and runtime versions from the current ASAR and never forwards host arguments`](../../../test/startup-notification.test.js#L508) | 模拟当前桌面安装的清单与带私密参数的进程命令，断言 APP 与 DSH 版本分别取自对应清单，卡片只展示核实的入口并省略私密参数。 |
| `host.test.js` · [`host persists the default startup footer once and preserves raw profile settings`](../../../test/host.test.js#L224) | 使用缺少页脚的 profile 启用插件，放行延迟写入后断言只补齐页脚。再分别用已有默认、定制、空值或空白配置启用时保持原值。 |

**真实 DSH／飞书或 Lark 联调（本文未执行）**。在测试 profile 中配置两个已授权的个人 `open_id`，启动桥接后在各自私聊核对约 30 秒后的卡片、三类版本、时间及自定义 Markdown 页脚。成功后 5 分钟内重启，等待本次延迟结束并确认没有重复卡。另一次启动在延迟期间关闭通知或撤销其中一位的授权，分别核对两者均未收到或仅仍获授权者收到。桌面和 CLI／独立 Web 分别核对 APP 字段，发送情况以聊天中实际出现的卡片为准。
