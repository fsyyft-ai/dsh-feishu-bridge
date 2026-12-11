<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话跟进

[相关教训](../LESSONS.md#session-follow)

## 职责与边界

在已绑定 DSH 会话的机器人私聊发送 `/follow`，可以查看该会话此刻正在运行的一轮的公开进度和结果。命令只建立这一轮的跟进，不向 DSH 提交新消息，也不改变已有飞书任务的回复路径。

## 入口与行为

### 跟进哪一轮

- 已授权的用户在私聊发送不带参数的 `/follow`。命令处理在等待消息去重持久化前，从当前聊天绑定的会话记录运行中的轮次。宿主必须能提供该轮起始序号和可读取的历史。如果收到命令后该轮立即结束，结果仍按锁定的这轮处理，不转去跟进下一轮。
- 对桌面发起且没有原飞书投递路径的轮次，先读取当前轮近期历史，再接收该会话对象的新序号事件，并过滤明确属于其他轮次的进度。同一私聊对同一轮重复发命令只收到「当前轮已在飞书同步。」两个私聊各自绑定同一会话时，可以分别跟进同一桌面轮。
- 若该轮已有飞书投递路径（由飞书消息发起或沿用原飞书任务的回复路径），同一个聊天会收到已同步提示，另一个聊天会被提示到原聊天查看，进度和结果仍按原消息投递。若某条原本排队的飞书消息在跟进开始后被宿主认领到同一轮，原消息接管该轮的投递，已有跟进随之关闭。已识别为混入其他入口指令的轮次会提示到 DSH 查看。

### 进度和结果发到哪里

| 阶段 | 飞书中的位置和表现 |
| --- | --- |
| 开始跟进 | 回复首次 `/follow` 的消息。启用卡片且进度样式为卡片时，创建带近期进度的卡片。关闭卡片、进度样式为 `none` 或建卡失败时，尝试发送「正在跟进当前轮，结束后会发送结果。」和可用的近期进度摘要。 |
| 轮次进行中 | 公开进度更新到同一张进度卡。文字回执仅补发开始时的摘要。私密推理、审批参数和提问答案不作为跟进进度发送。 |
| 轮次结算 | 最终结果另行回复首次 `/follow` 的消息，无需等待进度卡建成。结果格式由开始跟进时的卡片开关决定，进度降级为文字不改变这个设置。结果送达后，已有卡片按结束原因显示「本轮跟进结束」、用户中止的「已停止」或其他失败的「处理失败」。投递失败时优先显示「结果待重发」，保留可重发的结果。 |

### 什么时候结束

桥接收到带有效新序号、同一会话对象且轮次号匹配的 `turn/end` 后，停止接收这次跟进的新进度，按结束原因结算并清理跟进记录。正常完成发送本轮结果，用户中止反馈「当前轮已停止」，其他失败反馈「处理未完成」。[`/stop` 请求已被接受](session-stop-and-queue.md#入口与行为)时，跟进仍等待匹配的结束事件，并以宿主报告的结束原因为准。想查看后续轮次，需要在新的运行轮次中再发 `/follow`。

要给运行中的目标轮次补充文字，使用 [`/ps`](session-supplement.md)。进度与结果仍沿用原 `/follow` 消息。若该轮已结束、结果已保留但发送失败，按[结果重发说明](session-result-replay.md)处理。

一个私聊解绑或换绑时，只关闭该聊天的跟进，其他绑定同一会话的私聊可继续跟进桌面轮。若宿主在同一轮认领飞书任务，该会话该轮的所有未结束跟进都会关闭，后续结果回原任务消息。这两种情况下，能够更新的进度卡会标记「已结束跟进」。插件停止或替换飞书连接会清除活动跟进。

桥接读取到撤权后的配置时，立即作废该操作者的跟进，停止发送旧卡更新，并移除该跟进已经排队但尚未送达的结果。撤权时已交给飞书传输的请求可能随后送达，飞书已收到的内容无法收回。即使同一轮尚未结束，恢复授权后也需要重新发 `/follow` 才能接收进度和最终结果。新命令使用通常的本轮历史回看规则。

### 桌面轮的跟进时序

```mermaid
sequenceDiagram
    participant Chat as 飞书私聊
    participant Bridge as 桥接插件
    participant Host as DSH 宿主

    Chat->>Bridge: 发送 /follow
    Bridge->>Host: 读取当前运行轮次及近期历史
    Note over Bridge: 先登记这一轮的跟进
    alt 进度卡可用
        Bridge-->>Chat: 回复 /follow 消息，建立进度卡
        Host-->>Bridge: 发布本轮公开进度
        Bridge-->>Chat: 更新同一张进度卡
    else 使用文字回执
        Bridge-->>Chat: 回复 /follow 消息，给出近期摘要
    end
    Host-->>Bridge: 发布匹配轮次的 turn/end
    Bridge-->>Chat: 另行回复原 /follow 消息，发送本轮结果
```

图示为正常可用路径。即使建卡仍在进行，结束事件也可触发结果回复。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`receiveMessage()`](../../../src/bridge.ts#L619)、[`currentStopTarget()`](../../../src/bridge.ts#L802)和[`followTurn()`](../../../src/bridge.ts#L903) | 绑定、宿主轮次边界、已有飞书投递路径与同轮去重。历史回看限定在当前轮及最近 200 个事件序号的范围内。 |
| [`openFollow()`](../../../src/bridge.ts#L953)、[`foldFollowProgress()`](../../../src/bridge.ts#L981)和[`observeFollow()`](../../../src/bridge.ts#L1031) | 卡片或文字回执、公开进度归并、事件序号过滤和目标轮结束。 |
| [`finishOwned()`](../../../src/bridge.ts#L1742)、[`deliverResult()`](../../../src/bridge.ts#L1800)和[`sendResult()`](../../../src/bridge.ts#L1837) | 按原 `/follow` 消息回复结果，处理卡片收尾和投递失败。 |
| [`canDeliverFollow()`](../../../src/bridge.ts#L858)、[`closeFollow()`](../../../src/bridge.ts#L886)、[`claimOrigin()`](../../../src/bridge.ts#L1435)和[`bindSession()`](../../../src/bridge.ts#L2059) | 投递前复核连接、绑定和权限。换绑、解绑或原飞书任务接管时退出跟进。 |
| [`reconfigure()`](../../../src/bridge.ts#L488)和[`revokeFollow()`](../../../src/bridge.ts#L875) | 配置刷新或投递资格检查发现撤权时作废旧跟进，并取消仍待发的进度和结果。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| `FOLLOW-01` | 已授权私聊绑定正在运行的桌面轮。先从 DSH 产生近期公开进度，再发 `/follow`。分别观察卡片模式和文字模式。 | 回看只含本轮可公开内容。卡片模式更新同一张卡，文字模式只提供开始时的摘要。最终结果只回复首次命令一次，DSH 无新增输入。 | [`/follow catches up with the current desktop turn and delivers its final result once`](../../../test/bridge/follow-command.test.js#L141)、[`/follow shows live public progress on the same card before the desktop turn ends`](../../../test/bridge/follow-command.test.js#L187)、[`[FOLLOW-01] text progress only catches up once and the result keeps its configured format`](../../../test/bridge/follow-command.test.js#L943) | 待补充桌面发起、两种进度配置和两端取证的可重复步骤。 |
| `FOLLOW-02` | 第一次跟进已建立。同一私聊用另一条消息再次发 `/follow`，原轮结束后从桌面启动下一轮，再由飞书发普通任务。 | 只对第二条命令提示已同步。旧跟进不投递下一轮，飞书新任务仍只回复自己的原消息。 | [`/follow catches up with the current desktop turn and delivers its final result once`](../../../test/bridge/follow-command.test.js#L141)、[`/follow shows live public progress on the same card before the desktop turn ends`](../../../test/bridge/follow-command.test.js#L187) | 待补充桌面轮的重复命令、下一轮和普通任务对照步骤。 |
| `FOLLOW-03` | `/follow` 已收到，目标轮在命令处理期间结束，下一轮紧接着开始并结束。 | 最终结果仍来自收到命令时的轮次，原命令只收到一次，无下一轮结果或新宿主输入。 | [`/follow pins the running turn if it ends while the command is being received`](../../../test/bridge/follow-command.test.js#L217) | 待补充可控的收信与轮次结束时序。 |
| `FOLLOW-04` | 一轮已认领飞书原任务，从原聊天和另一个绑定同会话的私聊发 `/follow`。 | 原聊天提示已同步，另一聊天提示查看原聊天。DSH 只认领原任务，结果只引用原任务。 | [`/follow keeps the original Feishu reply route and tells other chats where the turn started`](../../../test/bridge/follow-command.test.js#L234) | [场景 ⑨ 步骤 2–4](#场景-⑨飞书发起轮次的跟进提示和原回复路径) |
| `FOLLOW-05` | 已绑定但空闲、未绑定、有权限的群聊、或已绑定的私聊为 `/follow` 带参数。 | 分别提示无运行轮次、先绑定、改用私聊或命令用法。DSH 不产生新输入，无跟进结果。 | [`/follow leaves an idle session untouched and an unbound chat cannot follow a running session`](../../../test/bridge/follow-command.test.js#L381)、[`/follow requires a private chat and accepts no arguments`](../../../test/bridge/follow-command.test.js#L398) | [场景 ⑨ 步骤 1](#场景-⑨飞书发起轮次的跟进提示和原回复路径)覆盖空闲和群聊。待补充未绑定、带参数及后续无投递判定。 |
| `FOLLOW-06` | 桌面轮运行，宿主不提供历史读取能力，或读取历史抛错，随后恢复并重发命令。 | 分别提示不支持或稍后重试，回复不含宿主错误细节。恢复后只有成功命令收到进度及结果。 | [`/follow explains an unavailable history reader and can retry a failed history read`](../../../test/bridge/follow-command.test.js#L412) | 待补充可切换历史读取能力并注入一次失败的测试环境。 |
| `FOLLOW-07` | 跟进中先收到有效结果事件，再发布带重复序号、属于其他轮次、缺少序号或来自不同会话对象的事件，并重复发布结束事件。 | 重复、无序号、其他轮次或不同会话对象的事件无法覆盖保存的结果。只有匹配结束事件触发原命令的一次结算。 | [`/follow filters already seen sequence numbers and events from another turn`](../../../test/bridge/follow-command.test.js#L440)、[`[FOLLOW-07] rejects events without a sequence and events from a replacement session object`](../../../test/bridge/follow-command.test.js#L968) | 待补充可重复构造异常事件并核对正式回复条数的步骤。 |
| `FOLLOW-08` | 卡片跟进期间有审批与待答重叠，陆续结算多个请求。 | 优先显示等待审批，审批清空后恢复等待剩余待答，全部结算才恢复跟进。进度、结果和保留摘要均不泄露相关私密参数与回答。 | [`/follow shows approval and question states while keeping their arguments and results private`](../../../test/bridge/follow-command.test.js#L460)、[`/follow keeps waiting for the remaining question across history and live answers`](../../../test/bridge/follow-command.test.js#L537)、[`/follow prioritizes overlapping approvals then restores the outstanding question`](../../../test/bridge/follow-command.test.js#L551)、[`/follow restores a pending question after a live approval and ignores unrelated decisions`](../../../test/bridge/follow-command.test.js#L569) | 待补充由人在隔离 DSH 会话处理审批和待答、同时检查原跟进卡的步骤。审批动作与待答动作由各自子系统验证。 |
| `FOLLOW-09` | 历史含已知工具输出及无对应调用的结果，跟进后再出现公开工具结果、失败或中断。 | 可见输出按范围裁剪、脱敏，工具参数及来源不明的结果不展示。已知命令的终止、超时和退出码分别归并，普通文件内容中的示例标记不改变工具状态。 | [`/follow shows explicit inspect failures without sharing arguments or concurrent question answers`](../../../test/bridge/follow-command.test.js#L586)、[`/follow shows bounded historical file reads and live command results while keeping call arguments private`](../../../test/bridge/follow-command.test.js#L621)、[`/follow separates file contents and command stdout from the final shell exit marker`](../../../test/bridge/follow-command.test.js#L657)、[`/follow preserves command interruptions across replay, live updates and stored summaries`](../../../test/bridge/follow-command.test.js#L678)、[`[FOLLOW-09] reads at most the last 200 sequence positions of the running turn`](../../../test/bridge/follow-command.test.js#L990) | 待补充合成输出、两端对照和卡片渲染验证步骤。 |
| `FOLLOW-10` | 建卡失败、建卡阻塞到本轮结束，或初始文字回执发送失败。 | 建卡失败尝试文字回退。结果发送不依赖进度回执成功或建卡完成，迟建的卡随后显示「本轮跟进结束」。 | [`/follow falls back to a text update and still delivers the result when card creation fails`](../../../test/bridge/follow-command.test.js#L274)、[`/follow sends the final result while creating the progress card is still blocked`](../../../test/bridge/follow-command.test.js#L720)、[`/follow still delivers the final result if its initial text receipt fails`](../../../test/bridge/follow-command.test.js#L840)、[`[FOLLOW-10] a failed progress card falls back to text and keeps the admission result format`](../../../test/bridge/follow-command.test.js#L1006) | 待补充可独立控制创建卡片及文字回执故障的步骤。 |
| `FOLLOW-11` | 两个私聊同时跟进桌面轮，一个私聊解除绑定或换绑。 | 仅解除原私聊的跟进，旧卡收尾且无迟到进度或结果。另一个仍绑定私聊收到结果。 | [`each bound chat can follow a desktop turn and unbinding one leaves the other follow open`](../../../test/bridge/follow-command.test.js#L253)、[`/unbind closes the visible follow card without sending a later result`](../../../test/bridge/follow-command.test.js#L703)、[`unbinding a follow drops its throttled progress update before closing the card`](../../../test/bridge/bridge.test.js#L4324)、[`a card creation failure after unbind sends no fallback receipt`](../../../test/bridge/follow-command.test.js#L888)、[`[FOLLOW-11] switching one chat closes its old card while another chat keeps the follow`](../../../test/bridge/follow-command.test.js#L1021) | 待补充两个授权私聊、换绑与解绑的对照步骤。 |
| `FOLLOW-12` | 跟进已建立后，同轮才认领飞书任务。对照上轮飞书结果仍在投递、本轮已认领桌面输入但尚未发布用户消息的情况。 | 同轮飞书任务接管后提前关闭跟进卡，结果只回任务原消息。已认领的桌面新轮可以单独跟进，上一轮飞书结果仍回复上一轮原消息。 | [`a Feishu prompt claimed after another chat started following takes over its own turn`](../../../test/bridge/follow-command.test.js#L817)、[`/follow can attach after the desktop input is claimed but before its user message is published`](../../../test/bridge/follow-command.test.js#L317) | 待补充跨入口认领与用户事件之间的时序控制和取证。 |
| `FOLLOW-13` | 原飞书轮已混入外部补充输入，再从私聊发送 `/follow`。 | 命令提示到 DSH 查看该轮。此命令不建立跟进，混入后的结果不发到该命令下。 | [`/follow refuses a mixed turn after external steering revokes its Feishu route`](../../../test/bridge/bridge.test.js#L4247)、[`[FOLLOW-13] a mixed turn never delivers to the rejected follow or revoked task`](../../../test/bridge/follow-command.test.js#L1049) | 待补充由人在 DSH 增加外部输入，再从飞书取证的步骤。 |
| `FOLLOW-14` | 已跟进桌面轮并发送 `/stop`，宿主先接受，随后报告目标轮被用户中止。另测宿主报告其他失败。 | 接受取消时跟进仍等待，目标轮中止后原 `/follow` 收到一次停止结果，已有卡收为「已停止」。其他失败时正文提示「处理未完成」，原卡显示「处理失败」。 | [`/follow delivers the stopped turn outcome after the host confirms the turn ended`](../../../test/bridge/follow-command.test.js#L366)、[`a stopped follow closes its progress card with the stop state`](../../../test/bridge/bridge.test.js#L4312)、[`[FOLLOW-14] a non-user failure delivers once and marks the original follow card incomplete`](../../../test/bridge/follow-command.test.js#L1068) | 待补充桌面跟进的停止与失败结果步骤。停止命令本身见[停止与排队矩阵](session-stop-and-queue.md#业务测试矩阵) `STOP-04`。 |
| `FOLLOW-15` | 已跟进的轮次仍运行，期间停桥或替换飞书连接，或当前操作者失去授权。另测同轮恢复授权，以及结果已排队但尚未发送时撤权。 | 作废旧跟进的待发进度和结果。恢复连接或授权后旧卡保持原样，只有重新发起的 `/follow` 可接收后续进度和结算结果。撤权作废的待发结果无法重发。 | [`stop invalidates an active follow and its pending card updates`](../../../test/bridge/bridge.test.js#L4222)、[`reconnect invalidates an active follow and its pending card updates`](../../../test/bridge/bridge.test.js#L4222)、[`stopping the bridge during follow admission suppresses the initial card`](../../../test/bridge/bridge.test.js#L4285)、[`an offline /follow never carries a subscription into a later connection`](../../../test/bridge/follow-command.test.js#L876)、[`[FOLLOW-15] revoking access drops queued progress and prevents settlement delivery`](../../../test/bridge/follow-command.test.js#L1084)、[`[FOLLOW-15] restoring access during the same turn requires a fresh follow`](../../../test/bridge/follow-command.test.js#L1104)、[`[FOLLOW-15] an event or card timer that observes revocation invalidates the follow`](../../../test/bridge/follow-command.test.js#L1144)、[`[FOLLOW-15] revoking access removes a follow result queued for delivery`](../../../test/bridge/follow-command.test.js#L1169)、[`[FOLLOW-15] the running host observes revocation and restoration as separate settings updates`](../../../test/host.test.js#L130) | [FOLLOW-15 同轮撤权与恢复](#follow-15-同轮撤权与恢复)覆盖授权变更。停桥和更换飞书连接的隔离步骤待补充。 |
| `FOLLOW-16` | 对尚未关注的会话只用 `/follow`，当前轮结束后查询 `/watching`。 | 本轮结果送达原命令，关注列表仍为空。 | [`/follow does not create a standing watch for later questions`](../../../test/bridge/bridge.test.js#L4274) | 待补充桌面轮结束后对照关注列表的步骤。 |
| `FOLLOW-17` | 本轮已有暂定结果，随后收到无通道但含工具调用的公开说明，之后无新的最终正文便正常结束。 | 公开说明进入进度，工具调用参数不展示。原命令收到「本轮已结束」，不把工具调用前的暂定结果当作最终正文。 | [`/follow treats an unchannelled assistant tool message as progress and clears a stale answer`](../../../test/bridge/follow-command.test.js#L857) | 待补充稳定形成暂定结果与工具调用顺序、并核对结束正文的宿主场景。 |

补充指令与重发分别见[补充指令矩阵](session-supplement.md#业务测试矩阵) `SUPPLEMENT-03` 和[结果重发矩阵](session-result-replay.md#业务测试矩阵) `REPLAY-11`。

### 自动化断言

以下均为模拟 DSH 事件和飞书传输的用例。断言观察桥接发出的回复、卡片更新或宿主调用。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`/follow catches up with the current desktop turn and delivers its final result once`](../../../test/bridge/follow-command.test.js#L141) | 预置上一轮和当前轮的历史，当前轮含公开和私密内容，发送两次 `/follow` 后结束该轮，再运行下一轮。 | 只回看当前轮公开进度；本轮结果只回复首次命令一次，下一轮没有跟进投递，`/follow` 没有提交宿主消息。 |
| [`/follow pins the running turn if it ends while the command is being received`](../../../test/bridge/follow-command.test.js#L217) | 命令仍在处理时结束第 1 轮，紧接着运行并结束第 2 轮。 | 首次命令只收到第 1 轮结果，未出现第 2 轮结果。 |
| [`/follow shows live public progress on the same card before the desktop turn ends`](../../../test/bridge/follow-command.test.js#L187) | 开卡跟进，再注入私密推理和公开进度，推进卡片更新定时器。 | 只创建一张卡。同一张卡收到公开进度，私密推理未发送，最终结果另行回复首次命令。 |
| [`/follow falls back to a text update and still delivers the result when card creation fails`](../../../test/bridge/follow-command.test.js#L274) | 建卡接口返回失败，然后发布最终内容和结束事件。 | 先对原命令发含近期进度的文字回复，之后发一次结果。 |
| [`/follow sends the final result while creating the progress card is still blocked`](../../../test/bridge/follow-command.test.js#L720) | 人为阻塞进度卡创建，在释放创建调用前结束目标轮次。 | 卡尚未建成时原命令已收到结果。释放创建后，迟到的卡收为「本轮跟进结束」。 |
| [`a retained one-turn follow can be resent after restart and closes its original card`](../../../test/bridge/follow-command.test.js#L752) | 让结果发送失败，模拟重启后对原结果发送 `/resend`。 | 原卡先显示「结果待重发」。重发仍回复原 `/follow`，原卡更新为「本轮跟进结束」，宿主未收到新任务。 |
| [`/follow keeps the original Feishu reply route and tells other chats where the turn started`](../../../test/bridge/follow-command.test.js#L234) | 先认领飞书原消息，再从原聊天和另一个聊天发 `/follow`。 | 原聊天收到已同步提示，另一个聊天收到去原聊天查看的提示，最终结果只回复原任务消息。 |
| [`/unbind closes the visible follow card without sending a later result`](../../../test/bridge/follow-command.test.js#L703) | 创建进度卡后解绑，再发布最终内容和结束事件。 | 卡片显示「已结束跟进」，后续没有该轮的卡片更新或结果。 |
| [`each bound chat can follow a desktop turn and unbinding one leaves the other follow open`](../../../test/bridge/follow-command.test.js#L253) | 两个私聊分别跟进同一桌面轮，解绑其中一个，再结束该轮。 | 两边先收到公开进度，结果只回复仍绑定的私聊。 |
| [`a Feishu prompt claimed after another chat started following takes over its own turn`](../../../test/bridge/follow-command.test.js#L817) | 跟进先建立，之后宿主才认领另一个聊天排队的飞书请求。 | 跟进卡提前关闭，最终结果只回复被认领的原消息。 |
| [`/follow delivers the stopped turn outcome after the host confirms the turn ended`](../../../test/bridge/follow-command.test.js#L366) | 跟进中发 `/stop`，先观察宿主接受取消，再注入匹配轮次的用户中止事件。 | 接受取消时尚无跟进停止结果，结束事件后向原 `/follow` 回复一次「当前轮已停止」。 |

**桌面轮次联调待验证。** 用隔离的 DSH 和飞书测试聊天，分别记录进度卡与文字回执的表现。核对实际回复是否关联原 `/follow`，随后启动另一轮，确认旧跟进不会继续投递。模拟用例记录发送调用，实际消息送达、卡片渲染及目标 DSH 版本的事件顺序需在联调中观察。

### 场景 ⑨：飞书发起轮次的跟进提示和原回复路径

按[真实飞书联调共用指南](../feishu-integration-testing.md)使用获授权的飞书测试私聊和 `开发自动测试-` 会话。先确认目标空闲且无排队。为每轮生成不同的合成标记，按[停止与排队联调的前置与取证](session-stop-and-queue.md#前置与取证)从 DSH 只读确认原消息被认领及轮次边界。

1. 在已绑定的私聊发送 `/follow`。预期原命令收到「当前会话没有正在运行的轮次。」在 DSH 核对无新 `user/message` 或 `turn/start`。测试群可按当前提及规则发送同一命令，预期提示「请在机器人私聊中使用 /follow。」并且 DSH 无新输入。
2. 从私聊发普通消息，请求执行已确认可用、无文件副作用的有限时等待，再回复本轮标记。实际看到 DSH 认领且轮次仍运行时，在同一私聊发 `/follow`。预期该命令收到「当前轮已在飞书同步。」在 DSH 核对原轮继续运行且无来自 `/follow` 的新输入。正常结算后核对结果只引用原任务，`/follow` 下只有命令提示。若发命令前原轮已结束，待会话空闲后换新标记重试。
3. 若获授权测试群已绑定同一隔离会话，从群里按提及规则发起上述等待轮。确认 DSH 已认领群消息后，从私聊发 `/follow`。预期私聊收到「当前轮由另一飞书聊天发起，请在原聊天中查看进度。」结算时结果只引用群内原消息，DSH 无第二条输入。如群原先绑定别处且可恢复，可参考[导航恢复步骤](session-navigation.md#场景-②切换改名解绑与恢复)临时绑定并在结算后恢复。未具备同一会话的两条授权路径时，单独记录跨聊天步骤缺少的条件。
4. 以 DSH 认领原任务为 `00:00`，记录 `/follow` 的提示、匹配的 `turn/end` 和最终回复的相对时间。结算后用 `/status` 确认会话空闲、排队为 `0`。

### FOLLOW-15 同轮撤权与恢复

按[真实飞书联调共用指南](../feishu-integration-testing.md)使用隔离 profile、已绑定测试会话的飞书私聊和进度卡模式。由能修改该 profile 的操作者在 DSH 配置页保存授权变更，保留原有白名单以便恢复。准备能持续到恢复授权之后、可在每个阶段产生不同合成标记的桌面轮。

1. 在 DSH 启动桌面轮，在飞书发 `/follow`。确认收到第一张卡并看到一条公开进展，再记录卡片当前内容。
2. 在 DSH 配置页的「允许发言的 `open_id`」删除该测试操作者并保存。确认桌面轮继续运行，产生一条新公开进展，旧卡保持原样。
3. 在同一轮内重新加入测试操作者并保存。在发新命令前，从 DSH 核对本轮又产生一条新的公开进展，飞书旧卡仍保持原样。
4. 在飞书重新发 `/follow`，观察新命令收到独立卡片及随后的公开进展。让 DSH 结束原轮，核对同一轮只向新 `/follow` 回复最终结果一次，旧卡保持原样，两条 `/follow` 均未给 DSH 增加输入。若恢复授权前原轮已结束，用新标记重试。

该授权变更路径尚未在真实 DSH 和飞书中验证。

### 真实联调记录

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`，在飞书 Web 私聊及测试群操作。空闲会话提示没有正在运行的轮次，群内命令提示改用机器人私聊。两次等待轮均以宿主认领为 `00:00`。

- 私聊发起，私聊 `/follow` 提示已在飞书同步。DSH 仅认领原任务，`01:04.661` 正常结束，最终答复引用原任务一次。
- 群聊发起，私聊 `/follow` 提示在原聊天查看。DSH 仅认领原任务，`00:24.611` 正常结束，最终答复引用原群任务一次。
