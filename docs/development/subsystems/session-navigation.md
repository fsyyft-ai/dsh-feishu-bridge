<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 工作区与会话导航

## 职责与边界

导航从飞书文字命令或帮助、列表和确认卡的操作进入。桥接以聊天 ID 保存工作区选择、会话绑定及最近列出的序号。DSH 宿主提供工作区和会话数据，并负责创建会话和保存会话名称。会话绑定决定此聊天随后向哪个会话转发普通消息。题卡切换和 `/back` 见[会话关注与待答](session-questions.md)，模型入口见[会话模型切换](session-models.md)。

## 入口与行为

### 帮助与列表

| 入口 | 用户可见结果 |
| --- | --- |
| `/help` | 卡片开启时默认显示「工作区与会话」，还可切换到「关注与待答」和「维护与恢复」。切换分栏先应答，再更新原帮助卡。关卡或首次发送帮助卡失败时回复文字帮助。 |
| `/workspaces`、`/workspace`、`/ws` | 列出 DSH 工作区。当前工作区置首，其余保留宿主顺序。工作区标题依次取宿主标题、路径、ID。 |
| `/sessions`、`/list` | 已选工作区可解析时，列出登记在该工作区或目录与其路径匹配的会话。未选或找不到所选工作区时，列出所有可见会话。子 Agent、有父会话和明确标记为空白的会话会被过滤。 |
| 帮助卡中的工作区或会话「查看」 | 在原 `/help` 消息下单独回复列表卡，原帮助卡仍可操作。派生列表卡「返回帮助」的 `help-back` 回调在同一条 `/help` 消息下再发一张帮助卡。题卡切换后恢复原绑定使用 `/back`。 |

列表命令和帮助里的「查看」共用列表查询和排序。会话按当前绑定置首、运行中优先、同组最近更新时间优先排序。同组时间相同的项目保留宿主顺序，无法解析的时间显示为「时间未知」并排在同组最后。卡片和文字的会话时间均用北京时间。会话卡显示当前会话、状态、时间及可用的目录，每页按全列表切取六项，当前会话行在每页顶部单独显示，保留原序号。卡片的会话关注按钮随聊天是否启用待答功能显示。

卡片和文字列表按同一顺序从 1 编号。列表命令关闭卡片时直接回复文字。工作区或会话列表卡创建、发送、更新失败时，常规列表路径尝试回复同一份有序文字列表。翻页和刷新重新查询列表，并更新当前聊天的编号。文字 `/use` 和 `/switch` 按聊天中记录的列表解析，在列表为空时先查询。合法序号优先，否则按 ID 或完整标题精确查找首个匹配项。列表卡按钮使用卡片所列项目的 ID，旧会话卡选择成功时保留更新过的数字映射。

### 选择、创建和解绑

| 入口 | 状态变化与反馈 |
| --- | --- |
| `/use <序号>` 或工作区卡「进入」 | 先清除原会话绑定及会话列表，保存工作区，再查询其会话。只有一项时自动绑定该会话。文字命令启用卡片时回复确认卡，关卡或发送失败时回复文字结果。卡片按钮更新原列表为确认卡，更新失败时提示工作区已切换。 |
| `/switch <序号>` 或会话卡「切换」 | 保存所选会话为当前聊天的绑定。文字入口回复当前状态。卡片按钮把原列表更新为带「重新选择」的确认卡，更新失败时提示会话已切换，并允许原按钮重试。工作区变化后，原工作区的会话列表操作失效。 |
| 确认卡「重新选择」或「会话管理」 | 工作区确认卡可重新选择工作区或进入该工作区的会话列表。会话确认卡可重新选择会话。新列表回复在确认卡消息下。点击时卡片已关闭可走文字列表。列表送达后禁用原确认卡的按钮，列表发送失败可重试。禁用失败时，再点击只尝试禁用，已有列表保留。打开会话列表前校验工作区仍匹配。 |
| `/new`、会话列表卡「新建会话」、帮助卡「新建」 | 优先在已选工作区创建，否则尝试使用当前绑定会话的工作目录。无可用位置时，文字命令和帮助按钮提示先选择工作区。宿主返回新会话 ID 后保存绑定。文字命令直接回复结果，会话列表按钮刷新原列表到第一页，帮助按钮回复结果并刷新帮助原卡。 |
| `/rename <新名称>` | 给当前绑定会话改名，运行中的会话也可提交改名。以宿主返回的名称更新会话快照、各聊天对同一会话的绑定名称、列表和题卡返回状态，再保存并回执。缺少名称或绑定、宿主缺少改名能力、宿主拒绝名称或调用失败时给出提示。 |
| `/unbind` 或帮助卡「解除」 | 清掉当前聊天的会话绑定，保留工作区选择。重新绑定前，新发普通消息收到未绑定提示。文字命令在原消息下回复，帮助按钮在帮助卡消息下回复并刷新该原卡。 |

绑定会话 ID 改变时会更新绑定版本，并结束该聊天已有的 `/follow`。符合待答路由的私聊或已启用群待答的群聊，在文字 `/help`、列表查询及列表刷新或翻页时会尝试关注当前绑定。`/use`、`/switch`、`/new` 及列表卡对应操作在绑定处理后尝试关注目标会话。已经关注或显式取关后抑制自动关注的会话保留原关注状态。点击帮助卡的列表「查看」直接查询列表，帮助卡「新建」「解除」复用命令处理。帮助卡「解除」与文字 `/unbind` 都在原绑定上尝试自动关注，然后清除绑定。

帮助卡「新建」「解除」先应答，再核对按钮版本和展示时的操作目标。目标已变或按钮版本过期时先刷新帮助卡，请用户重新确认。执行后版本失效，即使结果回复或原卡更新失败，重按旧按钮也只触发刷新。列表和帮助菜单的按钮绑定发起人、聊天和原卡消息 ID，校验当前授权，通常十分钟有效，列表翻页和刷新沿用有效期，进入确认卡时重新计时，连接重建或桥接停止后菜单失效。

## 实现依据

- [src/bridge.ts](../../../src/bridge.ts#L616) · `receiveMessage()`、`command()`、`autoWatch()` · 校验发送者，分派文字和卡片入口，以及处理导航触发的自动关注。
- [src/bridge.ts](../../../src/bridge.ts#L1943) · `refreshWorkspaces()`、`listWorkspaces()`、`listSessions()`、`refreshSessions()`、`visibleSessions()`、`pick()` · 从宿主刷新列表，主会话列表接口失败时尝试查询接口，保留可用快照并过滤、排序和保存列表。
- [src/navigation.ts](../../../src/navigation.ts#L49) · `createNavigation()`、`orderNavigationItems()`、`formatUpdatedAt()`、`navigationCard()`、`workspaceListCard()`、`workspaceConfirmationCard()`、`sessionConfirmationCard()` · 管理菜单和确认状态，生成编号和 CardKit 卡片。
- [src/bridge.ts](../../../src/bridge.ts#L1982) · `useWorkspace()`、`switchSession()`、`bindSession()`、`unbind()`、`saveState()` · 写入聊天选择、绑定和列表，关闭绑定已变的聊天跟进。
- [src/bridge.ts](../../../src/bridge.ts#L758) · `newSessionTarget()`、`createSession()`、`renameSession()` · 获取创建位置，调用宿主创建或改名并保存桥接状态。
- [src/help-card.ts](../../../src/help-card.ts#L81) · `helpText()`、`helpCard()` · 由共同的命令描述生成文字帮助和帮助卡，卡片展示当前操作目标。
- [src/bridge.ts](../../../src/bridge.ts#L2129) · `sendMenu()`、`renderHelp()`、`runHelpAction()`、`showNavigation()`、`handleAction()`、`receiveAction()` · 负责列表和帮助的发送、回退、回调应答、原卡更新及确认卡重试。

## 如何验证

以下用例以模拟宿主和飞书调用为证据。

| 用例名 | 前置条件和触发动作 | 关键断言 |
| --- | --- | --- |
| [help tabs and read-only shortcuts keep navigation tied to the original caller](../../../test/bridge/bridge.test.js#L1664) | 私聊启用卡片，打开帮助、切分栏，并从列表点「返回帮助」。 | 外部用户被拒。分栏回调先应答，随后 PATCH 原帮助卡。新列表和返回的帮助均回复原 `/help`，旧卡仍可操作。 |
| [reports failed navigation or card action and falls back to text](../../../test/bridge/bridge.test.js#L2102) | 模拟交互卡发送失败，发送 `/workspaces`、`/help`。 | 原消息收到工作区文字列表和含 `/resend` 的帮助文字。 |
| [handles plain commands, filters internal sessions, and creates a session from the current cwd](../../../test/bridge/bridge.test.js#L2137) | 以文字入口查看帮助和含内部会话的列表，再切换、新建、解绑和进入工作区。 | 帮助含 `/resend`，内部会话被过滤，新建用当前会话目录，唯一会话自动绑定，未绑定时普通文字无宿主提示词提交。 |
| [sessions prioritize current, then running and idle by latest update with stable ties](../../../test/helpers/navigation.test.js#L199) | 生成含当前会话、多个运行状态、时间并列及无效时间的两页会话卡。 | 同组排序稳定，第一页序号为 1–6，第二页为 1、7、8，当前会话始终在顶部。 |
| [list card positions match the numbered commands after ordering](../../../test/bridge/bridge.test.js#L1634) | 给当前工作区添加运行及空闲会话，打开工作区卡、会话卡，再发送数字命令。 | 卡片顺序与保存的序号一致，`/watch 2`、`/switch 3` 和 `/use 2` 命中对应项目。 |
| [switching from an older card keeps the latest numeric session mapping](../../../test/bridge/bridge.test.js#L1398) | 打开旧会话卡，查询新列表，然后在旧卡点击并发送数字命令。 | 旧卡切换不覆盖新列表的序号，数字命令按新列表绑定。 |
| [/use preserves the text result when confirmation cards are disabled or delivery fails](../../../test/bridge/bridge.test.js#L3670) | 关闭卡片或模拟创建、回复确认卡失败，发送 `/use Empty`。 | 文字确认包含工作区和空列表，状态中工作区已切换，会话未绑定。 |
| [a failed session confirmation PUT preserves the binding and allows the original switch to retry](../../../test/bridge/bridge.test.js#L1436) 与 [session reselect retries a failed disable PUT without creating or replying with another list](../../../test/bridge/bridge.test.js#L1498) | 模拟会话确认卡写入失败，或新列表已发送但旧按钮禁用失败。 | 切换已保存且原选择可重试。禁用失败重试只更新原确认卡。 |
| [help new and unbind execute their commands once and refresh the same page after ACK](../../../test/bridge/bridge.test.js#L1751) | 点击帮助「新建」并使 PATCH 失败，重按旧按钮，再用刷新后的按钮解绑。 | 创建一次，结果先回复，解绑后保留工作区，帮助原卡显示最新绑定状态。 |
| [renames the bound DSH session and stores the canonical title across chat bindings](../../../test/bridge/bridge.test.js#L155) 与 [rejects invalid or unauthorized renames and keeps the title on Host failure](../../../test/bridge/bridge.test.js#L184) | 运行中改名，或发送缺参、未授权及宿主拒绝的改名请求。 | 成功后各处使用宿主返回的名称，失败时旧名称保留。 |
| [/unbind closes the visible follow card without sending a later result](../../../test/bridge/follow-command.test.js#L699) | 跟进卡已显示时解除绑定，再让原轮次结束。 | 跟进卡结束，原跟进入口未收到后续结果。 |

**完整联调范围。** 在目标 DSH 版本连接测试私聊，分别开关卡片发送 `/help` 和 `/sessions`，对比实际消息类型与编号。关闭卡片时，原 `/help` 消息应收到含 `/resend` 的文字回复。启用卡片时，原 `/help` 消息应收到可操作的帮助卡。切换工作区和会话，观察列表原位变为确认、确认按钮发出新列表后禁用、后续普通消息进入所选会话。用帮助卡新建和解绑，观察回复位置、帮助上下文及解绑后的普通消息提示。运行中改名后从 DSH 与同会话的另一已绑定聊天确认名称。群聊关注按钮的显示及自动关注还需切换群待答开关实测。

### 场景 ①：帮助和列表

按[真实飞书联调共用指南](../feishu-integration-testing.md)确认构建、测试私聊和原绑定。使用现有卡片设置。全程用合成标记和相对时间记录证据。部分列表入口可能自动关注当前会话，优先使用已关注的测试会话。

1. 在飞书发送 `/help`。卡片开启时，切换「关注与待答」「维护与恢复」，再回到「工作区与会话」。预期切换都更新同一张帮助卡，卡片仍引用原 `/help`。卡片原本关闭时，预期原消息下出现含 `/resend` 的文字帮助。
2. 从帮助卡点击工作区及会话的「查看」，再从派生列表点击「返回帮助」。预期两类列表和返回的帮助都作为新回复关联原 `/help`，最初的帮助卡仍可切换分栏。
3. 分别发送 `/workspaces` 和 `/sessions`，对比命令和帮助入口的编号。核对当前工作区或会话置首，以及会话范围、状态和顺序与 DSH 的可见列表一致。有多页时翻页并刷新，核对当前会话仍独立显示在顶部，其他行沿用当次列表的全局序号。最后发送 `/status`，对比步骤开始前的绑定，并从 DSH 事件确认这组命令未启动新轮次。

### 场景 ②：切换、改名、解绑与恢复

记下私聊的原工作区、绑定和测试会话原名称。优先使用同一工作区内两个现有的 `开发自动测试-` 会话，分别记为 A、B。只在初始工作区可恢复、目标也获授权时测试工作区切换。

1. 如符合工作区切换条件，发送 `/workspaces`，在目标工作区点「进入」。有卡片时预期原列表变为确认卡，点「会话管理」后在确认卡消息下收到新列表，原确认按钮禁用。核对 DSH 提供的会话范围，只有一个可见会话时应自动绑定。随后用 `/sessions` 列出当前范围，通过卡片选择 B，或在关卡环境使用 `/switch <当次序号>`。卡片入口应在原位显示确认，点「重新选择」后应收到新列表，原确认按钮禁用。
2. 发 `/status`，再发送含合成标记的普通消息，请求只回该标记。预期飞书结果关联这条普通消息，DSH 只有 B 收到该输入并结算该轮。
3. 对 B 发送 `/rename 开发自动测试-NAV-<短随机串>`，从回执、`/status` 和 DSH 会话元数据核对宿主保存的名称。有授权的另一测试聊天恰已绑定 B 时，可从其 `/status` 核对同名。紧接着用 `/rename` 恢复 B 的原名称，并在两端复查。
4. 发送 `/unbind`，或从新开的帮助卡点「解除」。预期飞书确认解绑，使用帮助按钮时原帮助卡也应刷新。发送新的合成标记，预期飞书提示未绑定，DSH 无该标记对应的输入或轮次。
5. 如切过工作区，先 `/use <原工作区>`。再从最新 `/sessions` 绑定原会话，或在初始未绑定时保持未绑定。用 `/status` 和工作区当前项核对恢复。若导航自动关注了测试对象，按测试前记录核对原有关注。对原本从未关注的对象执行取关会留下持久抑制，无法精确恢复初始状态。

### 真实联调记录

测试环境为 DSH `0.3.0-rc.1`、飞书桥 `0.1.8-pre.r002`、已启用卡片的飞书 Web 测试私聊。操作由 Agent 在已登录页面完成。

| 场景 | 飞书侧 | DSH 侧与结论 |
| --- | --- | --- |
| 场景 ①：帮助和列表 | 切换帮助分栏时保留原卡。工作区和会话列表都引用原 `/help`，工作区列表能翻页并返回帮助。`/workspaces` 和 `/sessions` 各收到单独列表，`/sessions` 当前会话置顶。 | 操作后仍绑定原测试会话。完整列表编号和宿主目录逐行对照未完成。 |
| 场景 ②：切换、改名、解绑与恢复 | 点击现有测试会话的「切换」后出现确认，测试消息收到一条原位回复。改名后恢复原名。解绑后探针收到未绑定提示，随后恢复原关联。 | 以测试消息认领为 `00:00`，只在目标会话认领一次，`00:12.419` 正常结束。两个测试会话都没有收到解绑探针。未另切工作区。 |
