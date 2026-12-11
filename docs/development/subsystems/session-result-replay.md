<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 结果重发

[相关教训](../LESSONS.md#session-result-replay)

## 职责与边界

会话轮次结束时，桥接先保存待投递结果，再尝试将正文和生成的图片、文件回复到原消息。重发从 `/resend` 或失败提示卡的「重发结果」按钮开始，复用这份保留结果及已有投递回执，不向 DSH 再提交任务。

[会话跟进](session-follow.md)在机器人私聊中接入已绑定会话的运行中轮次，读取本轮近期进展并接收后续事件。跟进轮次结束后，符合投递条件的结果也走同一保留和投递流程，原消息是发起跟进的 `/follow` 消息。跟进结果重发成功可将原卡更新为「本轮跟进结束」。Agent 发出的独立消息按 [`feishu_send` 回执](feishu-send-tool.md)查询和重试。

旧轮投递遇到新轮时，各轮正文继续回复各自的原消息。两轮共用原消息时，共用进度卡与原消息表情继续归新轮处理。写入待投递记录时已发现新轮的，旧正文携带「上一轮结果」和轮次编号，后续补发沿用同一正文和投递键。待投递记录写入期间或正文已交给 SDK 后发现新轮的，桥接沿用已经确定的正文分段，收到回执后另发标识，优先回复旧正文首条回执对应的消息。缺少可用的正文消息 ID 时，标识回复两轮共用的原消息。标识发送失败独立记录，已确认的正文仍保留回执。旧轮的失败提示也显示轮次标识。

## 入口与行为

| 入口 | 选择与权限 | 用户可见结果 |
| --- | --- | --- |
| `/resend [消息ID]` | 经过消息入口的 `allowOpenIds` 校验及群聊规则。群聊在 `groupReplyAll` 关闭时，桥接要求入站事件包含提及项，能收到哪些事件同时取决于飞书应用权限。有参数时按保留记录的请求 ID 或原飞书消息 ID 查找。省略参数时取当前聊天和操作者最近一条保留记录，已送达记录也参与选择。命中后必须同时匹配原 `chatId` 和 `openId`，查找与当前绑定会话无关。 | 找不到记录、聊天或操作者不匹配时，命令消息下会收到「没有可重发的结果。」这条提示。找到记录后，重发内容及再次失败时的提示仍回复到记录的原消息。 |
| 「重发结果」按钮 | 启用飞书卡片且正文或附件投递失败时，桥接用原消息回复失败卡。按钮携带 `replay` 操作、菜单令牌和请求 ID。回调校验当前白名单、令牌有效期、原操作者、原聊天及飞书返回的卡片消息 ID，再核对动作目标为卡内绑定的请求 ID 或原触发消息 ID。 | 有效按钮只补投该卡绑定结果中尚未送达的部分。投递失败时还可重试。整条结果完成后再次点击，桥接在失败卡下回复「该结果已补发。」令牌校验失败会收到「菜单已过期或无权操作，请重新发送命令。」提示。卡片发送失败或回执缺少有效消息 ID 时，改在原消息下发文字提示，引导发送 `/resend <请求ID>`。 |

- **正文未完整送达**。正文全段成功才写入 `resultSent` 并处理附件。重试仍使用原投递键，传输层给相同分段生成相同 UUID。普通正文只保存整体回执。升级前没有逐段回执的历史结果仍依赖飞书去重，不能推断哪些片段已经送达。
- **表格分卡或自动恢复**。保留未调整段的原编号，子段使用稳定派生的 UUID。`tableProgress.sent` 记录已确认的分段，`rejected` 记录因表格数量超限被拒的卡片。重试跳过前者，后者直接恢复到单表或文字发送。每次新拒收记录 `card-table-limit`，不保存 SDK 错误原文。显式重发已送达结果会清空分段记录。详见 [DELIVERY-17、DELIVERY-18](chat-message-delivery.md#业务测试矩阵)。
- **附件部分失败**。已经收到回执的正文和附件会被跳过。上传或回复附件失败时，本次投递在该处停止。下次继续尝试失败项和其后尚未处理的项。正文和附件都完成后才标记 `delivered`。有进度卡且可更新时，投递失败会以「结果待重发」收尾。投递已确认后若状态快照写入失败，内存保留回执并重试写入快照。
- **整条结果已送达**。文字 `/resend` 仍可再次发送正文。桥接重置 `resultSent` 和 `delivered`，更换请求 ID 使正文获得新的投递键，并继续保留已送附件的回执。因此再次执行 `/resend` 可能增加一条或多条正文回复，已确认送达的附件会跳过。正文使用原结果及保留的签名。后续文字重发产生的失败卡对应新的投递尝试，之前的失败卡仍只回复其补发完成提示。
- **重启后重发**。已写入状态快照且仍在保留范围内的结果、正文与附件回执会被重新加载，等待用户发 `/resend`。旧卡片令牌仅存于原进程，重启或重连后需使用文字命令。最多保留 30 条结果，序列化体积超过 2 MiB 时也会淘汰较早记录，至少保留一条。

## 实现依据

- [消息入口与分派](../../../src/bridge.ts#L588) · `handleMessage()`、`receiveMessage()`、`command()` · 按聊天排队处理命令，过滤不符合群聊规则或白名单的消息，并将 `/resend` 交给 `replay()`。
- [记录查找与重发](../../../src/bridge.ts#L1926) · `replay()`、[`replayFromCard()`](../../../src/bridge.ts#L1945) · 文字命令匹配 ID、原路由、聊天及操作者，整条结果已送达时重置正文投递状态。按钮按失败卡关联的投递尝试处理，只有正文与全部附件完成后才提示补发完成。
- [保留轮次结果](../../../src/bridge.ts#L1756) · `finishOwned()` · 记录原消息路由、结果正文、附件引用、签名及进度卡，先写入状态快照再投递。首次发送和各入口重发按结果串行处理。
- [投递与失败提示](../../../src/bridge.ts#L1835) · `deliverResult()`、[`sendResult()`](../../../src/bridge.ts#L1906) · 回复正文和失败提示，写入回执，创建重发卡或回退文字，并按投递状态收尾进度卡。同源旧轮的正文投递与新轮共享卡推进彼此独立。
- [附件回执](../../../src/bridge.ts#L2021) · `sendGeneratedFiles()` · 按输出遍历图片和文件，按附件类型及描述查找已有回执，上传并成功回复后才追加回执。
- [飞书投递](../../../src/feishu.ts#L541) · `replyText()`、[`replyResult()`](../../../src/feishu.ts#L875)、[`sendAttachment()`](../../../src/feishu.ts#L967) · 向指定消息 ID 回复，使用投递键生成正文各段或附件回复的 UUID。
- [卡片回调](../../../src/bridge.ts#L2584) · `handleAction()`、`receiveAction()` · 按聊天处理回调，验证卡片与操作目标，使用已绑定的失败卡进入 `replayFromCard()`。异步处理超过 2.4 秒时可先返回「正在处理，请稍候。」。
- [卡片令牌](../../../src/navigation.ts#L48) · `createNavigation()` 的 `issue()`、`bind()`、`validate()`、`clear()` · 保存操作者、聊天、有效期和绑定的卡片消息 ID，并在重连时清除旧菜单。[`navigationMessageId()`](../../../src/feishu.ts#L807) 拒绝缺失或空白的回执 ID。
- [保留状态的读写](../../../src/bridge.ts#L2756) · `loadState()`、`saveState()` · 保存及恢复保留结果和投递进度。[`restoreState()`、`retainedResult()`](../../../src/bridge/state.ts#L203) 还原正文、正文轮次标识、表格分段、附件回执和进度卡状态。
- [会话跟进入口](../../../src/bridge.ts#L909) · `followTurn()` · 绑定当前运行轮次，注册跟进并以 `/follow` 消息作为该轮飞书输出的原消息。

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| `REPLAY-01` | 同一操作者在同一聊天已有送达结果，发送无参 `/resend`。记录可同时包含已确认附件。 | 选择该操作者在该聊天最近保留的结果。用新的正文投递键再次回复原消息，保留已送附件回执。命令消息下无任务正文，DSH 不再运行一轮。 | [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248)断言正文从一条增至两条、附件上传数不变。[`[REPLAY-01] no-argument resend selects the latest retained result for the same owner and chat`](../../../test/bridge/replay-business.test.js#L106) | [场景 ⑪ 步骤 1–3](#场景-⑪重发已送达结果与未知记录)覆盖成功正文和无新轮。步骤只有可选的已送附件检查，待补充稳定生成并送达附件的前置操作。 |
| `REPLAY-02` | 对不存在的记录发送 `/resend <消息ID>`，或由另一个获授权用户、另一聊天尝试已知 ID。另在原聊天换绑后由原用户按 ID 重发。 | 未命中、不同原用户或不同原聊天时提示「没有可重发的结果」，无任务投递和新轮。命中并通过路由核对时仍回复原消息，当前绑定不参与查找。 | [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248)覆盖另一用户被拒、原用户按原消息 ID 成功。[`[REPLAY-02] unknown, cross-chat and cross-owner IDs are rejected and rebinding preserves the original route`](../../../test/bridge/replay-business.test.js#L128) | [场景 ⑪ 步骤 4](#场景-⑪重发已送达结果与未知记录)覆盖未知记录。待补充路由不符和换绑取证步骤。 |
| `REPLAY-03` | 正文和早先附件已送，另一个附件上传或回复失败。恢复后由原操作者重发，可在重启后执行。 | 使用原消息和保留回执，跳过已送正文与附件，从失败项继续补投，直到后续项送达。不重跑 DSH。 | [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248)断言重启后仅重新上传失败文件，正文、图片和文件各一条。[`[REPLAY-03] retrying an attachment reply skips earlier receipts and sends later files in order`](../../../test/bridge/replay-business.test.js#L146) | 待补充可重现附件上传或回复失败、恢复及核对附件顺序与条数的步骤。 |
| `REPLAY-04` | 长正文已发出部分分段，之后某一分段回复失败。恢复后重发同一未送达记录。 | 桥接重试使用原投递键及同一分段 UUID，正文完成后才处理附件。真实飞书会如何处理已送分段需观察回复计数。 | [`navigation and rich results retain target, footer placement and retry UUIDs`](../../../test/feishu.test.js#L475)验证相同投递键的分段请求一致。[`uses an owner-bound replay card after failed result delivery and falls back if the card itself fails`](../../../test/bridge/bridge.test.js#L2445)验证单次失败正文重发 UUID 相同。[`[REPLAY-04] a middle rich-result failure reuses segment UUIDs and defers attachments until the body succeeds`](../../../test/bridge/replay-business.test.js#L177) | 待补充在中间分段制造一次故障、重发以及核对飞书去重效果的可重复步骤。 |
| `REPLAY-05` | 已启用卡片，结果送达失败。由原操作者点同一失败卡，先保留故障，再恢复后快速连点。另对照卡片发送失败或回执 ID 缺失、空白，或记录已淘汰。 | 有效按钮继续补发未送达的正文或附件。整条结果完成后再点同卡，只在卡下回复「该结果已补发。」文字命令仍可再次投递正文。失败卡无法使用时，原消息下出现含本结果请求 ID 的文字指引。记录已淘汰时，原消息下回复「没有可重发的结果。」DSH 无新提交。 | [`[REPLAY-05] the original replay-button value retries the same request on the original message`](../../../test/bridge/replay-business.test.js#L218)、[`[REPLAY-05] a failed card can retry until delivery succeeds and later clicks only reply to the card`](../../../test/bridge/replay-business.test.js#L235)、[`[REPLAY-05] a valid failure card cannot replay a pending result evicted from the outbox`](../../../test/bridge/replay-business.test.js#L283)。失败卡降级由 [`uses an owner-bound replay card after failed result delivery and falls back if the card itself fails`](../../../test/bridge/bridge.test.js#L2445)、[`a missing replay card receipt triggers a text fallback for the same result`](../../../test/bridge/bridge.test.js#L2481)、[`a blank replay card receipt triggers a text fallback for the same result`](../../../test/bridge/bridge.test.js#L2481)覆盖。 | [失败卡补发及重复点击](#失败卡补发及重复点击)覆盖补发、重复点击、文字入口和失败卡降级。容量淘汰用自动化复跑。 |
| `REPLAY-06` | 失败卡有效，操作者、聊天、卡片消息 ID 或动作目标不匹配，或令牌过期、已清除。 | 操作被拒，原任务下无补投。恢复有效授权仍须使用有效卡或由原操作者发命令。 | [`navigation tokens bind to requester, chat and card, preserve expiry, and evict in order`](../../../test/helpers/navigation.test.js#L13)断言共用令牌校验，[`uses an owner-bound replay card after failed result delivery and falls back if the card itself fails`](../../../test/bridge/bridge.test.js#L2445)断言错误动作目标拒绝。[`[REPLAY-06] the replay callback rejects mismatched routes before sending any result`](../../../test/bridge/replay-business.test.js#L301) | 待补充两个测试操作者、真实回调及重启或连接替换使旧卡失效的步骤。 |
| `REPLAY-07` | 正文或附件已确认发送，此后状态快照或诊断写入暂时失败。 | 已取得的回执继续用于本次流程，恢复后保存结果状态。原消息没有自动复制发送、无重发提示。 | [`a failed resultSent write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed delivered write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed diagnostics write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969)、[`a failed sentAttachments write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969) | 待补充只干预隔离桥接状态写入、保留真实传输回执，并核对飞书条数的步骤。 |
| `REPLAY-08` | 待发结果已产生，首份快照提交暂停；分别模拟写入失败，或先启动停止再释放提交，随后恢复并发 `/resend`。 | 快照未提交前不主动投递。写入故障恢复后可重发内存结果。成功提交后重启可用文字命令继续，均回复原消息且无新宿主提交。 | [`background delivery persistence failure leaves earlier state intact and permits later requests`](../../../test/bridge/bridge.test.js#L2672)、[`shutdown between outbox commit and result delivery preserves a replayable result`](../../../test/bridge/bridge.test.js#L3538) | 待补充首份快照失败和提交后停止的可控环境与两端证据。 |
| `REPLAY-09` | 结果已成功投递且留有进度卡。之后显式重发时再次发送失败，并有待发卡片更新。 | 原卡收为「结果待重发」，不会再发出已排队的旧进度更新。重试提示和结果仍以任务原消息为来源。 | [`a failed explicit replay finalizes an existing progress card and clears its queued update`](../../../test/bridge/bridge.test.js#L3179)断言卡片收尾和无后续更新。[`[REPLAY-09] a failed explicit replay posts its recovery card only under the original task`](../../../test/bridge/replay-business.test.js#L323) | 待补充二次故障与原卡、原消息的复查步骤。 |
| `REPLAY-10` | 测试环境已有结果失败卡和持久化记录，桥接重启或更换飞书连接。先点旧按钮，再由原用户发文字命令。 | 旧按钮回绝，保留结果可用文字命令回复到原消息，不重新提交 DSH。 | [`navigation tokens bind to requester, chat and card, preserve expiry, and evict in order`](../../../test/helpers/navigation.test.js#L13)验证重发令牌 `clear()` 后无效，[`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248)验证重启后文字重发。[`[REPLAY-10] an old failure card is rejected after restart or reconnect before command recovery`](../../../test/bridge/replay-business.test.js#L344) | 待补充可重复的旧卡、重启及连接替换对照步骤。 |
| `REPLAY-11` | 桌面轮通过 `/follow` 跟进，原结果发送失败，然后重启并由原私聊操作者重发。 | 原跟进卡先显示「结果待重发」，重发成功后原 `/follow` 消息下补投一份正文，原卡收为「本轮跟进结束」，无宿主新任务。 | [`a retained one-turn follow can be resent after restart and closes its original card`](../../../test/bridge/follow-command.test.js#L752) | 待补充桌面轮发起、跟进结果故障、重启及原卡状态取证步骤。 |
| `REPLAY-12` | 旧轮结果尚在准备发送或正文已交给 SDK 等待回执，新轮已经开始。对照共用原消息和不同原消息两种来源。 | 两轮的正文回复各自原消息。共用原消息时旧轮有「上一轮结果」标识，新轮正文没有该标识，共享进度卡继续显示新轮进度。旧正文已交给 SDK 时另发标识。 | [`[REPLAY-12] earlier settlement cannot overwrite progress on the newer turn’s shared card`](../../../test/bridge/replay-business.test.js#L361)、[`[REPLAY-12] a shared-source older body is labeled before submission and keeps its retry UUIDs`](../../../test/bridge/replay-business.test.js#L433)、[`[REPLAY-12] overlapping results with separate original messages keep their own unmarked replies`](../../../test/bridge/replay-business.test.js#L477)、[`[REPLAY-12] a missing body receipt falls back to the original message even when the label reply fails`](../../../test/bridge/replay-business.test.js#L507)。 | [交错投递两轮结果](#交错投递两轮结果) |
| `REPLAY-13` | 保留结果已满，继续完成新任务。另检查序列化体积超过 2 MiB。 | 较旧记录按限制淘汰，保留最多 30 条且体积淘汰至少保留一条。 | [`bounds recent results and deduplication state when persisted history is already full`](../../../test/bridge/bridge.test.js#L2784)断言条数和首尾记录。[`[REPLAY-13] byte eviction keeps the latest result even when it alone exceeds the limit`](../../../test/bridge/replay-business.test.js#L538) | 不适用：该行核对本地保留容量和淘汰状态。淘汰后在用户入口表现为 `REPLAY-02` 的无记录分支。 |
| `REPLAY-14` | 原结果带签名。写入后改名、关闭当前签名模板并重启，再重发该结果。 | 重发沿用原结果保存的签名；之后新生成的结果使用修改后的设置。 | [`freezes a reply signature at turn completion and uses it after reload and template edits`](../../../test/bridge/bridge.test.js#L208) | 待补充记录原签名、经授权修改隔离环境模板、重启并对比新旧回复的步骤。 |
| `REPLAY-15` | 原飞书任务结束后仍在准备结果元数据，此时外部输入撤销原路由。重启后按原任务 ID 请求重发。 | 撤销发生在保存前时，原任务无保留记录，原消息无正文。重启后命令提示没有可重发。 | [`revokes an owned request while reply metadata is outstanding`](../../../test/bridge/bridge.test.js#L2691) | 待补充可暂停结果元数据、插入外部输入并核对原消息与重发结果的步骤。 |
| `REPLAY-16` | [多表格结果](chat-message-delivery.md#多表格结果联调)已有部分卡片成功，下一段失败。分别点击重发按钮、重启后使用 `/resend`。 | 跳过已记录的成功段，恢复失败段，正文全部完成后才发附件。原消息位置不变，DSH 不重跑。已完成后主动重发正文使用新投递键。 | [`[REPLAY-16] button resumes the failed table card and explicit replay starts a fresh body`](../../../test/bridge/table-replay.test.js#L32)、[`[REPLAY-16] restart skips both rejected and acknowledged cards and defers attachments until completion`](../../../test/bridge/table-replay.test.js#L72) | 测试私聊中受控中断第二段，恢复后分别按按钮和重启后用命令补发，核对编号、附件与宿主任务数。尚未实测。 |

### 自动化断言

以下模拟用例说明关键断言，其他定向用例见上方矩阵。

| 用例名 | 前置条件与触发动作 | 关键断言 |
| --- | --- | --- |
| [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248) | 原任务生成正文、图片和文件，文件上传返回 `721`。重启桥接并解除故障后，白名单内的另一用户按请求 ID 重发，原用户再发送 `/resend source`，随后发送无参 `/resend`。 | 重启前 `resultSent === true`、附件回执数为 1、失败数为 1、无 `Done`。另一用户的命令收到「没有可重发」。原用户补投后，上传依次为 `picture`、`file.txt attachment`、`file.txt attachment`，原消息下图片、文件和正文各一条，宿主提示词提交仅一次，并出现 `Done`。无参重发后正文增至两条，上传总数仍为三次。 |
| [`uses an owner-bound replay card after failed result delivery and falls back if the card itself fails`](../../../test/bridge/bridge.test.js#L2445) | 启用卡片并让正文回复失败。提取失败卡按钮值，用原操作者分别提交错误目标和原消息 ID `source`，第二次回调前解除正文故障。另让下一轮的结果和失败卡均发送失败。 | 错误目标回调返回 `error`，原消息 ID 回调返回 `success`。原消息下成功回复含 `RESULT`，UUID 与第一次正文尝试相同，累计投递失败一次，宿主提示词提交一次。下一轮原消息下出现含「重发未送达内容」的文字，CardKit 建卡调用为零。 |
| [`a missing replay card receipt triggers a text fallback for the same result`](../../../test/bridge/bridge.test.js#L2481)、[`a blank replay card receipt triggers a text fallback for the same result`](../../../test/bridge/bridge.test.js#L2481) | 让正文发送失败，并分别让失败卡回复返回缺失或空白的 `message_id`。 | 原消息下尝试发送含「重发结果」的卡，再发且只发一条含 `/resend <该记录请求ID>` 的文字。活动日志恰有一条 `replay-card` 失败记录，请求 ID 与保留记录一致。 |
| [`navigation tokens bind to requester, chat and card, preserve expiry, and evict in order`](../../../test/helpers/navigation.test.js#L13) | 注入时钟，先验证未绑定卡片的令牌，绑定后改变操作者、聊天、卡片、令牌或白名单，并将时间推进到到期点。最后绑定一个 `replay` 菜单并调用 `clear()`。 | 已绑定且匹配的回调返回相应菜单。未绑定、任一维度错误、白名单为空、到期或超容量被淘汰时均返回 `undefined`。`replay` 令牌清除前有效，清除后返回 `undefined`。 |
| [`navigation and rich results retain target, footer placement and retry UUIDs`](../../../test/feishu.test.js#L475) | 用同一个 `deliveryKey` 两次向 `origin` 回复需分段的正文。 | 正文分成多段，各段的 `path.message_id` 都为 `origin`，签名只在末段。第二次各段发送调用与第一次深度相等，包含相同 UUID。 |
| [`a failed ${stage} write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969) | 用例名中的 `stage` 依次取 `resultSent`、`delivered`、`diagnostics`、`sentAttachments`。分别在对应的快照或诊断写入时注入一次失败。 | 原消息下只有一条以 `RESULT` 开头的正文，且不含重发提示。投递失败计数为 0，最终快照的 `resultSent`、`delivered` 均为 `true`。附件分支恰好一次上传、一次文件回复，保留一条附件回执。 |
| [`a failed explicit replay finalizes an existing progress card and clears its queued update`](../../../test/bridge/bridge.test.js#L3179) | 原轮次已有进度卡，首次投递完成后让 `/resend source` 的正文投递失败。等待处理完毕，再把模拟时钟推进 1500 毫秒。 | 原卡的更新请求包含「结果待重发」。推进时钟后，`cardUpdate` 和 `batch` 请求总数保持不变。 |
| [`shutdown between outbox commit and result delivery preserves a replayable result`](../../../test/bridge/bridge.test.js#L3538) | 用门闩卡住包含待发正文的状态文件 `rename()`，开始停止桥接后才释放门闩。重启后发送 `/resend source`。 | 停止时原消息下无正文，磁盘记录 `resultSent === false`。重发后原消息下出现 `answer waits for replay`，宿主提示词提交仍为一次。 |
| [`a retained one-turn follow can be resent after restart and closes its original card`](../../../test/bridge/follow-command.test.js#L752) | 在私聊用 `/follow` 跟进运行轮次，模拟结果发送失败并等待后台任务完成。重启解除故障，发 `/resend retained-follow`。 | 原进度卡先更新为「结果待重发」。重发后原 `/follow` 消息下的目标正文回复计数恰增一，原卡更新为「本轮跟进结束」，宿主提示词提交数组为空。 |

### 场景 ⑪：重发已送达结果与未知记录

1. 按[共用联调指南](../feishu-integration-testing.md)确认运行构建，使用已登录且获授权的测试私聊，优先复用独立的 `开发自动测试-` 会话。用 `/status` 确认绑定正确、空闲且无排队，定位可只读核对的 DSH 轮次记录。若缺少前置条件，记录阻塞。由 Agent 准备测试环境，用户操作飞书并只读核对 DSH 轮次记录。
2. 用随机合成批次号发送普通消息 `RESEND-<批次>-A。直接回复 RESEND-<批次>-RESULT。`。在 DSH 确认 A 仅运行一轮并完成，在飞书确认 A 原消息下已经收到一条带结果标记的短正文。等待结果投递结束后再重发，保留首次的正文计数和回复关联。若该结果实际含已送达附件，同时记录附件数量。
3. 由同一操作者在同一聊天发送一次无参 `/resend`。本步骤使用本批次刚送达的最近记录，期间避免产生其他结果。确认 A 原消息下相同正文从一条增至两条，`/resend` 命令消息下没有任务正文。若已记录附件，确认数量不变。用 DSH 事件核对重发期间没有新的 `turn/start` 或 A 的再次认领。
4. 发 `/resend unknown-<另一合成随机标记>`，核对该命令下收到「没有可重发的结果。」，A 原消息下正文和附件计数保持不变，DSH 仍无新轮。回查 `/status` 为空闲且无排队，如曾切换会话则恢复原绑定。若首条结果未送达或无法确认是哪条记录，保留当时状态，待空闲后换批次新建结果再试。缺少 DSH 事件时，将无新轮断言记为阻塞。

### 失败卡补发及重复点击

1. 按[共用联调指南](../feishu-integration-testing.md)确认构建和获授权的测试私聊，打开飞书卡片。由测试环境维护者在隔离桥接的 SDK 传输层设置针对本批次合成文件名的附件上传故障，保持正文回复、卡片回复和真实回调正常。若没有可按批次启停故障的环境，记录该前置条件缺失。
2. 在飞书发一条生成短正文和指定文件的任务。记录原消息、正文、首张失败卡及附件条数。预期 DSH 执行一轮，飞书正文出现一份，附件尚未送达。保留故障并点首张卡的「重发结果」，确认这次重试仍失败，原消息下没有增加正文和附件。
3. 由维护者解除故障。返回首张卡快速点两次，收到附件后再单击一次。核对文件只补到原任务消息一次，正文仍是一份。对补发完成后收到的点击，首张失败卡下只新增「该结果已补发。」提示。DSH 没有新增轮次。
4. 使用失败指引中的请求 ID 发送文字 `/resend <请求ID>`，核对原任务下正文增一、附件条数不变。另开一批，在正文失败的同时让失败卡发送失败，或分别让测试 SDK 隐藏该卡回执的 `message_id`、仅返回空白。核对原消息收到包含本轮请求 ID 的文字指引。回收故障配置并恢复测试聊天原绑定。

### 交错投递两轮结果

1. 按[共用联调指南](../feishu-integration-testing.md)确认测试私聊、构建及带进度卡的 `开发自动测试-` 会话。准备可由一条飞书请求触发两轮连续执行的目标，并为两轮准备不同的合成正文标记。由测试环境维护者设置只拦对应标记的旧轮结果门闩，允许新轮的进度卡更新通过。缺少自动续轮来源或定向门闩时，分别记录缺项。
2. 在飞书发起目标。第一批让旧轮结果停在写入待投递记录之前，例如延迟旧轮签名元数据查找。DSH 中确认新轮已开始并继续同一目标，飞书共享卡出现新轮进度后释放旧轮。核对旧正文引用共同原消息并带「上一轮结果（第 N 轮）」，新轮随后回复同一原消息且没有该标识。释放前后比对卡片消息与进度，旧轮收尾期间进度保持在新轮。
3. 使用新批次重复，暂停 SDK 中已提交的旧轮正文回执，在新轮进度出现后释放原回执。核对旧正文只回复一次，随后收到标明旧轮号的独立消息，引用旧正文的消息。用同一时序对照一次仅隐藏正文回执的消息 ID，确认标识改为回复共同原消息。
4. 使用两条不同的飞书原消息重复交错，将旧轮正文回执留到新轮开始后释放。核对正文分别引用两条原消息，两轮正文都没有「上一轮结果」标识。移除门闩，核对两端保留的轮次、原消息、进度卡和结果顺序，恢复测试聊天原绑定。

### 真实联调记录

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`。在真实飞书 Web 测试私聊发送合成请求，原消息下收到一条最终正文。发无参 `/resend` 后，回复同一原消息的相同正文从一条增至两条，重发命令下未出现任务答复。随后用合成未知记录号得到「没有可重发的结果。」DSH 会话在两次重发命令期间均没有新轮次。该测试结果只含正文，未覆盖附件回执保留。

`REPLAY-05`、`REPLAY-12` 的新行为已补充联调步骤，真实飞书结果待验证。

#### Issue #2 升级后补发旧跟进结果

`0.1.9-pre.r003` 的同一份 `/follow` 结果首次发送和按钮重发都因表格数量超限被拒。用户升级到 `0.1.9-pre.r004` 后，在原私聊发送 `/resend <原请求编号>`。从命令入站至投递完成用时 4.191 秒。请求编号不变，`resultSent`、`delivered` 均为 `true`，5 个不同的分段 UUID 与本地重新计算的结果顺序一致，拒收记录为 0。离线拼接正文与原展示正文一致，[飞书页面四项核对](chat-message-delivery.md#issue-2-多表格结果展示)通过。

本次验证了升级后按原编号恢复旧结果。旧记录没有逐段回执，也没有附件，未覆盖 `REPLAY-16` 的部分成功后断点续发、新版按钮重试及附件去重。

### 其他真实联调场景

在隔离的测试聊天中分别制造正文、附件或失败卡发送失败，恢复后用原操作者通过按钮和命令重发，观察正文、附件和提示所在的原消息及实际条数。分段正文需观察飞书端对相同 UUID 的实际处理。重启场景需核对旧按钮失效、文字命令可补投，以及原进度卡的收尾状态。
