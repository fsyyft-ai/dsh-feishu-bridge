<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 工具权限审批

[相关教训](../LESSONS.md#session-approvals)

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

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| APPROVAL-01 | 卡片开启，私聊或群聊的原飞书任务被宿主认领并触发工具审批，同群有其他授权成员和关注者。 | 仅向原发起人 `open_id` 私发，卡显示安全处理后的操作、目录与理由，原任务最终仍回复原入口。 | [`[APPROVAL-01] 群任务仅向原发起人私发审批，拒绝后结果回复群内原消息`](../../../test/approval-bridge.test.js#L52)、[live approval card privately binds the original message and closes the native wait when Feishu wins](../../../test/bridge/bridge.test.js#L315)、[native approval outcomes close the Feishu card and preserve the localized request description](../../../test/bridge/bridge.test.js#L371)、[`[APPROVAL-13] 飞书结算后收卡更新阻塞，原任务仍先回复且重试只更新原卡`](../../../test/approval-bridge.test.js#L255)（私聊原消息）。 | [场景 ⑮，步骤 1–3](#场景-⑮在飞书私聊允许本次及拒绝)、[其他真实联调场景](#其他真实联调场景)的群聊变体。部分覆盖，缺少同群独立收件证据及对卡面字段处理的专门步骤。 |
| APPROVAL-02 | 目标创建或恢复后形成续轮，分别由宿主认领原目标和另一个目标的续轮，再触发审批。 | 只有带原归属的同目标续轮可通知原发起人。最终回复位置仍按原任务路由。 | [`[APPROVAL-02] 恢复目标后接管同目标续轮审批，其他目标即使沿用回复路由也无审批资格`](../../../test/approval-bridge.test.js#L88)、[approval notices follow the claimed continuation of the originating Feishu goal only](../../../test/bridge/bridge.test.js#L544)。 | 待补充。[其他真实联调场景](#其他真实联调场景)只有范围提示，缺少准备两个目标、形成和认持续轮的明确步骤。 |
| APPROVAL-03 | 对普通桌面轮、无归属、已结束或混入外部指令的轮次发请求，与保留归属的正常 `/ps` 对照。 | 无有效归属时飞书不收审批，原生审批可照常。合法 `/ps` 补充保持原任务审批路由。 | [`[APPROVAL-03] 同轮混入桌面指令使实时审批和文字提醒失去原任务归属`](../../../test/approval-bridge.test.js#L131)、[live approval does not send an interactive card on unowned turns or with cards disabled](../../../test/bridge/bridge.test.js#L357)、[approval notices skip unowned, historical, settled and revoked turns](../../../test/bridge/bridge.test.js#L513)、[/ps injects text into the live turn and keeps the original reply and approval route](../../../test/bridge/bridge.test.js#L3966)。 | 待补充。缺少隔离设备发起桌面轮、外部注入和保留归属的对照操作。 |
| APPROVAL-04 | 关闭卡片，在原任务轮触发 `approval/asked`。重复同一审批 ID，再触发不同 ID。 | 已确认待处理时每个 ID 一次文字私聊通知，无按钮、工具、原因或参数。仅安全会话 ID 可带末 12 位，最终回复关联原任务。 | [`[APPROVAL-04] 关卡文字按审批 ID 去重，正文只带安全会话 ID 后缀`](../../../test/approval-bridge.test.js#L154)、[live approval does not send an interactive card on unowned turns or with cards disabled](../../../test/bridge/bridge.test.js#L357)、[approval notice privately alerts the live Feishu origin once without sending audit details](../../../test/bridge/bridge.test.js#L491)、[approval notices omit tool labels and unsafe session IDs](../../../test/bridge/bridge.test.js#L581)。 | 待补充。[其他真实联调场景](#其他真实联调场景)列出关卡验证范围，缺少设置变更、重复事件和观察收件的操作。 |
| APPROVAL-05 | 开卡时收 `approval/asked`，对应实时请求进入，同时另有待通知的不相关审批。 | 同一实时审批卡接管时撤销匹配文字通知，其他审批保持独立。 | [`[APPROVAL-05] 实时审批只接管调用 ID 和工具名均匹配的文字提醒`](../../../test/approval-bridge.test.js#L177)、[live approval card privately binds the original message and closes the native wait when Feishu wins](../../../test/bridge/bridge.test.js#L315)。 | [场景 ⑮，步骤 2](#场景-⑮在飞书私聊允许本次及拒绝)。部分覆盖，缺少观察同请求无重复文字通知及同时存在不相关审批的步骤。 |
| APPROVAL-06 | 从实际送达的原卡先点允许，再点拒绝。以新请求先点拒绝。 | 首次提交返回提示后更新原卡，无再次决定。DSH 收 `allowed-once` 或 `rejected`，原飞书任务据此继续，宿主原取消信号保留。 | [`[APPROVAL-01] 群任务仅向原发起人私发审批，拒绝后结果回复群内原消息`](../../../test/approval-bridge.test.js#L52)、[`[APPROVAL-13] 飞书结算后收卡更新阻塞，原任务仍先回复且重试只更新原卡`](../../../test/approval-bridge.test.js#L255)、[live approval card privately binds the original message and closes the native wait when Feishu wins](../../../test/bridge/bridge.test.js#L315)、[Feishu grants once, aborts the losing DSH route and defers patch until after ACK](../../../test/approval-interaction.test.js#L45)、[missing DSH answerer leaves the Feishu card usable and removes the temporary signal](../../../test/approval-interaction.test.js#L65)。 | [场景 ⑮，步骤 2–3](#场景-⑮在飞书私聊允许本次及拒绝)。部分覆盖，缺少重复点击和应答与收卡更新的时序核对。实际工具结果由宿主联调记录取证。 |
| APPROVAL-07 | 错操作人、私聊、原卡、token、回调类型或决定值。另在两个独立审批均待处理时尝试串用 token。 | 非原操作被拒。有效 token 只作用于对应回执，回执含私聊 ID 时核对该 ID。 | [`[APPROVAL-07] 同轮两张原卡中的 token 不能串用或替另一审批结算`](../../../test/approval-bridge.test.js#L196)、[requires the assigned operator, direct chat and actual card receipt](../../../test/approval-interaction.test.js#L112)、[separate requests have distinct tokens and handle receipts without a chat ID](../../../test/approval-interaction.test.js#L127)、[live approval card privately binds the original message and closes the native wait when Feishu wins](../../../test/bridge/bridge.test.js#L315)。 | 待补充。缺少真实转发、同群另一操作者及两张待处理卡的负向步骤。伪造 token 或决定值由自动化构造。 |
| APPROVAL-08 | DSH 先拒绝、允许或取消；包括卡片发送回执晚于 DSH 决定。 | 点击立即失效，原卡显示 DSH 来源或请求失效且移除按钮，迟到回执仍补更原卡。 | [native approval outcomes close the Feishu card and preserve the localized request description](../../../test/bridge/bridge.test.js#L371)、[late delivery receipt is still patched when DSH grants before it arrives](../../../test/approval-interaction.test.js#L92)、[Host abort and native cancellation expire the card](../../../test/approval-interaction.test.js#L190) | 待补充。[其他真实联调场景](#其他真实联调场景)仅提及 DSH 先拒绝，缺少实际操作人、两端顺序以及回执延期步骤。 |
| APPROVAL-09 | 卡片发送出错或返回不可用回执，或任一端决定后收卡更新遇短暂或永久故障。 | 送卡失败时 DSH 仍可按原路径决定。短暂收卡故障仅重试一次原消息和内容，永久故障只记录安全错误，原结果不变。 | [`[APPROVAL-13] 飞书结算后收卡更新阻塞，原任务仍先回复且重试只更新原卡`](../../../test/approval-bridge.test.js#L255)、[delivery error or unusable receipt leaves the DSH route pending](../../../test/approval-interaction.test.js#L152)、[bridge reports missing approval receipts and failed patches without changing native decisions](../../../test/bridge/bridge.test.js#L401)、[a transient update failure retries the same original card after DSH decides](../../../test/bridge/bridge.test.js#L425)。 | 待补充。缺少卡片发送、回执和终态更新失败的受控步骤。 |
| APPROVAL-10 | 卡片已送达后停桥、连接替换、关卡或撤销授权，再点旧卡并由 DSH 决定。 | 旧卡失效，更新移除按钮。DSH 等待仍可结算。 | [`[APPROVAL-10] 撤权、关卡和连接替换均让已投递审批卡失效，保留宿主等待`](../../../test/approval-bridge.test.js#L223)、[stopping the bridge expires the delivered approval card and leaves the native approval live](../../../test/bridge/bridge.test.js#L442)、[on bridge stop or eligibility change, expire the card and preserve the DSH route](../../../test/approval-interaction.test.js#L170)、[terminal approval updates keep the original message and may finish after the socket stops](../../../test/feishu-question-transport.test.js#L135)。 | 待补充。缺少活动审批期间停桥、换连接或撤销资格的操作和两端收尾。 |
| APPROVAL-11 | 文字通知查询先未待处理后转待处理，或在发送前已决定、撤权；查询遇挂起或取消。 | 宿主确认后才可发送，发送前再核对资格。等待有界，超时和撤销后不发送。 | [polls until the host confirms that approval is pending](../../../test/approval-notification.test.js#L37)、[bounds pending checks even when the host ignores cancellation](../../../test/approval-notification.test.js#L47)、[approval notices recheck pending state and authorization after observing a pending approval](../../../test/bridge/bridge.test.js#L664)、[pending check errors and cancellation return false](../../../test/approval-notification.test.js#L153) | 待补充。缺少控制宿主待处理状态、撤权和探测超时的步骤。 |
| APPROVAL-12 | 文字发送遇短暂或永久错误，或发送挂起；在等待重试时决定审批或停止。 | 短暂错误只重试一次，收件人与 UUID 不变；永久错误仅一发。决定或停桥中止后续发送。 | [approval notices retry transient failures with the same recipient and UUID](../../../test/bridge/bridge.test.js#L623)、[approval notices cancel the retry when the approval is decided](../../../test/bridge/bridge.test.js#L637)、[approval notices stop on a permanent failure and log only a safe code](../../../test/bridge/bridge.test.js#L653)、[times out both send attempts and aborts their request signals even when the adapter hangs](../../../test/approval-notification.test.js#L96)、[stopping during backoff cancels the scheduled retry](../../../test/approval-notification.test.js#L134) | 待补充。缺少文字传输失败、挂起及取消重试的复现步骤。 |
| APPROVAL-13 | 分别阻塞文字通知发送和审批卡终态更新。各自完成审批、结束原任务，再释放传输。 | 原任务结果先按原路由送出。文字通知失效后不补发，日志只记录安全信息。卡片只更新原消息，期间重复决定被拒。 | [`[APPROVAL-13] 飞书结算后收卡更新阻塞，原任务仍先回复且重试只更新原卡`](../../../test/approval-bridge.test.js#L255)、[approval decisions and final replies proceed while a failed private delivery is in flight](../../../test/bridge/bridge.test.js#L600)、[stopping the bridge cancels an in-flight approval notice](../../../test/bridge/bridge.test.js#L567)。 | 待补充。缺少阻塞通知、阻塞收卡和原任务回传并行取证的步骤。 |
| APPROVAL-14 | 两位获授权用户先后通过各自的聊天向同一会话提交任务。第一轮结束，宿主认领第二轮并再次触发审批时，第一轮原卡仍可点击。 | 第一轮旧卡不能提交，第一位用户不能代答第二轮。宿主分别保留各请求的决定，终态只更新各自原卡，两轮结果各自回复原任务消息。 | [`[APPROVAL-14] 同一会话换原任务发起人后，旧审批卡无法决定新一轮`](../../../test/approval-bridge.test.js#L300)。 | 待补充。需要两个获授权测试账号和可控制首轮审批状态与轮次交替的宿主，并能分别观察两轮原消息及原卡。 |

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

### 场景 ⑮：在飞书私聊允许本次及拒绝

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
