<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 启动私聊通知

[相关教训](../LESSONS.md#startup-notification)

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

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| STARTUP-01 | 桥接取得客户端后等待 30 秒。等待期间更改允许名单，或让 WebSocket 保持重连。 | 到点前无通知，到点读取实时客户端和名单。客户端存在时可尝试向当前有效个人发私聊卡，无需等到 WebSocket 在线。重复安排不会增加通知。 | [`startup sends a private card after 30 seconds using the installed version`](../../../test/bridge/bridge.test.js#L879)、[`scheduling reads the latest config and client after 30 seconds and cancels on stop`](../../../test/startup-notification.test.js#L421)、[`sends startup and private question cards by open_id and group question cards by chat_id`](../../../test/feishu-question-transport.test.js#L32)。 | [启动私聊、冷却与卡片字段](#启动私聊冷却与卡片字段)。部分覆盖，延迟及名单变更有步骤，重连状态下仍可尝试、卡片开关独立性和一轮只安排一次待补充。 |
| STARTUP-02 | 到期时通知关闭、凭据未齐、没有客户端或名单全无有效 ID。到点后单独打开开关或修改名单，另验证缺客户端后补齐连接。 | 不满足条件时无消息。单独改开关或名单不发起新一轮。未取得客户端后可在连接建立时安排。配置关闭「启用飞书卡片」时启动通知仍按独立规则处理。 | [`returns without sending if disabled, unconfigured, clientless or lacking valid recipients`](../../../test/startup-notification.test.js#L406)、[`scheduling reads the latest config and client after 30 seconds and cancels on stop`](../../../test/startup-notification.test.js#L421)、[`[STARTUP-02] bridge schedules after credentials arrive and skips late changes after an ineligible round`](../../../test/startup-notification.test.js#L23)。 | [启动私聊、冷却与卡片字段](#启动私聊冷却与卡片字段)。部分覆盖，延迟期关闭开关或撤权有步骤，到期后的变更、缺凭据恢复和卡片独立性待补充。 |
| STARTUP-03 | 名单同时含重复、无效及多个有效个人。首轮成功后在 5 分钟内按同一状态再次启动，加入新用户，并在窗口到期后重新启动。 | 每个有效个人最多各收一次，窗口内只通知新增且未冷却的用户，到期后再启动可生成新 UUID。共享状态的同进程并发实例也按用户去重。 | [`persistently deduplicates each user independently, including concurrently started instances`](../../../test/startup-notification.test.js#L316)。 | [启动私聊、冷却与卡片字段](#启动私聊冷却与卡片字段)。部分覆盖，双人和 5 分钟内重启有步骤，名单去重、窗口内新增及到期后新一轮待补充。 |
| STARTUP-04 | 模拟发送成功、非零错误码、返回值为空、有成功码但没有有效消息 ID，或活动日志记录失败。 | 只有成功码且消息 ID 去掉空白后非空才写成功时间。非超时失败留下待确认记录。活动日志记录成功消息 ID 或受限失败码，不包含卡片正文或收件人。日志失败不丢弃已确认回执。 | [`reports an invalid send response and preserves a successful receipt when logging fails`](../../../test/startup-notification.test.js#L367)、[`reuses the persisted pending card and UUID following a failed send across a restart`](../../../test/startup-notification.test.js#L340)、[`records startup delivery receipts and failures without storing the card or recipients in activity logs`](../../../test/bridge/bridge.test.js#L906)、[`[STARTUP-04] rejects a whitespace-only receipt ID and retains the pending delivery`](../../../test/startup-notification.test.js#L516)。 | 待补充，需有可控的真实失败响应并同时观察私聊与本地回执。 |
| STARTUP-05 | 发送没有在默认 10 秒内返回，仍具备发送资格时让第二次发送也超时。 | 两次传输用同一 UUID 和原卡片，至多重试一次。仍无法确认时保留待确认记录，无成功时间。 | [`send timeout retries exactly once with the same UUID and leaves a pending record after exhaustion`](../../../test/startup-notification.test.js#L385)、[`[STARTUP-05] waits the default ten seconds before each timeout and retries only once`](../../../test/startup-notification.test.js#L535)。新用例未注入发送时限，分别检查每次等待的 9,999 ms 和 10,000 ms 边界。 | 待补充，需控制实际超时并核对相同 UUID 在平台上的可见卡片数。 |
| STARTUP-06 | 待确认状态保留后重启，分别使用相同版本与新版本，再越过 5 分钟窗口重新启动。 | 同版本在窗口内复用原卡片及 UUID，包含原 Markdown 页脚。新版本在窗口内跳过该旧记录，到期后用当前版本生成新卡。 | [`reuses the persisted pending card and UUID following a failed send across a restart`](../../../test/startup-notification.test.js#L340)、[`an upgrade retains the ambiguous delivery window without sending an old-version card`](../../../test/startup-notification.test.js#L356)、[`[STARTUP-06] replays the original footer before upgrade cooldown expires and generates a new card afterward`](../../../test/startup-notification.test.js#L566)。 | 待补充，需可重现的确认丢失、同版本重启及升级步骤。 |
| STARTUP-07 | 开始后在采集运行信息、保存待确认记录或首次发送等待期间修改名单、关通知或更换平台和凭据。 | 后续发送重新检查开关、收件人和应用身份。取消授权只跳过该人员，开关或身份不匹配时阻止旧轮次余下发送及重试。 | [`checks authorization after facts, state save and before each send`](../../../test/startup-notification.test.js#L487)、[`[STARTUP-07] checks live authorization and app identity again before retrying a timed-out send`](../../../test/startup-notification.test.js#L593)。 | 待补充，现有只提供延迟期关闭或撤权，缺开始后的受控变更。 |
| STARTUP-08 | 在等待计时、排队、采集运行信息或待发送回执时停用插件或关闭宿主。 | 取消计时及本地等待，后续不再发送。已交给平台的请求仍可能在原私聊出现。 | [`scheduling reads the latest config and client after 30 seconds and cancels on stop`](../../../test/startup-notification.test.js#L421)、[`stop during process collection or on a pending send cancels the wait and prevents subsequent sends`](../../../test/startup-notification.test.js#L464)、[`an instance stopped before its queued work runs leaves state and transport untouched`](../../../test/startup-notification.test.js#L505)、[`[STARTUP-08] stopping an in-flight send leaves its attempt pending and bars the next recipient`](../../../test/startup-notification.test.js#L845)。这些用例验证本地取消及迟到回执不会改写状态。已提交请求是否在平台显示须在联调观察。 | 待补充，需分别在延迟期和已发请求待确认时停止，并观测两端。 |
| STARTUP-09 | 预置损坏或不可读的冷却文件，或让发送前的待确认状态无法落盘，再启动。 | 原状态文件保留。本轮不发送，诊断只含受限错误码，失败的临时写入被清理。 | [`fails closed on corrupt state and sanitizes write errors, even when the reporter throws`](../../../test/startup-notification.test.js#L650)、[`[STARTUP-09] fails closed on an inaccessible cooldown file and can read it after recovery`](../../../test/startup-notification.test.js#L629)。用例在读取边界注入 `EACCES`，验证拒绝发送、旧文件保留及修复后沿用冷却状态。 | 待补充，需隔离 profile 并核对预置故障、两端无发送和状态保留。 |
| STARTUP-10 | 分别通过桌面、CLI 和独立 Web 启动，核对实际安装、进程身份和卡片字段。 | APP、DSH 和插件各显示核实的版本。时间使用北京时间，APP 不可确认时显示「未确认」，额外运行参数不进入卡片。核实失败也不妨碍发送。 | [`displays runtime fields in the final order and keeps CLI or unavailable APP fields unknown`](../../../test/startup-notification.test.js#L673)、[`reads desktop product and runtime versions from the current ASAR and never forwards host arguments`](../../../test/startup-notification.test.js#L704)、[`checks Windows and Linux packaged layouts and omits unverifiable metadata`](../../../test/startup-notification.test.js#L743)、[`identifies npm CLI and Web hosts by their real entry and preserves an entry when app-boot is missing`](../../../test/startup-notification.test.js#L800)、[`[STARTUP-10] sends and persists a card even when desktop process metadata is unavailable`](../../../test/startup-notification.test.js#L877)。安装布局与进程信息由测试夹具提供，实际安装的三种宿主仍需联调。 | [启动私聊、冷却与卡片字段](#启动私聊冷却与卡片字段)。部分覆盖，已有版本、时间和桌面与 CLI／Web 字段检查，各平台进程来源及额外参数过滤缺独立步骤。 |
| STARTUP-11 | 在 profile 缺页脚、有定制 Markdown、有空白值、整条配置由表达式提供、初始化同时发生人工编辑或配置不可写时启用插件。 | 只补写缺失页脚，已有配置与并发修改优先。不可写或没有可用文本仍可用内置文案生成新卡。Web 表单不显示页脚字段。 | [`host persists the default startup footer once and preserves raw profile settings`](../../../test/host.test.js#L243)、[`a concurrent footer edit wins and shutdown cancels deferred initialization`](../../../test/host.test.js#L276)、[`whole-config expressions keep ownership of their profile settings`](../../../test/host.test.js#L301)、[`startup proceeds with the default footer when profile persistence is unavailable`](../../../test/host.test.js#L314)、[`a hot install initializes the footer outside the inherited HMR transaction`](../../../test/host.test.js#L329)、[`sends the configured startup footer and uses the default for missing or blank text`](../../../test/startup-notification.test.js#L691)、[`Web settings hide the startup footer and only save the edited setting`](../../../test/client.test.js#L340)。 | [启动私聊、冷却与卡片字段](#启动私聊冷却与卡片字段)。部分覆盖，已有自定义 Markdown 检查，热安装、并发、缺失或空白回退及不可写待补充。 |

### 自动化断言

下表摘录各用例的关键断言。定时、重启、平台回执以及宿主安装环境的替身见各用例。

| 测试文件与用例名 | 前置条件、触发动作与关键断言 |
| --- | --- |
| `bridge.test.js` · [`startup sends a private card after 30 seconds using the installed version`](../../../test/bridge/bridge.test.js#L879) | 模拟有客户端但 WebSocket 正重连，推进计时到 29,999 ms 时没有发送，再推进 1 ms 后检查卡片目标、实际版本字段及持久化成功时间。 |
| `startup-notification.test.js` · [`scheduling reads the latest config and client after 30 seconds and cancels on stop`](../../../test/startup-notification.test.js#L421) | 用假时钟在延迟期间改变名单，到点只发给新名单用户。重复安排无效，停止前后排入计时的回调均可取消。无客户端跳过后可再次安排。 |
| `startup-notification.test.js` · [`persistently deduplicates each user independently, including concurrently started instances`](../../../test/startup-notification.test.js#L316) | 并发启动实例，名单包含重复 ID、群 ID 和无效值。首次仅向两名有效用户各发一次，冷却中只发新增用户，达到 5 分钟后原用户收到使用新 UUID 的通知。 |
| `startup-notification.test.js` · [`[STARTUP-06] replays the original footer before upgrade cooldown expires and generates a new card afterward`](../../../test/startup-notification.test.js#L566) | 首次发送缺失回执后修改页脚，再用同版本启动，断言发送仍带已落盘的原卡片及 UUID。在 299,999 ms 使用新版本不发旧卡，300,000 ms 时用新页脚和 UUID 发送当前版本的卡。 |
| `startup-notification.test.js` · [`[STARTUP-05] waits the default ten seconds before each timeout and retries only once`](../../../test/startup-notification.test.js#L535) | 模拟不返回的两次发送，验证每次到 10 秒才超时，并核对两次调用参数相同，落盘记录仍缺少 `sentAt`。 |
| `startup-notification.test.js` · [`stop during process collection or on a pending send cancels the wait and prevents subsequent sends`](../../../test/startup-notification.test.js#L464) · [`[STARTUP-07] checks live authorization and app identity again before retrying a timed-out send`](../../../test/startup-notification.test.js#L593) | 查询或发送挂起时停止实例，断言退出等待且停止后续发送。首发超时后撤销第一位收件人权限，断言只继续发第二位。分别更改开关、App ID、密钥、平台时，首发后的所有发送停止。 |
| `startup-notification.test.js` · [`displays runtime fields in the final order and keeps CLI or unavailable APP fields unknown`](../../../test/startup-notification.test.js#L673) · [`sends the configured startup footer and uses the default for missing or blank text`](../../../test/startup-notification.test.js#L691) | 输入独立的启动时间和版本，验证完整字段顺序、时区及「未确认」占位。模拟发送时检查多行 Markdown 紧跟分隔线，空白与未配置时使用同一内置页脚。 |
| `startup-notification.test.js` · [`reads desktop product and runtime versions from the current ASAR and never forwards host arguments`](../../../test/startup-notification.test.js#L704) | 模拟当前桌面安装的清单与带私密参数的进程命令，断言 APP 与 DSH 版本分别取自对应清单，卡片只展示核实的入口并省略私密参数。 |
| `host.test.js` · [`host persists the default startup footer once and preserves raw profile settings`](../../../test/host.test.js#L243) | 使用缺少页脚的 profile 启用插件，放行延迟写入后断言只补齐页脚。再分别用已有默认、定制、空值或空白配置启用时保持原值。 |

### 启动私聊、冷却与卡片字段

**真实 DSH／飞书或 Lark 联调（本文未执行）**。在测试 profile 中配置两个已授权的个人 `open_id`，启动桥接后在各自私聊核对约 30 秒后的卡片、三类版本、时间及自定义 Markdown 页脚。成功后 5 分钟内重启，等待本次延迟结束并确认没有重复卡。另一次启动在延迟期间关闭通知或撤销其中一位的授权，分别核对两者均未收到或仅仍获授权者收到。桌面和 CLI／独立 Web 分别核对 APP 字段，发送情况以聊天中实际出现的卡片为准。
