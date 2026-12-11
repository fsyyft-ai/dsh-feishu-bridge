<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话跟进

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
| 轮次结算 | 最终结果另行回复首次 `/follow` 的消息，无需等待进度卡建成。结果格式由开始跟进时的卡片开关决定，进度降级为文字不改变这个设置。结果送达后，已有卡片按结束原因显示「本轮跟进结束」、用户中止的「已停止」或其他失败的「处理未完成」。投递失败时优先显示「结果待重发」，保留可重发的结果。 |

### 什么时候结束

桥接收到带有效新序号、同一会话对象且轮次号匹配的 `turn/end` 后，停止接收这次跟进的新进度，按结束原因结算并清理跟进记录。正常完成发送本轮结果，用户中止反馈「当前轮已停止」，其他失败反馈「处理未完成」。[`/stop` 请求已被接受](session-stop-and-queue.md#入口与行为)时，跟进仍等待匹配的结束事件，并以宿主报告的结束原因为准。想查看后续轮次，需要在新的运行轮次中再发 `/follow`。

要给运行中的目标轮次补充文字，使用 [`/ps`](session-supplement.md)。进度与结果仍沿用原 `/follow` 消息。若该轮已结束、结果已保留但发送失败，按[结果重发说明](session-result-replay.md)处理。

一个私聊解绑或换绑时，只关闭该聊天的跟进，其他绑定同一会话的私聊可继续跟进桌面轮。若宿主在同一轮认领飞书任务，该会话该轮的所有未结束跟进都会关闭，后续结果回原任务消息。提前关闭时，能够更新的进度卡会标记「已结束跟进」。插件停止或替换飞书连接会清除活动跟进，当前权限失效时也会阻止后续投递。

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
| [`receiveMessage()`](../../../src/bridge.ts#L616)、[`currentStopTarget()`](../../../src/bridge.ts#L799)和[`followTurn()`](../../../src/bridge.ts#L879) | 绑定、宿主轮次边界、已有飞书投递路径与同轮去重。历史回看限定在当前轮及最近 200 个事件序号的范围内。 |
| [`openFollow()`](../../../src/bridge.ts#L929)、[`foldFollowProgress()`](../../../src/bridge.ts#L957)和[`observeFollow()`](../../../src/bridge.ts#L1007) | 卡片或文字回执、公开进度归并、事件序号过滤和目标轮结束。 |
| [`finishOwned()`](../../../src/bridge.ts#L1718)、[`deliverResult()`](../../../src/bridge.ts#L1776)和[`sendResult()`](../../../src/bridge.ts#L1813) | 按原 `/follow` 消息回复结果，处理卡片收尾和投递失败。 |
| [`canDeliverFollow()`](../../../src/bridge.ts#L855)、[`closeFollow()`](../../../src/bridge.ts#L862)、[`claimOrigin()`](../../../src/bridge.ts#L1411)和[`bindSession()`](../../../src/bridge.ts#L2035) | 投递前复核连接、绑定和权限；换绑、解绑或原飞书任务接管时退出跟进。 |

## 如何验证

以下均为模拟 DSH 事件和飞书传输的用例。断言观察桥接发出的回复、卡片更新或宿主调用。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`/follow catches up with the current desktop turn and delivers its final result once`](../../../test/bridge/follow-command.test.js#L137) | 预置上一轮和当前轮的历史，当前轮含公开和私密内容，发送两次 `/follow` 后结束该轮，再运行下一轮。 | 只回看当前轮公开进度；本轮结果只回复首次命令一次，下一轮没有跟进投递，`/follow` 没有提交宿主消息。 |
| [`/follow pins the running turn if it ends while the command is being received`](../../../test/bridge/follow-command.test.js#L213) | 命令仍在处理时结束第 1 轮，紧接着运行并结束第 2 轮。 | 首次命令只收到第 1 轮结果，未出现第 2 轮结果。 |
| [`/follow shows live public progress on the same card before the desktop turn ends`](../../../test/bridge/follow-command.test.js#L183) | 开卡跟进，再注入私密推理和公开进度，推进卡片更新定时器。 | 只创建一张卡。同一张卡收到公开进度，私密推理未发送，最终结果另行回复首次命令。 |
| [`/follow falls back to a text update and still delivers the result when card creation fails`](../../../test/bridge/follow-command.test.js#L270) | 建卡接口返回失败，然后发布最终内容和结束事件。 | 先对原命令发含近期进度的文字回复，之后发一次结果。 |
| [`/follow sends the final result while creating the progress card is still blocked`](../../../test/bridge/follow-command.test.js#L716) | 人为阻塞进度卡创建，在释放创建调用前结束目标轮次。 | 卡尚未建成时原命令已收到结果。释放创建后，迟到的卡收为「本轮跟进结束」。 |
| [`a retained one-turn follow can be resent after restart and closes its original card`](../../../test/bridge/follow-command.test.js#L748) | 让结果发送失败，模拟重启后对原结果发送 `/resend`。 | 原卡先显示「结果待重发」。重发仍回复原 `/follow`，原卡更新为「本轮跟进结束」，宿主未收到新任务。 |
| [`/follow keeps the original Feishu reply route and tells other chats where the turn started`](../../../test/bridge/follow-command.test.js#L230) | 先认领飞书原消息，再从原聊天和另一个聊天发 `/follow`。 | 原聊天收到已同步提示，另一个聊天收到去原聊天查看的提示，最终结果只回复原任务消息。 |
| [`/unbind closes the visible follow card without sending a later result`](../../../test/bridge/follow-command.test.js#L699) | 创建进度卡后解绑，再发布最终内容和结束事件。 | 卡片显示「已结束跟进」，后续没有该轮的卡片更新或结果。 |
| [`each bound chat can follow a desktop turn and unbinding one leaves the other follow open`](../../../test/bridge/follow-command.test.js#L249) | 两个私聊分别跟进同一桌面轮，解绑其中一个，再结束该轮。 | 两边先收到公开进度，结果只回复仍绑定的私聊。 |
| [`a Feishu prompt claimed after another chat started following takes over its own turn`](../../../test/bridge/follow-command.test.js#L813) | 跟进先建立，之后宿主才认领另一个聊天排队的飞书请求。 | 跟进卡提前关闭，最终结果只回复被认领的原消息。 |
| [`/follow delivers the stopped turn outcome after the host confirms the turn ended`](../../../test/bridge/follow-command.test.js#L362) | 跟进中发 `/stop`，先观察宿主接受取消，再注入匹配轮次的用户中止事件。 | 接受取消时尚无跟进停止结果，结束事件后向原 `/follow` 回复一次「当前轮已停止」。 |

**桌面轮次联调待验证。** 用隔离的 DSH 和飞书测试聊天，分别记录进度卡与文字回执的表现。核对实际回复是否关联原 `/follow`，随后启动另一轮，确认旧跟进不会继续投递。模拟用例记录发送调用，实际消息送达、卡片渲染及目标 DSH 版本的事件顺序需在联调中观察。

### 场景 ⑨：飞书发起轮次的跟进提示和原回复路径

按[真实飞书联调共用指南](../feishu-integration-testing.md)使用获授权的飞书测试私聊和 `开发自动测试-` 会话。先确认目标空闲且无排队。为每轮生成不同的合成标记，按[停止与排队联调的前置与取证](session-stop-and-queue.md#前置与取证)从 DSH 只读确认原消息被认领及轮次边界。

1. 在已绑定的私聊发送 `/follow`。预期原命令收到「当前会话没有正在运行的轮次。」在 DSH 核对无新 `user/message` 或 `turn/start`。测试群可按当前提及规则发送同一命令，预期提示「请在机器人私聊中使用 /follow。」并且 DSH 无新输入。
2. 从私聊发普通消息，请求执行已确认可用、无文件副作用的有限时等待，再回复本轮标记。实际看到 DSH 认领且轮次仍运行时，在同一私聊发 `/follow`。预期该命令收到「当前轮已在飞书同步。」在 DSH 核对原轮继续运行且无来自 `/follow` 的新输入。正常结算后核对结果只引用原任务，`/follow` 下只有命令提示。若发命令前原轮已结束，待会话空闲后换新标记重试。
3. 若获授权测试群已绑定同一隔离会话，从群里按提及规则发起上述等待轮。确认 DSH 已认领群消息后，从私聊发 `/follow`。预期私聊收到「当前轮由另一飞书聊天发起，请在原聊天中查看进度。」结算时结果只引用群内原消息，DSH 无第二条输入。如群原先绑定别处且可恢复，可参考[导航恢复步骤](session-navigation.md#场景-②切换改名解绑与恢复)临时绑定并在结算后恢复。未具备同一会话的两条授权路径时，单独记录跨聊天步骤缺少的条件。
4. 以 DSH 认领原任务为 `00:00`，记录 `/follow` 的提示、匹配的 `turn/end` 和最终回复的相对时间。结算后用 `/status` 确认会话空闲、排队为 `0`。

### 真实联调记录

DSH `0.3.0-rc.1`，飞书桥 `0.1.8-pre.r002`，在飞书 Web 私聊及测试群操作。空闲会话提示没有正在运行的轮次，群内命令提示改用机器人私聊。两次等待轮均以宿主认领为 `00:00`。

- 私聊发起，私聊 `/follow` 提示已在飞书同步。DSH 仅认领原任务，`01:04.661` 正常结束，最终答复引用原任务一次。
- 群聊发起，私聊 `/follow` 提示在原聊天查看。DSH 仅认领原任务，`00:24.611` 正常结束，最终答复引用原群任务一次。
