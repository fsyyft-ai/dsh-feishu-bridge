<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话历史压缩

## 职责与边界

飞书用户发送 `/compact`，或点击帮助卡「维护与恢复」页的「压缩」。桥接插件根据发起聊天的会话绑定确定目标，检查目标 Agent 的运行状态，向 DSH 提交斜杠命令并尝试回送结果。DSH 负责实际压缩会话历史。普通消息的提交与当前轮的停止由各自的流程处理。

## 入口与行为

| 入口 | 如何选目标 | 回执与回复位置 |
| --- | --- | --- |
| 文字 `/compact` | 在该聊天的桥接处理队列中轮到命令时，读取当前绑定。命令名识别不区分大小写，提交给宿主的命令文字保留参数。 | 表情状态与最终文字都针对命令消息。没有独立的文字开始回执。 |
| `/help` →「维护与恢复」→「压缩」 | 页面显示当时绑定的会话名称。有效回调进入该聊天的桥接处理队列，核对分组、页面版本及页面所示会话 ID 是否与当前绑定相同。压缩分支仅按会话 ID 比较目标，未比较绑定版本。仍有效的菜单若核对不符，尝试刷新帮助卡并提示重新确认点击，本次跳过执行。 | 回调先应答「正在处理，请稍候。」再执行无参数的 `/compact`。表情状态和后续文字针对帮助卡消息，结果照常回送时沿用现有卡片和按钮。 |

两种入口共用同一命令。未绑定时提示先选工作区和会话。缺少宿主命令服务时提示无法执行，找不到或无法解析目标 Agent 时按错误处理。只有目标 Agent 的状态为 `running` 时才走忙碌分支，回复「未执行：当前会话忙碌，不打断当前任务。」该分支不调用宿主命令，不请求停止当前轮，也不把压缩加入普通消息的待派发队列。这是执行前的状态检查，代码未取得会话运行锁。

| 结果 | 桥接反馈 |
| --- | --- |
| 完成 | 宿主返回 `result.kind === 'success'` 时使用结果文字，缺少文字时回复「已执行。」桥接仍在运行时设置完成表情状态，默认表情为 `Done`。表情更新按配置尽力执行。 |
| 不可用或失败 | 宿主返回 `undefined` 时提示该命令在本会话不可用。返回非成功结果或抛出错误时，按相应入口回复「处理失败：…」。非成功结果优先使用宿主给出的文字，缺少文字时用「命令执行失败」。跳过、失败和超时都会请求清理该次命令的表情状态，不设置完成表情。 |
| 等待超时 | `compactTimeoutSeconds` 默认 300 秒，允许 0 到 2147483 的整数，0 关闭该定时器。到时通过命令的 `AbortSignal` 请求取消，桥接仍等宿主命令返回或拒绝，回复时机取决于宿主如何处理信号。如果宿主随后仍返回成功，则按成功处理。若走超时分支，回复已请求取消，提示到 DSH 会话查看实际压缩结果。桥接不会自动重跑或提交普通模型请求。 |
| 桥接停止 | 桥接关闭也会向等待中的宿主命令发出中止信号，`compactTimeoutSeconds` 为 0 时同样如此。停止期间的迟到结果不会通过已关闭的桥接回复。这里的停止指桥接生命周期结束。 |

宿主返回可用结果后，桥接在判断结果是否成功前尝试刷写会话。刷写失败会记录日志，宿主报告的成功仍可得到完成反馈。回调应答、会话刷写和飞书实际收到结果各有独立的成功条件。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`handleMessage()`](../../../src/bridge.ts#L588)、[`receiveMessage()`](../../../src/bridge.ts#L616)、[`command()`](../../../src/bridge.ts#L691) | 文字命令进入聊天的桥接处理队列，经过消息过滤和权限检查，再转到宿主命令路径。 |
| [`helpCard()`](../../../src/help-card.ts#L122)、[`explainAction()`](../../../src/help-card.ts#L97)、[`readHelpContext()`](../../../src/bridge.ts#L2194) | 维护页给「压缩」按钮附上页面版本，说明目标名称和忙碌时的行为。 |
| [`handleAction()`](../../../src/bridge.ts#L2464)、[`receiveAction()`](../../../src/bridge.ts#L2508)、[`helpActionTarget()`](../../../src/bridge.ts#L2355)、[`runHelpAction()`](../../../src/bridge.ts#L2401) | 校验菜单，先应答再核对目标。目标变化时刷新，匹配时共用命令逻辑。已应答的后台错误提示通过文字回复帮助卡。 |
| [`runSessionCommand()`](../../../src/bridge.ts#L1060)、[`executeSessionCommand()`](../../../src/bridge.ts#L1075)、[`agentFor()`](../../../src/bridge.ts#L1101)、[`flushSession()`](../../../src/bridge.ts#L1383) | 解析当前绑定的 Agent，执行前检查忙碌状态，处理宿主结果、会话刷写与表情状态。 |
| [`compactTimeoutSeconds` 配置](../../../src/index.ts#L57)、[`compactTimeoutSeconds()`](../../../src/command-timeout.ts#L8)、[`executeWithCommandTimeout()`](../../../src/command-timeout.ts#L25) | 校验等待时长，将取消信号传给宿主。包装器等待宿主调用返回或拒绝，保留成功结果或报告超时。 |

## 如何验证

以下用例使用模拟宿主和飞书传输。本次按源码核对测试动作和断言。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`/compact reports busy with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 把已绑定 Agent 设为 `running`，发送 `/compact detail`。 | 命令回复包含「会话忙碌」。宿主 `commands.execute`、会话刷写和普通 `prompt` 均未调用，消息无 `Done`。 |
| [`/compact reports success with the correct reaction lifecycle` 与 `/compact reports empty-success with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 空闲时发送 `/compact detail`，令宿主分别返回带文字及无文字的成功结果，并模拟刷写拒绝。无文字分支通过 `fileUploads.resolveAgent` 获取 Agent。 | 两种情况都向绑定的 Agent 提交原命令一次，参数数组为空，调用时信号未中止。分别回复「压缩完成」和「已执行」，各尝试刷写一次，有 `Done`，没有普通 `prompt`。 |
| [`/compact reports unknown with the correct reaction lifecycle`、`/compact reports failed with the correct reaction lifecycle` 与 `/compact reports empty-result with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 同样发送 `/compact detail`，让宿主分别返回 `undefined`、带错误文字的结果和空对象。 | 分别显示不可用、宿主错误文字和「命令执行失败」。每种只调用一次宿主命令，无 `Done` 或普通 `prompt`。仅 `undefined` 分支未调用刷写。 |
| [`help compact acknowledges before running and reuses the command result and busy feedback`](../../../test/bridge/bridge.test.js#L1898) | 打开维护页并点击压缩按钮，用可手动解除的等待控制宿主返回。随后复用该按钮，依次模拟忙碌、失败和解绑。 | 回调收到信息提示时宿主尚未开始。等待解除后帮助卡消息收到「压缩完成」且有 `Done`。忙碌点击不开始执行，且成功和忙碌均未追加卡片更新。失败回复在卡片消息下，解绑后旧按钮只刷新并提示重新确认。没有普通 `prompt`，最初的 `/help` 消息无文字回复。 |
| [`/compact timeout cancels waiting without a Done or model rerun` 与 `/compact stop cancels waiting without a Done or model rerun`](../../../test/bridge/bridge.test.js#L2354) | 用模拟宿主把命令挂起，等它收到信号后，分别将模拟时钟推进 1000 毫秒，或在超时配置为 0 时停止桥接。 | 两种信号都中止，均无 `Done` 或普通 `prompt`。超时回复要求到 DSH 查看结果，停止分支没有文字回复。 |
| [`stopping during help compact suppresses the late command reply`](../../../test/bridge/bridge.test.js#L1950) | 点击压缩并收到信息提示，等模拟宿主接到活动信号后停止桥接。 | 信号中止，帮助卡消息无迟到文字回复或 `Done`。 |
| [`compact cancellation preserves the timeout reason unless the result succeeded`](../../../test/helpers/command-timeout.test.js#L51) | 手动触发捕获的定时器，让等待中的宿主分别拒绝或返回不同结果。 | 非成功结果保留 `CompactWaitTimeout`，一轮只调用一次宿主命令，结束后没有残留定时器。宿主在信号中止后仍返回成功时，原成功结果保留。 |

**真实 DSH／飞书联调（未验证）**。在隔离测试聊天绑定一个可丢弃的 DSH 会话，分别发送文字命令和点击帮助卡按钮。记录 DSH 版本和卡片设置，观察回调提示、文字回复所在消息及完成表情，再到 DSH 核对会话历史是否实际压缩。另在运行中的测试会话中触发压缩并观察当前轮继续，解绑后点击旧卡片并观察刷新与重新确认提示。若能触发超时，分别记录飞书的取消等待提示和 DSH 中最终的压缩结果。
