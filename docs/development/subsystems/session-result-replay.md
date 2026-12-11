<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 结果重发

## 职责与边界

会话轮次结束时，桥接先保存待投递结果，再尝试将正文和生成的图片、文件回复到原消息。重发从 `/resend` 或失败提示卡的「重发结果」按钮开始，复用这份保留结果及已有投递回执，不向 DSH 再提交任务。

[会话跟进](session-follow.md)在机器人私聊中接入已绑定会话的运行中轮次，读取本轮近期进展并接收后续事件。跟进轮次结束后，符合投递条件的结果也走同一保留和投递流程，原消息是发起跟进的 `/follow` 消息。重发沿用保留结果的投递规则。若同一来源已有更新的轮次，桥接只保存旧轮摘要，由新轮继续更新卡片。没有更新轮次时，跟进结果重发成功可将原卡更新为「本轮跟进结束」。Agent 发出的独立消息按 [`feishu_send` 回执](feishu-send-tool.md)查询和重试。

## 入口与行为

| 入口 | 选择与权限 | 用户可见结果 |
| --- | --- | --- |
| `/resend [消息ID]` | 经过消息入口的 `allowOpenIds` 校验及群聊规则。群聊在 `groupReplyAll` 关闭时，桥接要求入站事件包含提及项，能收到哪些事件同时取决于飞书应用权限。有参数时按保留记录的请求 ID 或原飞书消息 ID 查找。省略参数时取当前聊天和操作者最近一条保留记录，已送达记录也参与选择。命中后必须同时匹配原 `chatId` 和 `openId`，查找与当前绑定会话无关。 | 找不到记录、聊天或操作者不匹配时，命令消息下会收到「没有可重发的结果。」这条提示。找到记录后，重发内容及再次失败时的提示仍回复到记录的原消息。 |
| 「重发结果」按钮 | 启用飞书卡片且正文或附件投递失败时，桥接用原消息回复失败卡。按钮携带 `replay` 操作、菜单令牌和请求 ID。回调校验当前白名单、令牌有效期、原操作者、原聊天及飞书返回的卡片消息 ID，再核对动作目标为卡内绑定的请求 ID 或原触发消息 ID。 | 通过校验后调用同一个重发处理器。令牌校验失败会收到「菜单已过期或无权操作，请重新发送命令。」提示。卡片发送失败或回执缺少有效消息 ID 时，改在原消息下发文字提示，引导发送 `/resend <请求ID>`。 |

- **正文未完整送达**。先尝试投递正文。正文全段成功才写入 `resultSent` 并处理附件。正文分段中途失败时，重试仍使用原投递键，传输层给相同分段生成相同 UUID。桥接只保存正文整体回执，飞书端的实际去重需要联调确认。
- **附件部分失败**。已经收到回执的正文和附件会被跳过。上传或回复附件失败时，本次投递在该处停止。下次继续尝试失败项和其后尚未处理的项。正文和附件都完成后才标记 `delivered`。有进度卡且可更新时，投递失败会以「结果待重发」收尾。投递已确认后若状态快照写入失败，内存保留回执并重试写入快照。
- **整条结果已送达**。显式重发仍可再次发送正文。桥接重置 `resultSent` 和 `delivered`，更换请求 ID 使正文获得新的投递键，并继续保留已送附件的回执。因此再次执行 `/resend` 可能增加一条或多条正文回复，已确认送达的附件会跳过。正文使用原结果及保留的签名。
- **重启后重发**。已写入状态快照且仍在保留范围内的结果、正文与附件回执会被重新加载，等待用户发 `/resend`。旧卡片令牌仅存于原进程，重启或重连后需使用文字命令。最多保留 30 条结果，序列化体积超过 2 MiB 时也会淘汰较早记录，至少保留一条。

## 实现依据

- [消息入口与分派](../../../src/bridge.ts#L588) · `handleMessage()`、`receiveMessage()`、`command()` · 按聊天排队处理命令，过滤不符合群聊规则或白名单的消息，并将 `/resend` 交给 `replay()`。
- [记录查找与重发](../../../src/bridge.ts#L1833) · `replay()` · 按 ID 或原路由选择保留记录，匹配聊天及操作者，并在整条记录已送达时重置正文投递状态。
- [保留轮次结果](../../../src/bridge.ts#L1718) · `finishOwned()` · 记录原消息路由、结果正文、附件引用、签名及进度卡，先写入状态快照再投递。
- [投递与失败提示](../../../src/bridge.ts#L1767) · `saveResultProgress()`、`deliverResult()`、`sendResult()` · 使用原消息 ID 回复正文和失败提示，写入回执，创建重发卡或回退文字，并按投递状态收尾进度卡。
- [附件回执](../../../src/bridge.ts#L1908) · `sendGeneratedFiles()` · 按输出遍历图片和文件，按附件类型及描述查找已有回执，上传并成功回复后才追加回执。
- [飞书投递](../../../src/feishu.ts#L538) · `replyText()`、[`replyResult()`](../../../src/feishu.ts#L862)、[`sendAttachment()`](../../../src/feishu.ts#L898) · 向指定消息 ID 回复，使用投递键生成正文各段或附件回复的 UUID。
- [卡片回调](../../../src/bridge.ts#L2464) · `handleAction()`、`receiveAction()` · 按聊天处理回调，验证卡片与操作目标，使用菜单记录的原路由进入 `replay()`。异步处理超过 2.4 秒时可先返回「正在处理，请稍候。」。
- [卡片令牌](../../../src/navigation.ts#L48) · `createNavigation()` 的 `issue()`、`bind()`、`validate()`、`clear()` · 保存操作者、聊天、有效期和绑定的卡片消息 ID，并在重连时清除旧菜单。[`navigationMessageId()`](../../../src/feishu.ts#L804) 拒绝缺失或空白的回执 ID。
- [保留状态的读写](../../../src/bridge.ts#L2633) · `loadState()`、`saveState()` · 保存及恢复保留结果和投递进度。[`restoreState()`、`retainedResult()`](../../../src/bridge/state.ts#L199) 还原正文、附件回执和进度卡状态。
- [会话跟进入口](../../../src/bridge.ts#L879) · `followTurn()` · 绑定当前运行轮次，注册跟进并以 `/follow` 消息作为该轮飞书输出的原消息。

## 如何验证

以下为现有测试的模拟动作和关键断言。本次通过静态阅读核对。

| 用例名 | 前置条件与触发动作 | 关键断言 |
| --- | --- | --- |
| [`replays only the failed attachment and keeps earlier delivery receipts across restart`](../../../test/bridge/bridge.test.js#L2248) | 原任务生成正文、图片和文件，文件上传返回 `721`。重启桥接并解除故障后，白名单内的另一用户按请求 ID 重发，原用户再发送 `/resend source`，随后发送无参 `/resend`。 | 重启前 `resultSent === true`、附件回执数为 1、失败数为 1、无 `Done`。另一用户的命令收到「没有可重发」。原用户补投后，上传依次为 `picture`、`file.txt attachment`、`file.txt attachment`，原消息下图片、文件和正文各一条，宿主提示词提交仅一次，并出现 `Done`。无参重发后正文增至两条，上传总数仍为三次。 |
| [`uses an owner-bound replay card after failed result delivery and falls back if the card itself fails`](../../../test/bridge/bridge.test.js#L2445) | 启用卡片并让正文回复失败。提取失败卡按钮值，用原操作者分别提交错误目标和原消息 ID `source`，第二次回调前解除正文故障。另让下一轮的结果和失败卡均发送失败。 | 错误目标回调返回 `error`，原消息 ID 回调返回 `success`。原消息下成功回复含 `RESULT`，UUID 与第一次正文尝试相同，累计投递失败一次，宿主提示词提交一次。下一轮原消息下出现含「重发未送达内容」的文字，CardKit 建卡调用为零。 |
| [`a missing replay card receipt triggers a text fallback for the same result` / `a blank replay card receipt triggers a text fallback for the same result`](../../../test/bridge/bridge.test.js#L2481) | 让正文发送失败，并分别让失败卡回复返回缺失或空白的 `message_id`。 | 原消息下尝试发送含「重发结果」的卡，再发且只发一条含 `/resend <该记录请求ID>` 的文字。活动日志恰有一条 `replay-card` 失败记录，请求 ID 与保留记录一致。 |
| [`navigation tokens bind to requester, chat and card, preserve expiry, and evict in order`](../../../test/helpers/navigation.test.js#L13) | 注入时钟，先验证未绑定卡片的令牌，绑定后改变操作者、聊天、卡片、令牌或白名单，并将时间推进到到期点。最后绑定一个 `replay` 菜单并调用 `clear()`。 | 已绑定且匹配的回调返回相应菜单。未绑定、任一维度错误、白名单为空、到期或超容量被淘汰时均返回 `undefined`。`replay` 令牌清除前有效，清除后返回 `undefined`。 |
| [`navigation and rich results retain target, footer placement and retry UUIDs`](../../../test/feishu.test.js#L475) | 用同一个 `deliveryKey` 两次向 `origin` 回复需分段的正文。 | 正文分成多段，各段的 `path.message_id` 都为 `origin`，签名只在末段。第二次各段发送调用与第一次深度相等，包含相同 UUID。 |
| [`a failed ${stage} write after final reply does not prompt a resend`](../../../test/bridge/bridge.test.js#L969) | 用例名中的 `stage` 依次取 `resultSent`、`delivered`、`diagnostics`、`sentAttachments`。分别在对应的快照或诊断写入时注入一次失败。 | 原消息下只有一条以 `RESULT` 开头的正文，且不含重发提示。投递失败计数为 0，最终快照的 `resultSent`、`delivered` 均为 `true`。附件分支恰好一次上传、一次文件回复，保留一条附件回执。 |
| [`a failed explicit replay finalizes an existing progress card and clears its queued update`](../../../test/bridge/bridge.test.js#L3179) | 原轮次已有进度卡，首次投递完成后让 `/resend source` 的正文投递失败。等待处理完毕，再把模拟时钟推进 1500 毫秒。 | 原卡的更新请求包含「结果待重发」。推进时钟后，`cardUpdate` 和 `batch` 请求总数保持不变。 |
| [`shutdown between outbox commit and result delivery preserves a replayable result`](../../../test/bridge/bridge.test.js#L3538) | 用门闩卡住包含待发正文的状态文件 `rename()`，开始停止桥接后才释放门闩。重启后发送 `/resend source`。 | 停止时原消息下无正文，磁盘记录 `resultSent === false`。重发后原消息下出现 `answer waits for replay`，宿主提示词提交仍为一次。 |
| [`a retained one-turn follow can be resent after restart and closes its original card`](../../../test/bridge/follow-command.test.js#L748) | 在私聊用 `/follow` 跟进运行轮次，模拟结果发送失败并等待后台任务完成。重启解除故障，发 `/resend retained-follow`。 | 原进度卡先更新为「结果待重发」。重发后原 `/follow` 消息下的目标正文回复计数恰增一，原卡更新为「本轮跟进结束」，宿主提示词提交数组为空。 |

### 真实 DSH／飞书联调 11 · 重发已送达结果与未知记录

1. 按[共用联调指南](../feishu-integration-testing.md)确认运行构建，使用已登录且获授权的测试私聊，优先复用独立的 `开发自动测试-` 会话。用 `/status` 确认绑定正确、空闲且无排队，定位可只读核对的 DSH 轮次记录。若缺少前置条件，记录阻塞。整个用例由 Agent 在飞书操作，DSH 用于只读取证。
2. 用随机合成批次号发送普通消息 `RESEND-<批次>-A。直接回复 RESEND-<批次>-RESULT。`。在 DSH 确认 A 仅运行一轮并完成，在飞书确认 A 原消息下已经收到一条带结果标记的短正文。等待结果投递结束后再重发，保留首次的正文计数和回复关联。若该结果实际含已送达附件，同时记录附件数量。
3. 由同一操作者在同一聊天发送一次无参 `/resend`。本步骤使用本批次刚送达的最近记录，期间避免产生其他结果。确认 A 原消息下相同正文从一条增至两条，`/resend` 命令消息下没有任务正文。若已记录附件，确认数量不变。用 DSH 事件核对重发期间没有新的 `turn/start` 或 A 的再次认领。
4. 发 `/resend unknown-<另一合成随机标记>`，核对该命令下收到「没有可重发的结果。」，A 原消息下正文和附件计数保持不变，DSH 仍无新轮。回查 `/status` 为空闲且无排队，如曾切换会话则恢复原绑定。若首条结果未送达或无法确认是哪条记录，保留当时状态，待空闲后换批次新建结果再试。缺少 DSH 事件时，将无新轮断言记为阻塞。

### 真实联调记录

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`。在真实飞书 Web 测试私聊发送合成请求，原消息下收到一条最终正文。发无参 `/resend` 后，回复同一原消息的相同正文从一条增至两条，重发命令下未出现任务答复。随后用合成未知记录号得到「没有可重发的结果。」DSH 会话在两次重发命令期间均没有新轮次。该测试结果只含正文，未覆盖附件回执保留。

### 其他真实联调场景

在隔离的测试聊天中分别制造正文、附件或失败卡发送失败，恢复后用原操作者通过按钮和命令重发，观察正文、附件和提示所在的原消息及实际条数。分段正文需观察飞书端对相同 UUID 的实际处理。重启场景需核对旧按钮失效、文字命令可补投，以及原进度卡的收尾状态。
