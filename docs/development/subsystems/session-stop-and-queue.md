<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话停止与消息队列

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

## 如何验证

以下用例使用模拟宿主和飞书传输。带事件顺序的断言用于判断桥接是否提交请求及发出回复。

| 测试用例 | 前置条件与输入事件 | 关键断言 |
| --- | --- | --- |
| [`/stop cancels the currently bound session and keeps queued Feishu messages`](../../../test/bridge/stop-command.test.js#L127) | 宿主认领 A 的第 1 轮，B、C 在桥接队列。先发送 `/stop`，再注入第 1 轮的用户中止事件。随后让宿主认领 B，并注入第 2 轮的完成事件。 | 取消调用只指向 A，且只调用一次。在第 1 轮结束前，`prompt` 调用总数仍是 1。第 1 轮结束后变为 2，新增 B；B 的轮次结束后变为 3，新增 C。在该测试的观察窗口内，B、C 各提交一次且都提交给 A。原消息得到停止反馈，归档状态为「处理未完成」，且无 `Done`。 |
| [`/stop leaves an idle bound session alone even when another session is running`](../../../test/bridge/stop-command.test.js#L119) | A 已绑定但空闲，另一个会话运行中。发送 `/stop`。 | 回复当前会话空闲，`cancel` 和 `prompt` 均未调用。 |
| [`/stop acknowledges the cancellation request without claiming the turn has ended`](../../../test/bridge/stop-command.test.js#L205) | A 第 1 轮运行中，发送两次 `/stop`。依次注入另一会话的第 1 轮、A 的第 2 轮和最终匹配的 A 第 1 轮用户中止事件。 | 首次仅回已请求并保留队列，第二次提示等待，取消仍只有一次。前两个结束事件未追加停止确认，匹配事件才追加，本案例没有新 `prompt`。 |
| [`Help stop bypasses a blocked prompt and reports confirmation on the card`](../../../test/bridge/stop-command.test.js#L405) | 普通 `prompt` 被阻塞，点帮助卡「停止」，再注入匹配的用户中止事件。 | 卡片先应答回调，随后才取消 A。帮助卡消息收到请求回执及停止确认。 |
| [`a new Feishu message wakes an unclaimed inbox after /stop cancels a desktop turn`](../../../test/bridge/stop-command.test.js#L165) | 桌面轮次运行，宿主有一条未认领消息，桥接另排一条。先停止桌面轮并注入结束事件，再发送新消息。 | 桌面轮结束时仍只有原先一次 `prompt` 调用。新消息唤醒后，先提交桥接队首，再在相关轮次结束后提交新消息。 |
| [`/stop does not report a naturally completed turn as stopped`](../../../test/bridge/stop-command.test.js#L340) | 发出停止请求，匹配轮次的结束原因为 `completed`。 | 宿主收到取消请求，停止入口未收到「已停止」或「停止成功」。 |

**真实 DSH／飞书联调（未验证）**。在隔离测试聊天准备一个正在运行的飞书轮次和两条可区分的排队消息，分别用命令和帮助卡试验。记录 DSH 版本、入口和卡片设置，观察飞书实际显示的两阶段反馈，再到 DSH 核对目标轮结束以及 B、C 的实际认领与执行顺序。模拟测试的提交次数不能证明真实环境下的执行或送达次数。
