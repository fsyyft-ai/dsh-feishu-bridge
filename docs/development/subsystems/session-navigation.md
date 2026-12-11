<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 工作区与会话导航

[相关教训](../LESSONS.md#session-navigation)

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
| `/new`、会话列表卡「新建会话」、帮助卡「新建」 | 优先在已选工作区创建，否则尝试使用当前绑定会话的工作目录。无可用位置时，文字命令和帮助按钮回复选择工作区的指引。会话列表按钮提示「请先选择工作区，再新建会话。」，原列表及绑定保持原状，宿主不收到创建请求。宿主返回新会话 ID 后保存绑定。文字命令直接回复结果，会话列表按钮刷新原列表到第一页，帮助按钮回复结果并刷新帮助原卡。 |
| `/rename <新名称>` | 给当前绑定会话改名，运行中的会话也可提交改名。以宿主返回的名称更新会话快照、各聊天对同一会话的绑定名称、列表和题卡返回状态，再保存并回执。缺少名称或绑定、宿主缺少改名能力、宿主拒绝名称或调用失败时给出提示。 |
| `/unbind` 或帮助卡「解除」 | 清掉当前聊天的会话绑定，保留工作区选择。重新绑定前，新发普通消息收到未绑定提示。文字命令在原消息下回复，帮助按钮在帮助卡消息下回复并刷新该原卡。 |

绑定会话 ID 改变时会更新绑定版本，并结束该聊天已有的 `/follow`。符合待答路由的私聊或已启用群待答的群聊，在文字 `/help`、列表查询及列表刷新或翻页时会尝试关注当前绑定。`/use`、`/switch`、`/new` 及列表卡对应操作在绑定处理后尝试关注目标会话。已经关注或显式取关后抑制自动关注的会话保留原关注状态。点击帮助卡的列表「查看」直接查询列表，帮助卡「新建」「解除」复用命令处理。解绑时保留原有关注和取关抑制，见 [QUESTION-02](session-questions.md#业务测试矩阵)。

帮助卡「新建」「解除」先应答，再核对按钮版本和展示时的操作目标。目标已变或按钮版本过期时先刷新帮助卡，请用户重新确认。执行后版本失效，即使结果回复或原卡更新失败，重按旧按钮也只触发刷新。列表和帮助菜单的按钮绑定发起人、聊天和原卡消息 ID，校验当前授权，通常十分钟有效，列表翻页和刷新沿用有效期，进入确认卡时重新计时，连接重建或桥接停止后菜单失效。

会话列表的新建按钮通过回调提示缺少创建位置。若查询较慢，回调先提示处理中，随后在原列表卡下回复选择工作区的提示。

## 实现依据

- [src/bridge.ts](../../../src/bridge.ts#L624) · `receiveMessage()`、`command()`、`autoWatch()` · 校验发送者，分派文字和卡片入口，以及处理导航触发的自动关注。
- [src/bridge.ts](../../../src/bridge.ts#L2041) · `refreshWorkspaces()`、`listWorkspaces()`、`listSessions()`、`refreshSessions()`、`visibleSessions()`、`pick()` · 从宿主刷新列表，主会话列表接口失败时尝试查询接口，保留可用快照并过滤、排序和保存列表。
- [src/navigation.ts](../../../src/navigation.ts#L49) · `createNavigation()`、`orderNavigationItems()`、`formatUpdatedAt()`、`navigationCard()`、`workspaceListCard()`、`workspaceConfirmationCard()`、`sessionConfirmationCard()` · 管理菜单和确认状态，生成编号和 CardKit 卡片。
- [src/bridge.ts](../../../src/bridge.ts#L2080) · `useWorkspace()`、`switchSession()`、`bindSession()`、`unbind()`、`saveState()` · 写入聊天选择、绑定和列表，关闭绑定已变的聊天跟进。
- [`newSessionTarget()`、`createSession()`、`renameSession()`](../../../src/bridge.ts#L766) · 获取创建位置，调用宿主创建或改名并保存桥接状态。会话列表按钮在[回调分派](../../../src/bridge.ts#L2725)中检查创建位置。
- [src/help-card.ts](../../../src/help-card.ts#L81) · `helpText()`、`helpCard()` · 由共同的命令描述生成文字帮助和帮助卡，卡片展示当前操作目标。
- [src/bridge.ts](../../../src/bridge.ts#L2227) · `sendMenu()`、`renderHelp()`、`runHelpAction()`、`showNavigation()`、`handleAction()`、`receiveAction()` · 负责列表和帮助的发送、回退、回调应答、原卡更新及确认卡重试。

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| NAV-01 | 卡片开启，发送 `/help` 并切换三个分栏。 | 初次显示工作区与会话。切栏回调先应答，再 PATCH 同一张帮助卡并显示选中分栏。 | [help tabs and read-only shortcuts keep navigation tied to the original caller](../../../test/bridge/bridge.test.js#L1664) | [场景 ①，步骤 1](#场景-①帮助和列表)。部分覆盖，缺少应答与 PATCH 时序取证。 |
| NAV-02 | 关闭卡片，或使首次帮助、列表卡创建或发送失败，再发送 `/help` 和列表命令。另令既有列表刷新失败。 | 原命令收到文字帮助或有序列表。刷新失败时，关联列表入口收到相同排序的文字列表。 | [handles plain commands, filters internal sessions, and creates a session from the current cwd](../../../test/bridge/bridge.test.js#L2137)、[reports failed navigation or card action and falls back to text](../../../test/bridge/bridge.test.js#L2102)、[falls back to plain session navigation when the rich reply fails](../../../test/bridge/bridge.test.js#L3122)、[`[NAV-02] initial CardKit creation failure returns the ordered text list to each command`](../../../test/bridge/navigation-scenarios.test.js#L120)、[`[NAV-02] failed in-place list refresh replies to the original command in refreshed order`](../../../test/bridge/navigation-scenarios.test.js#L135) | [场景 ①，步骤 1、3](#场景-①帮助和列表)。部分覆盖，按现有设置走关卡分支，缺少创建、回复或更新失败注入。 |
| NAV-03 | 从帮助卡分别打开工作区、会话列表，再点派生列表「返回帮助」。 | 派生列表和返回的帮助均另回复原 `/help`，原帮助卡仍可用。若宿主查询缓慢，先得到处理中提示，之后才收到派生卡。 | [help tabs and read-only shortcuts keep navigation tied to the original caller](../../../test/bridge/bridge.test.js#L1664)、[a slow help shortcut acknowledges the click before delivering the new CardKit list](../../../test/bridge/bridge.test.js#L2052) | [场景 ①，步骤 2](#场景-①帮助和列表)。部分覆盖，缺少对宿主查询慢及应答顺序的控制。 |
| NAV-04 | 分别查看已选、未选或所选工作区已经消失时的列表。会话含仅登记、仅目录匹配、范围外及内部会话。 | 工作区列表当前项置首。会话按工作区登记或目录匹配筛选，无有效工作区时列出可见会话。内部、子会话及明确空白会话被过滤。 | [workspace session management replies with a fresh session list for the selected workspace](../../../test/bridge/bridge.test.js#L3754)、[handles plain commands, filters internal sessions, and creates a session from the current cwd](../../../test/bridge/bridge.test.js#L2137)、[list card positions match the numbered commands after ordering](../../../test/bridge/bridge.test.js#L1634)、[`[NAV-04] a listed workspace admits either registry membership or cwd and falls back when the workspace is missing`](../../../test/bridge/navigation-scenarios.test.js#L155) | [场景 ①，步骤 3](#场景-①帮助和列表)、[场景 ②，步骤 1](#场景-②切换改名解绑与恢复)。部分覆盖，缺少各类宿主数据的独立前置条件。 |
| NAV-05 | 列表有多页及同时间或无效时间的项，翻页、刷新，再按列表序号 `/use` 或 `/switch`。 | 当前项置首，会话同组依更新时间排序、并列保宿主顺序，时间用北京时间或显示未知。跨页保持当前会话及全局号；翻页和刷新原位更新，数字命令命中列表项。 | [sessions prioritize current, then running and idle by latest update with stable ties](../../../test/helpers/navigation.test.js#L199)、[session pagination, refresh and subscription retries update the same CardKit list after the ACK](../../../test/bridge/bridge.test.js#L1558)（翻页及刷新断言）、[list card positions match the numbered commands after ordering](../../../test/bridge/bridge.test.js#L1634) | [场景 ①，步骤 3](#场景-①帮助和列表)、[场景 ②，步骤 1、5](#场景-②切换改名解绑与恢复)。部分覆盖，缺少同时间、无效时间及应答顺序的专门核对。 |
| NAV-06 | 宿主主列表报错，先让备用接口恢复，再令备用接口及工作区注册表故障。工作区注册表含缺标题的记录。 | 备用接口仍可列出会话，两条刷新路径都失败时使用前次可用会话快照。工作区以路径或 ID 作缺失标题的回退，注册表故障时仍可列出之前的工作区。 | [uses cached workspace and session query metadata when Host lookups fail](../../../test/bridge/bridge.test.js#L2603)、[`[NAV-06] both list endpoints retain the latest usable snapshots after Host failures`](../../../test/bridge/navigation-scenarios.test.js#L183) | 待补充。缺少宿主接口故障和快照预置的步骤。 |
| NAV-07 | 用 `/use` 或列表「进入」选择空、唯一或多会话的工作区。再用未知工作区参数。 | 已选工作区保存并清除旧绑定，唯一会话自动绑定。文字入口另回复确认卡或文字，按钮原位确认。未知工作区回复错误并保留原状态。 | [/use replies with the Enter confirmation card and supports both follow-up actions](../../../test/bridge/bridge.test.js#L3613)、[updates the original workspace card after a slow selection has acknowledged the click](../../../test/bridge/bridge.test.js#L3569)、[/use replies with the existing error for an unknown workspace when cards are enabled](../../../test/bridge/bridge.test.js#L3659)、[/use preserves the text result when confirmation cards are disabled or delivery fails](../../../test/bridge/bridge.test.js#L3670)、[`[NAV-07] moving to a workspace with several sessions clears the previous binding without auto-selecting`](../../../test/bridge/navigation-scenarios.test.js#L213) | [场景 ②，步骤 1、5](#场景-②切换改名解绑与恢复)。部分覆盖，缺少未知工作区、确认卡发送故障及空工作区分支。 |
| NAV-08 | 用 `/switch` 或会话卡绑定另一会话，再发普通探针。在同工作区新开列表后操作旧卡，再用最新数字序号。 | 文字入口回复状态，卡片先应答后确认。旧卡按其项目 ID 切换，保留最新序号。普通探针只进入所选会话，结果回复对应探针。 | [session selection acknowledges before replacing the original CardKit list with confirmation](../../../test/bridge/bridge.test.js#L1377)、[switching from an older card keeps the latest numeric session mapping](../../../test/bridge/bridge.test.js#L1398)、[`[NAV-08] card and text selection route ordinary prompts only to the selected session`](../../../test/bridge/navigation-scenarios.test.js#L228) | [场景 ②，步骤 1–2](#场景-②切换改名解绑与恢复)。部分覆盖，缺少旧卡点击后按新序号切换和应答顺序取证。 |
| NAV-09 | 在原工作区或会话卡选择后令确认 PUT 失败并重试，或在超时后从已可见的会话确认点「重新选择」。 | 选择已保存。旧操作可重试，卡锁只延迟重试一次；会话卡已显示确认时，可由该按钮继续发新列表。 | [a failed workspace confirmation update keeps the original Enter action retryable](../../../test/bridge/bridge.test.js#L3880)、[workspace confirmation returns its callback before the first CardKit PUT and waits again before retrying a lock](../../../test/bridge/bridge.test.js#L3857)、[a failed session confirmation PUT preserves the binding and allows the original switch to retry](../../../test/bridge/bridge.test.js#L1436)、[session reselect works when the confirmation PUT times out after Feishu may have applied it](../../../test/bridge/bridge.test.js#L1453) | 待补充。缺少 PUT 失败、限时卡锁及已送达但回执超时的故障控制。 |
| NAV-10 | 从工作区确认点「重新选择」或「会话管理」，或从会话确认点「重新选择」。同时点击两项或在首次点击前关卡。 | 新列表回复确认消息，送达后禁用原按钮。并发只发送先成功的一份列表，关卡时使用文字列表。 | [/use replies with the Enter confirmation card and supports both follow-up actions](../../../test/bridge/bridge.test.js#L3613)、[concurrent confirmation clicks send only the winning list](../../../test/bridge/bridge.test.js#L3769)、[workspace confirmation replies with text when interactive lists are disabled](../../../test/bridge/bridge.test.js#L3839)、[session reselect retries a failed list reply and disables only the original confirmation](../../../test/bridge/bridge.test.js#L1471)、[`[NAV-10] a session confirmation first used with cards disabled replies with text and disables the original button`](../../../test/bridge/navigation-scenarios.test.js#L247) | [场景 ②，步骤 1](#场景-②切换改名解绑与恢复)。部分覆盖，缺少工作区「重新选择」、并发及关卡后操作。 |
| NAV-11 | 让确认按钮发新列表失败，或列表已送达但禁用旧按钮失败，再点击原确认按钮。 | 前者保留可重试，复用发送标识和内容；后者仅补禁用按钮，已送达列表保留且不重复发送。 | [workspace confirmation retries a failed list reply before disabling its buttons](../../../test/bridge/bridge.test.js#L3804)、[workspace confirmation retries failed button disabling without replying with another list](../../../test/bridge/bridge.test.js#L3823)、[session reselect retries a failed list reply and disables only the original confirmation](../../../test/bridge/bridge.test.js#L1471)、[session reselect retries a failed disable PUT without creating or replying with another list](../../../test/bridge/bridge.test.js#L1498) | 待补充。缺少独立控制列表发送和旧卡更新失败的步骤。 |
| NAV-12 | 使用别人的列表、错聊天或消息、过期菜单；切换工作区后尝试原工作区的会话列表或确认。 | 未授权或不匹配操作被拒，已变更的会话范围不会被旧卡恢复。工作区确认的「重新选择」仍可打开当前工作区列表。 | [navigation tokens bind to requester, chat and card, preserve expiry, and evict in order](../../../test/helpers/navigation.test.js#L13)、[navigation paginates, refreshes in place, and enforces owner, card, chat, and current workspace](../../../test/bridge/bridge.test.js#L1273)、[session reselect rejects an unconsumed confirmation after changing workspaces](../../../test/bridge/bridge.test.js#L1548)、[workspace session management rejects a stale confirmation after changing workspaces](../../../test/bridge/bridge.test.js#L3791) | 待补充。缺少多操作者、等待过期和已切工作区旧卡的步骤。 |
| NAV-13 | 用命令、会话卡或帮助卡新建。分别有已选工作区、仅绑定会话目录或没有可用位置。另模拟宿主未返回新会话 ID。 | 优先使用工作区，其次使用会话目录。宿主返回新 ID 后才绑定。命令回复结果、列表刷新第一页、帮助入口回复并更新原卡。无位置时各入口提示先选工作区，列表按钮保留原列表页和绑定，宿主无创建请求。 | [handles plain commands, filters internal sessions, and creates a session from the current cwd](../../../test/bridge/bridge.test.js#L2137)、[help new and unbind execute their commands once and refresh the same page after ACK](../../../test/bridge/bridge.test.js#L1751)、[help new uses the current session cwd and refreshes when it changes](../../../test/bridge/bridge.test.js#L1836)、[help new explains a missing target](../../../test/bridge/bridge.test.js#L1836)、[`[NAV-13] new from the second page binds the returned session and refreshes the original list to page one`](../../../test/bridge/navigation-scenarios.test.js#L268)、[`[NAV-13] no creation target keeps the chat unbound for command and list button`](../../../test/bridge/navigation-scenarios.test.js#L291)、[`[NAV-13] a Host response without a new session ID keeps the previous binding for command and list button`](../../../test/bridge/navigation-scenarios.test.js#L316) | [新建会话联调](#新建会话联调)。宿主未返回 ID 由自动化模拟。 |
| NAV-14 | 在帮助卡显示后变更新建目录，或新建已执行但帮助原卡 PATCH 失败并重按旧按钮。 | 目标变化或旧按钮先刷新帮助并请重新确认。新建至多执行一次，动作回执关联帮助卡。 | [help new uses the current session cwd and refreshes when it changes](../../../test/bridge/bridge.test.js#L1836)、[help new and unbind execute their commands once and refresh the same page after ACK](../../../test/bridge/bridge.test.js#L1751) | 待补充。缺少目标变化及原卡更新失败的可执行步骤。 |
| NAV-15 | 对运行中的绑定会话 `/rename`，另试缺参、未绑定、未授权、无宿主能力和宿主拒绝。 | 成功使用宿主保存的名称并更新相关聊天、列表及已有返回点；失败显示提示且旧名称仍可见。 | [renames the bound DSH session and stores the canonical title across chat bindings](../../../test/bridge/bridge.test.js#L155)、[rejects invalid or unauthorized renames and keeps the title on Host failure](../../../test/bridge/bridge.test.js#L184) | [场景 ②，步骤 3](#场景-②切换改名解绑与恢复)。部分覆盖，缺少确保会话运行的前置状态及负向分支。 |
| NAV-16 | 用 `/unbind` 或帮助「解除」，再发普通探针。解绑对关注和正在跟进的影响见 [QUESTION-02](session-questions.md#业务测试矩阵) 与 [FOLLOW-11](session-follow.md#业务测试矩阵)。 | 保留工作区、清除会话，帮助按钮关联帮助卡回复并刷新原卡。普通探针收到未绑定提示且不投递到宿主。 | [handles plain commands, filters internal sessions, and creates a session from the current cwd](../../../test/bridge/bridge.test.js#L2137)、[help new and unbind execute their commands once and refresh the same page after ACK](../../../test/bridge/bridge.test.js#L1751)、[`[NAV-16] a help unbind reply stays under its card and the next prompt never reaches the Host`](../../../test/bridge/navigation-scenarios.test.js#L333) | [场景 ②，步骤 4–5](#场景-②切换改名解绑与恢复) |
| NAV-17 | 帮助切栏应答后 PATCH 失败并再点；或在更新等待中停止桥接、重连，或切换工作区等待列表时关闭连接。 | 同连接失败提示关联帮助卡，允许重试；已停用或替换的连接不再发旧菜单更新或迟到的错误回复。 | [a failed help tab PATCH replies to the help card and the same button can retry](../../../test/bridge/bridge.test.js#L1972)、[stopping after a help tab ACK skips the delayed IM PATCH](../../../test/bridge/bridge.test.js#L1997)、[reconnecting drops queued help clicks and late failure replies from the old connection](../../../test/bridge/bridge.test.js#L2010)、[stopping a session callback before the first PUT skips that CardKit update](../../../test/bridge/bridge.test.js#L1614)、[stopping a session callback before the locked retry skips that CardKit update](../../../test/bridge/bridge.test.js#L1614)、[/use skips confirmation delivery when shutdown interrupts session listing](../../../test/bridge/bridge.test.js#L3722)、[/use does not send a late text fallback through a replacement connection](../../../test/bridge/bridge.test.js#L3691) | 待补充。缺少停桥、重连和失败发生在指定窗口的控制步骤。 |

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
| [`/unbind closes the visible follow card without sending a later result`](../../../test/bridge/follow-command.test.js#L703) | 跟进卡已显示时解除绑定，再让原轮次结束。 | 跟进卡结束，原跟进入口未收到后续结果。 |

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

### 新建会话联调

按[真实飞书联调共用指南](../feishu-integration-testing.md)在独立测试聊天启用卡片，记下初始绑定及 DSH 会话列表。分别准备未选工作区且未绑会话、仅绑有目录的测试会话、已选测试工作区三种状态。建立仅有会话绑定的状态时，在未选工作区的聊天里使用 `/sessions` 和 `/switch`。

1. 在没有创建位置的聊天发送 `/new`，在帮助卡点「新建」，再从 `/sessions` 列表点「新建会话」。前两种入口在各自的消息或帮助卡下回复工作区指引。列表按钮提示先选择工作区，保留原卡内容及页码。用 `/status` 和 DSH 会话列表核对仍未绑定且未新增会话。
2. 有会话目录或已选工作区时，分别从 `/new`、列表「新建会话」和帮助「新建」执行。列表有多页时从第二页点击。每次在 DSH 核对新会话归属和目录，在飞书用 `/status` 确认新绑定，并核对文字回复位置、列表原位返回第一页或帮助原卡刷新。测试后用 `/rename` 给新会话加 `开发自动测试-` 标记，按测试环境的清理约定处理，并恢复原绑定与订阅。未选工作区的分支使用可丢弃测试聊天，以便保留其他聊天的初始设置。

### 真实联调记录

测试环境为 DSH `0.3.0-rc.1`、飞书桥 `0.1.8-pre.r002`、已启用卡片的飞书 Web 测试私聊。操作由 Agent 在已登录页面完成。

| 场景 | 飞书侧 | DSH 侧与结论 |
| --- | --- | --- |
| 场景 ①：帮助和列表 | 切换帮助分栏时保留原卡。工作区和会话列表都引用原 `/help`，工作区列表能翻页并返回帮助。`/workspaces` 和 `/sessions` 各收到单独列表，`/sessions` 当前会话置顶。 | 操作后仍绑定原测试会话。完整列表编号和宿主目录逐行对照未完成。 |
| 场景 ②：切换、改名、解绑与恢复 | 点击现有测试会话的「切换」后出现确认，测试消息收到一条原位回复。改名后恢复原名。解绑后探针收到未绑定提示，随后恢复原关联。 | 以测试消息认领为 `00:00`，只在目标会话认领一次，`00:12.419` 正常结束。两个测试会话都没有收到解绑探针。未另切工作区。 |
