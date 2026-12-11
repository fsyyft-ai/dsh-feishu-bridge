<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话关注与待答

[相关教训](../LESSONS.md#session-questions)

## 职责与边界

桥接把受关注会话的普通问题和阻塞式计划评审送到飞书，接收对应的回答或评审决定，并按 DSH 的结算结果更新题卡。关注以聊天、用户和会话为单位，允许接收题卡和操作本人的卡片。聊天绑定决定后续消息发往哪个会话。单轮进度和结果同步见[会话跟进](session-follow.md)，工具调用的权限决定见[工具权限审批](session-approvals.md)。

## 入口与行为

### 关注、退订和列表

- 已授权用户在已绑定的聊天中发普通消息、查看 `/status` 或打开会话列表等，会自动关注当前绑定。通过 `/switch`、`/new` 和对应导航按钮选定会话后，也可自动关注新的绑定。`/follow` 只跟进当前轮，待答相关命令各自处理已有关注。
- `/watch [序号]` 和 `/unwatch [序号]` 默认操作当前绑定，也可使用已加载会话列表中的序号。会话列表卡的「关注」「取关」操作对应行。关注其他会话时保留当前聊天绑定。取关关闭该订阅下仍待答的题卡，并持久化自动关注抑制记录。后续交互和重启均尊重这条记录，手动关注同一会话会清除它。其他接收者的订阅独立生效。
- `/unbind` 和帮助卡「解除」清除聊天的会话绑定，保留原有的关注和取关抑制。解绑动作本身不会为原会话自动关注。打开 `/help` 仍可按普通交互规则自动关注当前绑定。
- `/watching` 列出当前聊天和当前用户有效关注的会话。`/pending` 先同步受关注会话的待答投影，并尝试补发尚未送达的题卡，再回复待答列表及数量或失败提示。列表最多展示前 20 个已送达且仍待答的请求，只提供切换。作答在对应题卡中完成。帮助卡「关注与待答」中的列表入口复用同一查询。
- 私聊将主动题卡发给订阅者的 `open_id`。群聊待答默认关闭，开启 `groupQuestionNotifications` 后发到订阅所在群的 `chat_id`，同群的其他用户也须通过卡片对应的操作人校验。关闭开关后群里的相关命令、按钮和投递受限，已登记的关注可在重新开启时生效。群消息仍遵守 `groupReplyAll` 和提及规则。普通题卡、计划评审及 `/pending` 列表采用独立的待答卡片路径，`enableFeishuCard` 控制的通用导航卡片开关不参与其投递判定。

### 题卡、结算与切换

- 普通问题可来自正在等待回答的 `user-questions/request`，也可来自 DSH 投影中处于 `continued` 的后台待答。飞书接收来自非子 Agent 会话、已有有效关注、包含 1 至 10 道普通题的请求。题卡按请求展示会话、主机、工作区和题目，按题支持单选、多选或自定义回答。空题视为跳过，整张表单至少要回答一题才可提交。
- 回调复核当前授权、订阅，以及卡片的 token、原消息 ID、聊天 ID、操作人和可用的聊天类型。正在等待的请求由飞书和 DSH 两端竞争结算，先被接受的一方推进原请求，迟到的点击即使发生在旧卡更新之前也会失败。同一问题的有效题卡随结算更新为只读，已记录的答案可在「已回答」卡中回看。后台待答通过宿主 `userQuestions.answer()` 入队，题卡先显示「提交中」，宿主投影结算后才显示「已回答」。`/pending` 可重新同步仍为 `continued` 的请求，实际重复入队由宿主防护。
- 「切换到此会话」修改聊天绑定，并保存切换前的会话和工作区。重复选择当前会话保留已有返回点。`/back` 或帮助卡「返回」恢复这一个返回点，包括原来的未绑定状态，随后清除返回点。提交答案仍按题卡指向原问题，与当前聊天绑定无关。
- 桥接保存关注、取关抑制、题卡记录及返回点。重启后 `pending`、`submitting` 的旧卡转为过期，已投递的旧卡尝试更新。宿主仍投影为 `continued` 的普通问题按原订阅重新发卡，使用新 token。同步先处理 `settled`，同一调用若同时出现在 `active` 与 `settled`，以结算为准。进行中的计划评审依赖实时等待，恢复时不会从 `continued` 投影重建评审卡。

### 计划评审

宿主以无 `wait` 的实时问题发出单题 `plan-review` 请求时，复用关注、收件和操作人校验。桥接识别明确的批准选项及另一个继续规划选项，卡片提供以下操作。

| 操作 | 对原评审的结果 |
| --- | --- |
| 批准并执行 | 提交宿主指定的批准选项。 |
| 继续规划 | 提交另一个选项，可附最多 1000 字符的意见。首尾空白去除，留空时省略意见。 |
| 关闭评审 | 以 `ASK_CANCELLED` 结束阻塞式评审，卡片提示本轮结束、计划模式仍开启。 |

计划正文分段显示。超出显示预算时，卡片显示节选和去原会话查看完整计划的提示，保留继续规划、关闭和切换入口。桥接也拒绝对超长计划伪造的飞书批准回调。飞书与 DSH 先结算者生效，桥接先应答飞书回调，再更新原评审卡并移除评审按钮。继续规划的意见可随结算展示在原卡上。

## 实现依据

| 源码与函数 | 核对内容 |
| --- | --- |
| [`questionRoute()`、`autoWatch()`](../../../src/bridge.ts#L606)、[`command()`](../../../src/bridge.ts#L699)、[`questionListing()`](../../../src/bridge.ts#L760)、[`receiveAction()`](../../../src/bridge.ts#L2613) | 授权后的自动关注、聊天类型开关、文字命令、帮助卡与会话列表按钮。文字和帮助卡解绑共用[分派分支](../../../src/bridge.ts#L746)。 |
| [`switchToQuestion()`](../../../src/bridge.ts#L2115)、[`loadState()`、`saveState()`](../../../src/bridge.ts#L2741) | 绑定切换、返回点与待答快照写入及读取。 |
| [宿主事件注册](../../../src/index.ts#L145)、[桥接依赖注入](../../../src/bridge.ts#L356)、[`sendQuestionPrivate()`、`sendQuestionCard()`](../../../src/feishu.ts#L477) | 实时问题和投影入口，连接宿主回答接口，按私聊用户或群聊发送。 |
| [`sync()`、`onQuestion()`](../../../src/questions/question-hub.ts#L149)、[`action()`](../../../src/questions/question-hub.ts#L244)、[`raceQuestionAnswer()`](../../../src/questions/question-answerer.ts#L19) | 实时等待与投影恢复、回调校验、先结算者生效、入队与宿主确认。 |
| [`pending()`](../../../src/questions/question-hub.ts#L333)、[`watch()`、`unwatch()`、`resume()`](../../../src/questions/question-hub.ts#L376)、[`createQuestionStore()`](../../../src/questions/question-store.ts#L103) | 待答列表、取关抑制、按卡片与操作人鉴权、同一调用互斥及重启恢复。 |
| [`buildQuestionCard()`](../../../src/questions/question-cards.ts#L187)、[`parseQuestionForm()`](../../../src/questions/question-cards.ts#L223)、[`planElements()`](../../../src/questions/question-cards.ts#L132)、[`planReview()`、`planReviewAnswer()`](../../../src/questions/plan-review.ts#L11) | 题卡、已答回显、普通表单校验、计划展示预算和计划决定映射。 |

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| QUESTION-01 | 已绑定私聊分别发普通消息、`/status`、打开会话列表，并用命令或列表按钮切换、新建。只跟进当前轮的行为见 [FOLLOW-16](session-follow.md#业务测试矩阵)。 | 首次交互可关注有效绑定。切换与新建关注操作后的会话，列表按钮仅允许原操作人使用。 | [`[QUESTION-01] 各消息入口首次交互独立关注其实际绑定`](../../../test/questions/question-bridge.test.js#L29)、[`[QUESTION-01] 会话列表按钮切换和新建后关注新绑定`](../../../test/questions/question-bridge.test.js#L50)、[watches private chats on interaction, isolates card actions and persists manual opt-out](../../../test/bridge/bridge.test.js#L693)。 | [场景 ⑬，步骤 1](#场景-⑬关注和待答命令)。部分覆盖，未要求从无关注开始单独验证各入口。 |
| QUESTION-02 | 用文字命令或列表按钮关注、取关当前或其他会话。取关后再次交互或重启，再手动关注，并留一个独立关注者。分别在已有订阅、从未关注或已取关的状态下验证文字与帮助卡解绑。 | 关注和取关保留绑定。取关只关闭该订阅下仍待答的卡片，其他路由仍可答。重启保留自动关注抑制，显式关注恢复。文字和帮助卡解绑只清会话绑定，原有订阅及取关抑制保持原状。 | [`[QUESTION-02] 文字和帮助卡解绑只清绑定，保留已有关注及取关抑制`](../../../test/questions/question-bridge.test.js#L72)、[watches private chats on interaction, isolates card actions and persists manual opt-out](../../../test/bridge/bridge.test.js#L693)、[unwatch persistently suppresses automatic watch and explicit watch clears it](../../../test/questions/question-hub.test.js#L237)、[group question controls require live opt-in and send only to the subscribed group](../../../test/bridge/bridge.test.js#L744)。解绑用例覆盖无订阅的两种入口，并核对文字解绑保留已有订阅及取关抑制。 | [场景 ⑬，步骤 2–3、5](#场景-⑬关注和待答命令)。取关后重启和双路收卡的联调步骤待补充。 |
| QUESTION-03 | 私聊与群分别关注，有效群开启群待答，送达后关闭再开启。群聊配置仅回复提及时，分别发送未提及和已提及的 `/watch`。 | 私聊按订阅者 `open_id` 发，群仅发订阅群且禁止他人代答。关闭后隐藏关注按钮、命令及卡操作受限，恢复后有效订阅可继续，错过的终态补更。无提及的消息不登记订阅。 | [`[QUESTION-03] 开启群待答仍先检查提及，同群授权用户不能代答`](../../../test/questions/question-bridge.test.js#L100)、[group question controls require live opt-in and send only to the subscribed group](../../../test/bridge/bridge.test.js#L744)、[group feature defaults off and checks original group in every operation](../../../test/questions/question-hub.test.js#L144)。 | [场景 ⑬，步骤 4](#场景-⑬关注和待答命令)。部分覆盖，只观察当前配置，缺少开关往返、群实际题卡及同群其他人的点击。 |
| QUESTION-04 | 从命令或帮助查看关注及待答，另准备超过 20 个请求、旧列表、未送达题卡和其他路由。 | 列表只展示当前操作路由、仍待答且已有送达回执的前 20 项，可从原列表卡切换。失败计数单列，旧列表 token 淘汰后拒绝，近期的可用。 | [`[QUESTION-04] 命令和帮助卡的非空列表各自绑定回执，返回后原题仍送到原会话`](../../../test/questions/question-bridge.test.js#L118)、[pending list is receipt-scoped and lists only the authorized route](../../../test/questions/question-hub.test.js#L202)、[list keeps recent receipts and rejects evicted tokens](../../../test/questions/question-hub.test.js#L223)、[pending lists successful and failed cards independently](../../../test/questions/question-hub.test.js#L463)、[help tabs and read-only shortcuts keep navigation tied to the original caller](../../../test/bridge/bridge.test.js#L1664)。 | [场景 ⑬，步骤 1、4](#场景-⑬关注和待答命令)。部分覆盖，缺少帮助入口、超量、过期列表及部分送达失败。 |
| QUESTION-05 | 收到原生普通题卡，测试单选、多选、自填、跳过部分题、整卡留空或伪造字段。 | 按宿主原选项标签提交，去除自填首尾空白。空题保留跳过，整卡留空或无效字段被拒。 | [`[QUESTION-05] 实际题卡回调保留多选、自填和跳过，拒绝空表单及伪造字段`](../../../test/questions/question-bridge.test.js#L160)、[form parser accepts Feishu controls, normalizes text and skips missing values](../../../test/questions/question-cards.test.js#L108)、[card tokens bind chat, original message, user, authorization and control](../../../test/questions/question-hub.test.js#L179)、[live Feishu answer races actual next, wins once, and closes all watchers](../../../test/questions/question-hub.test.js#L50)。 | [场景 ⑭，步骤 1–2](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，缺少多选、部分跳过和整卡留空。 |
| QUESTION-06 | 从转发或错误消息、错误聊天、不同操作者、错类型或授权被撤销时提交或切换，并尝试用列表 token 答题。 | 校验失败且原请求保留。正确收件路径仍可操作。 | [card tokens bind chat, original message, user, authorization and control](../../../test/questions/question-hub.test.js#L179)、[pending list is receipt-scoped and lists only the authorized route](../../../test/questions/question-hub.test.js#L202) | 待补充。缺少从真实转发、另一操作人、撤权入口复现的步骤。伪造 token 或类型由自动化构造。 |
| QUESTION-07 | 同题多人并发作答，或让 DSH 先答、在飞书卡未更新时再点击。 | 首个决定生效一次，有效原卡最终只读并回显答案，飞书作答不切换聊天。 | [live Feishu answer races actual next, wins once, and closes all watchers](../../../test/questions/question-hub.test.js#L50)、[race refuses a click after desktop settlement even before the card patches](../../../test/questions/question-hub.test.js#L353)、[desktop result keeps answer history across projection overlap, restore and empty updates](../../../test/questions/question-hub.test.js#L86) | [场景 ⑭，步骤 2、5](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，缺少 DSH 先答、双路及点击落在更新前的步骤。 |
| QUESTION-08 | 从原题卡或待答列表切换会话，重复选同一会话，再用命令或帮助卡返回。另从未绑定切入。 | 保存一个会话及工作区返回点，重复选相同会话保留原返回点。返回后清空，接着答原题仍结算正确调用。 | [`[QUESTION-04] 命令和帮助卡的非空列表各自绑定回执，返回后原题仍送到原会话`](../../../test/questions/question-bridge.test.js#L118)、[watches private chats on interaction, isolates card actions and persists manual opt-out](../../../test/bridge/bridge.test.js#L693)、[syncs continued DSH questions and closes their cards only after Host settlement](../../../test/bridge/bridge.test.js#L788)、[help back handles a none previous binding](../../../test/bridge/bridge.test.js#L1869)、[help back handles a unbound previous binding](../../../test/bridge/bridge.test.js#L1869)、[help back handles a bound previous binding](../../../test/bridge/bridge.test.js#L1869)。 | [场景 ⑭，步骤 2](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，缺少未绑定、重复切换及帮助「返回」。 |
| QUESTION-09 | 宿主投影有普通 `continued`，重启后点击旧卡及新卡，再发布结算投影。 | 旧卡过期，按原路由发新卡；先入队为提交中，宿主结算后才回显答案，`settled` 覆盖同次 `active`。 | [continued restore expires old tokens, reissues original routes and answers only after projection acceptance](../../../test/questions/question-hub.test.js#L108)、[syncs continued DSH questions and closes their cards only after Host settlement](../../../test/bridge/bridge.test.js#L788) | [场景 ⑭，步骤 1–2](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，缺少重启、旧卡失效与再次发送的具体步骤。 |
| QUESTION-10 | 后台答案失败、真实队列仍有答案或待入队条目被丢弃，再试 `/pending`。另在题卡仍显示时令 Agent 或投影消失。 | 可恢复失败释放提交占用，宿主防重复入队；队列丢弃可刷新重试，目标消失时卡片过期。 | [pending refresh recovers a discarded queue entry and leaves actual queue deduplication in the host](../../../test/questions/question-hub.test.js#L437)、[continued failures release the claim; unknown sessions and projection mismatches expire cards](../../../test/questions/question-hub.test.js#L284) | 待补充。缺少控制宿主队列失败、丢弃及投影消失的步骤。 |
| QUESTION-11 | 实时请求的题卡部分或全部发送失败、回执缺失；恢复后 `/pending`。 | 未取得回执的卡无法作答，可手动补发。部分投递失败时可从成功路由作答，全部失败时保留原生入口或宿主无提供者结果。 | [delivery failures do not authorize cards without receipt and manual pending retries](../../../test/questions/question-hub.test.js#L259)、[the host keeps its no-provider fallback when all Feishu deliveries fail](../../../test/questions/question-hub.test.js#L412)、[one remote delivery succeeds even when another delivery fails](../../../test/questions/question-hub.test.js#L423) | 待补充。缺少针对多路发送和回执的故障注入。 |
| QUESTION-12 | 在等待中停桥、失去最后一个订阅，或宿主超时后转后台；另触发重复请求或在恢复发卡期间再次停桥。 | 原生入口仍可结束，失效卡不能提交；超时转后台可按原路由生成新卡。重复请求不重复发卡，停桥后无迟到写入或新连接发布。 | [duplicate waterfall request delegates; stopping the bridge leaves desktop active and prevents late persistence](../../../test/questions/question-hub.test.js#L331)、[host timeout preserves continued recovery and group re-enable refreshes a previously gated closed card](../../../test/questions/question-hub.test.js#L498)、[loss of the final route releases Feishu waiting (unwatch)](../../../test/questions/question-hub.test.js#L478)、[loss of the final route releases Feishu waiting (allowlist)](../../../test/questions/question-hub.test.js#L478)、[loss of the final route releases Feishu waiting (group)](../../../test/questions/question-hub.test.js#L478)、[stopping while refreshing recovered question cards does not publish an active connection](../../../test/bridge/bridge.test.js#L860) | 待补充。缺少停桥、超时转后台及撤销最后一路关注的受控时序。 |
| QUESTION-13 | 无关注、子 Agent、非普通问题或形似计划但带 `wait` 或选项不合规。另关闭通用导航卡开关后触发合规普通题和计划评审，再查待答列表。 | 不符合题卡资格的请求交回宿主。合规普通题、计划评审和待答列表均仍送达。 | [`[QUESTION-13] 关闭通用卡片后普通题、计划评审和待答列表仍送达`](../../../test/questions/question-bridge.test.js#L180)、[ineligible, subagent, unobserved and stopped requests delegate to next](../../../test/questions/question-hub.test.js#L312)、[unsupported plan-shaped requests and other intents delegate without creating Feishu records](../../../test/questions/question-hub.test.js#L790)。 | 待补充。缺少各拒绝前置条件及通用关卡后发题步骤。 |
| QUESTION-14 | 实时计划评审分别批准、继续规划（留空或填意见）、关闭；对同题再提交一次，并尝试错误意见格式。 | 映射宿主指定标签，意见去首尾空白，关闭返回 `ASK_CANCELLED`。最先决定生效，应答后更新原卡并移除按钮，错误意见保持可处理。 | [plan review approve settles the blocking ask from Feishu and patches both cards after the toast](../../../test/questions/question-hub.test.js#L679)、[plan review continue settles the blocking ask from Feishu and patches both cards after the toast](../../../test/questions/question-hub.test.js#L679)（带意见及无意见两组）、[plan review close settles the blocking ask from Feishu and patches both cards after the toast](../../../test/questions/question-hub.test.js#L679)、[plan feedback accepts an empty form or optional trimmed text and rejects invalid values](../../../test/questions/plan-review.test.js#L30)、[Feishu plan review routes callback form feedback from the actual private card](../../../test/bridge/bridge.test.js#L466) | [场景 ⑭，步骤 3–5](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，缺少控制回调应答和原卡更新先后、并发及重复点击。 |
| QUESTION-15 | 计划超过飞书显示预算，尝试伪造飞书批准，然后通过 DSH 批准。 | 飞书显示节选，保留继续、关闭和切换，隐藏并拒绝飞书批准。DSH 可批准完整计划。 | [`[QUESTION-15] 超长计划保留继续规划、关闭评审和切换入口`](../../../test/questions/question-cards.test.js#L189)、[oversized plans show a visible excerpt notice and direct approval to the original session](../../../test/questions/question-cards.test.js#L179)、[forged Feishu approval of a truncated plan is rejected and desktop can still approve](../../../test/questions/question-hub.test.js#L803)。 | [场景 ⑭，步骤 4](#场景-⑭需要人工协助从飞书触发并结算原生题卡和计划评审)。部分覆盖，仅在碰到超长计划时观察。缺少稳定构造超长正文及 DSH 批准步骤。 |
| QUESTION-16 | DSH 先结算评审，或实时评审期间停桥、发卡失败、重启。 | DSH 决定或取消生效，晚到飞书决定被拒，重启不重建阻塞式评审。旧卡终态更新失败后可原位补更。 | [native plan approve wins the race against a later Feishu click and closes the card](../../../test/questions/question-hub.test.js#L716)、[native plan close wins the race against a later Feishu click and closes the card](../../../test/questions/question-hub.test.js#L716)、[native plan abort wins the race against a later Feishu click and closes the card](../../../test/questions/question-hub.test.js#L716)、[native plan no-answer wins the race against a later Feishu click and closes the card](../../../test/questions/question-hub.test.js#L716)、[the native plan review remains available when Feishu is failed send](../../../test/questions/question-hub.test.js#L744)、[the native plan review remains available when Feishu is unloaded](../../../test/questions/question-hub.test.js#L744)、[plans share ordinary watch authorization and cannot be resumed from the continued-question projection](../../../test/questions/question-hub.test.js#L762)、[resuming refreshes a private plan card whose terminal patch previously failed](../../../test/questions/question-hub.test.js#L631)、[a transient native plan settlement update is retried on the same private card](../../../test/questions/question-hub.test.js#L652) | 待补充。缺少 DSH 先决定、转冷恢复及原卡更新失败的步骤。 |
| QUESTION-17 | 在会话列表第二页关注或取关，模拟原列表更新失败，恢复后重按旧按钮。 | 先应答。订阅变更仍保存，错误提示关联原卡，重按不重复改变订阅。原位更新恢复后列表保留第二页并切换为对应的关注或取关按钮。 | [session pagination, refresh and subscription retries update the same CardKit list after the ACK](../../../test/bridge/bridge.test.js#L1558)（关注及取关重试断言） | [场景 ⑬，步骤 2–3](#场景-⑬关注和待答命令)。部分覆盖，列表按钮只覆盖正常路径，缺少在第二页阻断原位更新、重按及核对订阅次数。 |
| QUESTION-18 | 同一聊天用户关注两个会话，两边同时发出相同 `callId` 的普通问题。将第一张卡的 token 配上第二张卡的消息 ID，再从各自原卡回答。 | 串用被拒。两次答案只结算各自的会话和调用，各自原卡独立更新。 | [`[QUESTION-18] 两个受关注会话使用相同调用 ID 时独立结算和收卡`](../../../test/questions/question-bridge.test.js#L204)。 | 待补充。需要可控制两个原生请求的 `callId`，并能分别读取宿主结算事件。 |

以下为仓库现有的模拟用例及其断言。

| 测试用例 | 前置条件与动作 | 关键断言 |
| --- | --- | --- |
| [`watches private chats on interaction, isolates card actions and persists manual opt-out`](../../../test/bridge/bridge.test.js#L693) | 私聊 `/status` 后发题并作答，取关后重启，再用 `/watch 2` 关注另一会话，切换、重启并执行 `/back`。 | 自动订阅当前会话，题卡按 `open_id` 发给本人，`/pending` 返回 1。其他用户及重复作答被拒。重启后 `/status` 不重新关注。`/watching` 含第二个会话，重复切换后仍能返回原会话，第二次 `/back` 无返回点。 |
| [`group question controls require live opt-in and send only to the subscribed group`](../../../test/bridge/bridge.test.js#L744) | 群聊从关闭切到开启，使用列表按钮取关再关注。收到题卡后关闭，DSH 作答后重新开启。 | 关闭时命令提示未启用，列表无关注按钮。开启后发往原群 `chat_id`，关闭后操作失败且不更新原卡，重新开启才补更为「已回答」。 |
| [`pending list is receipt-scoped and lists only the authorized route`](../../../test/questions/question-hub.test.js#L202) | 两个路由订阅同一后台待答，从其中一个查看列表，再尝试用列表 token 答题或在非原消息中切换。 | 只列出本路由的 1 项，列表 token 与题卡 token 不同。跨消息、聊天、用户、类型及答题操作失败，正确列表回调只切换一次。 |
| [`live Feishu answer races actual next, wins once, and closes all watchers`](../../../test/questions/question-hub.test.js#L50) | 两位关注者并发作答，DSH 正等待结果。 | 一次成功、一次失败，返回原选项标签和去空白后的自定义文字，两张题卡均结算并更新，未触发绑定切换或后台入队。 |
| [`race refuses a click after desktop settlement even before the card patches`](../../../test/questions/question-hub.test.js#L353) | DSH 先返回答案，在信号通知时立刻模拟飞书再点击。 | 飞书点击失败，结算结果和快照仍为 DSH 的答案。 |
| [`syncs continued DSH questions and closes their cards only after Host settlement`](../../../test/bridge/bridge.test.js#L788) | 模拟投影出现后台待答，发卡后重启，解绑、从新卡切换并 `/back`，作答后另行发布结算投影。 | 旧卡作答失败，新卡有送达消息 ID。`/back` 恢复未绑定。宿主恰收到指定 Agent、`callId` 和答案，状态先为 `submitting`，结算投影到达后才为 `answered`。 |
| [`desktop result keeps answer history across projection overlap, restore and empty updates`](../../../test/questions/question-hub.test.js#L86) | DSH 作答后同步同一调用同时为 `active` 和 `settled` 的投影，结算条目带空答案，再恢复快照。 | 仍只有一条记录，原卡更新含 DSH 答案，恢复后仍保留该答案。 |
| [`plan review ${command} settles the blocking ask from Feishu and patches both cards after the toast`](../../../test/questions/question-hub.test.js#L679) | 两张评审卡并发操作，分别覆盖 `approve`、带意见及无意见的 `continue`、`close`。 | 第一次决定成功，后到决定失败。返回提示时尚未更新卡片。批准忽略表单意见，继续规划按有无意见组装答案，关闭以 `ASK_CANCELLED` 拒绝等待。最终两张原卡均移除评审按钮。 |
| [`Feishu plan review routes callback form feedback from the actual private card`](../../../test/bridge/bridge.test.js#L466) | 从模拟私聊发出的题卡提取「继续规划」按钮，生成含 `plan_feedback` 的归一化回调。 | 卡片有三个评审动作。回调成功，原评审收到继续规划选项及原反馈，重复回调失败。 |
| [`oversized plans show a visible excerpt notice and direct approval to the original session`](../../../test/questions/question-cards.test.js#L179)、[`forged Feishu approval of a truncated plan is rejected and desktop can still approve`](../../../test/questions/question-hub.test.js#L803) | 生成超限计划，再向桥接模拟批准回调并在 DSH 批准。 | 卡面有完整计划提示、无批准按钮且保留关闭入口。伪造批准失败、评审仍待处理，DSH 可以批准。 |
| [`plans share ordinary watch authorization and cannot be resumed from the continued-question projection`](../../../test/questions/question-hub.test.js#L762) | 私聊和群聊均订阅，关闭群聊开关。用进行中评审的快照和仿造的计划 `continued` 条目恢复。 | 群卡回调失败，私聊待答列表仍展示计划。恢复时无新卡、旧记录过期、关闭操作失败。 |

**完整联调范围。** 在隔离的私聊和测试群分别核对实际送达、取关后重启、原卡作答和 `/back` 恢复。在 DSH 先答和飞书先答两种顺序下观察另一端的收尾，再用未结算的后台普通问题检查重启是否补发新卡。用可丢弃的计划分别核对三个操作、可选意见、超长提示和原卡更新。上述模拟用例记录宿主调用、状态和传输请求，实际表单回传、卡片显示和目标宿主收到决定后的表现需联调观察。

### 场景 ⑬：关注和待答命令

按[真实飞书联调共用指南](../feishu-integration-testing.md)选获授权的测试私聊及已绑定的 `开发自动测试-` 会话 A，并找出一个已经关注的隔离测试会话作为取关对象。记录原绑定、关注列表和已有待答。使用当前群待答及卡片设置。

1. 在测试私聊发送 `/status`、`/watching`、`/pending`。核对 A 的绑定、该用户的关注列表和真实待答。若 DSH 没有对应待答且无未送达项，预期无待答列表项。若有专用测试待答，比较列表的会话及数量与 DSH 实际未结算问题。
2. 用 `/unwatch` 取关已经关注的 A，或用 `/unwatch <当次会话列表序号>` 取关已经关注的另一隔离会话。也可用会话列表上的「取关」执行同一操作。预期飞书回执成功，`/watching` 移除该会话，`/status` 的绑定仍为 A，随后再次查看列表或 `/status` 时被取关项仍未重加。DSH 端应无这组命令对应的新输入或轮次。
3. 用对应 `/watch` 命令或列表「关注」恢复原订阅。预期 `/watching` 再次列出恢复的会话，`/status` 仍是 A。只在测试聊天没有用户原有待答的情况下测试取关，避免关闭原本需要处理的题卡。原本从未关注的对象不用于往返取关，以免留下持久抑制。
4. 在获授权的测试群按提及规则发 `/watching`、`/pending`。群待答关闭时预期提示未启用且会话列表无关注按钮。已开启时核对群内用户自己的订阅和待答。以首条 `/status` 为 `00:00`，记录两端可见状态并确认结束时恢复原订阅。
5. 用已绑定且从未关注的隔离聊天分别测试 `/unbind` 和帮助卡「解除」。文字入口可用已预置绑定及空订阅的测试私聊，执行前用 `/watching` 核对。帮助入口用独立测试配置和获授权的测试群，在群待答关闭时选定测试会话并打开帮助卡，开启群待答后用 `/watching` 确认仍无该会话，再点击已打开的「解除」。两条路径均核对飞书的解绑回执、`/status` 的未绑定状态、`/watching` 仍为空，以及 DSH 原会话未收到新一轮输入。再用已有关注与已取关的测试会话重复解绑，核对订阅列表前后相同。使用已取关对象重绑后发 `/status` 再查 `/watching`，确认抑制仍有效。完成后恢复测试配置和原绑定，并核对原有关注状态。

### 场景 ⑭（需要人工协助）：从飞书触发并结算原生题卡和计划评审

使用已绑定且受关注的隔离 `开发自动测试-` 会话。所有触发请求均为飞书普通消息，所有决定均从实际送达的飞书卡片提交。每轮用不同合成标记。DSH 端只读核对事件或投影。仅在目标会话具备相应原生能力时执行该分支。

普通题卡可从飞书直接测试。计划评审需要用户先在指定 DSH 测试会话输入 `/plan`；Agent 核对模式状态后，从飞书发请求并在评审卡上操作。

1. 在测试私聊发送合成请求，例如 `ASK-<批次>。请用原生提问功能发一题单选，题名用本标记，选项为红色和蓝色并允许自填。等我回答后，只复述收到的答案。` 确认 DSH 出现与该轮对应的原生 `user-questions/request` 或后台 `continued` 待答投影，再检查飞书主动题卡及 `/pending`。只收到模型回复中的自然语言问题时，记录未触发原生请求。
2. 从原飞书题卡选择「蓝色」，或另起一轮提交合成自填答案。预期原卡结算为只读「已回答」并回显所选或自填值。DSH 应只结算原问题一次，答案与回显一致。后台问题可能先显示「提交中」，等宿主投影结算后再检查原卡。再次查 `/pending`，已答项应移除。若私聊原绑 A、已有授权的另一聊天可触发被私聊关注的 B，则可从私聊题卡或待答列表切到 B，核对 `/status`，再用 `/back` 恢复 A。第二次 `/back` 应提示无返回点。答题仍按原题卡指向 B。
3. 在具备原生计划评审能力、已处于适用计划模式的隔离测试会话中从飞书请求评审无副作用的计划，例如 `PLAN-<批次>。请为批准后只回复本标记拟定简短计划，不读取文件、不执行命令、不改配置，并请求原生计划评审。` DSH 实际发出阻塞式单题 `plan-review` 后，核对原飞书评审卡有「批准并执行」「继续规划」「关闭评审」。仅出现计划文字或普通题卡时，记录原生评审未触发。
4. 每个决定用一张新卡。批准时，DSH 应收到指定批准选项并可执行无副作用的计划。继续规划时，分别留空及填写 `请改成一步并保留 PLAN-<批次>`，核对 DSH 收到继续选项及对应的空或非空意见。若模型再次提交评审，用新题卡关闭以结清。关闭时，DSH 应以 `ASK_CANCELLED` 结束原等待，原卡应提示本轮结束且计划模式仍开启。三个入口均需核对原卡进入已结算状态并移除评审按钮。若额外触发了超长计划，确认节选与原会话提示、批准入口隐藏，并用关闭完成清理。
5. 每轮以 DSH 原生请求为 `00:00`，用相对时间记录飞书收到卡片、操作及宿主结算。核对没有本批遗留待答或仍运行的轮次，恢复临时绑定和原有订阅。共享记录只保留合成标记及脱敏别名。

### 真实联调记录

DSH `0.3.0-rc.1` 与飞书桥 `0.1.8-pre.r002`。使用飞书 Web 测试私聊和测试群，未要求用户在 DSH 端输入或点击。

- **场景 ⑬。** 私聊执行 `/unwatch` 后收到取消关注回执，随后用 `/status` 查看绑定再查 `/watching`，测试会话未被自动加回。执行 `/watch` 后该会话可见。私聊和测试群均实际收到待答为空的回复，群里也收到 `/watching` 对应列表。
- **场景 ⑭ 普通题。** 私聊任务调用了原生 `ask_user_question`。从主动题卡的下拉框选择合成选项并提交，原卡更新为「已回答」并显示该选项。以宿主调用提问工具为 `00:00`，`00:37.035` 收到含同一合成选项的工具结果，`00:38.734` 原轮正常结束。
- **场景 ⑭（需要人工协助）：计划评审。** 同一测试会话收到合成探针，但结果提示原生评审不可用，未产生评审卡或对应工具调用。三个评审决定及两端先后结算仍待具备适用模式的环境。

普通题结算后取消测试私聊的临时关注，测试群恢复原先的未绑定状态。未调整群待答开关或重启桥接。

#### 场景 ⑭（需要人工协助）：原生计划评审补测

用户在专用 DSH 测试会话输入 `/plan`，宿主记录 `plan/mode` 为启用。随后从同一已关注会话的飞书私聊发送合成请求，DSH 调用原生 `exit_plan_mode`，飞书收到主动评审卡。两轮分别以首次调用评审工具为 `00:00`。

- **继续规划与关闭。** 第一张卡留空意见继续，宿主在 `00:11.299` 收到继续决定。第二张卡填写合成意见继续，宿主在 `00:47.958` 收到同一意见，原卡回显该意见。第三张卡选择关闭，原卡提示本轮结束并移除评审按钮，DSH 于 `01:12.384` 结算该轮，计划模式仍开启。
- **批准并执行。** 新一轮的评审卡于 `00:14.257` 在宿主结算为批准，原卡移除决定按钮。宿主退出计划模式，原轮于 `00:16.324` 正常结束，飞书最终答复带预期合成标记并引用原任务。
