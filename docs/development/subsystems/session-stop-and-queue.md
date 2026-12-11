<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话停止与消息队列

[相关教训](../LESSONS.md#session-stop-and-queue)

## 职责与边界

飞书聊天绑定会话 A，A 正在处理一条已被宿主认领的飞书消息，B、C 依次进入桥接队列。用户发出停止请求时，桥接插件向 DSH 请求取消 **A 的当前轮次**，保留会话绑定和排队消息。DSH 负责取消并报告轮次如何结束，桥接插件据此生成反馈并尝试推进 A 的队列。

## 入口与行为

**确定停止目标。** 文字 `/stop` 从发命令的聊天取当前绑定，在等待去重持久化前记录目标轮次。帮助卡「维护与恢复」页的「停止」取卡片所示会话，检查卡片版本及绑定版本，记录点击时的目标轮次，先以「正在处理，请稍候。」应答卡片回调。仍有效但页面或绑定发生变化的卡片进入刷新路径，刷新后需重新点击。有效操作共用 `stopSession()`，在取消前复核当前绑定、运行中的 Agent 和精确轮次。宿主提供轮次边界时以它为准，否则使用桥接已观察到的轮次。文字反馈回复命令消息，卡片入口的文字反馈回复帮助卡所在的消息。

| 时点 | 桥接处理与可见反馈 |
| --- | --- |
| 宿主接受请求 | `sessionController.cancel({ sessionId })` 返回 `accepted: true` 后，尝试回复「已请求停止当前轮，排队消息保留。」接受请求本身不会让 B、C 出队。目标轮仍在等待结束时，重复请求同一目标会提示等待。宿主拒绝时提示「DSH 未确认接收停止请求。」 |
| 目标轮次结束 | `onEvent()` 收到同一个会话对象、同一轮次的 `turn/end`。结束原因是用户中止时，首条回执发送成功且操作人仍有权限，才向停止入口回复「当前轮已停止。」若在处理一条已认领的飞书消息，其原消息可另收到停止结果，结果摘要记为「处理未完成」。目标轮自然完成时，停止入口没有「已停止」确认。 |
| 后续消息开始处理 | 结束事件清理该轮的请求占位，再调用 `submitNext()`。A 没有已派发但仍占位的请求时，从 A 的待派发队列取首项 B 提交给宿主。B 随后被宿主认领并结束，才轮到 C。提交调用、宿主认领和实际开始运行是各自可观察的步骤。队列推进无需等待「当前轮已停止」在飞书送达。 |

**仍需等待的情况。** 若停止的是桌面发起的轮次，宿主可能已接收一条飞书消息但还未认领。该项仍占位，结束事件不会把它再提交一次。匹配的用户中止事件会在 `stoppedQueueEntries` 标记这类已派发、尚未开始处理的项。有新飞书消息到来且先前占位项带此标记时，桥接尝试提交队列里最早的未派发项，以唤醒宿主上的待认领消息。B、C 的提交顺序和次数以主场景的模拟断言为准。实际是否继续处理还取决于占位是否解除、发送者是否仍有权限以及宿主是否接收提交。

**两个相邻场景。** 当前绑定 A 空闲，即使另一个会话在运行，`/stop` 也只提示「当前会话没有正在运行的轮次。」收到其他会话或其他轮次的结束事件时，不会据此确认 A 的目标轮已停止。这些事件仍按各自会话和轮次的结束逻辑处理。

### 查看当前绑定与排队状态

可以发送 `/status`，也可以点击帮助卡「维护与恢复」页 `/status` 一行的「查看」。两者都在查询执行时读取当前聊天的绑定。未绑定时提示「当前聊天还没有绑定会话。」已绑定时显示工作区、会话和 DSH Agent 的运行状态，并给出桥接队列计数。文字回复在命令消息下，按钮回复在帮助卡消息下。查询不启动或取消轮次，文字入口仍经过普通命令的自动关注处理。

仍有效的旧帮助卡可以直接查看切换后的绑定，无需先刷新。查询按钮经过菜单身份与时效校验，读取当下的聊天状态。「排队」只计当前聊天中桥接仍记录、且尚未标记开始的请求。切绑后，旧会话中符合条件的同聊请求仍计入。计数也可能包括已派发给宿主但尚未认领的请求。已有中断记录按聊天显示，输出会提示先检查原会话，再决定是否发送新消息。

重启时，桥接从状态文件恢复待派发请求和原有去重记录。提交前已记录派发、但尚留在待处理记录中的请求会标为「提交状态不明确，未自动重跑」。依赖已失效的宿主附件暂存凭据时，提示重新上传。保留下来的待派发请求仍按原会话处理，发送前复核发送者授权。

### 停止与续跑时序

下图采用主测试的事件顺序，在请求回执之后注入结束事件。实际结束事件可能赶在首条回执发送完成之前到达，停止确认会等待首条回执发送成功。确认回复与队列推进各自发起，图中的并行分支不规定两者的送达顺序。

```mermaid
sequenceDiagram
    participant Chat as 飞书聊天
    participant Bridge as 桥接插件
    participant Host as DSH 宿主

    Note over Bridge,Host: 会话 A 当前轮运行中，B、C 在桥接队列
    Chat->>Bridge: 发出停止请求
    Bridge->>Host: 请求取消 A 当前轮
    Host-->>Bridge: accepted 为 true
    Bridge-->>Chat: 尝试回复已请求停止
    Host-->>Bridge: A 的目标轮 turn/end，原因是用户中止
    par 停止确认
        opt 首条回执已发送且操作人仍有权限
            Bridge-->>Chat: 尝试回复当前轮已停止
        end
    and 清理已结束轮次的占位
        Bridge->>Host: 尝试提交 B
        Host-->>Bridge: B 被认领，随后该轮结束
        Bridge->>Host: 尝试提交 C
    end
```

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [文字入口 `receiveMessage()`](../../../src/bridge.ts#L616)、[按钮入口 `runHelpStop()`](../../../src/bridge.ts#L2369)及[维护页按钮定义](../../../src/help-card.ts#L55) | 目标会话从哪里来、何时快照轮次、卡片何时先回执或刷新。 |
| [`currentStopTarget()`](../../../src/bridge.ts#L799)、[`stopSession()`](../../../src/bridge.ts#L812)和[`sameStopTarget()`](../../../src/bridge.ts#L851) | 宿主的轮次边界优先，取消前比较 Agent、会话对象、轮次和可用的开始序号。这里的判等条件用于发出取消。 |
| [`session/event` 注册入口](../../../src/index.ts#L166)、[`onEvent()` 的结束分支](../../../src/bridge.ts#L1676)、[`isUserAbort()`](../../../src/bridge.ts#L2703)和[`finishOwned()`](../../../src/bridge.ts#L1718) | 结束确认按会话对象和轮次匹配，区分用户中止与自然结束，同时处理原任务反馈。 |
| [`deliver()`](../../../src/bridge.ts#L1218)、[`submitOwned()`](../../../src/bridge.ts#L1277)和[`submitNext()`](../../../src/bridge.ts#L1310) | 入队、占位、同一会话的出队选择，以及新消息唤醒宿主待认领项的条件。 |
| [`command()` 的状态入口](../../../src/bridge.ts#L743)、[`receiveAction()` 的帮助卡分支](../../../src/bridge.ts#L2536)和[`statusText()`](../../../src/bridge.ts#L2045) | 两种状态入口共用文本逻辑。状态来自当前绑定的 Agent，排队计数按聊天和未开始标记过滤。 |
| [派发标记与权限检查](../../../src/bridge.ts#L1277)、[重启恢复分支](../../../src/bridge.ts#L2636) | 派发前持久化标记，重启时区分可继续处理的请求和需人工确认的中断请求。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| `STOP-01` | 首条文字 `/stop` 已获宿主接受，绑定会话的同一轮仍未结束，再发一条 `/stop`。 | 第二条命令提示等待结束，宿主取消调用仍为一次。 | [`[STOP-01] /stop acknowledges the cancellation request without claiming the turn has ended`](../../../test/bridge/stop-command.test.js#L205) | [同一轮重复停止](#同一轮重复停止)需有可控的取消完成条件及宿主取消调用记录。 |
| `STOP-02` | 已认领的 A 正在运行，B、C 在桥接队列中，发送文字 `/stop`。 | 宿主只收到取消 A 的调用。接受后、A 结束前无新提交。A 用户中止后只提交 B，B 认领并结束后才提交 C，各一次且发往原会话。 | [`[STOP-02] /stop cancels the currently bound session and keeps queued Feishu messages`](../../../test/bridge/stop-command.test.js#L127) | [两条排队消息](#两条排队消息)核对真实轮次与回复顺序。 |
| `STOP-03` | 已认领的 A 被文字 `/stop` 停止，唯一排队项 B 随后正常完成。 | DSH 只认领并执行 B 一轮，飞书只在原聊天发出一条引用 B 原消息的最终答复，观察窗口结束时排队为零。 | [`[STOP-03] the resumed request gets one final reply at its original message`](../../../test/bridge/stop-command.test.js#L613)断言 B 只提交一次、发往原会话，重复结束事件只向 B 原消息调用一次结果回复，排队归零。 | [文字停止步骤 1–5](#操作与判定)核对 DSH 实际认领次数和飞书实际送达次数。 |
| `STOP-04` | 文字 `/stop` 命中运行中的轮次，宿主先接受，再报告结束。分别观察匹配的用户中止、自然完成和不匹配的结束事件。 | 命令消息先收到请求回执。匹配且用户中止后才收到停止确认。自然完成或不匹配的事件不触发确认。若 A 由飞书发起，A 原消息另有停止结果，归档为处理未完成且无 `Done`。 | [`[STOP-01] /stop acknowledges the cancellation request without claiming the turn has ended`](../../../test/bridge/stop-command.test.js#L205)、[`/stop does not report a naturally completed turn as stopped`](../../../test/bridge/stop-command.test.js#L340)、[`[STOP-02] /stop cancels the currently bound session and keeps queued Feishu messages`](../../../test/bridge/stop-command.test.js#L127) | [文字停止步骤 3–6](#操作与判定)覆盖匹配用户中止，并说明如何记录偶遇的自然完成。待补充可重复触发自然完成及不匹配事件、核对原任务归档的步骤。 |
| `STOP-05` | 未绑定、当前绑定没有可定位的运行轮次，或文字 `/stop` 带多余参数。另一个会话可同时运行。 | 分别提示先绑定、当前无可停止轮次或用法，无取消调用。帮助卡对未绑定或空闲给出相同反馈。宿主明确无开放轮次时，先前观察到的开始事件不会改变判定。 | [`/stop tells an unbound chat to bind a session`](../../../test/bridge/stop-command.test.js#L111)、[`/stop leaves an idle bound session alone even when another session is running`](../../../test/bridge/stop-command.test.js#L119)、[`/stop respects a host boundary with no open turn even if it received a turn/start`](../../../test/bridge/stop-command.test.js#L290)、[`/stop leaves a running agent alone when no turn has been observed and the host has no boundary`](../../../test/bridge/stop-command.test.js#L301)、[`/stop shows usage for arguments and leaves the running turn alone`](../../../test/bridge/stop-command.test.js#L332)、[`Help stop shares /stop feedback when idle`](../../../test/bridge/stop-command.test.js#L393)、[`Help stop shares /stop feedback when unbound`](../../../test/bridge/stop-command.test.js#L393) | 待补充。 |
| `STOP-06` | 文字 `/stop` 已捕获目标，执行取消前目标轮替换（含相同轮号）或聊天绑定切换；另测旧连接被替换。 | 轮次、绑定变化时提示重新发起并保持新轮运行；旧连接命令无取消及回复。 | [`/stop declines to cancel a replacement turn with the same turn number`](../../../test/bridge/stop-command.test.js#L259)、[`/stop declines to cancel when the chat changes binding during the request`](../../../test/bridge/stop-command.test.js#L272)、[`/stop ignores a command from a replaced Feishu connection`](../../../test/bridge/stop-command.test.js#L98) | [文字停止步骤 6](#操作与判定)说明如何记录偶遇的竞态。待补充可重复制造轮次、绑定与连接变化的步骤。 |
| `STOP-07` | 对正在运行的会话发起 `/stop`，宿主缺少取消接口或明确拒绝。 | 分别提示不支持或未确认接收。拒绝时没有已请求或已停止提示。 | [`/stop explains when the host does not expose session cancellation`](../../../test/bridge/stop-command.test.js#L351)、[`/stop reports when the host does not accept the cancellation request`](../../../test/bridge/stop-command.test.js#L359) | 待补充。同一入口使用支持相应失败条件的测试环境。 |
| `STOP-08` | 停止请求已获接受，目标轮结束前撤销请求者授权，或开始替代轮后才收到旧轮结束。 | 不追加停止确认。 | [`/stop does not send a completion reply to a sender whose authorization was revoked`](../../../test/bridge/stop-command.test.js#L308)、[`/stop discards a pending confirmation when a different turn starts`](../../../test/bridge/stop-command.test.js#L320) | 待补充。 |
| `STOP-09` | 普通 `prompt` 仍在等宿主接收，对当前运行轮发文字 `/stop` 或点击有效的帮助卡「停止」。 | 请求取消无需等待普通提交返回。卡片先应答回调，随后才取消目标轮，命令结果引用帮助卡。 | [`/stop bypasses a blocked prompt in the same chat`](../../../test/bridge/stop-command.test.js#L233)、[`Help stop bypasses a blocked prompt and reports confirmation on the card`](../../../test/bridge/stop-command.test.js#L405) | [两种入口的联调说明](#其他真实联调场景)给出回执与停止确认的观察点。待补充阻塞普通提交和验证卡片回调顺序的方法。 |
| `STOP-10` | 使用帮助卡停止时，卡片标识或授权无效、页签或绑定版本变化、点击后目标轮替换，或反馈发送失败。 | 无效操作被拒；可刷新时先更新卡片再等用户确认，刷新失败给出提示；换轮不会取消新轮，回执后失权不再发起取消或刷新；反馈发送失败时提示。 | [`Help stop rejects other users, invalid card identities and stale revisions`](../../../test/bridge/stop-command.test.js#L440)、[`Help stop rejects a binding that changed and returned to the shown session`](../../../test/bridge/stop-command.test.js#L462)、[`Help stop cannot cancel the next turn if the clicked turn changes before execution`](../../../test/bridge/stop-command.test.js#L485)、[`Help stop checks that authorization still holds after callback acknowledgement`](../../../test/bridge/stop-command.test.js#L499)、[`Help stop rejects a button from a tab that is no longer displayed`](../../../test/bridge/stop-command.test.js#L510)、[`Help stop reports failed command feedback delivery`](../../../test/bridge/stop-command.test.js#L523)、[`Help stop skips a queued stale-card refresh if the owner loses authorization`](../../../test/bridge/stop-command.test.js#L532) | 待补充。 |
| `STOP-11` | 已提交给宿主的飞书请求尚未认领，停止同会话的桌面轮后再发消息；另测首次唤醒提交失败。 | 不重复提交宿主已接收的消息，先提交桥接队首。一旦首次唤醒失败且宿主仍未认领，下条消息可再次发起唤醒。 | [`a new Feishu message wakes an unclaimed inbox after /stop cancels a desktop turn`](../../../test/bridge/stop-command.test.js#L165)、[`a failed wake can be retried on the next message after /stop`](../../../test/bridge/stop-command.test.js#L189) | 待补充。 |
| `STOP-12` | 从文字 `/status` 与帮助卡「查看」观察未绑定、运行与空闲，比较认领前后的排队数；切换绑定后用仍有效的旧卡查询，再等原卡过期。 | 查询当前绑定。计数按当前聊天和未开始请求统计，保留同聊天切绑前未开始的请求；两个入口分别引用命令或卡片，不启动或取消轮次。过期卡提示重新发送命令且不发送状态回复。 | [`[STOP-12] /status and Help 查看 report unstarted requests for the current chat across a binding change`](../../../test/bridge/stop-command.test.js#L553)覆盖有效旧卡和过期卡。 | [切绑前后的队列查询](#切绑前后的队列查询)核对实际卡片和文字回复。 |
| `STOP-13` | 桥接重启时，状态中同时有一条已标记派发的请求和一条尚未派发的请求。 | 仅尚未提交且可安全恢复的请求沿原会话继续，保留内容和请求 ID。已派发项提示提交状态不明确。重投旧消息的去重见 [`DELIVERY-03`](chat-message-delivery.md#业务测试矩阵)。 | [`[STOP-13] recovery submits only the undispatched request to its original session after rebinding`](../../../test/bridge/stop-command.test.js#L695)用不同的当前绑定验证原目标、内容、请求 ID 和提交次数，并断言已派发项提示。 | 待补充。 |
| `STOP-14` | 恢复队列时请求的附件暂存凭据已过期，或排队用户授权已撤销，另有可继续的项。 | 两类请求均不派发，`/status` 显示各自中断原因，合法项继续提交。 | [`fails closed on corrupt state and retains interruption reasons for revoked and expired requests`](../../../test/bridge/bridge.test.js#L1171) | 待补充。 |
| `STOP-15` | 同会话较早的请求提交失败，或恢复的排队项缺失消息内容，随后仍有可执行请求。 | 原消息收到失败反馈，后续队列继续推进；一个聊天等待提交时，不影响另一个会话接收请求。 | [`serializes one chat through a failed dispatch and admits the next chat independently`](../../../test/bridge/bridge.test.js#L1196)、[`missing queued prompt content reports a failure and releases the queue`](../../../test/bridge/bridge.test.js#L3020) | 待补充。 |
| `STOP-16` | 宿主已接受停止，目标轮用户中止时首条请求回执仍在传输，且下一条消息在排队。 | 队列可以推进。首条回执成功后才发送命令停止确认，首条回执失败时不发送确认。 | [`[STOP-16] a successful pending stop acknowledgement does not stall the queue`](../../../test/bridge/stop-command.test.js#L650)、[`[STOP-16] a failed pending stop acknowledgement does not stall the queue`](../../../test/bridge/stop-command.test.js#L650)分别控制首条回复成功及失败，两种情况都核对原会话的下一条请求只提交一次。 | 待补充可控回执延迟和失败的隔离环境及取证步骤。 |
| `STOP-17` | 较早的普通消息仍由会话 A 处理，来自同一飞书聊天的新请求排队。提交该请求后，聊天先切换工作区，再由宿主认领。 | 已提交请求继续由原会话 A 处理，最终结果引用原消息，保留 A 的工作区归属。 | [`isolates owned turns, freezes queued routing, and marks Done only for explicit goal completion`](../../../test/bridge/bridge.test.js#L1081) | 待补充。 |
| `STOP-18` | 首次文字 `/stop` 调用宿主取消接口时抛错，目标轮仍在运行。再发一次命令，这次宿主接受并报告用户中止。 | 首条命令只收到失败回复。第二条仍可请求取消原轮，获接受后收到请求回执，匹配中止后收到停止确认。两条命令都不创建新轮。 | [`[STOP-18] a host cancellation error leaves the active turn eligible for another stop`](../../../test/bridge/stop-command.test.js#L717)核对两次取消目标、两条原消息的独立回复以及没有新增提交。 | 待补充能控制宿主取消接口抛错的隔离环境和步骤。 |

### 自动化断言

以下用例使用模拟宿主和飞书传输。带事件顺序的断言用于判断桥接是否提交请求及发出回复。

从仓库根目录按[场景编号复跑](../README.md#按场景运行自动化测试)。每条命令先构建，再选择本文件中对应编号的用例。

```bash
npm run test:scenario -- STOP-01 test/bridge/stop-command.test.js
npm run test:scenario -- STOP-02 test/bridge/stop-command.test.js
npm run test:scenario -- STOP-03 test/bridge/stop-command.test.js
npm run test:scenario -- STOP-12 test/bridge/stop-command.test.js
npm run test:scenario -- STOP-13 test/bridge/stop-command.test.js
npm run test:scenario -- STOP-16 test/bridge/stop-command.test.js
```

| 测试用例 | 前置条件与输入事件 | 关键断言 |
| --- | --- | --- |
| [`[STOP-02] /stop cancels the currently bound session and keeps queued Feishu messages`](../../../test/bridge/stop-command.test.js#L127) | 宿主认领 A 的第 1 轮，B、C 在桥接队列。先发送 `/stop`，再注入第 1 轮的用户中止事件。随后让宿主认领 B，并注入第 2 轮的完成事件。 | 取消调用只指向 A，且只调用一次。在第 1 轮结束前，`prompt` 调用总数仍是 1。第 1 轮结束后变为 2，新增 B；B 的轮次结束后变为 3，新增 C。在该测试的观察窗口内，B、C 各提交一次且都提交给 A。原消息得到停止反馈，归档状态为「处理未完成」，且无 `Done`。 |
| [`/stop leaves an idle bound session alone even when another session is running`](../../../test/bridge/stop-command.test.js#L119) | A 已绑定但空闲，另一个会话运行中。发送 `/stop`。 | 回复当前会话空闲，`cancel` 和 `prompt` 均未调用。 |
| [`[STOP-01] /stop acknowledges the cancellation request without claiming the turn has ended`](../../../test/bridge/stop-command.test.js#L205) | A 第 1 轮运行中，发送两次 `/stop`。依次注入另一会话的第 1 轮、A 的第 2 轮和最终匹配的 A 第 1 轮用户中止事件。 | 首次仅回已请求并保留队列，第二次提示等待，取消仍只有一次。前两个结束事件未追加停止确认，匹配事件才追加，本案例没有新 `prompt`。 |
| [`[STOP-12] /status and Help 查看 report unstarted requests for the current chat across a binding change`](../../../test/bridge/stop-command.test.js#L553) | 同会话绑定两个合成聊天，当前聊天从空闲开始发送两条普通消息，另一聊天发送一条。比较宿主认领前、认领后、当前聊天切绑及解绑后的文字和卡片状态。 | 当前聊天排队数依次为 `0 → 2 → 1`，另一聊天的请求单独计数。切绑后旧卡与文字均显示新会话并保留本聊待处理项，解绑后均提示未绑定。每次只发两条同内容回复，分别引用命令和原卡；查询不新增 `prompt` 或 `cancel` 调用。 |
| [`Help stop bypasses a blocked prompt and reports confirmation on the card`](../../../test/bridge/stop-command.test.js#L405) | 普通 `prompt` 被阻塞，点帮助卡「停止」，再注入匹配的用户中止事件。 | 卡片先应答回调，随后才取消 A。帮助卡消息收到请求回执及停止确认。 |
| [`a new Feishu message wakes an unclaimed inbox after /stop cancels a desktop turn`](../../../test/bridge/stop-command.test.js#L165) | 桌面轮次运行，宿主有一条未认领消息，桥接另排一条。先停止桌面轮并注入结束事件，再发送新消息。 | 桌面轮结束时仍只有原先一次 `prompt` 调用。新消息唤醒后，先提交桥接队首，再在相关轮次结束后提交新消息。 |
| [`/stop does not report a naturally completed turn as stopped`](../../../test/bridge/stop-command.test.js#L340) | 发出停止请求，匹配轮次的结束原因为 `completed`。 | 宿主收到取消请求，停止入口未收到「已停止」或「停止成功」。 |
| [`handles plain commands, filters internal sessions, and creates a session from the current cwd`](../../../test/bridge/bridge.test.js#L2137) | 无绑定时发送 `/status`，之后绑定会话，将模拟 Agent 设为运行中，再发送 `/status`。 | 分别回复「还没有绑定」和「正在回复」。该用例没有断言排队数或卡片状态入口。 |
| [`watches private chats on interaction, isolates card actions and persists manual opt-out`](../../../test/bridge/bridge.test.js#L693) | 在已绑定私聊发送 `/status`，手动取关后重启，再发 `/status`。 | 第一次交互建立关注，取关后再次查看不会恢复关注。 |
| [`recovers only undispatched requests and deduplicates a restarted inbound message`](../../../test/bridge/bridge.test.js#L1147) | 提交第一条请求，再排一条后重启桥接。重新投递第一条入站消息并查询 `/status`。 | 仅待派发项以原请求 ID 和内容提交，重复入站没有触发额外提交，状态提示首项提交状态不明确。 |

### 真实 DSH／飞书联调：文字 `/stop` 后续跑一条排队消息

#### 前置与取证

- 按[真实飞书联调共用指南](../feishu-integration-testing.md)使用获授权的飞书测试私聊和已登录的浏览器。核对其绑定的 `开发自动测试-` 会话，必要时[切换或新建并绑定](session-navigation.md#选择创建和解绑)。记录 DSH 与插件版本、构建标识、聊天和会话的脱敏标识及进度卡设置。全程保持同一绑定，由同一位有权限的测试者发送。确认没有遗留排队或中断请求，测试期间避免其他聊天、定时任务和 DSH 直接输入干扰目标会话。若获准在测试群执行，先核对群聊提及设置，按配置在每条输入中提及机器人。
- 本用例的 A、B 是从同一飞书聊天发往同一 DSH 会话的两条普通消息。为每次尝试生成唯一批次标记，在浏览器中按 `STOP-<批次>-A`、`STOP-<批次>-B` 定位原消息，按 `STOP-<批次>-B-RESULT` 定位 B 的最终答复。准备同时观察飞书测试聊天和 DSH 目标会话，截图或录屏时保留脱敏后的回复关联与可见时间。登录或二次验证交由用户完成，由 Agent 继续浏览器发消息和取证。DSH 端以只读方式观察，不从会话输入框发 A、B 或触发停止。
- 开始前，在 DSH 打开目标会话并确认能查看轮次输入和结束状态。可用时打开该会话的开发者工具「会话日志」。本地 Desktop 也可先通过已确认的绑定定位测试会话 ID，再只读检查 DSH 数据目录中该会话的 `session.v4.jsonl.zstd`。按会话和轮次关联 `turn/start`、带匹配 `source.rpcId` 的 `user/message`、`turn/end`。`agent/inbox/spliced` 只能作为观察事件。若可用，可按[桥接运行诊断](bridge-configuration.md#诊断与运行数据)用活动日志关联飞书 `messageId` 和桥接 `requestId`。DSH 端无法确认实际输入或用户中止时，将对应断言记为阻塞。

#### 操作与判定

1. 在飞书测试聊天发送 `/status`，确认回复列出的工作区和会话正确，状态为「空闲」、排队为 `0`。在同一聊天发送普通 A，例如 `STOP-<批次>-A。请在终端执行 sleep 60，只等待，不修改任何文件。工具结束后再回复 STOP-<批次>-A-END。` 预先确认测试会话能够执行这项等待。实际看到 A 被 DSH 认领并开始运行后，在飞书发送 `/status`，记录「正在回复，新消息会排队」和「排队：0」。
2. A 仍为当前轮时，在同一飞书聊天发送普通 B，例如 `STOP-<批次>-B。请直接回复 STOP-<批次>-B-RESULT。` 紧接着发送 `/status`。保留该命令的回复，确认会话名未变，仍是「正在回复，新消息会排队」，并显示「排队：1 · 仅回传飞书请求」。若查询先于 B 入队且 A 仍在运行，可再查 `/status`。同时在 DSH 确认 A 的轮次仍在运行，B 尚未成为用户输入或新一轮。如启用了进度卡，B 原消息关联的「已排队」也可留证。A 已运行且排队由 `0` 变为 `1`，据此把唯一新增的排队项与 B 对上。
3. 确认 A 仍是当前轮后，立即在飞书原聊天发送一次 `/stop`。保存该命令原消息及其回复「已请求停止当前轮，排队消息保留。」，这是宿主接受取消请求后的实际飞书回执。保存该命令下后续的「当前轮已停止。」并记录 A 原消息下可能出现的独立停止结果。按回复锚点区分两处反馈。
4. 在 DSH 核对 A 对应轮次的 `turn/end`，结束原因为 `{ kind: 'aborted', reason: { kind: 'user' } }`，或页面明确显示用户中止。在同一会话上核对 B 在 A 结束后才被认领进入后续独立轮次，并正常完成。飞书一侧在原聊天定位所有带 `STOP-<批次>-B-RESULT` 的机器人最终答复，确认唯一的答复引用 B 原消息。排队／进度卡、表情、`/status` 和停止命令的回复各自另记。B 的开跑或答复可以早于停止确认在飞书送达，轮次顺序用 DSH 证据判断。
5. 从发送 `/stop` 起最多观察 120 秒，收齐 A 用户中止、B 完成、B 最终答复以及两条 `/stop` 回复的证据。收齐后发送一次 `/status`，确认同会话恢复为「空闲」且排队为 `0`，然后继续观察 30 秒。观察期间不重发 B、不使用 `/resend`、不从 DSH 续发，也不重启桥接。回看从 B 发送到窗口结束的全部记录，确认 B 在 DSH 只被认领输入一次、只执行一个轮次，飞书原聊天只出现一条 B 最终答复且引用正确。若 120 秒内缺项，记录到期时两端最后状态和未取得的证据。以 DSH 认领 A 为 `00:00`，用 `分:秒` 回填关键事件的偏移。
6. 若 A 在发 `/stop` 前自然完成或已切到 B，结束本次尝试，等目标完全空闲后更换批次标记，从步骤 1 重来。若 `/stop` 已发送，保留真实回执和 DSH 轮次事件。遇到「当前会话没有正在运行的轮次。」「收到 /stop 时的轮次已结束或变化，请重新发送 /stop。」、宿主未确认接收取消，或 A 的结束原因是 `completed`，按实际情况记录，并且不要在 B 运行时补发 `/stop`。即便看到了请求回执，也要等到 DSH 可确认 A 用户中止才完成这项判定。若 B 已被停止，按轮次记录实际受影响的请求，待空闲后再换批次重试。

#### 文字 `/stop` 与排队续跑实测记录

| 记录项 | 首次实测 |
| --- | --- |
| 环境与构建 | 获授权的测试私聊，复用现有 `开发自动测试-` 会话，已核对与执行工作单的会话不同。DSH `0.3.0-rc.1`，插件 `0.1.8-pre.r002`，启动卡版本与 Desktop 已挂载包一致，已挂载 `dist/bridge.js` 的 SHA-256 为 `dfdd9c26ccb57942467cf96885dd578379dfe5fa045860829facb5a5e27a2530`。实见进度卡。批次标记使用别名 `STOP-QA`。 |
| 所用步骤 | [文字 `/stop` 操作与判定](#操作与判定)步骤 1–5。Agent 在 Chrome 的飞书 Web 发送和核对消息，在 DSH 的目标会话事件记录只读取证。 |
| 相对时间零点 | `00:00` 为 DSH 认领 A 的 `user/message` 事件（第 8 轮，seq 158）。宿主事件间隔取自该会话日志。飞书操作和观察窗口采用约数。 |
| 飞书端结果 | `/status` 依次显示空闲／0、A 运行／0、A 运行／1，B 原消息有排队进度卡。约 `00:25` 发送 `/stop`，原命令下收到「已请求停止当前轮，排队消息保留。」和「当前轮已停止。」。原聊天中只观察到一条含 B 结果标记（别名 `STOP-QA-B-RESULT`）的机器人最终答复，其引用指向 B。末次 `/status` 为空闲／0。 |
| DSH 端结果 | A 执行等待工具后于 `00:24.895` 结束（`turn/end` seq 170，`aborted`／`user`）。B 于 `00:24.949` 被认领（第 9 轮，`user/message` seq 175），于 `00:39.412` 正常完成（`turn/end` seq 178，`completed`）。观察窗口内 B 只被认领一次、只执行一轮。 |
| 人工介入 | 用户提供专用 Chrome 接入并授权测试聊天。浏览器已登录，无需扫码、二次验证或人工操作 DSH 会话。 |
| 结论 | **通过**。收齐证据并复查空闲／0 后继续观察 30 秒，观察结束约为 `01:16`。B 的 DSH 认领和飞书最终答复均仍为一次。 |
| 未验证 | 群聊、帮助卡停止、两条以上排队消息、步骤 6 的竞态分支，以及登录或二次验证交接。本次未核对 DSH Web 界面的轮次渲染，宿主结果由目标会话的实际事件证明。 |

### 其他真实联调场景

在隔离测试聊天准备一个正在运行的飞书轮次和两条可区分的排队消息，分别用命令和帮助卡试验。记录 DSH 版本、入口和卡片设置，观察飞书实际显示的两阶段反馈，再到 DSH 核对目标轮结束以及 B、C 的实际认领与执行顺序。模拟测试的提交次数不能证明真实环境下的执行或送达次数。

#### 同一轮重复停止

在具备可控取消完成和宿主取消调用记录的隔离环境，按[文字停止前置要求](#前置与取证)启动 A。发送第一条 `/stop`，等收到请求回执且宿主仍报告 A 的原轮次开放，再发送第二条。待第二条回复后，记录其等待结束提示和宿主仅有一次指向 A 的取消调用。允许 A 结束后，核对只有第一条命令收到停止确认。如果第二条处理前 A 已结束，本次无法验证同轮重复请求。无法控制结束或记录调用时，将实测记为阻塞。

#### 两条排队消息

按[文字停止步骤 1–2](#操作与判定)启动 A 并排入 B。B 使用会短暂等待再回复的任务，另排入带独立结果标记的 C。仅当 A 仍运行且 `/status` 显示排队 `2` 时停止 A。用 DSH 的会话和轮次记录依次核对 A 用户中止、B 认领和结束、C 认领和结束，每条认领一次。用时间或事件序号确认 A 结束前没有 B、C，B 结束前没有 C。再以原消息的引用分别核对飞书结果，沿用步骤 5 的观察窗口与排队归零判定。

#### 切绑前后的队列查询

在隔离测试聊天先打开 `/help` 并进入有「查看」的页签。绑定 A，按[文字停止步骤 1–2](#操作与判定)让 A 占用该会话并排入 B。保持 B 尚未被认领，用 `/status` 和帮助卡「查看」各查一次。切到空闲会话后，在 A 结束前再次从两个入口查询。两处均应显示新绑定和同聊排队 `1`，文字回复引用命令，卡片回复引用原帮助卡。原卡保留至过期后再点击，核对提示重新发送命令且没有新的状态回复。若 A 已结束或 B 已被认领，更换批次重试。用 DSH 轮次记录确认查询没有新建轮次或发起停止。
