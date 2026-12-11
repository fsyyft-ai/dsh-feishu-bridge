<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 工具权限审批

## 职责与边界

桥接把 DSH 原会话中符合路由条件的工具权限请求私发给原飞书任务的发起人。飞书卡片提供「允许本次」和「拒绝」，也可在 DSH 原会话决定。结算结果返回当前宿主权限请求，任务继续按原路径处理并回复原消息。[计划评审](session-questions.md#计划评审)的批准、继续规划与关闭由宿主提问接口和关注关系驱动。

## 入口与行为

### 哪些轮次会发给谁

- 飞书消息被宿主认领后，桥接通过原请求 ID 记录该轮归属。仅该轮确属原飞书任务、归属有效且发起人仍在 `allowOpenIds` 时，审批才可对外通知。卡片和文字均以 `open_id` 投递给原发送者。群里发起的任务同样私发给原发送者。关注者、同群成员和仅绑定该会话的其他用户没有由此取得权限。
- 原飞书任务创建或恢复目标后，宿主认领同一个目标的续轮，并让该轮带上原任务归属时，审批仍可发给原发起人。普通桌面轮、其他目标的续轮、混入了外部指令而失去明确归属的轮次，以及已经结束的轮次无此审批路由。仅沿用结果回传位置不足以取得审批路由。

### 卡片和文字路径

| 入口 | 收件和处理 |
| --- | --- |
| 启用 `enableFeishuCard` 且接到符合条件的实时 `approval/request` | 在原发起人私聊发送「DSH 请求工具权限」，并与 DSH 原生审批并行等待。卡片可展示会话、工作区、工具、可用的操作摘要和执行目录、经处理的原因。按钮只作用于本次请求。 |
| 关闭卡片，宿主发布 `approval/asked` 且确认仍有审批待处理 | 走文字通知，提示到 DSH 原会话查看。正文可带安全会话 ID 的末 12 位，省略工具、调用参数和原因。文字入口没有决定按钮。 |

文字通知来自 `approval/asked`，宿主状态确认、发送前再校验、按会话和审批 ID 去重，短暂传输失败时以同一 UUID 重试一次。对应的实时审批卡开始处理时，撤销匹配的待发文字通知。审批已决定或路由失效也会中止后续发送。卡片发送失败或缺少送达回执时，DSH 仍可决定。文字提醒由事件路径独立触发。

### 决定、竞态与原任务

1. 飞书回调必须有有效 token、原卡消息 ID、原发起人的 `open_id`，并匹配回执提供的私聊 ID。回调如提供聊天类型，须是私聊。处理时再次检查卡片开关、连接、授权和目标轮归属。
2. 飞书先允许或拒绝时，结果分别为 `allowed-once` 或 `rejected`。桥接中止后到的 DSH 等待入口，保留宿主原请求的取消信号，回调先返回「决定已提交。」，之后更新同一张卡。DSH 先允许或拒绝时，飞书卡注明「DSH」并移除按钮。宿主取消时标记「请求已失效」。晚到回调立即失效，先结束后才收到建卡回执的情形也会补更原卡。短暂的收卡更新失败重试一次。
3. 插件停用、连接替换或重新配置后资格失效时，桥接关闭相关飞书卡，DSH 仍可决定。审批回调、文字通知及卡片更新分别处理。通知传输阻塞时，宿主结算及原任务的结果回复仍可照常进行。轮次结果的回传见[结果重发](session-result-replay.md)所述的原消息路由。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [宿主事件注册](../../../src/index.ts#L145)、[`onClaimed()`](../../../src/bridge.ts#L400)、[`claimOrigin()`](../../../src/bridge.ts#L1411)、[`approvalOwner()`](../../../src/bridge.ts#L1485)、[`onEvent()`](../../../src/bridge.ts#L1575) | 实时请求及审计事件、原任务归属、目标创建或恢复、匹配同一目标续轮及轮次结算。 |
| [`onApproval()`](../../../src/bridge.ts#L1495)、[`approvalCard()`](../../../src/bridge.ts#L217)、[审批卡发送与更新](../../../src/bridge.ts#L339) | 原发起人的实时卡资格，卡面字段，取消匹配文字通知，并按回执更新原卡。 |
| [`observeApproval()`](../../../src/bridge.ts#L1531)、[`waitForApprovalPending()`](../../../src/approval-notification.ts#L35)、[`runApprovalNotification()`](../../../src/approval-notification.ts#L87) | 背景状态确认、文字发送前复核、去重、取消和短暂失败重试。 |
| [`handleAction()`](../../../src/bridge.ts#L2464)、[`createApprovalInteraction()`](../../../src/approval-interaction.ts#L79)、[`action()`、`invalidate()`](../../../src/approval-interaction.ts#L181) | 按真实回执鉴权、竞态结算、失效和先回调应答后更新。 |
| [`sendApprovalNotice()`、`sendApprovalCard()`、`closeApprovalCard()`](../../../src/feishu.ts#L491)、[`retryApprovalCardUpdate()`](../../../src/approval-notification.ts#L76) | 通过 `open_id` 投递文字或卡片，按原消息 ID 收卡，短暂失败时重试更新。 |

## 如何验证

以下为仓库现有的模拟用例及其断言。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`live approval card privately binds the original message and closes the native wait when Feishu wins`](../../../test/bridge/bridge.test.js#L315) | 认领原飞书任务，注入工具调用和审批事件，从原发起人卡片批准，并尝试伪造用户、群来源、消息 ID 和长期允许，再重复操作。 | 仅原发起人收到 `open_id` 卡片，通知计数为零，卡含操作和执行目录、隐藏测试密钥。伪造回调和结算后再点失败，审批为 `allowed-once`，DSH 等待信号中止，原卡变为「已允许本次 · 飞书」且移除按钮。 |
| [`live approval does not send an interactive card on unowned turns or with cards disabled`](../../../test/bridge/bridge.test.js#L357) | 开卡时从无归属轮调用实时审批，再关闭卡片，在有归属轮触发审批事件和实时审批。 | DSH 原生返回各自的决定，后一场景有一次文字通知，整个用例无交互卡发送。 |
| [`approval notice privately alerts the live Feishu origin once without sending audit details`](../../../test/bridge/bridge.test.js#L491) | 向有归属轮两次发布同一 `approval/asked`，后续决定并结束该轮。 | 只创建一次 `open_id` 文字通知，目标为原发起人，通知不含工具、原因和测试调用 ID，最终结果仍回复原任务消息。 |
| [`approval notices follow the claimed continuation of the originating Feishu goal only`](../../../test/bridge/bridge.test.js#L544) | 结束原飞书轮后，先让宿主认领另一目标的续轮，再认领原任务目标的续轮，各自触发审批。 | 另一目标产生零条文字通知，原目标续轮的通知只发给原发起人。 |
| [`Feishu grants once, aborts the losing DSH route and defers patch until after ACK`](../../../test/approval-interaction.test.js#L45) | 卡片有回执后，先允许再点拒绝，控制 DSH 通过取消信号结束。 | 首次接受，第二次失效。应答时尚无收卡更新，宿主原信号保持有效，结果为 `allowed-once`，之后出现一次飞书决定的更新。 |
| [`native approval outcomes close the Feishu card and preserve the localized request description`](../../../test/bridge/bridge.test.js#L371)、[`late delivery receipt is still patched when DSH grants before it arrives`](../../../test/approval-interaction.test.js#L92) | 分别让 DSH 拒绝、允许、取消，另一个用例阻塞发送回执直到 DSH 已允许。 | 终态显示来源或失效且移除按钮。回执前与回执后均无法再决定，迟到的卡仍收到 DSH 允许的终态更新。 |
| [`approval decisions and final replies proceed while a failed private delivery is in flight`](../../../test/bridge/bridge.test.js#L600) | 阻塞文字通知的模拟传输，在释放前发审批决定及轮次结束。 | 阻塞期间已收到原任务的结果发送调用。释放后通知发送总数仍为一次，日志不泄露失败详情。 |
| [`approval notices recheck pending state and authorization after observing a pending approval`](../../../test/bridge/bridge.test.js#L664) | 第二次查询改为无待审批，或在查询期间撤销原发起人授权。 | 两种情况各查询两次，均无通知。 |
| [`stopping the bridge expires the delivered approval card and leaves the native approval live`](../../../test/bridge/bridge.test.js#L442) | 发送成功后停止桥接，再模拟点旧卡并在 DSH 允许。 | 原卡变成失效且无按钮，飞书回调失败，DSH 等待信号未中止，仍能返回允许。 |

### 真实 DSH／飞书联调 15 · 在飞书私聊允许本次及拒绝

1. 按[共用联调指南](../feishu-integration-testing.md)确认运行构建，使用已登录且获授权的测试私聊，优先复用独立的 `开发自动测试-` 会话。确认原绑定、卡片已开启、目标空闲且无排队，并能只读查看宿主审批事件及关联工具结果。选用已知会在该测试会话触发审批的可控只读操作。操作仅可读取隔离测试工作区中的合成数据，或向工具标准输出打印合成标记。例如已确认会触发审批时，可用 `printf '%s\n' 'APPROVAL-<批次>-PROBE'`。无法确认操作内容、作用域或审批前置条件时记录阻塞。
2. 用随机合成批次号标记普通消息 A，要求只执行一次所选操作，回报工具结果后结束。确认宿主 `approval/asked` 和飞书私聊「DSH 请求工具权限」卡对应 A。核对卡上可见的工具、操作和目录符合该次测试，再点「允许本次」。保存页面实际显示的提交提示及原卡终态。预期原卡显示「已允许本次 · 飞书」且无操作按钮，DSH 在同轮同一请求仅记录一次 `allowed-once`，关联工具成功，最终结果按飞书回复关联指向 A。
3. 等 A 结束后发送同类普通消息 B，换用新的合成标记。确认收到 B 的新审批卡，并核对目标和操作后点「拒绝」。预期原卡显示「已拒绝 · 飞书」且无操作按钮，DSH 在 B 对应审批只结算一次 `rejected`，关联工具结果显示拒绝，B 的最终结果回复 B。以 DSH 审批与工具事件取证，模型对操作的文字描述可用于定位结果。
4. 用 `/status` 确认空闲且无排队，恢复原绑定。若操作未触发审批、审批卡未出现或无法读取宿主结算，记录具体阻塞点。若测试轮仍挂起且可确认它是当前轮，可从同一测试聊天用 `/stop` 收尾并只读核对轮次结束。全程用飞书发送任务并决定，DSH 用于只读取证。

### 真实联调记录

DSH `0.3.0-rc.1` 与飞书桥 `0.1.8-pre.r002`，飞书 Web 测试环境。普通打印探针直接执行，后续只对精确的 `echo <合成标记>` 单条命令发起显式的本次工具审批。用宿主和原卡核对同一探针与决定，测试没有改变审批策略。

| 场景 | 飞书侧 | DSH 侧 |
| --- | --- | --- |
| 私聊允许 | 点击「允许本次」后原卡标为「已允许本次 · 飞书」，移除决定按钮。最终答复关联原任务。 | 以该轮认领为 `00:00`，`00:17.163` 记录一次 `allowed-once`，`00:17.181` 工具输出合成标记。 |
| 私聊拒绝 | 点击「拒绝」后原卡标为「已拒绝 · 飞书」，移除决定按钮。 | 以该轮认领为 `00:00`，`00:16.457` 记录一次 `rejected`，关联工具结果显示拒绝，原轮于 `00:45.113` 结束。 |
| 群聊发起并允许 | 群内提及机器人后，原发起人的私聊收到审批卡，卡在私聊结算，正式结果仍关联群内原请求。 | 同轮收到审批请求、决定和工具结果，`00:09.075` 正常结束，此轮认领为 `00:00`。 |

### 其他真实联调场景

在隔离群聊复用上述步骤时，按群聊配置提及机器人，核对审批卡私发原发起人、最终结果仍回复群内原任务。要验证同群其他成员确实未收件，需要可分别核对收件人的证据。另可分别验证 DSH 先拒绝、关闭卡片后由 DSH 完成审批，以及按同一目标与其他目标的续轮核对审批接收者和最终回复位置。模拟断言覆盖回调结果、发送参数及事件顺序，实际送达、按钮和来源显示需在联调环境确认。
