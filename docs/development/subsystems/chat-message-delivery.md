<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书聊天消息桥接与结果投递

## 职责与边界

桥接接收机器人私聊或群聊消息，检查授权、整理文字及附件，提交给该聊天绑定的 DSH 会话，并将接收表情、进度和轮次结果关联到原飞书消息。DSH 负责执行请求并提供轮次事件和附件。宿主队列推进见[会话停止与消息队列](session-stop-and-queue.md)。通过 `/follow` 订阅桌面轮次见[会话跟进](session-follow.md)。Agent 主动发出独立消息使用[飞书发送工具](feishu-send-tool.md)。

## 入口与行为

### 收信与提交

- 飞书消息事件须带 `messageId` 和 `chatId`。桥接忽略 `senderType === 'app'` 的事件。私聊无需提及。群聊在 `groupReplyAll` 为 `true` 时接受未提及的消息，为 `false` 时要求事件的 `mentions` 非空。此处只检查数组是否有元素，未比对提及对象的 ID。消息以 `messageId` 去重，最近最多 1,000 个 ID 写入状态，重启后仍用于去重。发送者 `open_id` 必须在 `allowOpenIds` 中，未授权时在原消息下提示如何加入白名单。
- 文本去除飞书提及占位符和首尾空白。富文本 `post` 提取标题、文字、链接文字（缺省时取 URL）与内嵌图片。单独发送的图片和富文本内图片按原消息 ID 下载，支持 PNG、JPEG、WebP、GIF。文件按内容识别，符合图片签名时转为图片输入，其他文件上传到 DSH 暂存，模型输入携带文件凭据。单个入站资源上限为 20 MiB。空内容、格式不支持、资源超限或需要暂存但缺少宿主能力时，原消息收到失败提示。打开 `injectSender` 后，桥接在入队前一次性写入发送者上下文。
- 已授权斜杠命令进入命令处理。普通消息要求已有绑定，未绑定时提示选择工作区。入队时固定会话、聊天、发起人和消息 ID。普通消息和通常命令按聊天串行处理。`/stop`、`/ps` 和 `/follow` 绕过这条桥接处理队列，但仍检查授权和去重。普通消息向宿主提交使用 `mode: 'queue'` 和 `clientTimeZone: 'Asia/Shanghai'`。后续队列推进及重启时的请求分类见[会话停止与消息队列](session-stop-and-queue.md)。

### 表情与进度

- 普通消息在桥接排队或宿主受理后请求接收表情 `Get`，宿主认领时切换至处理中 `OnIt`。认领与接收回执可能交错，晚到的接收状态不会覆盖处理中。宿主为所属目标报告匹配的 `goal/change` 完成事件，且当前所属轮次未失败、正文与附件均已送达时，桥接才尝试设置 `Done`。普通轮次结束可显示「本轮已回复」。失败时清理原消息的状态表情。三个表情分别可配置，空值关闭对应阶段。飞书表情接口的等待或失败独立于模型受理及结果发送。
- `enableFeishuCard` 开启且 `progressStyle` 允许时，桥接引用原消息开一张 CardKit 进度卡，正常进度按最新内容合并更新，调度间隔至少 1,500 毫秒。收尾会清除待执行的定时更新，再按结果更新卡片。公开 `commentary` 和无频道但附工具调用的说明可贡献首句摘要，先脱敏、去代码块，再截取前 120 个字符并抑制连续重复。工具按调用 ID 更新，展示限长、脱敏后的调用和结果摘要。摘要、工具各保留最近 200 条历史，卡片可见条数另由 `progressVisibleLimit` 控制。私有 `analysis`、`reasoning` 及原始推理流不进入进度或最终正文。新桌面输入和来源撤销时，桥接会阻断被污染轮次的飞书输出。

### 最终结果、附件与页脚

- 轮次结束时，桥接发送该轮保留的完整最终正文。显式 `final` 或未带工具调用的无频道公开文本可成为最终正文，后续工具调用会清掉过时的候选。随后逐项从 DSH 附件服务读取助手输出中有效的图片和文件引用，发回原消息。最终发送可以在开进度卡尚未返回时开始，卡片随后按投递结果收尾。附件字节上限为 20 MiB。来源被撤销后，已开始的附件读取结束也会再次检查是否仍可发送。
- 启用卡片时，最终正文按 Markdown 拆分为结果卡片，末张以分隔线和纯文本附页脚。关闭卡片时，正文以普通文字分段发送，签名放末段或独立末条，签名中的飞书提及标记会转义。两者共用路径显示转换，未完成的旧记录可沿用早期分段规则以保留发送 UUID。
- `replyFooterTemplate` 控制页脚，空模板关闭，非法值回退默认模板。轮次结束时读取标题、工作区、模型及用量等资料，并将渲染值随结果保存。`{TIME}` 以宿主本地时间显示为 `MMddHHmm`，`{DURATION}` 取该轮起止时间差并格式化为时、分、秒，缺少起点时为 `X`。会话导航的更新时间使用 `Asia/Shanghai`，格式为 `YYYY-MM-DD HH:mm:ss`。完整变量和编辑方式见[正式回复签名](../../../README.md#正式回复签名)。
- 正文和附件保存各自的送达记录。发送遇到失败时，桥接尝试在原消息下发出「重发结果」按钮或 `/resend` 文字提示。持久记录的恢复、原发起人限制和重发顺序见[结果重发](session-result-replay.md)。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`connectFeishu()`](../../../src/feishu.ts#L192)、[`normalizeEvent()`](../../../src/feishu.ts#L377)、[`handleMessage()`](../../../src/bridge.ts#L588)、[`receiveMessage()`](../../../src/bridge.ts#L616)、[`mentioned()`](../../../src/bridge.ts#L2716) | 订阅、规范化、聊天分流、授权与去重。 |
| [`messageText()`](../../../src/feishu.ts#L401)、[`imageKeys()`](../../../src/feishu.ts#L418)、[`fileRef()`](../../../src/feishu.ts#L430)、[`promptContent()`](../../../src/bridge.ts#L1316)、[`stageFile()`](../../../src/bridge.ts#L1358) | 文字与资源提取、图片识别、普通文件暂存。 |
| [`deliver()`](../../../src/bridge.ts#L1218)、[`submitOwned()`](../../../src/bridge.ts#L1277)、[`prompt()`](../../../src/bridge.ts#L1370)、[`loadState()`](../../../src/bridge.ts#L2633) | 固定原消息与会话、持久化和宿主提交。 |
| [`acknowledge()`](../../../src/bridge.ts#L1199)、[`beginOwned()`](../../../src/bridge.ts#L1206)、[`createReactionStates()`](../../../src/reaction-state.ts#L21)、[`deliverResult()`](../../../src/bridge.ts#L1776) | 表情阶段、回执晚到时的替换与清除、送达后完成条件。 |
| [`onEvent()`](../../../src/bridge.ts#L1575)、[`rememberSummary()`](../../../src/bridge.ts#L165)、[`pushCard()`](../../../src/bridge.ts#L1873)、[`openCard()`](../../../src/feishu.ts#L703) | 事件所有权、公开文本筛选、摘要限制和卡片更新。 |
| [`finishOwned()`](../../../src/bridge.ts#L1718)、[`sendResult()`](../../../src/bridge.ts#L1813)、[`sendGeneratedFiles()`](../../../src/bridge.ts#L1908)、[`readAttachment()`](../../../src/bridge.ts#L1923) | 保留结果、完成投递与卡片收尾、附件读取和去重。 |
| [`liveConfig()`](../../../src/bridge.ts#L519)、[`formatTemplatedReplyFooter()`](../../../src/reply-footer.ts#L175)、[`formatUpdatedAt()`](../../../src/navigation.ts#L136)、[`replyText()`](../../../src/feishu.ts#L538)、[`replyResult()`](../../../src/feishu.ts#L862) | 页脚配置、时区和时长、纯文本及结果卡片的格式。 |

## 如何验证

下表记录已有模拟用例的输入和断言，本次仅查阅源码与测试。

| 测试用例 | 前置条件与触发动作 | 关键断言 |
| --- | --- | --- |
| [`prevents unauthorized, app and unmentioned group inputs from reaching the host`](../../../test/bridge/bridge.test.js#L2182) | 关闭 `groupReplyAll`，送入缺 ID、应用发送、未提及群聊及未授权事件，再并行投递同 ID 的群聊提及消息。 | 前一组宿主提交为零，未授权回复含白名单提示。重复消息只提交一次，提交文字不含 `@_user_1`。 |
| [`normalizes message identifiers and leaves post text, image and file extraction predictable`](../../../test/feishu.test.js#L387) | 输入私聊事件和含标题、文字、链接、提及及图片的 `post`，再调用图片、文件字段提取。 | `p2p`、聊天和消息 ID 保留，提及从文本移除，富文本加入标题、换行和链接，提取有效图片 key，缺省文件名为 `attachment`。 |
| [`admission stages files, recognizes image bytes, and rejects invalid or oversized input`](../../../test/bridge/bridge.test.js#L2210) | 模拟下载 PNG、改扩展名的 PNG、普通文件及超限资源，显式认领并结束轮次推进队列。 | PNG 以 `image/png` 和 Base64 提交，改名后按图片提交，普通文件用 `receipt-1`。格式错误、超限、缺上传服务和空消息均提示失败，宿主提交共三次。 |
| [`isolates owned turns, freezes queued routing, and marks Done only for explicit goal completion`](../../../test/bridge/bridge.test.js#L1081) | 先结束桌面轮，再发两条飞书消息。等待首轮结束，在后续轮运行前后更改聊天工作区并模拟匹配目标完成。 | 桌面轮无飞书调用，排队时仅见 `Get`。仅普通轮结束无 `Done`。排队请求仍用原会话，最终表情为 `Get`、`OnIt`、`Done`。 |
| [`keeps bounded public commentary and tool progress while preserving the final answer only`](../../../test/bridge/bridge.test.js#L2520) | 模拟公开说明、分析和私有消息、工具事件、最终回答，再注入逾 200 项进度。 | 仅保留两条首句摘要，工具有完成或失败状态。回复以完整最终回答开头，进度没有测试密钥和私有文字。后续摘要和工具历史各最多 200 条。 |
| [`finalizes after late progress creation without delaying delivery on progress creation`](../../../test/bridge/bridge.test.js#L2377) | 闸门阻塞进度卡创建和最终回复，手动认领并结束轮次。 | 创建未返回时最终回复已指向 `source`，卡片更新次数为零。释放闸门后更新一次，持久卡片 `late-card` 已关闭，并出现 `Done`。 |
| [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248) | 正文及图片成功、文件上传失败时重启，在原聊天分别用其他用户和原用户发起重发。 | 原正文已标记送达，已有一个附件回执。其他用户被拒绝。只重试文件，原消息下图片及文件各有一次回复。 |
| [`freezes a reply signature at turn completion and uses it after reload and template edits`](../../../test/bridge/bridge.test.js#L208) | 用宿主本地 `Date` 构造相距 83 秒的轮次起止时间，轮后重启并关闭模板、修改标题。 | 持久签名包含原会话标题、本地时间 `12121807`、`1分23秒` 和 `1,020`。旧结果重发仍用此页脚，新结果没有页脚。 |
| [`frozen signatures keep the card style and stay together on the last text chunk`](../../../test/feishu.test.js#L502)、[`formatUpdatedAt accepts ISO, Shanghai dates and seconds or milliseconds`](../../../test/helpers/navigation.test.js#L105) | 用长正文测试卡片与纯文本运输，另测试不同的更新时间输入。 | 页脚只在末张卡片，普通文本签名留在末段且提及转义。ISO 时间及数值时间戳统一按上海时间展示，无效值显示「时间未知」。 |

**真实 DSH／飞书联调（未验证）**。记录宿主与插件版本、宿主时区、聊天类型和卡片设置。在测试私聊和群聊分别发送文字、带链接和图片的 `post`、图片及文件。按照群聊提及设置与白名单观察接受或拒绝行为。在运行轮次中查看原消息的表情及卡片，结束后核对完整回复、附件、开关卡片后的格式和页脚时间。模拟断言观察 SDK 调用、持久状态及事件顺序，实际客户端的引用位置、卡片渲染和附件到达仍需联调确认。
