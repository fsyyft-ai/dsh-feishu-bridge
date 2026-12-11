<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话模型切换

[相关教训](../LESSONS.md#session-models)

## 职责与边界

飞书桥接通过 `/models`、帮助卡「模型」和 `/model` 查阅可用模型或切换当前聊天绑定的 DSH 会话。宿主提供模型目录和调用配置校验，桥接通过该会话的 `Agent.model.select()` 写入会话选择。宿主控制器的全局默认模型保存流程在此路径之外，其他会话各自保有模型选择。多个聊天绑定同一会话时，操作指向同一个 Agent。工作区选择和会话绑定见[工作区与会话导航](session-navigation.md)。

## 入口与行为

### 模型列表与选择卡

- `/models` 需要当前聊天已绑定会话、启用飞书卡片，而且会话可选择模型并处于空闲。目录优先调用 `modelController.catalog()`，接口缺失时兼容 `sessionController.modelCatalog()`。旧接口的回退以方法是否可用为条件，新接口调用失败时返回错误提示。
- 帮助卡「模型」复用 `/models` 的查询，在原 `/help` 消息下单独回复选择卡，原帮助卡可继续使用。打不开选择卡或发送失败时给出对应的文字提示，帮助入口的失败提示回复在帮助卡消息下。关卡时 `/models` 提示开启卡片，已知模型名称时仍可用 `/model` 切换。
- 选择卡显示会话和当前模型。所有选项放在一个静态下拉框，依次列出 DeepSeek 账号、DeepSeek 官方、其余供应商。其余供应商及各供应商内部的模型沿用宿主顺序。选项从 1 编号，显示「供应商 / 模型」，当前模型可匹配时标「（当前）」并预选。当前模型未收录时显示其 `provider / model`，无当前模型时显示「未知」。长选项只截短显示文字，选择值仍指向原模型。
- 回调校验当前授权、发起人、聊天、消息、菜单有效期和绑定版本，并从下拉框选项读取目标。指向卡片初始模型的选择无效。有效选择先应答，经宿主校验并写入后 PATCH 原卡，显示「已切换模型」并移除下拉框。PATCH 失败会提示切换已经生效，同一选项可以补发更新。如果会话模型已从别处再次改变，拒绝旧卡补发。已经处理过的卡拒绝改点其他选项。

### 文字切换与有效范围

| 入口 | 解析和反馈 |
| --- | --- |
| `/model` | 回复用法及 `/models` 提示。 |
| `/model <模型名称>` 或 `/model <provider>/<model>` | 即时查目录，按忽略大小写和连续空白的完整值匹配。先尝试 `provider/model` 组合 ID，再尝试显示名称、模型 ID 和「供应商 / 模型」完整标题。有多个匹配时列出可用的完整 ID 命令。关闭卡片时仍可用。 |
| `/model <序号>` | 使用当前聊天、当前绑定版本和连接中最后一张成功发送的模型卡的序号，来源可以是 `/models` 或帮助卡。新卡发送失败或缺少有效回执时保留原序号。解绑再绑回同一会话也要重开列表。若目录中的某个编号模型被移除，使用它会收到不可用提示，其他既有编号仍按原列表解析。 |

文字命令与卡片共用写入前检查。宿主提供图片准入锁时，模型选择按同一把锁的顺序执行。切换前确认供应商仍提供目标模型且可解析调用配置，再复核入口权限、Agent 实例和运行状态。会话正在运行时提示等本轮结束，验证期间开始运行也会阻止写入。缺少模型选择能力、目标为子 Agent 或缺少宿主校验接口时给出不支持提示。文字命令选到当前模型会返回「当前已使用」，只在模型变化时写入。

## 实现依据

- [src/bridge/host.ts](../../../src/bridge/host.ts#L155) · `modelCatalogReader()`、`serializeModelSelection()` · 读取宿主目录，兼容旧方法，并在可用时复用图片准入锁。
- [src/model-card.ts](../../../src/model-card.ts#L14) · `modelItems()`、`sameModel()`、`modelCard()` · 按供应商及模型顺序生成选项，按供应商 ID 和模型 ID 识别当前项，并渲染选择和结果卡。
- [src/bridge.ts](../../../src/bridge.ts#L2234) · `showModels()`、`switchModelByText()`、`selectSessionModel()`、`useModelMenu()` · 检查绑定和运行状态，记录成功的列表，解析文字参数，调用宿主并更新原模型卡。
- [src/bridge.ts](../../../src/bridge.ts#L2508) · `receiveAction()` · 校验菜单并分派帮助入口和下拉框回调。
- [src/navigation.ts](../../../src/navigation.ts#L49) · `createNavigation()` · 绑定菜单发起人、聊天、消息及有效期，并在连接变更时作废。

## 如何验证

### 业务测试矩阵

| 场景编号 | 业务场景（前置条件与操作） | 可观察的预期结果 | 自动化用例 | 真实联调步骤 |
| --- | --- | --- | --- | --- |
| MODEL-01 | 空闲已绑定且启用卡片，分别发 `/models` 和点帮助卡「模型」。 | 两者打开同一目录的选择卡。帮助入口另回复原 `/help`，原帮助卡仍可切换分栏。 | [`/models selects only on the bound session and refreshes its card after acknowledging`](../../../test/bridge/model-command.test.js#L437)、[`the help model shortcut sends a separate picker and keeps the original help card usable`](../../../test/bridge/model-command.test.js#L542)、[`[MODEL-01] help and command open the same choices under their respective messages`](../../../test/bridge/model-command.test.js#L1148) | [场景 ⑫，步骤 1](#场景-⑫查看切换与恢复会话模型) |
| MODEL-02 | 目录含多个供应商及长名称，分别查看当前模型在目录内、已不在目录和未知的选择卡。 | 所有候选在单个下拉框，DeepSeek 账号和官方置前，其余沿用宿主顺序。当前候选标记并预选，非目录模型显示自身 ID，未知模型显示「未知」。长名称只截短显示值。 | [`the model dropdown follows the DSH provider and model order and labels DeepSeek account models`](../../../test/bridge/model-command.test.js#L412)、[`long provider and model names fit within the Feishu option text limit`](../../../test/bridge/model-command.test.js#L573)、[`the picker describes the current model when it is outside the catalog`](../../../test/bridge/model-command.test.js#L657)、[`the picker describes the current model when it is unknown`](../../../test/bridge/model-command.test.js#L657)、[`[MODEL-02] a truncated option still selects the complete provider and model IDs`](../../../test/bridge/model-command.test.js#L888) | [场景 ⑫，步骤 1](#场景-⑫查看切换与恢复会话模型)。部分覆盖，未安排多供应商顺序、超长名称和目录缺少当前项的核对。 |
| MODEL-03 | 用新版或仅旧版宿主目录打开选择卡并按名称切换，再让新版目录调用失败。 | 新版方法可用时优先用新版，缺失才用旧版。失败回复文字，保留当前模型。 | [`DSH RC model catalog powers both the picker and name lookup without the legacy method`](../../../test/bridge/model-command.test.js#L204)、[`[MODEL-03] both entries prefer the modern catalog and only use legacy when it is absent`](../../../test/bridge/model-command.test.js#L905) | 待补充。缺少按宿主版本或可控目录失败分别复现的步骤。 |
| MODEL-04 | 空闲已绑定，从原下拉框选同供应商或另一供应商的模型，再点原项或其他项。 | 先应答再校验、写入和更新同一张卡。结果移除选择框，重复同项无额外模型写入，其他项被拒。只改目标会话，用户默认及其他会话保持原选择。 | [`/models selects only on the bound session and refreshes its card after acknowledging`](../../../test/bridge/model-command.test.js#L437)、[`the model picker selects a different provider directly from the original dropdown`](../../../test/bridge/model-command.test.js#L470)、[`[MODEL-04] selection acknowledges before host validation and updates only the bound Agent`](../../../test/bridge/model-command.test.js#L930)。共用夹具核对全局模型选择 API 无调用。 | [场景 ⑫，步骤 2、5](#场景-⑫查看切换与恢复会话模型)。部分覆盖，缺少重复回调和应答与更新时序取证。 |
| MODEL-05 | 发无参 `/model`，关卡时按完整显示名或 `provider/model` 切换，同名、未知名称及无效或未列序号分别提交。 | 无参回复用法。准确目标切换成功，重复选择提示当前已使用。歧义列完整 ID，无法识别或无效序号提示 `/models`，模型保持原值。 | [`/model without arguments replies with usage without opening a picker`](../../../test/bridge/model-command.test.js#L184)、[`/model switches by a display name with spaces without a picker or enabled cards`](../../../test/bridge/model-command.test.js#L191)、[`/model reports ambiguous names with provider/model IDs and accepts a qualified ID`](../../../test/bridge/model-command.test.js#L230)、[`/model guides unknown names and invalid or unlisted numbers to /models`](../../../test/bridge/model-command.test.js#L245)、[`[MODEL-05] text normalizes complete labels and prefers a qualified ID over a colliding name`](../../../test/bridge/model-command.test.js#L975) | [场景 ⑫，步骤 1–2、4](#场景-⑫查看切换与恢复会话模型)。部分覆盖，缺少未知名称及无效或未列序号。 |
| MODEL-06 | 同一聊天先后经命令与帮助打开选择卡，在另一个聊天试原序号。目录重排后模拟新卡发送失败或回执缺失。 | 仅当前聊天使用最近成功且具有可用回执的卡片序号。新卡失败时保留之前的序号，成功后使用新列表。 | [`/model uses the last successfully sent numbers for the current chat`](../../../test/bridge/model-command.test.js#L255)、[`/models rejects a missing card receipt and keeps the previous model numbers`](../../../test/bridge/model-command.test.js#L281)、[`/models rejects a blank card receipt and keeps the previous model numbers`](../../../test/bridge/model-command.test.js#L281)、[`/model maps the numbers from the picker opened through /help`](../../../test/bridge/model-command.test.js#L301) | [场景 ⑫，步骤 1、3](#场景-⑫查看切换与恢复会话模型)。部分覆盖，只安排成功卡序号，缺少帮助卡实际取号、跨聊天及发送或回执失败。 |
| MODEL-07 | 保留旧卡，解绑后重绑同一会话，再用旧卡及旧序号。 | 两个旧入口都提示重开列表且无写入。重新发送选择卡后恢复可用。 | [`/model requires a new list after the chat unbinds and rebinds to the same session`](../../../test/bridge/model-command.test.js#L338)、[`the picker stays stale after the chat unbinds and then returns to the same session`](../../../test/bridge/model-command.test.js#L607) | [场景 ⑫，步骤 3](#场景-⑫查看切换与恢复会话模型)。部分覆盖，安排验证旧入口失效，未随后用新卡再选。 |
| MODEL-08 | 选择卡打开后，换操作人、聊天、卡片或 token，提交初始模型、无效选项或旧翻页回调。另在开卡后关闭卡片或等到有效期结束。 | 这些回调被拒且不改模型、不更新卡。仅发送旧翻页回调后，原下拉框仍可正常选择。 | [`the picker rejects clicks from a different owner, chat, or card and rejects stale choices`](../../../test/bridge/model-command.test.js#L591)、[`the picker rejects legacy pagination events and invalid model choices`](../../../test/bridge/model-command.test.js#L636)、[`a rejected legacy pagination event leaves the original dropdown selectable`](../../../test/bridge/model-command.test.js#L682)、[`disabling cards after the picker opens blocks selection and rejects legacy pagination`](../../../test/bridge/model-command.test.js#L744)、[`[MODEL-08] the actual picker token can be used just before expiry but is rejected at ten minutes`](../../../test/bridge/model-command.test.js#L992) | 待补充。缺少真实旧卡失效和关卡后点击的操作。伪造回调由自动化构造。 |
| MODEL-09 | 目标模型在列表送达后下架，再用旧序号或旧下拉选项选择它。 | 提示不可用并保留模型。其他编号仍按最近送达的原列表解析。 | [`/model skips an unavailable numbered candidate without renumbering the list`](../../../test/bridge/model-command.test.js#L322)、[`the picker rejects a model removed by its provider after rendering`](../../../test/bridge/model-command.test.js#L667) | 待补充。缺少隔离目录变更后复用旧入口的步骤。 |
| MODEL-10 | 在未绑定、运行中、关卡、无候选、子 Agent 或宿主缺能力时开 `/models`，并在运行中点帮助「模型」。 | 按原因提示，原模型保持。帮助入口的错误回复原帮助卡，卡片目录或发送错误不暴露内部异常。 | [`/models explains why it cannot open the picker when the chat has no bound session`](../../../test/bridge/model-command.test.js#L777)、[`/models explains why it cannot open the picker when the session is busy`](../../../test/bridge/model-command.test.js#L777)、[`/models explains why it cannot open the picker when the model catalog is empty`](../../../test/bridge/model-command.test.js#L777)、[`/models explains why it cannot open the picker when interactive cards are disabled`](../../../test/bridge/model-command.test.js#L777)、[`/models explains the failure when the session is a subagent`](../../../test/bridge/model-command.test.js#L801)、[`/models explains the failure when the host lacks the catalog API`](../../../test/bridge/model-command.test.js#L801)、[`/models explains the failure when the host cannot read the model catalog`](../../../test/bridge/model-command.test.js#L801)、[`/models explains the failure when Feishu cannot send the card`](../../../test/bridge/model-command.test.js#L801)、[`the help model shortcut explains why the picker cannot open`](../../../test/bridge/model-command.test.js#L504) | [场景 ⑫，步骤 1](#场景-⑫查看切换与恢复会话模型)。部分覆盖，只安排关卡命令，缺少其余原因及帮助入口失败步骤。 |
| MODEL-11 | 选择前已忙，或宿主校验期间变忙、撤销授权、目标 Agent 被替换或校验失败。另试目标会话或宿主已失去模型校验所需能力。 | 拒绝选择，保留模型和已打开的卡片，错误不泄露宿主诊断。运行结束后可通过原卡重试。 | [`a session becoming busy before selection keeps the running model`](../../../test/bridge/model-command.test.js#L759)、[`/model leaves the session unchanged when the session starts running during validation`](../../../test/bridge/model-command.test.js#L367)、[`selection keeps the model unchanged when the host replaces the Agent during model validation`](../../../test/bridge/model-command.test.js#L860)、[`selection keeps the model unchanged when the owner loses access during model validation`](../../../test/bridge/model-command.test.js#L860)、[`selection keeps the model unchanged when the session no longer supports selection`](../../../test/bridge/model-command.test.js#L860)（同组包含子 Agent 及两个宿主校验接口缺失）、[`host validation failure leaves the model unchanged and gives a safe explanation`](../../../test/bridge/model-command.test.js#L873)、[`[MODEL-11] a turn starting during pending validation leaves the card available for an idle retry`](../../../test/bridge/model-command.test.js#L1010) | [场景 ⑫，步骤 4](#场景-⑫查看切换与恢复会话模型)。部分覆盖，只安排忙时文字切换，缺少卡片竞争、校验期间变更及错误注入。绑定相关行为见 MODEL-15。 |
| MODEL-12 | 宿主提供图片准入锁，选择等待锁时关闭卡片。另在两个绑定同一会话的聊天中同时提交卡片和文字选择。 | 释放锁后复核资格，已关卡的操作回报菜单过期或无权操作且不写入。两入口通过宿主锁依序校验、写入。 | [`model selection shares the host image admission lock and rechecks card settings`](../../../test/bridge/model-command.test.js#L516)、[`[MODEL-12] text and picker selections on the same Agent share the Host admission order across chats`](../../../test/bridge/model-command.test.js#L1036) | 待补充。缺少受控的宿主锁、动作顺序和两端观察方法。 |
| MODEL-13 | 已成功写入但 PATCH 失败，再点同一项。另在重试前通过别处换模型。 | 当前仍是所选项时，仅补更原卡。当前已变化时拒绝旧卡重试。无额外模型写入。 | [`a repeated model click retries a failed card PATCH without selecting again`](../../../test/bridge/model-command.test.js#L706)、[`a stale PATCH retry is rejected after the current model changes through another entry`](../../../test/bridge/model-command.test.js#L724) | 待补充。缺少可控的卡片更新失败和外部切换步骤。 |
| MODEL-14 | `/models` 等待宿主目录时停止桥接，随后目录返回。 | 旧连接不再回复选择卡。 | [`stopping the bridge during catalog lookup prevents a late model card reply`](../../../test/bridge/model-command.test.js#L814) | 待补充。缺少目录等待及停桥窗口的控制步骤。 |
| MODEL-15 | 用 `/model` 或选择卡发起模型切换，在宿主校验等待期间从同一聊天的待答题卡请求改绑。另测状态恢复在校验途中替换原绑定。 | 同聊天改绑与模型操作串行，先写入原会话再执行改绑。若校验完成前原绑定已变化或被替换，提示重新发起，原、新会话都不执行本次模型切换，旧卡不更新为成功。 | [`[MODEL-15] a pending question switch waits behind text model validation in the same chat`](../../../test/bridge/model-command.test.js#L1078)、[`[MODEL-15] a pending question switch waits behind card model validation in the same chat`](../../../test/bridge/model-command.test.js#L1078)、[`[MODEL-15] text selection is rejected when a pending state restore replaces its binding`](../../../test/bridge/model-command.test.js#L1173)、[`[MODEL-15] card selection is rejected when a pending state restore replaces its binding`](../../../test/bridge/model-command.test.js#L1173)。前两条验证串行。后两条延迟隔离状态读取，在校验期间覆盖原绑定，核对拒绝回复、零写入和无卡片成功更新。 | [模型校验期间的绑定变化](#模型校验期间的绑定变化)覆盖同聊天串行，需能暂停宿主校验的授权环境。状态恢复竞态由隔离自动化验证。 |

以下用例检查模拟宿主和飞书请求。

| 用例名 | 前置条件和触发动作 | 关键断言 |
| --- | --- | --- |
| [`[MODEL-03] both entries prefer the modern catalog and only use legacy when it is absent`](../../../test/bridge/model-command.test.js#L905) | 新旧目录并存，分别用 `/models` 和 `/model`，再让新版失败和移除新版。 | 新版成功、失败都不调用旧版，移除后两入口使用旧版。 |
| [`the model dropdown follows the DSH provider and model order and labels DeepSeek account models`](../../../test/bridge/model-command.test.js#L412) | 以混合顺序提供供应商和模型，打开 `/models`。 | 只有一个下拉框，DeepSeek 账号及官方置前，其他顺序保留，正确标记并预选当前项。 |
| [`the help model shortcut sends a separate picker and keeps the original help card usable`](../../../test/bridge/model-command.test.js#L542) | 点击帮助卡「模型」，然后切换原帮助卡分栏。 | 模型卡使用新消息 ID，帮助卡仍可更新。 |
| [`[MODEL-04] selection acknowledges before host validation and updates only the bound Agent`](../../../test/bridge/model-command.test.js#L930) | 选另一模型，挂起宿主校验，并在完成前排队重按同项和另一项。 | 应答前无目录查询、校验、写入或 PATCH。后续只有一次校验及一次会话模型写入，结果用原卡显示。另一个 Agent 及全局默认无写入。 |
| [`/model switches by a display name with spaces without a picker or enabled cards`](../../../test/bridge/model-command.test.js#L191) 与 [`/model reports ambiguous names with provider/model IDs and accepts a qualified ID`](../../../test/bridge/model-command.test.js#L230) | 关卡时输入带空格的名称并重复切换，或准备两个同名模型后输入完整 ID。 | 名称可直接切换，重复选择只提示当前已使用，同名时给候选命令，由完整 ID 指定目标。 |
| [`/model uses the last successfully sent numbers for the current chat`](../../../test/bridge/model-command.test.js#L255) 与 [`/model requires a new list after the chat unbinds and rebinds to the same session`](../../../test/bridge/model-command.test.js#L338) | 让新目录排序变化且卡片发送失败，另在其他聊天尝试序号，或解绑并重新绑定原会话。 | 编号只对原聊天有效，失败卡保留上次成功的序号，重新绑定需先生成新列表。 |
| [`the picker rejects clicks from a different owner, chat, or card and rejects stale choices`](../../../test/bridge/model-command.test.js#L591) 与 [`the picker stays stale after the chat unbinds and then returns to the same session`](../../../test/bridge/model-command.test.js#L607) | 更换操作人、聊天、卡片消息 ID 或菜单令牌后回调，再验证解绑后重绑时的旧卡。 | 无效回调均返回错误，宿主模型选择和 PATCH 调用均为空。重新打开的卡能完成切换。 |
| [`a session becoming busy before selection keeps the running model`](../../../test/bridge/model-command.test.js#L759) 与 [`model selection shares the host image admission lock and rechecks card settings`](../../../test/bridge/model-command.test.js#L516) | 打开后切换会话为运行中，或让模拟宿主锁阻塞选择，关卡后再释放。 | 返回对应错误，不写入模型。 |
| [`a repeated model click retries a failed card PATCH without selecting again`](../../../test/bridge/model-command.test.js#L706) 与 [`a stale PATCH retry is rejected after the current model changes through another entry`](../../../test/bridge/model-command.test.js#L724) | 先令 PATCH 失败，再直接重选，或从其他入口换模型后重选。 | 原模型仍生效时只补发卡更新。当前模型变化时拒绝重试。 |

**完整联调范围。** 在目标 DSH 版本将测试私聊绑定到空闲会话，经 `/models` 和帮助卡「模型」各打开一次，确认下拉框在飞书客户端可选，选择后同一条卡显示结果。观察 DSH 当前会话、另一会话和用户配置中的默认模型，确认只改变目标会话。再验证运行中的提示、两个同名模型用完整 ID 区分，以及关闭卡片后按名称切换。

### 场景 ⑫：查看、切换与恢复会话模型

按[真实飞书联调共用指南](../feishu-integration-testing.md)使用获授权的测试私聊及空闲的 `开发自动测试-` 会话。使用现有卡片设置。先从授权的 DSH 只读视图或会话事件确认当前模型，记为 A。只在 A 可通过完整 `provider/model` 恢复、另有获准使用的可调用模型 B 时执行切换。共享记录用 A、B 等别名。若能读另一测试会话和用户默认模型，先取各自的基线供结尾比对。

1. 发送 `/model` 核对用法。发送 `/models`，再从 `/help` 点击「模型」。有卡片时，两入口应各显示一个下拉框，目录中可匹配的 A 应标记当前并预选。帮助入口的选择卡应单独回复原 `/help`，原帮助卡仍可切换分栏。在当前设置本就关卡时，核对 `/models` 提示启用卡片，然后直接做文字切换。
2. 从最新选择卡选择 B。预期原卡显示「已切换模型」且移除下拉框，DSH 目标会话的模型变为 B。再发 `/model <B 的完整 ID>`，应提示当前已使用，DSH 模型仍为 B。若只具备文字入口，先用 `/model <B 的无歧义名称或完整 ID>` 切换，核对同一宿主状态。
3. 有卡片时，重开 `/models`，使用这张卡的 A 序号恢复，核对飞书回执和 DSH 显示。若要验证编号失效，保留一张尚未选过的模型卡，解绑再绑定同一会话。先用旧序号，再在旧卡选择 B，预期均提示重开 `/models`，DSH 仍为 A。解绑及恢复按[导航步骤](session-navigation.md#场景-②切换改名解绑与恢复)执行。
4. 可复用[飞书发起有限时等待轮](session-follow.md#场景-⑨飞书发起轮次的跟进提示和原回复路径)。在 DSH 确认轮次运行时发送 `/model <B 的完整 ID>`，预期飞书提示等本轮结束、DSH 无模型切换。只有目录确有同名模型时才验证歧义回复及完整 ID 区分，使用已获准的候选，不新增供应商配置。
5. 等待会话空闲，再用 `/model <A 的完整 ID>` 确认或恢复原模型。用 DSH 状态复核 A。能读取其他会话和默认模型时，与基线对照。无法取得这些状态时，记录对应断言缺少宿主证据。以首次 `/model` 请求为 `00:00`，仅记录相对时间。

#### 模型校验期间的绑定变化

`MODEL-15` 需要两个独立的测试会话及可暂停宿主模型校验的测试环境。先绑定第一会话，在第二会话准备可触发改绑的待答卡。分别发文字切换和原模型卡选择，在宿主校验暂停时点击待答卡的会话切换按钮。核对校验期间改绑未完成，释放校验后第一会话先写入新模型，随后聊天改绑第二会话，第二会话模型不变。各轮测试后恢复初始绑定和模型。后台状态恢复替换绑定的路径使用上述隔离回归控制时序。

### 真实联调记录

DSH `0.3.0-rc.1` 与飞书桥 `0.1.8-pre.r002` 的飞书 Web 测试私聊。`/model` 显示用法，`/models` 打开带预选当前项的下拉卡片。从列表选择同供应商另一项后，原卡显示「已切换模型」并移除选择框。用现有列表的原序号恢复，随后通过帮助卡「模型」打开的独立选择卡引用原 `/help`，并再次预选初始项。目标 DSH 会话记录了切换与恢复两次 `model/selection`，分别为 `00:00` 和 `00:04.621`。其他会话、全局默认、同名目录和关闭卡片的分支待验证。

与[忙碌压缩场景](session-compaction.md#真实联调记录)共用一个隔离等待轮，再发候选模型的序号命令。飞书提示会话正在运行、结束后再切换，DSH 未写入新的 `model/selection`，原轮正常结束。
