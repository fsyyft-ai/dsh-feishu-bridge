<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书聊天消息桥接与结果投递

[相关教训](../LESSONS.md#chat-message-delivery)

## 职责与边界

桥接接收机器人私聊或群聊消息，检查授权、整理文字及附件，提交给该聊天绑定的 DSH 会话，并将接收表情、进度和轮次结果关联到原飞书消息。DSH 负责执行请求并提供轮次事件和附件。宿主队列推进见[会话停止与消息队列](session-stop-and-queue.md)。通过 `/follow` 订阅桌面轮次见[会话跟进](session-follow.md)。Agent 主动发出独立消息使用[飞书发送工具](feishu-send-tool.md)。

## 入口与行为

### 收信与提交

- 飞书消息事件须带 `messageId` 和 `chatId`。桥接忽略 `senderType === 'app'` 的事件。私聊无需提及。群聊在 `groupReplyAll` 为 `true` 时接受未提及的消息，为 `false` 时要求事件的 `mentions` 非空。此处只检查数组是否有元素，未比对提及对象的 ID。消息以 `messageId` 去重，最近最多 1,000 个 ID 写入状态，重启后仍用于去重。发送者 `open_id` 必须在 `allowOpenIds` 中，未授权时在原消息下提示如何加入白名单。
- 文本去除飞书提及占位符和首尾空白。富文本 `post` 提取标题、文字、链接文字（缺省时取 URL）与内嵌图片。单独发送的图片和富文本内图片按原消息 ID 下载，支持 PNG、JPEG、WebP、GIF。文件按内容识别，符合图片签名时转为图片输入，其他文件上传到 DSH 暂存，模型输入携带文件凭据。单个入站资源上限为 20 MiB。空内容、格式不支持、资源超限或需要暂存但缺少宿主能力时，原消息收到失败提示。打开 `injectSender` 后，桥接在入队前一次性写入发送者上下文，其中 `sender_id` 的值是发送者的飞书 Open ID（`open_id`）。
- 已授权斜杠命令进入命令处理。普通消息要求已有绑定，未绑定时提示选择工作区。入队时固定会话、聊天、发起人和消息 ID。普通消息和通常命令按聊天串行处理。`/stop`、`/ps` 和 `/follow` 绕过这条桥接处理队列，但仍检查授权和去重。普通消息向宿主提交使用 `mode: 'queue'` 和 `clientTimeZone: 'Asia/Shanghai'`。后续队列推进及重启时的请求分类见[会话停止与消息队列](session-stop-and-queue.md)。

### 表情与进度

- 普通消息在桥接排队或宿主受理后请求接收表情 `Get`，宿主认领时切换至处理中 `OnIt`。认领与接收回执可能交错，晚到的接收状态不会覆盖处理中。宿主为所属目标报告匹配的 `goal/change` 完成事件，且当前所属轮次未失败、正文与附件均已送达时，桥接才尝试设置 `Done`。普通轮次结束可显示「本轮已回复」。失败时清理原消息的状态表情。三个表情分别可配置，空值关闭对应阶段。飞书表情接口的等待或失败独立于模型受理及结果发送。
- `enableFeishuCard` 开启且 `progressStyle` 允许时，桥接引用原消息开一张 CardKit 进度卡，正常进度按最新内容合并更新，调度间隔至少 1,500 毫秒。收尾会清除待执行的定时更新，再按结果更新卡片。公开 `commentary` 和无频道但附工具调用的说明可贡献首句摘要，先脱敏、去代码块，再截取前 120 个字符并抑制连续重复。工具按调用 ID 更新，展示限长、脱敏后的调用和结果摘要。摘要、工具各保留最近 200 条历史，卡片可见条数另由 `progressVisibleLimit` 控制。私有 `analysis`、`reasoning` 及原始推理流不进入进度或最终正文。新桌面输入和来源撤销时，桥接会阻断被污染轮次的飞书输出。

### 最终结果、附件与页脚

- 轮次结束时，桥接发送该轮保留的完整最终正文。显式 `final` 或未带工具调用的无频道公开文本可成为最终正文，后续工具调用会清掉过时的候选。随后逐项从 DSH 附件服务读取助手输出中有效的图片和文件引用，发回原消息。最终发送可以在开进度卡尚未返回时开始，卡片随后按投递结果收尾。附件字节上限为 20 MiB。来源被撤销后，已开始的附件读取结束也会再次检查是否仍可发送。
- 启用卡片时，最终正文按 Markdown 拆分为结果卡片，末张以分隔线和纯文本附页脚。关闭卡片时，正文以普通文字分段发送，签名放末段或独立末条，签名中的飞书提及标记会转义。两者共用路径显示转换，未完成的旧记录可沿用早期分段规则以保留发送 UUID。
- [正式答复分卡](../../../src/transport/cards.ts#L350)保留原分段编号，在跨表格的字节边界合并相邻段后，按[表格范围](../../../src/transport/table-chunks.ts#L41)重新切分。每张结果卡只有一个 Markdown 组件，最多显示四个表格。单表过长时续表重复表头，连一行和表头都放不下时该部分改发文本。
- 飞书返回 11310 且明确报告 `card table number over limit` 时，只将被拒的片段拆成单表卡。无法再拆或单表卡仍因相同原因被拒时，改发转义提及标记的文本。其他错误保留原失败流程。分段回执见 [REPLAY-16](session-result-replay.md#业务测试矩阵)。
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
| [`liveConfig()`](../../../src/bridge.ts#L519)、[`formatTemplatedReplyFooter()`](../../../src/reply-footer.ts#L175)、[`formatUpdatedAt()`](../../../src/navigation.ts#L136)、[`replyText()`](../../../src/feishu.ts#L541)、[`replyResult()`](../../../src/feishu.ts#L875) | 页脚配置、时区和时长、纯文本及结果卡片的格式。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| DELIVERY-01 | 从空白名单或未授权私聊发消息，分别送入有可用 `open_id`、缺 `open_id`、缺聊天或消息 ID 的事件以及应用发送的事件，再将本人加入白名单后发新消息。 | 未授权消息在原请求下收到白名单提示，可用 `open_id` 随提示返回，否则显示没有可用标识。缺路由和应用消息被略过。上述请求均不提交 DSH，授权后独立新消息可进入已绑定会话。 | [`[DELIVERY-01] rejects invalid routes and unauthorised senders before admitting a newly allowed request`](../../../test/bridge/bridge.test.js#L4341)。核对所有拒绝事件的原消息落点、群聊同样受白名单约束，以及加入白名单后仅新消息提交。 | [配置、诊断与收发冒烟](bridge-configuration.md#配置诊断与收发冒烟)。部分覆盖，未授权私聊提示及授权后合法收发有操作，缺 `open_id`、缺路由、应用消息及未授权群聊待补充。 |
| DELIVERY-02 | 已授权且已绑定的群聊分别开启、关闭 `groupReplyAll`，发送无提及、真实提及机器人和只提及其他成员的消息。 | 开启时接受无提及消息，关闭时只接受 `mentions` 非空的事件。当前实现不核验提及对象。被接受的输入去除飞书提及占位符，回复引用原群消息。 | [`[DELIVERY-02] applies the group mention gate and replies to each accepted original group message`](../../../test/bridge/bridge.test.js#L4364)。核对开关两态、仅提及其他成员的事件、去除提及和回复落点。 | [场景 ④](#场景-④群聊普通消息)。部分覆盖，机器人提及和已具备权限时的无提及操作可复用，非机器人提及及由平台丢弃和由桥接拒绝的区分待补充。 |
| DELIVERY-03 | 同一个消息 ID 被并行投递，或桥接重启后重投已保存的 ID。旧记录达到 1,000 个后再送一个新 ID。 | 同 ID 不重复提交 DSH，重启沿用记录。保存上限为最近 1,000 个 ID，并淘汰最早记录。 | [`[DELIVERY-03] parallel copies of one inbound message create exactly one runnable request and one reply`](../../../test/bridge/bridge.test.js#L4391)、[`recovers only undispatched requests and deduplicates a restarted inbound message`](../../../test/bridge/bridge.test.js#L1147)、[`bounds recent results and deduplication state when persisted history is already full`](../../../test/bridge/bridge.test.js#L2784)。并行投递后核对持久化待运行项，再结束轮次核对队列清空、宿主提交及原消息回复均只有一次。 | 待补充，需可重现的同事件重投与日志核对。连续发送相同正文会产生不同消息 ID。 |
| DELIVERY-04 | 已授权私聊或群聊尚未绑定会话，发送一条普通文字。 | 原消息下收到先选择工作区或会话的提示，DSH 不执行。 | [`[DELIVERY-04] prompts unbound private and group chats to select a workspace without entering DSH`](../../../test/bridge/bridge.test.js#L4408)。两种聊天各收到一次原消息回复，绑定和待运行队列均保持为空。 | 待补充，需分别从未绑定私聊和群发送并核对绑定仍为空。 |
| DELIVERY-05 | 已授权且已绑定的聊天发送含标题、正文、带名称的链接、只含 URL 的链接以及内嵌图片的富文本。 | DSH 同一请求包含标题、正文、显示名称或缺省 URL 和内嵌图片。正式答复引用对应富文本。 | [`[DELIVERY-05] submits rich text with two link forms and its image together and replies to the post`](../../../test/bridge/bridge.test.js#L4422)、[`normalizes message identifiers and leaves post text, image and file extraction predictable`](../../../test/feishu.test.js#L387)。断言原富文本消息下载内嵌图片，规范化后的文字和图片只提交一次，结果引用原富文本。 | [场景 ⑤](#场景-⑤需要人工协助私聊富文本图片和文件)、[场景 ⑥](#场景-⑥需要人工协助群聊富文本图片和文件)。部分覆盖，富文本的显示名称与图片可按步骤复现，只含 URL 的回退需补步骤。 |
| DELIVERY-06 | 已绑定聊天分别发独立图片、扩展名与内容不一致的图片文件、普通文件、超限资源、无效图片或空内容，或临时禁用宿主文件暂存。 | 图片按受支持的内容签名识别。普通文件提交暂存回执。错误格式、超过 20 MiB、空消息或必要服务缺失时，原消息收到失败提示且不提交 DSH。 | [`admission stages files, recognizes image bytes, and rejects invalid or oversized input`](../../../test/bridge/bridge.test.js#L2210)、[`resource download reads SDK buffers and async streams with a bounded size`](../../../test/feishu.test.js#L900)、[`image sniffing accepts common byte signatures including views and rejects unknown bytes`](../../../test/feishu.test.js#L918)。 | [场景 ⑤](#场景-⑤需要人工协助私聊富文本图片和文件)、[场景 ⑥](#场景-⑥需要人工协助群聊富文本图片和文件)。部分覆盖，普通图片、文件输入有步骤，篡改扩展名、拒绝和服务缺失待补充，群独立附件需具备无提及收消息条件。 |
| DELIVERY-07 | 改变 `injectSender` 后用获授权账号发送文字或图片。对照入站事件与 DSH 中的模型输入，并用未授权账号验证白名单。 | 开关关闭时无上下文前缀。开启后在准备内容时写入一次前缀。`sender_id` 取发送者的飞书 Open ID（`event.sender.sender_id.open_id`），前缀还包含聊天和消息 ID。白名单授权单独检查，未授权输入不会提交 DSH。 | [`[DELIVERY-07] sender context is opt-in and is added once only after admission`](../../../test/bridge/bridge.test.js#L4450)、[`[DELIVERY-07] sender_id uses the Feishu Open ID from the received event`](../../../test/helpers/sender-context.test.js#L18)、[`sender context uses only trusted user IDs and explicit opt-in`](../../../test/helpers/sender-context.test.js#L9)、[`recovers only undispatched requests and deduplicates a restarted inbound message`](../../../test/bridge/bridge.test.js#L1147)。入口用例核对开关、未授权拒绝和单次前缀，辅助用例用不同的 `open_id`、`user_id` 和 `union_id` 核对前缀取值。 | [发送者 Open ID](#delivery-07-发送者-open-id)覆盖开关两态及授权拒绝，待在授权环境执行。 |
| DELIVERY-08 | 送入已认领的请求，分别正常结束、匹配目标结束、失败，或让接收表情晚到、回执缺失、单阶段关闭。 | 原消息表情按接收和处理推进，晚到的接收不覆盖处理。只有有效目标完成、轮次成功并完整投递才尝试 `Done`，失败清理原状态。表情接口故障不影响答复。 | [`[DELIVERY-08] honours each disabled reaction and removes processing on a failed goal turn`](../../../test/bridge/bridge.test.js#L4472)、[`isolates owned turns, freezes queued routing, and marks Done only for explicit goal completion`](../../../test/bridge/bridge.test.js#L1081)、[`late admission cannot regress processing or completed state while receipt creation is pending`](../../../test/helpers/reaction-state.test.js#L33)、[`a rejected reaction receipt has no effect on completion or result delivery`](../../../test/bridge/bridge.test.js#L3006)。完整附件确认与附件失败参见 DELIVERY-12。 | [场景 ③](#场景-③私聊普通消息)、[场景 ④](#场景-④群聊普通消息)。部分覆盖，普通认领和无 `Done` 路径有步骤，缺目标完成加附件、失败、关闭单阶段及竞争时序。 |
| DELIVERY-09 | 已认领轮次发多项公开摘要、重复首句、工具事件、私有推理和最终答复，并调整进度可见条数。 | 原消息的同一张进度卡只显示脱敏后的公开摘要和工具状态。普通更新合并并限频，摘要与工具分别保留最近 200 项，展示上限与累计计数独立。私有推理及原始推理流不投递。 | [`[DELIVERY-09] coalesces live card updates for 1500 ms and uses the newest visibility limit`](../../../test/bridge/bridge.test.js#L4509)、[`keeps bounded public commentary and tool progress while preserving the final answer only`](../../../test/bridge/bridge.test.js#L2520)、[`progress snapshots merge by event ID and keep immutable cumulative rows and totals`](../../../test/transport/cards.test.js#L15)。使用假时钟核对 1,499 毫秒无更新、1,500 毫秒仅更新原卡一次，展示采用最新上限，持久摘要保留全部公开内容。 | [场景 ③](#场景-③私聊普通消息)。部分覆盖，单卡公开进度有步骤，工具流、抑制和限频、关闭进度及可见条数变动待补充。 |
| DELIVERY-10 | 进度卡创建尚未返回时结束轮次，或令创建、更新、收尾分别失败。 | 正式答复不等进度卡创建。卡片迟到后按实际投递结果收尾。进度卡失败写入脱敏诊断，最终答复仍可见。 | [`finalizes after late progress creation without delaying delivery on progress creation`](../../../test/bridge/bridge.test.js#L2377)、[`records progress creation, update, and finalization errors with sanitized diagnostics`](../../../test/bridge/bridge.test.js#L2412)。 | 待补充，需控制真实 CardKit 创建或更新返回顺序，并观察原消息下独立正式答复。 |
| DELIVERY-11 | 轮次产生公开说明、无频道或显式最终候选，候选后又发工具事件，随后正常结束、无最终正文或异常结束。 | 独立正式答复保留最终完整正文，公开说明不覆盖它，工具事件清除过时候选。没有候选时显示轮次结束提示，异常结束显示处理未完成。 | [`[DELIVERY-11] clears stale final candidates after tools and retains only the valid replacement or turn fallback`](../../../test/bridge/bridge.test.js#L4549)、[`ignores malformed Host events and keeps public text fallback safe`](../../../test/bridge/bridge.test.js#L3047)。独立工具事件与助理消息内工具调用均验证清理旧候选。 | [场景 ③](#场景-③私聊普通消息)、[场景 ④](#场景-④群聊普通消息)。部分覆盖，显式最终答复路径可验，其余模型事件顺序及轮次失败待补充。 |
| DELIVERY-12 | 轮次输出正文和有效的 DSH 图片、文件引用，另用超限流或失败的附件传输。 | 正文先引用原消息送达。被确认的附件独立记录，超限附件不上传，未完整送达时不设 `Done`。后续恢复与重发入口见 [REPLAY-03、REPLAY-04、REPLAY-05](session-result-replay.md#业务测试矩阵)。 | [`[DELIVERY-12] confirms text and distinct attachments before Done and ignores duplicate output references and turn ends`](../../../test/bridge/bridge.test.js#L4572)、[`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248)（仅初次发送的断言）、[`rejects a generated file stream over the attachment bound while preserving the delivered text`](../../../test/bridge/bridge.test.js#L2768)。分别断言三项依次成功、文件失败与文件超限，全部确认前无 `Done`。 | [场景 ⑤](#场景-⑤需要人工协助私聊富文本图片和文件)、[场景 ⑥](#场景-⑥需要人工协助群聊富文本图片和文件)。部分覆盖，已有轮次恰好输出有效引用时的核对，触发宿主返回引用与附件失败步骤待补充。 |
| DELIVERY-13 | 未认领轮次产生输出，或原飞书轮次与桌面输入重叠，在取元数据、返回正文或读取附件期间撤销归属。再发一个正常的飞书请求。 | 未认领或失效的旧轮次不会借用飞书路由。已经确认的正文可见，剩余附件不发送，新的有效请求仍可独立回传。 | [`an unclaimed turn with public progress cannot produce a delivery`](../../../test/bridge/bridge.test.js#L3529)、[`revokes an owned request while reply metadata is outstanding`](../../../test/bridge/bridge.test.js#L2691)、[`suppresses remaining result work when a reader or provider detects ownership revocation`](../../../test/bridge/bridge.test.js#L3232)、[`revokes a generated attachment after reading begins and does not send its bytes`](../../../test/bridge/bridge.test.js#L2748)、[`rejects an obsolete claim and keeps a revoked old turn silent after a fresh origin`](../../../test/bridge/bridge.test.js#L3311)、[`a desktop claim blocks progress from inheriting the previous Feishu route before admission`](../../../test/bridge/bridge.test.js#L4257)。 | 待补充，需从指定 DSH 会话操作桌面输入并检查飞书旧路由、未送附件和下一次正常回传。 |
| DELIVERY-14 | 配置自定义、空或非法页脚，分别用卡片与纯文字返回长结果，轮次中更改模板或标题。 | 末张卡或末段文字包含按轮次结束时资料生成的签名，文字提及被转义。时间用宿主本地格式，时长用轮次起止，空模板关闭，非法值用默认。 | [`[DELIVERY-14] reads the live signature template and title at turn completion`](../../../test/bridge/bridge.test.js#L4612)、[`freezes a reply signature at turn completion and uses it after reload and template edits`](../../../test/bridge/bridge.test.js#L208)（仅首次留存与新请求的断言）、[`falls back from invalid profile templates and missing live title projections`](../../../test/bridge/bridge.test.js#L263)、[`frozen signatures keep the card style and stay together on the last text chunk`](../../../test/feishu.test.js#L502)、[`plain and result deliveries normalize across split boundaries and preserve historical reply UUIDs`](../../../test/feishu.test.js#L727)（仅文字和卡片分段的断言）。 | [场景 ③](#场景-③私聊普通消息)。部分覆盖，可核对当前格式及页脚，长结果、关闭卡片、自定义或空模板和非默认宿主时区缺独立操作。 |
| DELIVERY-15 | 正在下载入站资源时关闭桥接、撤销来源代次，或者切换凭据使旧连接失效。下载放行后，再送新的有效探针。 | 旧入站附件不会进入宿主，失败重连时中止剩余图片下载，晚到的旧表情不再创建。当前有效新请求仍可提交。 | [`does not prompt after shutdown interrupts inbound resource download`](../../../test/bridge/bridge.test.js#L2924)、[`discards an inbound attachment whose ownership generation changed during download`](../../../test/bridge/bridge.test.js#L3256)、[`a failed reconnect aborts a multi-image prompt and suppresses late reaction creation`](../../../test/bridge/bridge.test.js#L3488)。 | 待补充，需控制真实下载并复现关闭、换源或重连时序。 |
| DELIVERY-16 | 首次投递的正文或附件已获确认，随后一次结果进度或诊断写入失败。 | 写入失败单独报告，已送内容不会重新发送，不提示投递失败。重试快照后保留送达记录。 | [`a failed resultSent write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed delivered write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed diagnostics write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed sentAttachments write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)。 | 待补充，需受控写入故障并核对真实飞书端只有一份已确认内容。 |
| DELIVERY-17 | 开启卡片，普通答复或 `/follow` 结果包含 4、5、12 个独立 Markdown 表格，另混入代码围栏、转义竖线和长表格。 | 按[飞书富文本限制](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/rich-text.md)每卡最多四表。能放下的表格完整换卡，长表按行续表并保留表头，签名只在末尾。 | [`[DELIVERY-17] preserves content and caps each card at four actual tables`](../../../test/table-chunks.test.js#L13)、[`[DELIVERY-17] twelve short tables fit four per card and preserve the last signature`](../../../test/table-delivery.test.js#L26)、[`[DELIVERY-17] /follow delivers twelve numbered tables to the original message and closes the progress card`](../../../test/bridge/follow-command.test.js#L1371) | [多表格结果联调](#多表格结果联调) |
| DELIVERY-18 | 飞书在正文中途拒收，返回 11310 和 `card table number over limit`，再分别模拟继续超限、其他错误和撤销来源。 | 只对拒收片段拆成单表卡，仍超限则转文字。无关错误不触发转换，撤销后不再发。 | [`[DELIVERY-18] isolate rejected cards and fall back only for the rejected child`](../../../test/table-delivery.test.js#L56) | 待受控拒收环境验证。 |

普通消息占位、推进、切绑后保留队列归属及重启恢复见 [STOP-15、STOP-17、STOP-13、STOP-14](session-stop-and-queue.md#业务测试矩阵)，`/stop` 后的队列与可见回复见 [STOP-02、STOP-03](session-stop-and-queue.md#业务测试矩阵)。已撤销的旧轮次若未留存结果，重发行为见 [REPLAY-15](session-result-replay.md#业务测试矩阵)。

### 多表格结果联调

`DELIVERY-17` 字节边界回归用例见[末尾换行与表格完整性](../../../test/table-delivery.test.js#L107)。表格正文按 JSON 转义后为 7,967 或 7,968 字节，分别追加 LF 和 CRLF。仅尾部空白超出预算时，表头和数据仍应在同一卡片，不能单独发送空白卡片。

在测试私聊绑定会话，先直接请求生成 12 张带连续编号的短表，再从桌面发起同样任务并在运行中发送 `/follow`。分别对照 DSH 实际输出与原消息下的结果卡。核对每卡最多四表、编号无重漏、仅末卡带已配置的签名，跟进结束后没有待重发提示。需要故障恢复验证时见 [REPLAY-16](session-result-replay.md#业务测试矩阵)。

Issue #2 的离线验证中，12 张短表从单卡改为每卡 4 张。升级前保留的跟进结果另按[真实联调记录](#真实联调记录)核对命令补发和客户端展示。

### 自动化断言

矩阵列出可按编号运行的入口用例，下表保留配套模拟用例的关键断言。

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

**完整联调范围。** 记录宿主与插件版本、宿主时区、聊天类型和卡片设置。在测试私聊和群聊分别发送文字、带链接和图片的 `post`、图片及文件。按照群聊提及设置与白名单观察接受或拒绝行为。在运行轮次中查看原消息的表情及卡片，结束后核对完整回复、附件、开关卡片后的格式和页脚时间。模拟断言观察 SDK 调用、持久状态及事件顺序，实际客户端的引用位置、卡片渲染和附件到达仍需联调确认。

### 证据与缺口

- DELIVERY-07 的前缀字段 `sender_id` 取 `event.sender.sender_id.open_id` 规范化后的 `event.openId`。飞书 Open ID 以 `ou_` 开头，标识用户在当前应用内的身份。配置省略时按 Schema 关闭，[仓库带的挂载配置](../../../cordis.patch.yml#L9)显式开启，联调须记录实际值。[飞书用户身份介绍](https://open.feishu.cn/document/home/user-identity-introduction/introduction.md)、[飞书接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)、[事件规范化](../../../src/feishu.ts#L377)、[前缀实现](../../../src/sender-context.ts#L12)、[界面提示](../../../src/client.ts#L287)、[Schema](../../../src/index.ts#L50)
- `089738e` 将正常结果和附件确认后的保存失败与发送失败区分，对应 DELIVERY-16。正文与附件共享该保存路径，附件发送还复用工具发送的 SDK 传输。`a240fa8` 引入可配置页脚，对应 DELIVERY-14。普通结果与 `/follow` 共用卡片更新和结果组装，跟进独有的归属及取消行为见[会话跟进](session-follow.md)。[确认后补写进度](../../../src/bridge.ts#L1765)、[附件的共用传输](../../../src/feishu.ts#L898)

### 真实联调步骤

本节编号沿用[整批联调清单](README.md#飞书页面自主联调索引)。场景 ① 和场景 ② 属于导航与绑定，本篇从场景 ③ 开始。

按[共用联调指南](../feishu-integration-testing.md)确认实际运行的构建、指定测试私聊和测试群、已授权测试账号，以及各聊天绑定的空闲 `开发自动测试-` 会话。使用当前设置，记录群消息提及规则、进度卡开关、表情和页脚配置。每个编号单独生成随机短标记，下面的 `<标记>` 用该值替换。每发一条，先核对对应轮次和投递，再发下一条。

#### 场景 ③：私聊普通消息

1. 在飞书 Web 的测试机器人私聊输入框发送 `消息-<标记>。请用一句公开进度说明报告「进度-<标记>」，再只用「结果-<标记>」作为最终答复。无需调用工具。`。
2. 在绑定的 DSH 会话检查该标记只进入一次，确认宿主认领及轮次结束，并核对公开进度和完整最终正文。分别记录模型实际产生的内容与桥接实际送达的内容。
3. 在飞书检查启用的接收和处理表情关联到原消息。阶段切换过快时注明未捕获的表情。启用进度时核对原消息只有一张进度卡，能看到实际发出的公开进度，并在投递后收尾。核对独立的正式答复引用该条原消息，正文为 `结果-<标记>`，格式与页脚符合现有设置。普通轮次无需出现 `Done`。

#### 场景 ④：群聊普通消息

在指定测试群使用新标记执行场景 ③ 的操作。群配置要求提及时，从输入框的提及菜单选择实际测试机器人再发送。群配置和平台权限允许接收未提及消息时，可直接发送普通文字。DSH 侧核对测试群绑定的会话收到这次请求，若使用提及，检查会话输入已去除飞书提及占位符。飞书侧核对进度与正式答复均引用测试群的原请求。需要观察未提及消息被拒时，另发一条带新标记的未提及消息。只有确认桥接实际收到该事件、且 DSH 没有对应提交时，才记录桥接的拒绝行为。

#### 场景 ⑤（需要人工协助）：私聊富文本、图片和文件

当前浏览器无法通过自动化文件选择器上传时，请用户在测试私聊插入富文本内嵌图，并分别发送独立图片和文件。Agent 核对两端的认领与回复。

1. 在浏览器可上传的位置准备小型合成 PNG 和 UTF-8 文本文件。PNG 画面可用纯色底和清晰的测试标记，文本文件可用一行 `文件-<标记>`。用带标记的文件名记录两份样本，准备和发送时只使用合成内容。
2. 在测试机器人私聊打开富文本编辑器。填入标题 `标题-<标记>` 和正文 `正文-<标记>。请用「富文本结果-<标记>」作为最终答复。`，插入显示文字为 `链接-<标记>`、目标为 `https://example.com/` 的链接，再插入合成 PNG，确认图片在编辑器正文内，发送为一条富文本。DSH 侧核对同次认领的输入含标题、正文、链接文字和图片内容。飞书侧核对正式答复引用这条富文本消息。
3. 通过私聊输入框的图片入口单独发送 PNG，再通过上传文件入口单独发送文本文件，每次等待该轮完成。DSH 侧分别核对单图作为图片输入、文本文件作为暂存文件引用提交，两条原消息各对应一次轮次。飞书侧分别核对接收反馈和该轮可见的正式答复引用对应图片或文件消息。若轮次输出包含有效的 DSH 附件引用，再核对飞书出现同轮的可打开附件，并逐项检查样本。附件回传的断言需要宿主实际提供对应引用。

#### 场景 ⑥（需要人工协助）：群聊富文本、图片和文件

请用户在测试群富文本编辑器确认真实提及与内嵌图在同一条消息中。独立附件无法附带提及时，需要用户提供可接收无提及消息的隔离测试环境。

在指定测试群用新标记和样本执行场景 ⑤ 的操作，逐条核对落在测试群绑定会话，飞书侧的回复引用本群对应消息。要求提及时，在富文本编辑器中使用真实 `@` 提及。独立图片或文件也须各自满足现有群接收规则，另发一条带 `@` 的文字消息无法给附件消息补充提及。若当前设置要求提及而客户端无法给该独立消息添加真实提及，停止该子项并记录原因。

场景 ③ 至场景 ⑥ 中，若无法在已登录的飞书 Web 确认目标聊天、生成所需消息类型、完成上传或取得 DSH 侧证据，记录卡在哪一步及最后可见状态。遇到需要用户处理的登录或文件选择时，按共用指南交接，完成后继续取证。证据按共用指南脱敏，并从 `00:00` 记录相对时间。

#### DELIVERY-07 发送者 Open ID

在已授权的测试私聊，先关闭、再开启「附加发送者信息」，每种设置分别发送带合成标记的文字和图片。开启时在 DSH 的实际输入中核对只出现一次上下文前缀，`sender_id` 与飞书入站事件发送者的 `open_id` 一致。关闭时输入没有该前缀。再用未授权测试账号发消息，核对飞书提示未授权且 DSH 没有认领任务。取证仅记录匹配结果和脱敏后的来源，不保留实际 ID。

### 真实联调记录

#### Issue #2 多表格结果展示

`DELIVERY-17` 的旧结果补发场景通过。DSH `0.3.0-rc.2`，桌面端飞书桥 `0.1.9-pre.r004`。插件启动记录与安装版本一致，34 个已安装 JavaScript 文件与 `c57d4d01f1d1a888e5433fafe3067e519238dae6` 工作树构建按发布规则压缩后的产物逐一匹配。

用户在飞书私聊执行 `/resend` 后确认收到 5 张正式答复卡片，12 个表格均正常渲染，无断裂、缺失或重复。仅末卡显示模型、会话等页脚，原进度卡显示「本轮跟进结束」。原分段表格数为 7、5、0，补发分布为 4、3、4、1、0。详见[补发回执核对](session-result-replay.md#issue-2-升级后补发旧跟进结果)。本次未重新发起普通任务或新一轮 `/follow`，未触发 `DELIVERY-18` 的拒收降级。

#### 早期私聊和群聊联调

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`。在飞书 Web 的测试机器人私聊及测试群操作，进入宿主的测试输入使用合成标记。各正常轮以宿主认领为 `00:00`，操作无需用户介入。

| 场景 | 飞书侧 | DSH 侧与结论 |
| --- | --- | --- |
| 场景 ③：私聊普通消息 | 原请求下显示一张卡和一条独立最终答复。轮次较短，处理中间态未捕获。 | 一次认领，`00:02.192` 正常结束。普通消息回传通过。 |
| 场景 ④：群聊普通消息 | 从群成员提及菜单选中测试机器人，原群消息下收到一条最终答复。首次发送时另一测试会话已有待答轮，探针进入其队列。 | 复测换用已确认空闲的测试会话，一次认领，`00:02.033` 正常结束。首次排队探针未在观察窗口内认领。补测前先确认宿主空闲。 |
| 场景 ⑤（需要人工协助）：私聊富文本及附件 | 通过展开的编辑器发出带标题、正文和 URL 的富文本。文件选择器打开后，浏览器扩展拒绝设置本地文件。 | 富文本一次认领并含标记及链接，`00:01.623` 正常结束。未取得内嵌图片、独立图片或文件的送达证据。 |
| 场景 ⑥（需要人工协助）：群聊富文本及附件 | 富文本编辑器打开了成员选择器，但未确认机器人提及被写入正文，因此未发送。上传入口受同一浏览器权限限制。 | 无对应轮次。群富文本和附件待验证。 |

收尾时测试群恢复未绑定，测试私聊恢复原绑定且排队为 0。桥接状态仍显示一条发往群原先临时选择的测试会话的待处理项，未停止其中的既有待答轮。

后续只读复核确认该排队探针已结算。桥接记录标记已送达，飞书测试群可见一条引用原请求的最终答复。

#### 场景 ⑤（需要人工协助）：私聊入站图片与文件补测

用户在测试私聊分别发送一张合成 PNG 和一份合成 TXT，每次使用独立消息。以各自的宿主认领为 `00:00`，PNG 作为图片输入认领一次，轮次于 `00:37.716` 正常结束。TXT 作为带正确合成文件名的暂存附件引用认领一次，轮次于 `00:04.154` 正常结束。桥接记录两次都已送达。飞书图片和文件原消息下均可看到对应的卡片和最终答复。

另补测一条带内嵌 PNG 的私聊富文本，DSH 一次认领标题、正文、链接及图片。以认领为 `00:00`，轮次于 `00:06.889` 正常结束，飞书原富文本下收到一条最终答复。

#### 场景 ⑥（需要人工协助）：群富文本与内嵌图片补测

用户在测试群富文本编辑器通过成员菜单提及机器人，并在同一消息插入合成 PNG。DSH 在一次认领中收到合成标题、正文、链接和图片，以认领为 `00:00`，轮次于 `00:02.544` 正常结束。飞书原群消息下可见一条最终答复。

测试客户端会把独立 TXT 和提及分成两条消息。在同一测试群发出无提及的合成文字探针后，`00:12` 的观察窗口内未见宿主认领。该结果只能确认在此窗口内未进入 DSH。补测保留现有群接收设置，并恢复测试群原先的未绑定状态。群独立图片与文件的正常接收仍需具备无提及投递条件的测试环境。
