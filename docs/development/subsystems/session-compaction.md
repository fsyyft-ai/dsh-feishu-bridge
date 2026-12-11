<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话历史压缩

[相关教训](../LESSONS.md#session-compaction)

## 职责与边界

飞书用户发送 `/compact`，或点击帮助卡「维护与恢复」页的「压缩」。桥接插件根据发起聊天的会话绑定确定目标，检查目标 Agent 的运行状态，向 DSH 提交斜杠命令并尝试回送结果。DSH 负责实际压缩会话历史。普通消息的提交与当前轮的停止由各自的流程处理。

## 入口与行为

| 入口 | 如何选目标 | 回执与回复位置 |
| --- | --- | --- |
| 文字 `/compact` | 在该聊天的桥接处理队列中轮到命令时，读取当前绑定。命令名识别不区分大小写，发送给宿主时保留提取后文字的大小写及参数间距。 | 表情状态与最终文字都针对命令消息。没有独立的文字开始回执。 |
| `/help` →「维护与恢复」→「压缩」 | 页面显示当时绑定的会话名称。有效回调进入该聊天的桥接处理队列，核对分组、页面版本及页面所示会话 ID 是否与当前绑定相同。解绑后若重新绑定同一会话，原操作者仍可使用有效的旧按钮。仍有效的菜单若核对不符，尝试刷新帮助卡并提示重新确认点击，本次跳过执行。 | 回调先应答「正在处理，请稍候。」再执行无参数的 `/compact`。表情状态和后续文字针对帮助卡消息，结果照常回送时沿用现有卡片和按钮。 |

两种入口共用同一命令。未绑定时提示先选工作区和会话。缺少宿主命令服务时提示无法执行，找不到或无法解析目标 Agent 时按错误处理。目标 Agent 的状态为 `running`，或同一桥接实例已认领这个会话的压缩请求时，回复「未执行：当前会话忙碌，不打断当前任务。」忙碌请求跳过宿主命令、当前轮取消和普通消息队列。

同一聊天仍按桥接队列顺序处理。不同聊天同时请求压缩同一会话时，先进入压缩执行阶段的请求在解析 Agent 前认领会话 ID，后进入的请求收到忙碌反馈。各会话分别认领。宿主调用返回或拒绝且桥接完成会话刷写等处理后释放认领。当计时器发出取消信号时，认领持续到宿主调用结算。

| 结果 | 桥接反馈 |
| --- | --- |
| 完成 | 宿主返回 `result.kind === 'success'` 时使用结果文字，缺少文字时回复「已执行。」桥接仍在运行时设置完成表情状态，默认表情为 `Done`。表情更新按配置尽力执行。 |
| 不可用或失败 | 宿主返回 `undefined` 时提示该命令在本会话不可用。返回非成功结果或抛出错误时，按相应入口回复「处理失败：…」。非成功结果优先使用宿主给出的文字，缺少文字时用「命令执行失败」。跳过、失败和超时都会请求清理该次命令的表情状态，不设置完成表情。 |
| 等待超时 | `compactTimeoutSeconds` 默认 300 秒，允许 0 到 2147483 的整数，0 关闭该定时器。到时通过命令的 `AbortSignal` 请求取消，桥接仍等宿主命令返回或拒绝，回复时机取决于宿主如何处理信号。如果宿主随后仍返回成功，则按成功处理。若走超时分支，回复已请求取消，提示到 DSH 会话查看实际压缩结果。桥接不会自动重跑或提交普通模型请求。 |
| 桥接停止 | 桥接关闭也会向等待中的宿主命令发出中止信号，`compactTimeoutSeconds` 为 0 时同样如此。停止期间的迟到结果不会通过已关闭的桥接回复。这里的停止指桥接生命周期结束。 |

宿主返回可用结果后，桥接在判断结果是否成功前尝试刷写会话。刷写失败会记录日志，宿主报告的成功仍可得到完成反馈。回调应答、会话刷写和飞书实际收到结果各有独立的成功条件。结果回复失败时记录发送错误，帮助卡入口另尝试在同一卡片下发送「命令已处理，结果发送失败。」。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`queueChat()`](../../../src/bridge.ts#L580)、[`switchSession()`](../../../src/bridge.ts#L2100) | 文字压缩和帮助回调与同聊天的会话切换共用桥接队列。待答卡的会话切换也[进入该队列](../../../src/bridge.ts#L373)。 |
| [`handleMessage()`](../../../src/bridge.ts#L596)、[`receiveMessage()`](../../../src/bridge.ts#L624)、[`command()`](../../../src/bridge.ts#L699) | 文字命令进入聊天的桥接处理队列，经过消息过滤和权限检查，再转到宿主命令路径。 |
| [`helpCard()`](../../../src/help-card.ts#L122)、[`explainAction()`](../../../src/help-card.ts#L97)、[`readHelpContext()`](../../../src/bridge.ts#L2292) | 维护页给「压缩」按钮附上页面版本，说明目标名称和忙碌时的行为。 |
| [`handleAction()`](../../../src/bridge.ts#L2569)、[`receiveAction()`](../../../src/bridge.ts#L2613)、[`helpActionTarget()`](../../../src/bridge.ts#L2460)、[`runHelpAction()`](../../../src/bridge.ts#L2506) | 校验菜单，先应答再核对目标。目标变化时刷新，匹配时共用命令逻辑。已应答的后台错误提示通过文字回复帮助卡。 |
| [`runSessionCommand()`](../../../src/bridge.ts#L1090)、[`executeSessionCommand()`](../../../src/bridge.ts#L1105)、[`agentFor()`](../../../src/bridge.ts#L1139)、[`flushSession()`](../../../src/bridge.ts#L1421) | 按会话 ID 认领压缩，再解析 Agent 并检查运行状态。处理宿主结果、会话刷写和表情状态，命令路径退出时释放认领。 |
| [`compactTimeoutSeconds` 配置](../../../src/index.ts#L57)、[`compactTimeoutSeconds()`](../../../src/command-timeout.ts#L8)、[`executeWithCommandTimeout()`](../../../src/command-timeout.ts#L25) | 校验等待时长，将取消信号传给宿主。包装器等待宿主调用返回或拒绝，保留成功结果或报告超时。 |
| [`safeReply()`](../../../src/bridge.ts#L2798) | 记录结果回复的传输错误。桥接停止后拒绝继续发起回复。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| `COMPACT-01` | 绑定会话处于运行中，发送文字 `/compact`，或打开帮助维护页并点击有效的「压缩」。 | 文字反馈引用命令，按钮反馈引用卡片。两者均提示忙碌跳过，无压缩、完成表情、取消或普通提交，当前轮继续。 | [`[COMPACT-01] both busy entries skip execution, cancellation and new model work`](../../../test/bridge/bridge.test.js#L4867)。 | [场景 ⑯ 步骤 2](#场景-⑯需要人工协助忙碌跳过与空闲压缩)。 |
| `COMPACT-02` | 空闲且有可压缩历史的会话可使用宿主命令。发送文字 `/compact`，如宿主支持则另用带参数的文字。分别观察宿主带文字或空文字成功。 | 宿主接收原命令及参数，飞书原命令下收到结果文字或「已执行。」，按配置加完成表情。DSH 历史确实压缩，无普通模型轮。 | [`/compact reports success with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports empty-success with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)。实际历史变化由联调核对。 | [场景 ⑯ 步骤 3](#场景-⑯需要人工协助忙碌跳过与空闲压缩)。 |
| `COMPACT-03` | 卡片启用，真实目标空闲且有可压缩历史。打开「维护与恢复」，点击仍有效的「压缩」。 | 先应答回调，再执行无参 `/compact`，卡片消息接收结果与完成表情。有效按钮仍可在新一次点击时处理。成功反馈沿用原卡，不启动普通轮。 | [`help compact acknowledges before running and reuses the command result and busy feedback`](../../../test/bridge/bridge.test.js#L1898)断言应答先于执行、结果引用、完成表情、原卡不重绘，并复用同一按钮进入忙碌和失败分支。实际历史变化由联调核对。 | [场景 ⑯ 步骤 4](#场景-⑯需要人工协助忙碌跳过与空闲压缩)。 |
| `COMPACT-04` | 打开帮助维护页后解绑、切换到其他会话，或解绑后绑回原会话。另检查旧页签、旧页面版本、其他操作者及菜单过期。 | 目标变化、页签不符或版本过时的点击只刷新并提示重新确认。无权或过期菜单直接拒绝。解绑后绑回原会话时，原操作者仍可从有效的旧按钮执行压缩，结果回到原卡。 | [`help compact acknowledges before running and reuses the command result and busy feedback`](../../../test/bridge/bridge.test.js#L1898)覆盖解绑。[`[COMPACT-04] a changed target, tab or page revision refreshes help without executing compact`](../../../test/bridge/bridge.test.js#L4891)、[`[COMPACT-04] another allowed operator and an expired menu cannot execute or refresh compact`](../../../test/bridge/bridge.test.js#L4925)和 [`[COMPACT-04] an authorized help button still compacts after rebinding the same session`](../../../test/bridge/bridge.test.js#L4945)覆盖其余分支。 | [其他真实联调场景，步骤 1](#其他真实联调场景)。 |
| `COMPACT-05` | 文本执行时未绑定、宿主缺少斜杠命令服务、或没有可获取的目标 Agent。 | 原命令收到相应提示或错误，无宿主执行、刷写、完成表情和普通提交。 | [`/compact reports unbound with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports no-service with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports no-agent with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)。 | [其他真实联调场景，步骤 2](#其他真实联调场景)。 |
| `COMPACT-06` | 已绑定空闲会话，宿主返回 `undefined`、返回带错误文字或空结果，或抛出执行异常。 | 分别提示在会话中不可用、反馈宿主错误或默认执行失败。清理处理表情，无完成表情及普通 `prompt`。帮助入口的反馈仍在帮助卡消息下。 | [`/compact reports unknown with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports failed with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports empty-result with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`help compact acknowledges before running and reuses the command result and busy feedback`](../../../test/bridge/bridge.test.js#L1898)、[`[COMPACT-06] text compact reports a Host throw and removes its processing reaction`](../../../test/bridge/bridge.test.js#L4972)、[`[COMPACT-06] help compact reports a Host throw and removes its processing reaction`](../../../test/bridge/bridge.test.js#L4972)。 | [其他真实联调场景，步骤 2](#其他真实联调场景)。 |
| `COMPACT-07` | 宿主分别返回成功或失败，但会话刷写失败。 | 桥接先尝试刷写，再回复宿主报告的成功或失败。成功结果仍尝试完成表情。刷写失败有诊断记录。 | [`[COMPACT-07] logs command flush failures while retaining successful and failed Host outcomes`](../../../test/bridge/bridge.test.js#L5011)。 | [其他真实联调场景，步骤 3](#其他真实联调场景)。 |
| `COMPACT-08` | 宿主长时间未返回，开启压缩等待时限。分别令宿主中止、继续等待，或在收到取消信号后返回成功。 | 超时请求取消并等待宿主返回，无重跑和普通模型任务。非成功时提示到 DSH 查看结果，无完成表情。迟到成功沿用成功回复与完成表情。 | [`/compact timeout cancels waiting without a Done or model rerun`](../../../test/bridge/bridge.test.js#L2354)、[`compact cancellation preserves the timeout reason unless the result succeeded`](../../../test/helpers/command-timeout.test.js#L51)、[`[COMPACT-08] timeout requests cancellation and waits for the Host to settle`](../../../test/helpers/command-timeout.test.js#L100)、[`[COMPACT-08] a successful Host result after timeout still reaches Feishu once`](../../../test/bridge/bridge.test.js#L5042)。 | [其他真实联调场景，步骤 4](#其他真实联调场景)。 |
| `COMPACT-09` | 文字或帮助卡压缩等待中停止桥接，含压缩超时定时器关闭的配置。宿主可响应取消或延后返回成功。 | 在途调用收到中止，停止后没有迟到回复、完成表情或普通模型轮。 | [`/compact stop cancels waiting without a Done or model rerun`](../../../test/bridge/bridge.test.js#L2354)、[`stopping during help compact suppresses the late command reply`](../../../test/bridge/bridge.test.js#L1950)、[`lifecycle stop cancels waits with and without a timer, including pre-abort`](../../../test/helpers/command-timeout.test.js#L69)、[`[COMPACT-09] text compact suppresses a successful result returned after bridge shutdown begins`](../../../test/bridge/bridge.test.js#L5076)、[`[COMPACT-09] help compact suppresses a successful result returned after bridge shutdown begins`](../../../test/bridge/bridge.test.js#L5076)。 | [其他真实联调场景，步骤 4](#其他真实联调场景)。 |
| `COMPACT-10` | 设置 `compactTimeoutSeconds` 的缺省、上下限和无效值。输入带参数和大小写变体的文字命令，对照其他斜杠命令的包装器时限。 | 默认 300 秒，合法范围为 0–2147483 的整数，0 不启动压缩定时器。大小写变体采用相同规则，宿主收到保留命令大小写和参数间距的文字。其他命令保留 120 秒时限。 | [`validates integer seconds and uses the default and timer-safe upper bound`](../../../test/helpers/command-timeout.test.js#L43)、[`ordinary commands retain a 120 second timeout and successful waits detach listeners`](../../../test/helpers/command-timeout.test.js#L84)、[`[COMPACT-10] zero disables the compact timer while a positive override is used and cleaned up`](../../../test/helpers/command-timeout.test.js#L127)、[`[COMPACT-10] the bridge preserves case and parameter spacing on the text command`](../../../test/bridge/bridge.test.js#L5104)。Web 保存证据见 [CONFIG-03](bridge-configuration.md#业务测试矩阵)。 | 不适用：整数范围和包装器选择属于本地设置及计时契约。飞书命令入口、实际取消和历史变化见 `COMPACT-02`、`COMPACT-03`、`COMPACT-08`。 |
| `COMPACT-11` | 在同聊天依次发送会话切换、`/compact`、`/status`。另让两个聊天通过文字和帮助卡同时压缩同一会话，并在第三个聊天压缩另一会话。 | 同聊天的压缩选中切换后的会话，`/status` 等压缩结果回复后处理。跨聊天争用同一会话时，先认领的请求执行，后到的入口收到忙碌回复。其他会话可独立压缩，失败或取消结算后可重试，无普通模型轮。 | [`[COMPACT-11] compact resolves the new binding after queued switching and holds later commands`](../../../test/bridge/bridge.test.js#L5127)、[`[COMPACT-11] text and help arbitrate by session before Host resolution and release on failure`](../../../test/bridge/bridge.test.js#L5170)、[`[COMPACT-11] a cancelled help compact stays busy until the Host settles and then allows retry`](../../../test/bridge/bridge.test.js#L5231)。 | [其他真实联调场景，步骤 5 和 6](#其他真实联调场景)。 |
| `COMPACT-12` | 文字或帮助卡压缩已在宿主成功并刷写，飞书传输拒绝结果回复。 | 活动日志记录回复失败，帮助入口另向原卡尝试反馈发送失败。宿主命令和刷写各执行一次，无普通模型轮。 | [`[COMPACT-12] text compact logs Feishu reply failure without repeating the successful Host command`](../../../test/bridge/bridge.test.js#L5269)、[`[COMPACT-12] help compact logs Feishu reply failure without repeating the successful Host command`](../../../test/bridge/bridge.test.js#L5269)。 | [其他真实联调场景，步骤 3](#其他真实联调场景)。 |

### 自动化断言

以下用例使用模拟宿主和飞书传输。按编号复跑请见[开发与验收规范](../README.md#按场景运行自动化测试)。真实历史变化使用后文的联调步骤核对。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`/compact reports busy with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 把已绑定 Agent 设为 `running`，发送 `/compact detail`。 | 命令回复包含「会话忙碌」。宿主 `commands.execute`、会话刷写和普通 `prompt` 均未调用，消息无 `Done`。 |
| [`/compact reports success with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports empty-success with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 空闲时发送 `/compact detail`，令宿主分别返回带文字及无文字的成功结果，并模拟刷写拒绝。无文字分支通过 `fileUploads.resolveAgent` 获取 Agent。 | 两种情况都向绑定的 Agent 提交原命令一次，参数数组为空，调用时信号未中止。分别回复「压缩完成」和「已执行」，各尝试刷写一次，有 `Done`，没有普通 `prompt`。 |
| [`/compact reports unknown with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports failed with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317)、[`/compact reports empty-result with the correct reaction lifecycle`](../../../test/bridge/bridge.test.js#L2317) | 同样发送 `/compact detail`，让宿主分别返回 `undefined`、带错误文字的结果和空对象。 | 分别显示不可用、宿主错误文字和「命令执行失败」。每种只调用一次宿主命令，无 `Done` 或普通 `prompt`。仅 `undefined` 分支未调用刷写。 |
| [`help compact acknowledges before running and reuses the command result and busy feedback`](../../../test/bridge/bridge.test.js#L1898) | 打开维护页并点击压缩按钮，用可手动解除的等待控制宿主返回。随后复用该按钮，依次模拟忙碌、失败和解绑。 | 回调收到信息提示时宿主尚未开始。等待解除后帮助卡消息收到「压缩完成」且有 `Done`。忙碌点击不开始执行，且成功和忙碌均未追加卡片更新。失败回复在卡片消息下，解绑后旧按钮只刷新并提示重新确认。没有普通 `prompt`，最初的 `/help` 消息无文字回复。 |
| [`/compact timeout cancels waiting without a Done or model rerun`](../../../test/bridge/bridge.test.js#L2354)、[`/compact stop cancels waiting without a Done or model rerun`](../../../test/bridge/bridge.test.js#L2354) | 用模拟宿主把命令挂起，等它收到信号后，分别将模拟时钟推进 1000 毫秒，或在超时配置为 0 时停止桥接。 | 两种信号都中止，均无 `Done` 或普通 `prompt`。超时回复要求到 DSH 查看结果，停止分支没有文字回复。 |
| [`stopping during help compact suppresses the late command reply`](../../../test/bridge/bridge.test.js#L1950) | 点击压缩并收到信息提示，等模拟宿主接到活动信号后停止桥接。 | 信号中止，帮助卡消息无迟到文字回复或 `Done`。 |
| [`compact cancellation preserves the timeout reason unless the result succeeded`](../../../test/helpers/command-timeout.test.js#L51) | 手动触发捕获的定时器，让等待中的宿主分别拒绝或返回不同结果。 | 非成功结果保留 `CompactWaitTimeout`，一轮只调用一次宿主命令，结束后没有残留定时器。宿主在信号中止后仍返回成功时，原成功结果保留。 |
| [`[COMPACT-01] both busy entries skip execution, cancellation and new model work`](../../../test/bridge/bridge.test.js#L4867) | 在同一运行轮中通过文字和帮助卡发起压缩。 | 分别回复原入口，两个入口无完成表情，宿主命令、取消、刷写及普通 `prompt` 调用均为零，状态仍报告运行中且队列为 0。 |
| [`[COMPACT-04] a changed target, tab or page revision refreshes help without executing compact`](../../../test/bridge/bridge.test.js#L4891) 及 [`[COMPACT-04] another allowed operator and an expired menu cannot execute or refresh compact`](../../../test/bridge/bridge.test.js#L4925) | 提交旧页签或旧版本的压缩按钮，再改绑至第二会话并重用按钮。另以获授权的其他操作者及超过十分钟的菜单回调。 | 三个过时页面分支各刷新一次并要求重新确认，改绑后显示第二会话。其他操作者及过期菜单直接收到错误回执。所有分支均未执行压缩。 |
| [`[COMPACT-04] an authorized help button still compacts after rebinding the same session`](../../../test/bridge/bridge.test.js#L4945) | 打开维护卡，用文字命令解绑再绑回原会话，由原操作者点击原按钮。 | 宿主收到原会话的压缩命令一次，原帮助卡收到结果和完成表情，期间未重画原卡或提交普通模型请求。 |
| [`logs command rejection and keeps the next command operational`](../../../test/bridge/bridge.test.js#L2997)、[`[COMPACT-06] text compact reports a Host throw and removes its processing reaction`](../../../test/bridge/bridge.test.js#L4972)、[`[COMPACT-06] help compact reports a Host throw and removes its processing reaction`](../../../test/bridge/bridge.test.js#L4972) | 宿主拒绝文字命令或帮助卡压缩。模拟非 `Error` 拒绝，以及在处理表情出现后抛出 `Error`。 | 原消息或卡片收到错误。双入口抛出分支删除各自的处理表情回执，无完成表情、刷写或普通提交。非 `Error` 拒绝后仍可执行 `/help`。 |
| [`[COMPACT-07] logs command flush failures while retaining successful and failed Host outcomes`](../../../test/bridge/bridge.test.js#L5011) | 成功与失败结果都让宿主刷写抛错。 | 每次先执行、再刷写、最后回复。诊断行包含对应会话、`command-flush` 与 `SESSION_FLUSH_FAILED`，仅成功结果出现完成表情。 |
| [`[COMPACT-08] timeout requests cancellation and waits for the Host to settle`](../../../test/helpers/command-timeout.test.js#L100) 及 [`[COMPACT-08] a successful Host result after timeout still reaches Feishu once`](../../../test/bridge/bridge.test.js#L5042) | 让宿主收到取消信号后继续等待，再分别返回错误或成功。 | 计时器先中止信号，宿主结算前包装器仍等待，桥接不提前回复或刷写。结算为错误时保留原超时异常，桥接成功分支刷写一次、回复一次并发出一次完成表情。 |
| [`[COMPACT-09] text compact suppresses a successful result returned after bridge shutdown begins`](../../../test/bridge/bridge.test.js#L5076)、[`[COMPACT-09] help compact suppresses a successful result returned after bridge shutdown begins`](../../../test/bridge/bridge.test.js#L5076) | 在两种入口的宿主执行等待中关闭桥接，释放等待后模拟宿主仍返回成功。 | 宿主收到中止，关闭期间无成功回复、完成表情或普通 `prompt`。 |
| [`[COMPACT-10] the bridge preserves case and parameter spacing on the text command`](../../../test/bridge/bridge.test.js#L5104) 及 [`[COMPACT-10] zero disables the compact timer while a positive override is used and cleaned up`](../../../test/helpers/command-timeout.test.js#L127) | 发送混合大小写、带连续空格的压缩命令，并用可控时钟执行 0 秒和 2 秒两种配置。 | 宿主收到相同命令字符串，空成功回退至「已执行。」并使用配置表情。0 秒无计时器，正值绑定对应计时器，成功返回后清除计时器及生命周期监听。 |
| [`[COMPACT-11] compact resolves the new binding after queued switching and holds later commands`](../../../test/bridge/bridge.test.js#L5127) | 手动控制会话列表查询与压缩完成，依次提交切换、压缩和状态查询。 | 压缩拿到新会话 Agent，据原入口依次回复切换、压缩和状态。 |
| [`[COMPACT-11] text and help arbitrate by session before Host resolution and release on failure`](../../../test/bridge/bridge.test.js#L5170) 和 [`[COMPACT-11] a cancelled help compact stays busy until the Host settles and then allows retry`](../../../test/bridge/bridge.test.js#L5231) | 挂起先到请求的 Agent 解析或宿主命令，通过另一聊天的文字和帮助卡请求同一会话，并用第三个聊天请求不同会话。另在帮助压缩收到取消信号后推迟宿主结算。 | 同一会话的后到入口收到忙碌反馈，其他会话可立即压缩。取消信号发出后、宿主结算前仍提示忙碌。宿主失败或响应取消后，新请求可再次执行。 |
| [`[COMPACT-12] text compact logs Feishu reply failure without repeating the successful Host command`](../../../test/bridge/bridge.test.js#L5269)、[`[COMPACT-12] help compact logs Feishu reply failure without repeating the successful Host command`](../../../test/bridge/bridge.test.js#L5269) | 宿主成功并刷写后让飞书拒绝结果回复。 | 日志包含原入口消息 ID 及飞书错误码，宿主命令和刷写各一次。帮助入口的发送失败提示在原卡下成功回复。 |

#### 离线验证记录

在基线 `836a3d988eafe2d796a2de068b9a218435c30a39` 的工作树使用构建产物复跑。以下命令覆盖新增压缩编号和既有压缩、共享菜单、配置断言，通过 36 项，失败、跳过和待办均为 0。

```bash
node --test \
  --test-name-pattern='^\[COMPACT-|^/compact |^help compact |^stopping during help compact|^logs command rejection|^validates integer seconds|^compact cancellation|^lifecycle stop cancels waits|^ordinary commands retain|^navigation tokens bind|^form defaults, Host overrides|^validates both inclusive integer ranges' \
  test/bridge/bridge.test.js test/helpers/command-timeout.test.js \
  test/helpers/navigation.test.js test/client.test.js
```

分别在隔离副本移除帮助压缩的目标比较，以及取消后成功结果的保留规则。两次均编译通过，`COMPACT-04`、`COMPACT-08` 各出现一个预期断言失败。恢复后，两个编号下的四条用例全部通过。

基于 `8c0fd7660d6e37f9dd044de4edf5263e003c48cb` 在两个隔离副本运行相同的 `COMPACT-04` 和 `COMPACT-11` 用例。基线通过 4 条，失败 2 条。先到请求仍在解析 Agent 时，后一张帮助卡收到「压缩完成」。先到的帮助卡已超时且宿主调用未结算时，后到的文字请求收到「重试压缩完成」。两处均应回复忙碌。绑回原会话的旧按钮用例在基线已通过。

添加会话认领后，`npm run test:scenario -- COMPACT-04 test/bridge/bridge.test.js` 和 `npm run test:scenario -- COMPACT-11 test/bridge/bridge.test.js` 各通过 3 条，失败、跳过和待办均为 0。本次证据来自模拟宿主和飞书传输，真实联调步骤 1 的重绑分项与步骤 6 尚需验证。

### 场景 ⑯（需要人工协助）：忙碌跳过与空闲压缩

忙碌跳过可直接从飞书测试。当前 profile 未启用压缩命令和后端时，空闲压缩成功分支需要用户提供已启用两者的隔离测试环境，或明确授权临时调整测试 profile。

1. 按[共用联调指南](../feishu-integration-testing.md)确认运行构建、原绑定、卡片和完成表情设置。使用已登录且获授权的测试私聊，优先复用可丢弃的独立 `开发自动测试-` 会话。用 `/status` 确认绑定、空闲和队列为 0，并确认可只读查看该会话的轮次与压缩记录。卡片未开启时，帮助卡分项记为阻塞。没有可丢弃且有可压缩历史的会话时，两项空闲成功分项记为阻塞。
2. **忙碌分项。** 先打开帮助维护页，确认卡片所示会话。确认目标会话可以无审批地运行无害等待，再发一条普通消息，例如 `COMPACT-<批次>-A。执行 sleep 60，等待结束后回复同一测试标记。`。用 DSH 事件确认 A 已运行，用 `/status` 确认忙碌。A 仍运行时发送文字 `/compact` 并点击已打开的帮助卡「压缩」。分别核对原命令和原帮助卡下的忙碌跳过回复，两个入口均无新增完成表情。DSH 的 A 轮正常结束，期间无压缩、取消或新增普通轮，队列保持为 0。若等待提前结束，确认空闲后更换合成批次标记重试。无法稳定覆盖的分项记为阻塞。
3. **文字成功分项。** 确认绑定的是可丢弃且仍有可压缩历史的空闲会话，记录 DSH 压缩记录或会话历史的基线。发送 `/compact`。如目标宿主明确支持参数，另用有可压缩历史的会话发送宿主语法允许的带参命令，保留 DSH 的参数接收证据。核对宿主成功文字或「已执行。」回复到原命令，按当前配置检查完成表情（默认 `Done`）。在 DSH 核对该次操作实际压缩了历史，以及命令期间没有新模型轮次。宿主仅能产生一种成功文案时，分别记录观测到的文案和缺少触发条件的另一分支。若只能看见飞书成功回执，宿主实际压缩断言记为阻塞。
4. **帮助卡成功分项。** 复用仍有可压缩历史的可丢弃会话，或切到另一满足条件的测试会话。必要时先通过飞书普通消息生成合成历史，等相关轮次结束后再测试。发送 `/help`，打开「维护与恢复」，确认卡片所示会话，点击一次「压缩」。核对「正在处理，请稍候。」及结果回复到帮助卡消息，完成表情也在该卡，卡片消息、页签和按钮保持原状。按文字分项的 DSH 取证方式确认实际压缩与无新模型轮。在同一卡片、同一绑定仍有效且又有可压缩历史时，再点击原按钮一次，并核对第二次请求的两端结果。如条件不足，分别记下宿主回执和阻塞的分项。
5. 会话已空闲且无排队后恢复原绑定。全程在飞书操作，从 DSH 只读核对。压缩结果不明时先核对宿主记录，再决定是否重试。

### 真实联调记录

DSH `0.3.0-rc.1` 与飞书桥 `0.1.8-pre.r002`，在飞书 Web 测试私聊使用专用测试会话。忙碌分项以等待轮认领为 `00:00`。运行中发送文字 `/compact`，原命令收到「未执行：当前会话忙碌，不打断当前任务。」原轮于 `01:05.263` 正常结束，DSH 无额外轮次或压缩记录。

等待轮结束后分别发送文字 `/compact` 和点击帮助维护卡「压缩」。原命令和原帮助卡旁都收到「`/compact` 在这个会话里不可用。」两次都无新的宿主轮次或压缩记录，未观察到完成表情。本次覆盖了忙碌和空闲不可用分支。实际压缩成功、宿主历史变化和成功表情需要支持该命令的会话复验。

补测了文字解绑后点击仍有效的帮助卡「压缩」。飞书提示重新确认，随后通过会话列表恢复原绑定。

#### 场景 ⑯（需要人工协助）：宿主压缩能力补测

当时对桌面测试 profile 做了只读运行时检查。压缩命令 `@deepseek-ai/dsh-command-compact` 和压缩后端 `@deepseek-ai/dsh-compaction-basic` 的挂载条目均为 `inactive`。该结果与此前飞书文字、帮助卡两个入口的「在这个会话里不可用」一致。测试期间保留了当时的 profile 设置。文字和帮助卡的实际压缩成功仍需在已启用命令及后端的测试 profile 验证。

### 其他真实联调场景

1. **帮助卡目标和有效期。** 在有两个可丢弃会话的隔离聊天打开维护页。分别完成解绑、切换至不同会话后点击旧「压缩」。核对帮助卡刷新并提示重新确认，在两个 DSH 会话中均无由本次点击触发的压缩。另打开维护页，解绑并绑回原会话，由原操作者在有效期内点击原按钮，核对原卡收到结果和完成表情，并确认 DSH 在原会话记录本次压缩。再由另一个获授权测试账号尝试有效按钮，以及原发起人在菜单过期后尝试按钮。核对回调拒绝、原卡无更新以及两个会话均无新增压缩。真实页面无法发出旧页签或旧版本按钮回调时，保留自动化证据。
2. **入口不可执行和宿主失败。** 分别使用未绑定的测试聊天、缺少斜杠命令服务的宿主，以及无法取得目标 Agent 的测试环境发送文字 `/compact`，核对原消息下对应提示、无完成表情和无 DSH 压缩记录。已有绑定但宿主命令不可用时，再从帮助入口验证回复位置。可控测试宿主若能返回带文案失败、缺失错误文案或抛出异常，分别核对原命令或卡片下的结果及处理表情清理。记录每个环境对应的可触发分支。
3. **刷写失败和投递失败。** 需要隔离测试环境能单独控制宿主刷写或飞书回复。前者分别让宿主报告成功和失败，同时注入刷写故障，核对原回复内容、完成表情与活动日志 `command-flush`。后者仅拒绝一次结果回复，核对宿主只有一次执行和刷写，活动日志出现 `reply-failed`，帮助入口在原卡下尝试提示发送失败。
4. **超时和停止。** 用可受控延迟的测试宿主等待压缩。开启短时限，分别使宿主在收到取消后终止、继续并返回成功，核对飞书反馈和 DSH 最终历史。另用文字与帮助入口发起压缩，在宿主接到调用后关闭隔离桥接，分别观察接受取消或延后返回的分支。核对宿主接到中止，关闭后无迟到回复或完成表情，重启后按原记录核对历史是否变化。
5. **同聊天处理次序。** 在隔离环境控制同聊天会话列表查询和压缩调用的完成时机。先发切换会话，再发送压缩和后续的普通 `/status` 命令。释放查询后在 DSH 核对压缩针对切换完成后的会话，释放压缩后观察飞书依次收到压缩结果和状态回复。需要能提供受控宿主等待窗口的测试环境。
6. **跨聊天同时压缩。** 需要两个获授权测试聊天绑定同一可丢弃会话，第三个测试聊天绑定另一会话，以及能控制压缩完成时机的测试宿主。第一聊天发文字压缩并保持宿主调用等待。第二聊天点已打开的维护卡「压缩」，原卡应收到忙碌提示且没有完成表情，DSH 中同一会话只有一次压缩调用。第一调用未释放前，在第三聊天发起压缩，核对另一会话独立完成。重复验证宿主抛错及收到取消信号后的结算，核对结算后第二聊天可重新发起压缩。
