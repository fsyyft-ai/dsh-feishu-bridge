<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书发送工具

[相关教训](../LESSONS.md#feishu-send-tool)

## 职责与边界

`feishu_send` 接收 Agent 工具调用，将显式授权的消息、文件或图片作为独立回复发送到当前有效飞书请求所在聊天，并提供工具发送回执和失败重试。发起任务和授权的操作示例见[通过飞书会话桥发送消息和附件](../../feishu-send.md)。普通问答的最终结果走[飞书聊天消息桥接与结果投递](chat-message-delivery.md)，该结果的 `/resend` 走[结果重发](session-result-replay.md)。

## 入口与行为

### 有效请求与收件位置

- Host 通过工具注册接口提供 `feishu_send`，执行时从可信 Agent 上下文取得 DSH 会话 ID，并要求有效的取消信号。桥接从宿主认领的飞书请求确定来源，要求连接存在、来源未撤销且发送者仍在 `allowOpenIds`。仅绑定聊天或收到尚未认领的消息，无法取得发送来源。新飞书请求被认领可替换旧来源，桌面发起的新任务会解除旧来源或使重叠轮次失效。重启后的来源须重新建立。有效性由来源及其代次决定，结束单个轮次本身不清除来源。
- 写操作以原飞书消息 ID 调用回复接口。私聊回原私聊，群聊回原群，均引用发起任务的那条消息。工具参数只接受 `action`、`text`、`file_path` 和 `deliveryId`。来源和目标由桥接决定。无有效来源时发送或重试返回 `NO_ACTIVE_FEISHU_ORIGIN`，已有来源在操作中被更换时返回或记录 `DELIVERY_REVOKED`。

### 操作、附件与回执

| `action` | 输入与行为 |
| --- | --- |
| `message` | `text` 须为非空白字符串，UTF-8 上限 1 MiB。对展示文本做路径转换，按飞书文字接口的大小预算拆成多条回复。 |
| `file` | 用 `file_path` 指定非空普通文件，上限 20 MiB。 |
| `image` | 用 `file_path` 指定 PNG、JPEG、GIF 或 WebP，按文件签名识别。上限 10,000,000 字节。 |
| `status` | 查询当前 DSH 会话的回执，指定工具返回的 `deliveryId` 可查单条，省略时返回该会话的记录和当前来源是否有效。查询可在没有有效飞书来源时进行，其他会话的回执不可访问。 |
| `retry` | 必须使用工具返回的 `deliveryId`。当前来源与回执原来源不符时报 `DELIVERY_REVOKED`，永久失败时报 `DELIVERY_PERMANENT_FAILURE`，缓存已清除时报 `CONTENT_EXPIRED`。已送达记录在原来源有效时返回已有回执。 |

相对附件路径以执行 Agent 的工作目录为基准，绝对路径由会话文件系统的访问规则决定。工具先检查有效来源，再通过 Host 文件系统解析路径、检查类型及大小，读取时也传入字节上限并复核实际大小。附件读前、读后都复核原来源，传输层各分段发送前及附件上传后仍会检查来源或取消。传给飞书的附件名取路径末段，完整路径留在文件系统调用内。

回执含 `status`、`sentParts`、`totalParts`、`retryable` 和可用的错误码等有界字段。`sent` 表示传输层已收到全部分段的成功响应，`partial` 表示至少一段成功，`failed` 表示发送未完成且没有成功分段。工具输出最多保留 30 条，来源令牌、正文和附件字节均不进入工具回执。

### 幂等、重试与重启

- 新发送可指定 `deliveryId` 作为去重键，省略时取工具调用 ID。桥接以 DSH 会话、飞书请求和键计算回执 ID，以动作、附件名及原内容哈希校验重用是否一致。同键异内容会报 `IDEMPOTENCY_CONFLICT`。同键并发合并为一个发送，同键已送达直接返回回执。各分段使用稳定的飞书回复 UUID，因此未确认的那一段可用同一 UUID 重试。
- 重试所需的正文和字节缓存留在内存，期限从首次登记起计 30 分钟。飞书 SDK 上传使用的临时文件在传输结束后清理。重试从 `sentParts` 对应的首个未送分段继续。每段发送前先持久化进度，写入故障会停在当前分段。飞书确认已发送后，即使回执落盘遇到故障，进程内仍保留已送状态并尝试补写。内存暂存最多 40 MiB，回执最多 30 条，满额时可以回收没有运行中任务的已送或无缓存记录。
- 重启可通过 `status` 查询保留且已落盘的回执。`sent` 仍显示已送达，永久失败保留状态和可用的受限错误码，其他未完成记录恢复为 `expired`、`CONTENT_EXPIRED`，查询时不可重试。重启不会恢复原来源或暂存内容。需要再次发送时，从目标飞书聊天发起新任务并授权发送。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [Host 工具注册](../../../src/index.ts#L137)、[`registerSendTool()`](../../../src/send-tool.ts#L191)、[`definition()`](../../../src/send-tool.ts#L106)、[`validate()`](../../../src/send-tool.ts#L38) | 工具执行入口、授权说明、参数和可信 Agent 身份校验。 |
| [桥接的 `nativeSender` 路由](../../../src/bridge.ts#L315)、[`onClaimed()`](../../../src/bridge.ts#L400)、[`claimOrigin()`](../../../src/bridge.ts#L1411)、[`observeInput()`](../../../src/bridge.ts#L1428) | 从已认领请求取得原消息 ID，按来源、代次、连接和白名单检查发送资格。 |
| [`execute()`](../../../src/send-tool.ts#L125)、[`isImage()`](../../../src/send-tool.ts#L60)、[`boundedResult()`](../../../src/send-tool.ts#L94) | 作用域文件读取、来源复核、大小和图片签名检查、回执字段限制。 |
| [`createNativeSender()`](../../../src/native-send.ts#L87)、[`status()`](../../../src/native-send.ts#L144)、[`send()`](../../../src/native-send.ts#L173)、[`replyPreparedText()`](../../../src/feishu.ts#L590)、[`sendAttachment()`](../../../src/feishu.ts#L898) | 有效来源、回执范围、分段、原消息回复、内容校验和重试。 |
| [`restore()`](../../../src/native-send.ts#L123)、[`loadState()`](../../../src/bridge.ts#L2633)、[`saveState()`](../../../src/bridge.ts#L2660) | 只持久化工具发送回执及进度，恢复历史查询。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| SEND-01 | 已授权、已绑定的测试私聊或群聊发起请求，宿主认领后显式授权 `message`、`file`、`image`。 | 三种独立回复都引用原请求且留在发起聊天。工具记录每次发送回执，普通最终答复仍单独投递。 | [`[SEND-01] routes all registered tool actions and the final answer to each claimed private or group request`](../../../test/bridge/bridge.test.js#L4650)、[`registers the exclusive tool with canonical output and trusted execution identity`](../../../test/helpers/send-tool.test.js#L62)。注册工具经桥接、宿主认领和模拟 SDK 验证两种聊天的原请求 ID、各回执和独立最终答复。显式授权的操作证据见实测。 | [场景 ⑦](#场景-⑦私聊独立发送回执和同键去重)、[场景 ⑧](#场景-⑧群聊独立发送回执和同键去重)。 |
| SEND-02 | 已绑定但未认领、桌面新任务或白名单已撤销时尝试发送。另认领新飞书请求并尝试使用旧回执重试。 | `status` 可查询，缺当前有效来源的写操作返回 `NO_ACTIVE_FEISHU_ORIGIN`，仍有来源但已换源的旧回执重试返回 `DELIVERY_REVOKED`。无任何投递到错误聊天。有效来源在单次轮次结束后仍可存在。 | [`[SEND-02] retains a settled origin until a new claim and refuses an old receipt across chat origins`](../../../test/bridge/bridge.test.js#L4683)、[`external human input revokes overlapping turn output and native sends`](../../../test/bridge/bridge.test.js#L1124)、[`accepts Host ownership before a turn number arrives and delivers once the turn exists`](../../../test/bridge/bridge.test.js#L3915)。新用例断言结束后来源仍有效、换源后旧回执可查但重试无传输，新发送留在新原消息。 | 待补充，需保存桌面任务、正常结束与换源的两端观察步骤。 |
| SEND-03 | 调用工具时缺可信会话或取消信号，提供自选聊天或会话、非法动作、超限文字、缺重试回执 ID，或执行前已经取消。 | 工具在进入桥接前拒绝，返回对应错误码，未发生外部发送或文件读取。 | [`[SEND-03] rejects model-supplied recipients and counts text in UTF-8 bytes at the registered tool entry`](../../../test/helpers/send-tool.test.js#L174)、[`validates model arguments and trusted session before invoking the bridge`](../../../test/helpers/send-tool.test.js#L77)、[`uses a trusted origin and rejects invalid arguments, keys, payloads and aborts`](../../../test/helpers/native-send.test.js#L46)。注册入口核对自选路由字段和 UTF-8 正好 1 MiB、超一字节的分界。 | 不适用：工具入口契约和参数拒绝可用 DSH 单端验证。 |
| SEND-04 | 在执行 Agent 的工作目录用相对路径或按权限用绝对路径发附件，另测路径无权访问、非普通文件、空文件、大小不合法或超限。 | 先核对有效来源再访问 Host 文件系统，使用目录和会话权限限制；读前检查文件与大小，读后再次检查实际字节。只将路径末段作为发送文件名，无效输入无发送。 | [`uses the owning plugin filesystem with the execution agent directory and verified origin`](../../../test/helpers/send-tool.test.js#L98)、[`stat and actual read gate file type, validity and size before sending`](../../../test/helpers/send-tool.test.js#L121)。 | [场景 ⑦](#场景-⑦私聊独立发送回执和同键去重)、[场景 ⑧](#场景-⑧群聊独立发送回执和同键去重)。部分覆盖，只有有效小型文本，权限拒绝、非法文件、限额及两种路径入口待补充。 |
| SEND-05 | `image` 分别读取 PNG、JPEG、GIF、WebP 或扩展名相同但签名伪造的字节，另测超过 10,000,000 字节。 | 受支持的签名按图片发送。签名非法报 `IMAGE_FORMAT_INVALID`，读取超限报 `FILE_SIZE_INVALID`。 | [`image signatures accept PNG, JPEG, GIF and WebP with the separate image cap`](../../../test/helpers/send-tool.test.js#L135)。 | [场景 ⑦](#场景-⑦私聊独立发送回执和同键去重)、[场景 ⑧](#场景-⑧群聊独立发送回执和同键去重)。部分覆盖，仅 PNG 正向，有效其他签名、伪造和超限待补充。 |
| SEND-06 | 文件读取各阶段取消时，或更换原来源后继续读取，或等附件已上传再取消或换源。 | 取消返回或记录 `EXECUTION_ABORTED`，更换来源返回或记录 `DELIVERY_REVOKED`。读前已撤销时不读取；上传结束后失效时不向聊天发送附件回复。 | [`[SEND-06] leaves an uploaded file out of both chats if another request is claimed during upload`](../../../test/bridge/bridge.test.js#L4714)、[`rechecks origin and cancellation across each scoped await`](../../../test/helpers/send-tool.test.js#L151)、[`snapshots file bytes, recognizes transport error classes, and handles origins changing mid-delivery`](../../../test/helpers/native-send.test.js#L121)。用新宿主认领控制上传返回时序，核对零段送达和新来源仍可发送。 | 待补充，需分别控制 Host 文件读取与上传返回时机，并从两端核对。 |
| SEND-07 | 同一来源并发或顺序提交同键同内容，再用同键改内容；另省略显式键重复同一工具调用。 | 同键同内容合并或返回原回执，同键异内容报 `IDEMPOTENCY_CONFLICT`。显式键缺省时使用工具调用 ID。 | [`[SEND-07] retries the same Host call without sending again and includes the filename in the key conflict check`](../../../test/bridge/bridge.test.js#L4746)、[`resumes partial Unicode text with provider idempotency and coalesces concurrent calls`](../../../test/helpers/native-send.test.js#L70)。核对同一 `callId` 的重入、不同 `callId` 的正常发送及同键、同字节和不同文件末段的冲突。 | [场景 ⑦](#场景-⑦私聊独立发送回执和同键去重)、[场景 ⑧](#场景-⑧群聊独立发送回执和同键去重)。部分覆盖，顺序显式同键有步骤，尚缺并发、异内容和默认键。 |
| SEND-08 | 授权发送需分段的 Unicode 正文，在中间一段失败后查询，再授权 `retry`。输入包含应转换的展示路径或应保留的 URL。 | 回执为 `partial` 并标识已送和总段数。重试从首个未确认分段继续，原段复用 UUID，最终在原消息下按顺序拼回全文。路径在分段前转换，指纹取原内容。 | [`resumes partial Unicode text with provider idempotency and coalesces concurrent calls`](../../../test/helpers/native-send.test.js#L70)、[`native text projects before splitting and retains the caller fingerprint`](../../../test/helpers/native-send.test.js#L104)。 | 待补充，需可控分段失败与一段可能已到达却缺回执的条件，验证实际平台 UUID 去重。 |
| SEND-09 | 原来源仍有效，以同一回执重试暂态上传或回复失败，另遇永久 SDK 或 HTTP 错误。 | 暂态返回可重试。重试附件沿用原始字节和回复 UUID，即使上传键已变化，临时文件也会清理。永久故障提供受限错误码，重试返回 `DELIVERY_PERMANENT_FAILURE`。 | [`[SEND-09] a transient attachment upload failure saves a retryable receipt and cleans the staged file`](../../../test/feishu.test.js#L927)、[`snapshots file bytes, recognizes transport error classes, and handles origins changing mid-delivery`](../../../test/helpers/native-send.test.js#L121)、[`attachments clean staging streams and use stable reply UUIDs despite fresh upload keys`](../../../test/feishu.test.js#L839)、[`records missing callback receipts and failed native sends without exposing message content`](../../../test/bridge/bridge.test.js#L946)（仅工具发送诊断）。分别模拟 SDK 上传失败与附件回复失败，核对回执、原始字节、稳定 UUID 和清理。 | 待补充，需可控可重试错误及永久错误，核对文件内容、可打开性、原消息引用与回执。 |
| SEND-10 | 在发送首段前或发送中间检查点让状态写入失败，修复后用原回执重试。 | 写入失败时未确认分段暂停，零段时为 `failed`，有已送分段时为 `partial`，错误为 `NATIVE_PERSIST_FAILED`。恢复后只继续未送内容。 | [`failed initial persistence blocks sending and allows a retry after storage recovers`](../../../test/native-send-persistence.test.js#L32)、[`an ongoing storage failure reports once without attempting a send`](../../../test/native-send-persistence.test.js#L44)、[`failed intermediate persistence pauses multipart delivery and resumes at the first unsent part`](../../../test/native-send-persistence.test.js#L51)。 | 待补充，需受控写入故障及恢复前后飞书段数与回执核对。 |
| SEND-11 | 最后一段获成功响应后写回执失败，或发生独立传输失败且回执写入也失败。 | 已送内容在进程内保持 `sent`，返回已有回执的重试不多发；优先尝试补写快照。传输本身失败时保留原传输错误，持久化失败另记。 | [`a failed receipt save preserves full delivery and never resends the final part`](../../../test/native-send-persistence.test.js#L64)、[`persistent storage outage after acknowledgement leaves the in-memory receipt sent`](../../../test/native-send-persistence.test.js#L78)、[`receipt persistence errors do not replace an independent transport failure`](../../../test/native-send-persistence.test.js#L87)、[`logs a failed receipt save separately after successful native delivery`](../../../test/bridge/bridge.test.js#L1030)。 | 待补充，需受控故障并核对客户端已出现消息与 Host 回执或诊断一致。 |
| SEND-12 | 当前来源有已送及失败回执，分别用列表及单 ID 查询，再换会话尝试查询。 | 只返回该会话的回执，外部 ID 返回 `DELIVERY_NOT_FOUND`。列表最多 30 条，字段有界，工具不返回来源令牌、正文或附件字节。 | [`[SEND-12] limits status list and receipt lookups to the trusted execution session`](../../../test/bridge/bridge.test.js#L4774)、[`limits receipts and strips secrets, invalid fields, and arbitrary byte payloads`](../../../test/helpers/send-tool.test.js#L166)。注册工具核对双向跨会话单条拒绝和列表隔离，有界字段使用独立用例核对。 | [场景 ⑦](#场景-⑦私聊独立发送回执和同键去重)、[场景 ⑧](#场景-⑧群聊独立发送回执和同键去重)。部分覆盖，只有本人逐条查询成功，列表及跨会话拒绝缺步骤。 |
| SEND-13 | 失败回执到 30 分钟，或插件重启后查询已送达、暂态失败、永久失败等保留回执，再尝试重试。 | 缓存到期时原内容不可重试。重启后仅已落盘回执可查，已送仍为 `sent`，未完成记录显示 `expired` 或保留永久错误，旧来源和内容不恢复。 | [`[SEND-13] restores actual receipts after bridge restart without restoring the old route or content`](../../../test/bridge/bridge.test.js#L4801)、[`expires retry content, restores only whitelisted receipt data, and never restores a lease`](../../../test/helpers/native-send.test.js#L172)。核对缓存到期边界、桥接重启后用工具查询原落盘回执，以及新来源无法续发旧内容。 | 待补充，需记录到期边界、重启后回执查询和新请求前无法使用旧来源的操作。 |
| SEND-14 | 暂存累计 40 MiB 或 30 条回执同时在运行，再登记新请求，之后等待成功或失效并再次登记。 | 超额返回 `DELIVERY_STASH_FULL`。进行中的数据不会过期或被清除，容量不足时可回收已送或无缓存且不在运行的记录。 | [`protects bounded stash and receipt count while work is in flight`](../../../test/helpers/native-send.test.js#L214)、[`expires retry content, restores only whitelisted receipt data, and never restores a lease`](../../../test/helpers/native-send.test.js#L172)。 | 不适用：本行只验证桥接内存限额、运行中保护及本地回执回收。正常飞书送达见 SEND-01。 |

### 自动化断言

矩阵列出可按编号运行的入口用例，下表保留配套模拟用例的关键断言。

| 测试用例 | 前置条件与触发动作 | 关键断言 |
| --- | --- | --- |
| [`external human input revokes overlapping turn output and native sends`](../../../test/bridge/bridge.test.js#L1124) | 先直接尝试发送，再显式认领飞书来源，改动白名单并注入重叠的桌面重试。 | 认领前及授权撤销时发送返回 `NO_ACTIVE_FEISHU_ORIGIN`。认领后成功的独立消息是原消息下唯一文字回复，重叠轮次结束后来源失效、最终结果记录为空。 |
| [`uses the owning plugin filesystem with the execution agent directory and verified origin`](../../../test/helpers/send-tool.test.js#L98)、[`rechecks origin and cancellation across each scoped await`](../../../test/helpers/send-tool.test.js#L151) | 模拟不同路径和文件系统服务，再于读取前或后替换来源，在各异步阶段分别取消。 | 成功路径依次检查来源、取得工作目录、解析、检查文件、复核来源、读、再复核并发送。首次无来源只执行首次检查，来源变化时无发送，读前变化也无读取，取消返回 `EXECUTION_ABORTED`。 |
| [`stat and actual read gate file type, validity and size before sending`](../../../test/helpers/send-tool.test.js#L121)、[`image signatures accept PNG, JPEG, GIF and WebP with the separate image cap`](../../../test/helpers/send-tool.test.js#L135) | 用模拟文件系统返回目录、非法大小、空或超限字节及不同图片签名。 | 目录报 `FILE_NOT_REGULAR`，非法 stat 大小停止在读取前，空或超限字节报 `FILE_SIZE_INVALID`。四种受支持格式可发送，假图片报 `IMAGE_FORMAT_INVALID`。 |
| [`resumes partial Unicode text with provider idempotency and coalesces concurrent calls`](../../../test/helpers/native-send.test.js#L70) | 并发发送同键长 Unicode 文本，令第二段回复失败。查询回执后恢复传输并重试。 | 并发回执一致，首轮送达 1/3 段且可重试。重试沿用失败段 UUID，送达分段拼接还原原文，全部回复指向原消息。再次发送或重试返回已有回执，同键改正文触发 `IDEMPOTENCY_CONFLICT`。 |
| [`failed intermediate persistence pauses multipart delivery and resumes at the first unsent part`](../../../test/native-send-persistence.test.js#L51)、[`a failed receipt save preserves full delivery and never resends the final part`](../../../test/native-send-persistence.test.js#L64) | 注入分段前的持久化故障或最终确认后的首次写入故障。 | 前者报告 `partial` 和 `NATIVE_PERSIST_FAILED`，重试后两段合为原文。后者仍返回 `sent`，补写回执后重试和同键发送都不新增飞书回复。 |
| [`expires retry content, restores only whitelisted receipt data, and never restores a lease`](../../../test/helpers/native-send.test.js#L172) | 将模拟时钟从距 30 分钟剩 1 毫秒推进到过期，再将快照交给无来源的新发送器。 | 过期前可重试，过期后报 `CONTENT_EXPIRED`。恢复后 `sent` 没有错误码，普通未完成记录显示 `expired`，无来源时拒绝重试，另一个会话回执不可访问。 |
| [`limits receipts and strips secrets, invalid fields, and arbitrary byte payloads`](../../../test/helpers/send-tool.test.js#L166) | 模拟返回 32 条记录，含超长字段、秘密值和字节对象。 | 返回最近 30 条并标记截断，超长字符串限长至 256，保留许可字段，剔除其他内容。 |

**完整联调范围。** 在测试私聊和群聊分别授权独立文字、文件、图片发送并查询回执，核对这些独立回复出现在原聊天，且引用原请求。为一次分段失败准备可控的传输条件，在来源仍有效时授权重试，检查成功分段没有重复。重启后查询保留回执，并从 DSH 桌面新开任务确认没有飞书发送目标。当前模拟断言覆盖来源检查、发送调用和回执逻辑，实际客户端送达、附件预览及服务端对相同 UUID 的处理仍需联调确认。

### 共用路径与历史回归

- `3b08e12` 引入已认领来源、注册工具与发送回执。认领来源也决定普通结果的回复落点，参见 [DELIVERY-13](chat-message-delivery.md#业务测试矩阵)。`sendAttachment()` 由普通结果和注册工具共用，对应 SEND-06、SEND-09 与 DELIVERY-12，撤销后的回复拒绝在上传返回后、引用原消息前检查。[来源检查](../../../src/bridge.ts#L315)、[注册工具入口](../../../src/send-tool.ts#L125)、[附件传输](../../../src/feishu.ts#L898)
- `089738e` 增加分段前持久化检查和确认后补写回执，对应 SEND-10 与 SEND-11。同一桥接状态文件同时保存工具回执及普通结果记录。SEND-13 单独验证重启读取实际工具回执，普通结果恢复使用[结果重发](session-result-replay.md)对应场景。[分段及回执写入](../../../src/native-send.ts#L238)、[桥接状态读写](../../../src/bridge.ts#L2633)

### 无需人工操作的真实联调步骤

按[共用联调指南](../feishu-integration-testing.md)确认实际运行的构建、已授权测试账号、指定机器人私聊与测试群，以及各聊天绑定的空闲 `开发自动测试-` 会话。为每个编号生成随机短标记。用测试会话可读取的专用目录保存两份合成样本，分别为正文只有 `工具文件-<标记>` 的小型 UTF-8 文本文件，以及画面带 `工具图片-<标记>` 的 PNG。核对实际文件名、格式与执行 Agent 的工作目录。下面用 `<文本路径>` 和 `<图片路径>` 指代已核实的样本路径。

#### 场景 ⑦：私聊独立发送、回执和同键去重

1. 在测试机器人私聊输入框发送下列授权。将 `<标记>` 和两个路径替换为本子项对应的值。整条请求只发送一次，待其轮次结束后再发送其他消息。

   > 我授权你在本次任务中用 `feishu_send` 将以下合成测试内容分别作为独立回复发回当前聊天。先用 `action: message`、`text: 工具文字-<标记>`、`deliveryId: 文字-<标记>` 调用两次，两次参数完全相同。再用 `action: file` 发送 `<文本路径>`，用 `action: image` 发送 `<图片路径>`。对文字、文件和图片分别使用各自工具回执返回的 `deliveryId` 调用 `action: status`。完成后只用「工具结果-<标记>」作为最终答复。若出现工具错误，保留错误并停止后续发送。

2. 如出现权限卡，由执行联调的 Agent 在已登录测试账号的**机器人私聊**打开「DSH 请求工具权限」，确认工具或操作、测试会话和样本与本轮授权相符，点击「允许本次」。等原卡标为「已允许本次 · 飞书」，再在 DSH 事件中核对同一请求已结算、工具继续执行。若没有权限卡且工具已执行，继续核对回执。
3. 在绑定 DSH 会话核对同一次认领后确有两次相同的文字工具调用，以及各一次文件和图片调用。两次文字返回同一回执。三种发送回执各为 `status: sent`、`sentParts: 1`、`totalParts: 1`。三次 `status` 调用使用真实返回的各自回执 ID，查到一致的送达状态。用 DSH 事件验证调用及工具返回。
4. 在飞书核对原请求下只有一条 `工具文字-<标记>`、一份合成文本文件和一张合成图片。打开文件核对正文，打开图片核对标记，确认三条独立回复均引用该请求。另核对同一请求下的正式答复 `工具结果-<标记>`。

#### 场景 ⑧：群聊独立发送、回执和同键去重

在指定测试群，用新标记和样本执行场景 ⑦ 的授权、工具事件和回执核对。当前群设置要求提及时，发送前用真实 `@` 菜单选择测试机器人。若有权限卡，Agent 切到原发起人的机器人私聊完成「允许本次」，随后回测试群核对三条独立回复及正式答复都引用该条群请求。审批详情和决定按钮只在原发起人的机器人私聊。DSH 证据取自测试群绑定的会话。

场景 ⑦ 和场景 ⑧ 中，若聊天、绑定、文件可访问性或工具可用性无法确认，停止受影响的子项并记录缺项。若有待批请求而飞书只显示文字提示、卡片没有可用按钮、批准后宿主仍未结算，或权限请求超出当前测试授权，停止该子项并记录卡面和宿主最后状态。调用未发生或两端证据缺失时，记录实际观察和缺口。共享证据使用合成标记和脱敏回执别名，从 `00:00` 记录相对时间。

### 真实联调记录

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`。用飞书 Web 私聊与测试群分别明确授权发送合成样本，各以宿主认领为 `00:00`。本轮未出现需要人工处理的权限提示。

| 场景 | 飞书侧 | DSH 侧与结论 |
| --- | --- | --- |
| 场景 ⑦：私聊 | 原请求下各显示一条独立文字、一份文件、一张图片和一条最终答复。 | 两次文字调用参数完全相同且回执 ID 相同。文字、文件、图片和三次对应状态查询均为 `sent`、`1/1`。轮次于 `00:20.904` 正常结束。 |
| 场景 ⑧：群聊 | 用真实提及发起，四条对应投递各出现一次且都引用原群消息。 | 同键文字调用返回同一回执。文件及图片分别送达，三次状态查询均匹配原回执且为 `sent`、`1/1`。轮次于 `00:21.269` 正常结束。 |

以上结论覆盖客户端可见条数和宿主回执。未逐项下载文件核对字节，未触发分段失败、重试、换源或重启恢复。
