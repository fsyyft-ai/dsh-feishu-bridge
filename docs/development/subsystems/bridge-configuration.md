<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 桥接配置与运行诊断

[相关教训](../LESSONS.md#bridge-configuration)

## 职责与边界

从 DSH 安装插件及配置飞书或 Lark 应用开始，到保存账号和消息体验设置、启动或更新长连接，并提供连接与消息诊断。当前 DSH profile 保存设置，DSH 凭据服务保存新密钥，桥接插件读写运行状态与本地日志。启动私聊的发送、去重与页脚见[启动私聊通知](startup-notification.md)。

## 入口与行为

### 安装与保存

1. 在 DSH 打开 **插件 → 添加插件**，选择稳定版或预发布版。DSH 版本要求与 npm 安装标识见[安装](../../../README.md#安装)。
2. 创建并发布目标平台的自建应用，添加机器人并配置权限、事件与回调。使用长连接订阅时，保存订阅前需要用同一个应用的凭据启动接收端。飞书的步骤和权限清单见[飞书机器人创建与权限配置](../../feishu-bot-setup.md)。
3. 在 **插件 → 飞书会话桥** 配置页选择「飞书」或「Lark」，输入该平台的 App ID、App Secret 和允许发言的 `open_id`，再保存。

普通设置只提交已编辑的字段，写入当前 profile 的 `cordis.patch.yml` 插件条目。桌面默认使用 `~/.dsh/profiles/desktop/cordis.patch.yml`。App Secret 写入 DSH 凭据服务，默认存放于 `~/.dsh/.credentials.yaml`，引用名为 `DSH_FEISHU_BRIDGE_APP_SECRET`。密码框打开时为空，保存时留空或只输入空白会保留原凭据。桥接优先使用凭据服务返回的值，未取得值时兼容旧 profile 中的 `appSecret`。[插件配置页保存的位置](../../../README.md#插件配置页保存的位置)

同时修改密钥和普通设置时，先写入凭据，再按开始编辑时的配置版本保存普通设置。凭据服务不可用或写入失败时保留草稿。凭据写入后若普通设置保存失败，界面会提示可能已保存密钥，普通配置尚未确认，并保留草稿。其他位置已更新配置时，界面提示冲突。「丢弃草稿并重新加载」使用最新可用配置并清空本次输入的密钥，已保存的凭据继续保留。保存成功表示数据已保存，连接和收发需独立验证。

运行中的桥接读取已保存的设置。App ID、App Secret 或平台变更时，桥接先停用旧连接，再尝试建立新连接，旧连接上的导航卡操作会失效。普通消息体验或日志级别变更在后续操作中生效，已有连接继续使用，已接纳的请求可能沿用接纳时的设置。

### 授权与消息体验

「允许发言的 `open_id`」支持空白、半角或全角逗号和分号。列表留空时，用私聊给机器人发消息可取得自己的 `open_id`，加入列表后才能发起会话请求。未列入的发件人收到未授权提示，消息不会进入 DSH 会话。群聊默认允许已授权用户不带 `@` 触发。启用此行为还需按配置页提示授予群消息权限并发布应用。关闭后，群消息需要携带提及信息，仍检查发件人授权。

| 设置 | 默认值与可见效果 |
| --- | --- |
| 已接收、处理中、完成表情 | 默认分别为 `Get`、`OnIt`、`Done`，各自可关闭。接纳、处理中、正式结果及必要附件送达时分别显示。候选随飞书或 Lark 切换，表单保留现有的非清单 Key。 |
| 飞书卡片与进度展示 | 默认启用卡片，使用单张进度卡，也可关闭进度展示。正式答复与进度分开发送。每个进度区默认展示最近 10 条，可设为 1–64 条，累计次数照常计数。 |
| 正式答复页脚 | 支持单行纯文本和配置页列出的变量，最多 512 字符，留空或只输入普通空格可关闭。[正式回复签名](../../../README.md#正式回复签名) |
| 附加发送者信息 | 默认关闭。开启后，发送者的飞书 Open ID（`open_id`，以 `ou_` 开头）、chat ID 和 message ID 会作为提示写入模型上下文。`sender_id` 是前缀中的字段名，字段值为用户在当前应用内的 Open ID。桥接在写入前缀之前独立检查白名单。 |
| 启动私聊通知与群聊待答 | 启动私聊默认开启。群聊待答默认关闭，开启后已订阅的群聊可收到待答卡。两者使用各自的开关与收件规则，关闭「启用飞书卡片」后仍可按原规则发送。 |
| 群聊异常通知 | 默认关闭。开启群聊待答和群聊异常通知后，已关注会话的群每轮失败只收到一张主动通知。私聊关注不依赖群聊开关。 |
| 压缩最大时长 | 仅用于 `/compact`，默认 300 秒。接受 0–2147483 的整数，0 表示无限等待。到期请求取消，实际结果可在会话中查看。[会话历史压缩](session-compaction.md) |

请求回复固定引用原始飞书消息，普通会话结果固定回传由飞书发起的请求。

### 诊断与运行数据

点击「刷新诊断」读取后端快照，页面显示凭据是否配置齐全、WebSocket 是否在线、最近入站和最近出站成功时间。刷新由用户主动触发，时间使用 UTC。未获取到快照或刷新失败时显示「未验证」，获取快照但无对应时间时显示「暂无记录」。应用凭据的实际有效性、消息是否送达，分别通过开放平台核对和一条已授权的端到端请求来确认。入站时间证明桥接记录到了消息，是否进入处理还需看原消息的接收反馈，最终交付以正式答复和必需附件为准。

默认运行目录是 `~/.dsh/fsyyft-ai/dsh-feishu-bridge/`，其中 `state.json` 保存聊天绑定、待处理队列和可重发结果等状态，`startup-notifications.json` 保存启动通知记录，`connection.json` 和 `diagnostics.json` 提供本地快照。升级后启动时，若目标目录不存在，插件从 `~/.dsh/feishu-bridge/` 复制 `state.json`、`activity.log`、`unauthorized.log`、两种日志各自的 `.1` 及两个快照文件中已有的普通文件。旧目录保留，后续写入新目录。检查时目标目录已存在便直接使用，空目录也算已存在。读取、复制或发布后的检查失败会停止本次启动，修正后可重新启动。临时文件、符号链接、DEBUG 日志和启动通知记录不在这次迁移的复制范围内。并发创建时的取舍与修正步骤见 [CONFIG-09](#config-09-并发发布与事后校验)。

| 日志级别与文件 | 内容与保留 |
| --- | --- |
| `WARN` 与 `INFO` | `WARN` 在 `activity.log` 保留失败摘要，`INFO` 为默认级别，还记录普通活动摘要。摘要包含消息或请求 ID、阶段和错误码等字段。`unauthorized.log` 单独记录未授权访问，可能含发送者标识和正文摘要。运行诊断在各级别继续更新。 |
| `DEBUG` 的 `debug.log` | 在 INFO 和 WARN 的基础上，记录导航和卡片操作阶段、耗时、可用的 SDK 错误码、HTTP 状态及请求 ID 等诊断字段。 |
| `DEBUG` 的 `feishu-messages.log` | 记录入站事件、回调应答、出站请求和结果，可含消息正文、卡片内容和附件元数据。结构化凭据、回调令牌和当前 App Secret 的字面值会被替换，附件二进制以占位记录。正文仍可能含敏感信息。 |

日志按大小轮转，超过阈值后在下一次写入前保留一份 `.1`。`activity.log`、`unauthorized.log` 和 `debug.log` 的阈值为 256 KiB，`feishu-messages.log` 为 10 MiB，新建日志的权限为 `0600`。切回 INFO 或 WARN 后停止新增 DEBUG 记录，已写入的文件留在本机。

## 实现依据

- `FeishuConfig()`、`save()`、`refreshDiagnostics()` · 显示 Web 表单、分别保存凭据与普通字段、按需读取诊断快照。[client.ts](../../../src/client.ts#L361)
- `Config`、`activateHost()` · 定义设置默认值，以凭据引用取密钥，响应设置与凭据更新，并提供诊断路由。[index.ts](../../../src/index.ts#L37)
- `createBridge()` 内的 `start()`、`reconnect()`、`liveConfig()` 和 `receiveMessage()` · 处理默认存储启动、连接更新和消息授权。[bridge.ts](../../../src/bridge.ts#L429)
- `writeProbe()`、`diagnostics()` · 启动时写入 `started` 诊断记录，配置页刷新时提供桥接当前状态。[启动探测](../../../src/bridge.ts#L2114) · [诊断快照](../../../src/bridge.ts#L415)
- `bridgeStoragePaths()`、`migrateBridgeStorage()` · 确定运行目录、迁移已保存的文件集合并检查发布结果。[storage.ts](../../../src/bridge/storage.ts#L17)
- `appendRotated()`、`appendActivity()`、`recordActivity()`、`recordUnauthorized()` · 写入并轮转各类桥接日志和快照。[bridge.ts](../../../src/bridge.ts#L1109)
- `traceSnapshot()`、`createTraceEmitter()` · 在 DEBUG 抓取消息详情时处理凭据和附件内容。[feishu.ts](../../../src/feishu.ts#L92)

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| CONFIG-01 | 在隔离 DSH profile 安装稳定版或预发布版，选择飞书或 Lark，保存应用凭据并完成开放平台长连接配置。 | DSH 加载所选插件，完整凭据传给所选平台。保存成功和实际连接、收发分别核对。 | [`published compatibility sets a DSH minimum and no upper bound`](../../../test/package.test.js#L45)、[`npm tarball has the expected files and works in an offline consumer`](../../../test/package.test.js#L57)、[`connect dispatches normalized callbacks, exposes SDK status, and filters replaced connections`](../../../test/feishu.test.js#L85)。部分覆盖，兼容版本门槛、预发布包在离线 npm 项目安装及模拟平台映射有断言。稳定版和预发布版各自在 DSH 插件管理器的安装、加载及真实平台接入仍缺验证。 | [配置、诊断与收发冒烟](#配置诊断与收发冒烟)包含稳定版与预发布版分别安装和双平台收发步骤，需授权测试环境执行。 |
| CONFIG-02 | 同时编辑普通设置和非空密钥，保存未返回时重复提交或点重新加载。再分别只改密钥、仅改普通设置且密码留空。 | 密钥原值先写入凭据，普通设置随后带草稿版本仅提交编辑字段。保存进行中不会重复提交或丢弃草稿。只改密钥无需写普通设置，留空密码不会覆盖现有凭据，成功后清空输入。 | [`saves raw credentials before trimmed settings with an optimistic revision and blocks duplicate actions`](../../../test/client.test.js#L529)、[`Web settings hide the startup footer and only save the edited setting`](../../../test/client.test.js#L340)、[`validates both inclusive integer ranges and skips empty saves`](../../../test/client.test.js#L499)。 | [配置、诊断与收发冒烟](#配置诊断与收发冒烟)。部分覆盖，首存及留空续存有步骤，重复操作、单独改密钥及两类写入的先后待补充。 |
| CONFIG-03 | 草稿所在配置加载中、不可用或只读，或提交空草稿、越界整数和非法页脚。 | 页面显示对应状态。加载中、不可写、没有改动或输入非法时，普通配置与凭据无写入。有效整数端点可保存。旧 profile 中非法页脚仍可修改其他字段。 | [`loading, unavailable, and read-only snapshots block saves and update without remounting`](../../../test/client.test.js#L458)、[`validates both inclusive integer ranges and skips empty saves`](../../../test/client.test.js#L499)、[`invalid reply footer drafts block both configuration and credential writes`](../../../test/client.test.js#L391)、[`an invalid manual reply footer configuration does not block unrelated edits`](../../../test/client.test.js#L411)。 | 不适用：表单校验和拒绝保存可以在 DSH 单端观察。 |
| CONFIG-04 | 凭据服务缺失或写失败，或密钥已获成功回执后普通配置保存失败。 | 凭据失败时不会继续提交普通配置。普通配置失败时界面保留草稿，依是否已尝试写入密钥显示相应反馈，隐藏远端错误详情，可重试。 | [`missing and failed credential writes retain the draft and suppress remote error text`](../../../test/client.test.js#L571)、[`Host mutation failures retain drafts and distinguish partial credential saves`](../../../test/client.test.js#L658)。 | 不适用：这里检查 DSH 保存、失败提示及草稿的单端行为。保存后对连接的影响见 CONFIG-06。 |
| CONFIG-05 | 草稿存在时由其他入口更新 profile，分别让更新发生在提交前和凭据写入等待期间，再丢弃草稿。 | 过期草稿不会覆盖新版普通配置。等待期间变更时普通写入仍使用旧版本，界面同时提示部分保存与冲突。重新加载显示最新字段并清空输入和草稿，先前成功保存的凭据保留。 | [`a stale draft preserves edits and its revision until reload clears them`](../../../test/client.test.js#L479)、[`a revision change during credential storage still fences the pending settings mutation`](../../../test/client.test.js#L592)、[`[CONFIG-05] reload after a partial save keeps the stored credential and discards the stale draft`](../../../test/client.test.js#L609)。新用例用有状态的模拟凭据服务核对保留值及重新加载后的下一次普通配置保存。 | 不适用：竞争设置版本及丢弃草稿属于 DSH 的本地配置流程。 |
| CONFIG-06 | 桥接在凭据缺失时启动，随后补齐。保持凭据不变或轮换 App ID、密钥、平台，在新旧连接各发送探针。 | 配置齐全后开始尝试连接。凭据服务值优先，缺值兼容旧密钥。仅普通设置变更时保留已建立连接。改变凭据或平台时先停旧连接，旧连接的菜单失效，失败后可重新配置。 | [`host exposes diagnostics, forwards events, reloads changed settings and cleans up`](../../../test/host.test.js#L85)、[`connects with current config, restarts on credential change, and invalidates the previous card menu`](../../../test/bridge/bridge.test.js#L2810)、[`[CONFIG-06] experience edits keep the socket and independent App ID and platform edits retire it`](../../../test/bridge-configuration-scenarios.test.js#L68)。 | [配置、诊断与收发冒烟](#配置诊断与收发冒烟)。部分覆盖，首连、普通设置续存有操作，旧菜单及身份轮换、失败后恢复待补充。 |
| CONFIG-07 | 在飞书与 Lark 间切换表单平台，选择表情 Key 或关闭阶段并保存。 | 列表按平台显示，保留保存值或草稿中不在目录内的 Key，保存 Key 或对应的空值。普通消息上的阶段表现见 [DELIVERY-08](chat-message-delivery.md#业务测试矩阵)。 | [`renders each localized official reaction Key and saves only keys or the empty off value`](../../../test/client.test.js#L262)、[`filters the Lark emoji catalog and preserves saved or unsaved keys outside it`](../../../test/client.test.js#L303)。 | 不适用：本行验证本地目录与字段保存。实际飞书表情投递见 DELIVERY-08。 |
| CONFIG-08 | 打开配置页，手动连续两次刷新诊断，再让查询失败并重试。已授权探针完成正文及附件投递后刷新。 | 打开页面不会请求快照，等待期间只发一次同源查询。成功显示凭据齐全及连接状态、UTC 时间或「暂无记录」，失败清空旧快照并允许重试。进站时间来自桥接记录，出站时间在结果和附件完整送达时更新。 | [`manual diagnostics use a single same-origin request and display only typed status and UTC timestamps`](../../../test/client.test.js#L678)、[`failed or malformed diagnostic responses clear the last snapshot and allow retry`](../../../test/client.test.js#L716)、[`[CONFIG-08] diagnostics route reports ingress and advances egress only after the required attachment receipt`](../../../test/bridge-configuration-scenarios.test.js#L127)。页面渲染和桥接投递分别使用模拟平台验证，诊断路由读取实际桥接实例。 | [配置、诊断与收发冒烟](#配置诊断与收发冒烟)。部分覆盖，正常刷新和收发有操作，失败重试及凭据齐全但离线的分离观察待补充。 |
| CONFIG-09 | 旧运行目录有指定状态与日志，新目录不存在、已存在或迁移中被其他实例创建，启动插件。 | 完整暂存目录通过重命名一次发布，旧目录保留。检查时已有目标便沿用，最终检查后的空目录覆盖风险按约定接受。发布结果异常时停止启动并提示修正。没有旧目录可正常启动，新活动写入新目录。 | [`migration leaves the destination parent absent when the old directory is absent`](../../../test/bridge-storage.test.js#L41)、[`migration preserves an existing destination, including an empty directory`](../../../test/bridge-storage.test.js#L47)、[`migration publishes all committed bridge files together and keeps the old files`](../../../test/bridge-storage.test.js#L63)、[`migration skips directories and symlinks bearing known names`](../../../test/bridge-storage.test.js#L97)、[`migration preserves a destination created while the legacy data is being copied`](../../../test/bridge-storage.test.js#L134)、[`migration preserves a competing destination when publish reports EEXIST`](../../../test/bridge-storage.test.js#L153) 等、[`default plugin startup resumes legacy state and writes new activity under its package directory`](../../../test/bridge/default-storage.test.js#L15)、[`[CONFIG-09] migration keeps historical startup notifications and debug logs in the legacy directory`](../../../test/bridge-storage.test.js#L241)。[`[CONFIG-09] a missing directory after publish stops startup and prompts manual recovery`](../../../test/bridge-storage.test.js#L253)、[`[CONFIG-09] a replacement directory after publish stops startup and prompts manual recovery`](../../../test/bridge-storage.test.js#L253)、[`[CONFIG-09] a missing file after publish stops startup and prompts manual recovery`](../../../test/bridge-storage.test.js#L253)、[`[CONFIG-09] a modified file after publish stops startup and prompts manual recovery`](../../../test/bridge-storage.test.js#L253)。并发风险及其独立复现见[并发发布与事后校验](#config-09-并发发布与事后校验)。 | [配置、诊断与收发冒烟](#配置诊断与收发冒烟)含隔离环境的迁移与收发步骤，待在授权环境执行。 |
| CONFIG-10 | 源目录不可读或已开始复制后失败，修复故障再启动。 | 本次启动失败，诊断报告安全错误码，原数据保留且无残留的半成品目标，修复可再次迁移。 | [`reports an unreadable migration source without exposing its path`](../../../test/bridge/default-storage.test.js#L59)、[`migration cleans up after a copy fails and a later attempt can migrate`](../../../test/bridge-storage.test.js#L114)、[`[CONFIG-10] a staged copy failure blocks connection and startup restores legacy deduplication after retry`](../../../test/bridge-storage.test.js#L189)。 | 待补充，需在隔离目录复现失败并验证修复后连接及收发。 |
| CONFIG-11 | 同一连接依次设置 WARN、INFO、DEBUG，再退回 INFO。用受控消息和回调检查活动摘要、未授权日志、DEBUG 正文、轮转及权限。 | WARN 保留失败摘要，INFO 添加日常活动，DEBUG 添加消息与导航详情。DEBUG 的凭据、令牌和附件二进制按规则替换，切回 INFO 停止追加 DEBUG。日志超过阈值后在下一次写入前轮转，新文件用 `0600`。 | [`log levels apply live to activity and full Feishu message details`](../../../test/bridge/bridge.test.js#L3382)、[`transport tracing follows live enablement and snapshots raw events and card acknowledgements`](../../../test/feishu.test.js#L148)、[`transport tracing observes each outgoing Feishu call and preserves SDK identity, receiver and binary delivery`](../../../test/feishu.test.js#L227)、[`continues queued operations after transient state and activity storage failures`](../../../test/bridge/bridge.test.js#L2643)、[`[CONFIG-11] rotates unauthorized and navigation logs only above their threshold and restores private modes`](../../../test/bridge-configuration-scenarios.test.js#L219)。 | 待补充，需使用真实测试消息验证同连接热更新、日志脱敏与诊断仍可读。 |
| CONFIG-12 | 在可运行测试环境中让启动或活动诊断路径暂时不可写，恢复后重新配置或触发下一次写入。 | 写入故障有受限告警，同一持续故障不反复刷屏。修复后可恢复快照或日志写入。 | [`reconfigure can recover from a failed connection diagnostics write`](../../../test/bridge/bridge.test.js#L2904)、[`reports a local log write outage once and resumes writing after recovery`](../../../test/bridge/bridge.test.js#L1055)、[`[CONFIG-12] a failed startup probe keeps the socket closed until diagnostics can be written`](../../../test/bridge-configuration-scenarios.test.js#L271)。 | 待补充，需核对诊断故障期间的实际连接状态及后续可用性。 |

群聊异常通知的开关及多人去重见 [FAILURE-03](session-questions.md#异常通知联调)。入站白名单、群消息提及和发送者上下文见 [DELIVERY-01、DELIVERY-02、DELIVERY-07](chat-message-delivery.md#业务测试矩阵)。启动通知与群聊待答的实际投递分别见 [STARTUP-01、STARTUP-02](startup-notification.md#业务测试矩阵)和[会话关注与待答](session-questions.md)。

### 自动化断言

下表摘录各用例的关键断言。模拟连接、归档及诊断结果的适用范围见矩阵。

| 测试文件与用例名 | 前置条件、触发动作与关键断言 |
| --- | --- |
| `client.test.js` · [`saves raw credentials before trimmed settings with an optimistic revision and blocks duplicate actions`](../../../test/client.test.js#L529) | 编辑密钥和普通字段，用延迟 Promise 控制凭据写入。回执前重复提交不增加写入，普通字段尚未提交。回执后按原配置版本仅写入已编辑的普通字段，输入框清空。仅修改密钥时不调用普通配置写入。 |
| `client.test.js` · [`validates both inclusive integer ranges and skips empty saves`](../../../test/client.test.js#L499) | 空草稿和仅输入空白密钥的草稿均提示无改动。数值字段越界或为空时不写入，范围端点可按普通设置保存。 |
| `client.test.js` · [`a revision change during credential storage still fences the pending settings mutation`](../../../test/client.test.js#L592) | 保存时暂挂凭据写入，其间发布新 profile 版本，再放行密钥写入。普通设置仍带旧版本提交，表单显示部分保存和冲突提示，草稿保留。 |
| `client.test.js` · [`manual diagnostics use a single same-origin request and display only typed status and UTC timestamps`](../../../test/client.test.js#L678) | 首次渲染不发请求。连续刷新时仅发一次同源请求，模拟响应返回后显示 UTC 时间与状态，忽略额外的敏感字段。 |
| `bridge.test.js` · [`connects with current config, restarts on credential change, and invalidates the previous card menu`](../../../test/bridge/bridge.test.js#L2810) | 从凭据不齐全开始，补全后连接。模拟在线时诊断仍显示凭据有效性未验证，配置不变时不重连，轮换密钥时停用旧连接和旧菜单。 |
| `bridge.test.js` · [`prevents unauthorized, app and unmentioned group inputs from reaching the host`](../../../test/bridge/bridge.test.js#L2182) | 关闭群聊无需 `@` 触发并开启发送者提示。发送未授权、机器人和未提及的群消息，断言没有进入 DSH，未授权的可用 `open_id` 随提示返回。随后发送带提及的已授权群消息，断言只进入 DSH 一次。 |
| `bridge-storage.test.js` · [`migration preserves an existing destination, including an empty directory`](../../../test/bridge-storage.test.js#L47) · [`migration publishes all committed bridge files together and keeps the old files`](../../../test/bridge-storage.test.js#L63) | 在临时目录分别准备空目标和只有旧数据的情形。迁移保留开始前已有的目标。目标缺失时，复制完成前不可见，完成后只出现指定文件，内容与旧文件一致，旧目录仍在。 |
| `bridge.test.js` · [`log levels apply live to activity and full Feishu message details`](../../../test/bridge/bridge.test.js#L3382) | 同一连接切换 WARN、INFO、DEBUG，检查告警始终记录、普通活动从 INFO 起记录、消息内容只在 DEBUG 写入。将文件增至 10 MiB 以上，再写入时断言生成 `.1`，切回 INFO 后不再追踪消息。 |
| `feishu.test.js` · [`transport tracing follows live enablement and snapshots raw events and card acknowledgements`](../../../test/feishu.test.js#L148) | 模拟入站正文、嵌套 JSON 和卡片回调。开启追踪后，凭据字段、App Secret 字面值和回调令牌被替换，原事件不修改，关闭后停止追踪。 |

### CONFIG-09 并发发布与事后校验

迁移延续先暂存、再重命名的行为。若另一实例恰好在最后一次检查后、重命名前创建空目标目录，系统允许重命名时，接受空目录被迁移结果替换的风险。此时目标呈现为正常发布的迁移目录，事后检查无法识别曾被替换的空目录。重命名因已存在的竞争目标而失败时，沿用原有分支并保留该目标。

重命名成功后、加载状态及连接飞书之前，检查目标目录是否仍是刚发布的目录，并核对已复制文件的身份、类型、大小和修改时间。该检查使用文件元数据。若目标缺失、被换走、已复制文件发生可观察的变动或无法读取元数据，本次启动中止，宿主日志显示 `STATE_MIGRATION_VERIFICATION_FAILED` 和修正提示。保留旧目录和当时的新目录状态。请先停止使用该目录的实例，检查新旧运行目录并确认应保留的状态，修正后重新启动插件。

在仓库根目录运行 `npm run test:scenario -- CONFIG-09 test/bridge/migration-publish-race.manual.mjs`，可以复现已接受的边界。脚本在真实重命名前创建空目标。macOS 上原保留性断言 `a competing empty destination must remain empty` 失败，实际目标包含旧 `state.json`。它作为已知限制的复现脚本保留，使用显式命令执行。发布后异常由默认自动化另行验证。[`[CONFIG-09] migration preserves an empty destination appearing immediately before publication`](../../../test/bridge/migration-publish-race.manual.mjs#L16)

### 配置、诊断与收发冒烟

**真实 DSH／飞书或 Lark 联调（本文未执行）**。使用隔离的测试 profile 和测试机器人完成配置，保存后刷新诊断。仅修改体验项并留空密码再次保存，确认无需重新输入密钥。用未授权账号发私聊，确认收到授权提示。将其加入允许列表并绑定测试会话，发一条会返回正文和附件的请求，确认原消息的接收反馈、最终回复及附件送达，手动刷新后核对入站与出站时间。

`CONFIG-01` 使用[共用联调指南](../feishu-integration-testing.md)的授权环境。用独立 profile 分别经 DSH 插件管理器安装待检查的稳定版和预发布版，记录实际加载的版本、来源和构建标识。每个版本分别使用测试飞书和 Lark 凭据完成平台长连接配置，保存后检查当前平台和连接状态。各收发一条带唯一合成标记的私聊请求，经 DSH 测试会话核对认领和结果，并确认飞书或 Lark 原消息下的回复。证据按版本与平台记录，凭据不进入记录。

`CONFIG-09` 在独立测试环境预置可辨识的合成旧状态，确保新运行目录不存在，再加载待验收构建。核对原文件和新目录的迁移内容，确认宿主没有发布校验告警。连接后使用合成标记发起一轮请求，核对 DSH 收到任务以及飞书原消息收到回复。发布后目标缺失、替换和文件异常由隔离回归测试控制时机。
