<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话补充指令

## 职责与边界

飞书用户发送 `/ps <补充指令>`，桥接把文字送入当前聊天所绑定会话的运行轮次，并对命令消息回复提交状态。DSH 负责在后续步骤认领并处理这段文字。该轮的进度、审批和结果继续按各自已有的路由处理。普通飞书消息的派发见[会话停止与消息队列](session-stop-and-queue.md)，桌面轮的进度与结果订阅见[会话跟进](session-follow.md)。

## 入口与行为

### 命令与目标

- 发送 `/ps 请同时检查失败重试`。命令名忽略大小写，后接空白或消息结束。桥接提取飞书消息中的文字、去除提及标记和首尾空白，去掉命令后保留参数内部的换行。传给宿主的是一段文字。若富文本提取出的文字命中 `/ps`，该消息的图片也不会进入普通派发。要提交图片或文件，需另发普通消息。启用 `injectSender` 且发送者为用户时，模型输入会附上发送者上下文。文字帮助和帮助卡「维护与恢复」都列出这条命令，实际入口为飞书消息。
- 入口要求消息 ID 和聊天 ID，过滤应用发送的消息及重复消息 ID，再检查 `allowOpenIds`。群聊关闭 `groupReplyAll` 时，事件须含提及。`/ps` 绕过同聊天的串行收信队列，因此即使同聊天的普通请求仍在等宿主回执，只要目标轮已运行就可补充。
- 桥接在等待入站记录和去重状态写入前，取得当前 `chatId` 的绑定会话 ID、绑定版本和当时打开的运行轮次。要求 Agent 为 `running` 且有会话对象。若宿主返回 `turnBoundaryOf()`，用 `lastTurn` 与 `openTurnStartSeq` 确定该轮，其中起始序号为 `null` 表示没有打开的轮次。宿主未返回边界时，使用桥接从 `turn/start` 记录的轮次。写入后再次检查授权与连接，提交前复核绑定版本、Agent 和会话对象、轮次号及可用的起始序号。解绑后绑回同一会话、轮次号相同但起始序号不同，都需要重发命令。

| 条件 | 命令消息的文字回复 |
| --- | --- |
| 省略补充文字或参数全是空白 | `用法：/ps <补充指令>` |
| 收到时未绑定会话 | `还没有绑定会话。先发送 /workspaces，再用 /use <序号>。` |
| 等待期间绑定 ID 或绑定版本变化 | `当前绑定会话已变化，请重新发送 /ps。` |
| 收到时没有运行中的轮次 | `当前会话没有正在运行的轮次。` |
| 宿主缺少 `Agent.send()` 或 `inbox.remove()` | `当前 DSH 不支持补充指令。` |
| 真正提交前目标轮次已经结束或变化 | `收到 /ps 时的轮次已结束或变化，请重新发送 /ps。` |

### 提交、回执与结果

1. 桥接生成新的请求 ID，将该 ID 登记为目标会话的已知输入，再同步调用 `agent.send(message, 'next-step', false)`。宿主补充消息的 `id` 和 `source.rpcId` 都使用这个新 ID，`role` 和 `source.kind` 均为 `user`。`next-step` 把文字放到宿主供后续步骤认领的收件箱，`wakeup: false` 保持由现有轮次驱动。普通消息建立桥接 `pending` 项，经 `sessionController.prompt()` 按 `mode: 'queue'` 提交，后续队列由原有机制推进。
2. 调用返回后，桥接尝试对 `/ps` 消息回复「已提交补充指令，等待当前轮处理。」这条回执确认桥接已发出宿主调用。宿主实际认领和使用文字是后续可观察的动作。飞书回执发送失败时会记录失败，已提交项仍由目标轮次及其清理流程处理。
3. 宿主发布收件箱插入、认领或用户消息事件时，桥接通过已知请求 ID 识别补充输入。补充没有对应的普通 `pending` 项，因此认领它不会接管飞书原任务，也不会把它识别为外部输入而撤销原任务路由。飞书发起的轮次继续更新原进度并回复原任务，审批仍按原发起人路由。已用 `/follow` 跟进的桌面轮继续更新原卡，结果回复原 `/follow` 消息。未建立跟进的桌面轮仍可在 DSH 查看，`/ps` 不建立订阅。
4. 收到同一会话对象、同一轮次号的 `turn/end` 时，不论结束原因，桥接取出该轮登记的补充 ID，延迟到事件发布退出后的微任务逐个调用 `inbox.remove(id)`，并移除对应的已知请求登记。未认领项因此从收件箱清理，已认领项也会尝试按 ID 移除。插件停止时同样清理尚存的登记。发出 `/stop` 或收到取消请求回执本身不触发这项清理，等待匹配的结束事件。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`messageText()`](../../../src/feishu.ts#L401)、[`handleMessage()`](../../../src/bridge.ts#L588)、[`receiveMessage()`](../../../src/bridge.ts#L616)、[`helpText()`](../../../src/help-card.ts#L81)和[`helpCard()`](../../../src/help-card.ts#L122) | 消息文字归一化、控制命令分流、授权、去重、写入前确定目标以及帮助入口。 |
| [`bindSession()`](../../../src/bridge.ts#L2035)、[`currentStopTarget()`](../../../src/bridge.ts#L799)、[`sameStopTarget()`](../../../src/bridge.ts#L851)和[`supplementTurn()`](../../../src/bridge.ts#L1029) | 绑定版本变化、宿主轮次边界、提交前判等、发送参数与回复文案。 |
| [`Agent` 与 `SteeringMessage`](../../../src/bridge/host.ts#L46)、[`senderContext()`](../../../src/sender-context.ts#L12)、[`safeReply()`](../../../src/bridge.ts#L2690) | 补充输入与收件箱移除的宿主契约、可选的发送者上下文、回复所用的原命令消息 ID。 |
| [`deliver()`](../../../src/bridge.ts#L1218)、[`submitOwned()`](../../../src/bridge.ts#L1277)、[`submitNext()`](../../../src/bridge.ts#L1310)和[`prompt()`](../../../src/bridge.ts#L1370) | 普通飞书消息的排队、派发与宿主 `queue` 模式。 |
| [宿主事件注册](../../../src/index.ts#L152)、[`onClaimed()`](../../../src/bridge.ts#L400)、[`observeInput()`](../../../src/bridge.ts#L1428)、[`approvalOwner()`](../../../src/bridge.ts#L1485)、[`observeFollow()`](../../../src/bridge.ts#L1007)和[`deliverResult()`](../../../src/bridge.ts#L1776) | 已知输入的认领判别、审批所有者、原跟进进度和原消息的结果投递。 |
| [`onEvent()`](../../../src/bridge.ts#L1575)、[`discardSupplements()`](../../../src/bridge.ts#L1050)和[`stop()`](../../../src/bridge.ts#L540) | 按会话对象和轮次匹配结束事件，延迟清理宿主收件箱，停止时清理剩余登记。 |

## 如何验证

以下是仓库已有的模拟用例及其断言，本次撰写查阅了源码和测试，未运行用例。主要用例以 `Map` 模拟宿主收件箱，由测试控制 I/O 阻塞、认领和轮次事件，并记录飞书发送调用。

| 测试用例 | 前置条件与输入事件 | 关键断言 |
| --- | --- | --- |
| [`/ps injects text into the live turn and keeps the original reply and approval route`](../../../test/bridge/bridge.test.js#L3966) | 第 1 轮已有原飞书发起者，另一已授权用户先发普通消息 `下一轮处理这条`，再并发投递同一消息 ID 的 `/ps 补充条件：只看日志\n请保留原报告`。模拟收件箱插入、认领、用户消息、审批和轮次结束。 | 普通消息先收到 `Get`，此时 `prompt` 总数为 1，`send` 为 0。重复补充合计一次 `send`，目标为 `next-step`，第三参数为 `false`，角色为 `user`，文字保留换行，`rpcId` 是非空字符串且不同于原请求 ID。认领前后 `/ps` 都仅有一条提交回执。审批通知的 `receive_id` 仅为原发起人，原消息的第一条文字回复以「带补充条件的原轮回复」开头。第 1 轮结束后，`prompt` 的输入依次为 `修改文件`、`下一轮处理这条`，第 2 轮结束后累计仍为两次 `prompt` 和一次 `send`。 |
| [`/ps can reach the live turn while a same-chat prompt still awaits its host receipt`](../../../test/bridge/bridge.test.js#L4013) | 阻塞同聊天普通消息 `正在启动的请求` 的宿主 `prompt` 回执，模拟它已认领第 1 轮，再发 `/ps 立即补充`。 | 在释放阻塞前，命令须在 5 秒竞速窗口内完成。有一次 `send`，有一条精确匹配的提交回执，`prompt` 总数仍为 1。 |
| [`/ps with no text replies with usage even while a turn is running`](../../../test/bridge/bridge.test.js#L4040) | 第 1 轮运行，发送参数全是空白的 `/ps \n  `。 | 仅回复用法，`send` 为 0，`prompts` 为空。 |
| [`/ps reports that an idle session has no running turn and never starts one`](../../../test/bridge/bridge.test.js#L4052) | 会话已绑定但空闲，发送 `/ps 安静地等下一轮`。 | 仅回复「当前会话没有正在运行的轮次。」，`send` 为 0，`prompts` 为空。 |
| [`/ps tells an unbound chat to bind a session`](../../../test/bridge/bridge.test.js#L4063) | 有运行中的 Agent，聊天未绑定，发送 `/ps 这条来自未绑定的聊天`。 | 第一条文字回复匹配 `/还没有绑定会话/`，`send` 为 0，`prompts` 为空。 |
| [`/ps requires the host to support both insertion and removal`](../../../test/bridge/bridge.test.js#L4075) | 第 1 轮运行，无插入与移除能力时发送 `/ps 宿主缺少补充能力`，只补上 `send` 后发送 `/ps 宿主缺少清理能力`。 | 两次各自仅回复「当前 DSH 不支持补充指令。」，装上的 `send` 为 0，`prompts` 为空。 |
| [`/ps does not reach the host for an unauthorized sender`](../../../test/bridge/bridge.test.js#L4090) | 未授权发送者在运行中发送 `/ps 未授权的补充`。 | 交互回复卡首个元素内容匹配 `/用户未授权/`，`send` 为 0，`prompts` 为空。 |
| [`/ps rejects a change to the chat binding while it is pending`](../../../test/bridge/bridge.test.js#L4103) | 闸门阻塞 `/new` 创建会话，收到 `/ps 只补给原会话` 后释放闸门。 | `/new` 回复确认新建并绑定 `replacement-session`，`/ps` 仅回复绑定变化，`send` 为 0，`prompts` 为空。 |
| [`/ps rejects an unbind and rebind to the same live session`](../../../test/bridge/bridge.test.js#L4126) | 阻塞 `/ps 只补给保持原绑定的轮次` 的入站日志写入，依次执行 `/unbind`、`/switch 1`，然后释放写入。 | 在释放前命令尚未完成，持久状态中的绑定先为 `undefined` 再为 `s`。最终仅回复绑定变化，`send` 为 0，`prompts` 为空。 |
| [`/ps rejects a replacement of the same turn number during receipt persistence`](../../../test/bridge/bridge.test.js#L4160) | 阻塞 `/ps 只补给收到时的轮次` 的状态文件重命名，在轮次号保持 1 时把 `openTurnStartSeq` 从 10 改为 20，再释放写入。 | 命令未在写入前完成，只回复目标轮已结束或变化，`send` 为 0，`prompts` 为空。 |
| [`/ps removes an unclaimed supplement when the live turn is aborted`](../../../test/bridge/bridge.test.js#L4192) | 发送 `/ps 只补给本轮`，保留模拟收件箱中的输入，不认领，直接注入第 1 轮的用户中止 `turn/end`。 | `send` 一次，收件箱先按非空 ID 找到同一输入对象。结束后移除调用参数恰为 `[[input.id]]`，收件箱大小为 0，`prompts` 为空。 |
| [`/ps supplements a followed desktop turn while the same follow card and final route stay active`](../../../test/bridge/follow-command.test.js#L772) | 开卡跟进桌面第 1 轮后发送 `/ps 补充当前轮要求`。依次模拟收件箱插入、移除、认领和用户消息，发布公开进度并推进假定时器 1500 毫秒，然后结束第 1 轮并运行第 2 轮。 | `send` 一次，目标为 `next-step`，第三参数为 `false`，文字精确匹配，命令收到含「已提交」的回复。原卡最后一次更新含第 1 轮进度标记，第 1 轮结果对原 `/follow` 回复一次，对 `/ps` 回复零次。所有传输调用均无第 2 轮结果标记，`prompts` 为空。 |

### 真实 DSH／飞书联调 10 · `/ps` 补充当前轮并保留普通队列

1. 按[共用联调指南](../feishu-integration-testing.md)确认运行构建，使用已登录且获授权的测试私聊，优先复用独立的 `开发自动测试-` 会话。记下原绑定和卡片设置，用 `/status` 确认目标空闲、排队为 0。确认可以只读查看 DSH 轮次事件，且目标能在无需审批的情况下执行无害等待。缺少前置条件时记录阻塞。
2. 用同一随机合成批次号分别标记 A、B、C。在飞书发普通消息 A，例如 `PS-<批次>-A。执行 sleep 60，等待结束后直接回复 PS-<批次>-A-RESULT。` 从 DSH 确认 A 已被认领且等待工具仍在运行。发普通消息 B，例如 `PS-<批次>-B。直接回复 PS-<批次>-B-RESULT。` 再用 `/status` 核对排队由 0 变为 1。
3. A 仍在运行时，发送 `/ps 请将 A 的最终回复改为 PS-<批次>-C-RESULT`。核对 `/ps` 原消息下收到一条「已提交补充指令，等待当前轮处理。」。在 DSH 按轮次与新 `source.rpcId` 核对 C 被认领为 A 同一轮的 `user/message`，随后 A 才结束。B 的输入只在 A 的 `turn/end` 之后由一个独立轮次认领一次。收件箱插入和飞书提交回执仅证明补充已提交。
4. 在飞书核对 A 原消息下出现一条带 C 结果标记的答复，B 原消息下出现一条带 B 标记的答复，`/ps` 消息下无任务最终回复。两轮结束后确认 `/status` 恢复空闲、排队为 0，并恢复原绑定。A 提前结束时，等排队任务处理完后换批次重试。无法取得认领事件或确认轮次归属时，把对应断言记为阻塞。全程由 Agent 操作飞书，DSH 用于只读取证。

### 真实联调记录

DSH `0.3.0-rc.1` 与飞书桥 `0.1.8-pre.r002` 的飞书 Web 测试私聊。空参收到用法提示，空闲时提示没有正在运行的轮次。宿主认领 A 为 `00:00`。飞书 `/status` 显示正在回复、排队 1，`/ps` 收到提交回执。DSH 于 `01:02.238` 在 A 的同一轮次认领 C，B 于 `01:04.274` 进入独立轮次。飞书 A 原消息下有一条带 C 标记的正式答复，B 原消息下有一条带 B 标记的正式答复。测试不涉及桌面发起轮次或停止桥接。

### 其他真实联调场景

对已 `/follow` 的桌面轮试验，核对同一张卡仍更新、最终结果关联原 `/follow`，以及下一轮没有旧跟进投递。清理可用尚未认领的补充分别观察用户中止、自然结束和插件停止后的宿主收件箱。在后续测试轮开始时检查旧补充是否仍可能被认领。现有清理用例直接断言的是用户中止时对收件箱的移除调用，实际宿主的处理时机、其他结束路径的清理以及飞书到达与渲染均需联调确认。
