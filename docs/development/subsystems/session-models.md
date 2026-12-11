<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 会话模型切换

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

以下用例检查模拟宿主和飞书请求。

| 用例名 | 前置条件和触发动作 | 关键断言 |
| --- | --- | --- |
| [DSH RC model catalog powers both the picker and name lookup without the legacy method](../../../test/bridge/model-command.test.js#L195) | 仅提供新版目录接口，先开选择卡，再按名切换。 | 两入口读取新版目录，新旧接口并存时仍优先新版，新版调用失败时报错。 |
| [the model dropdown follows the DSH provider and model order and labels DeepSeek account models](../../../test/bridge/model-command.test.js#L403) | 以混合顺序提供供应商和模型，打开 `/models`。 | 只有一个下拉框，DeepSeek 账号及官方置前，其他顺序保留，正确标记并预选当前项。 |
| [the help model shortcut sends a separate picker and keeps the original help card usable](../../../test/bridge/model-command.test.js#L533) | 点击帮助卡「模型」，然后切换原帮助卡分栏。 | 模型卡使用新消息 ID，帮助卡仍可更新。 |
| [/models selects only on the bound session and refreshes its card after acknowledging](../../../test/bridge/model-command.test.js#L428) | 用已绑定会话的下拉框选择另一模型，等待后台处理，再尝试重按原选项。 | 回调响应时尚无 PATCH，稍后只有一次模型写入，原卡变为结果卡并移除选择框。 |
| [/model switches by a display name with spaces without a picker or enabled cards](../../../test/bridge/model-command.test.js#L182) 与 [/model reports ambiguous names with provider/model IDs and accepts a qualified ID](../../../test/bridge/model-command.test.js#L221) | 关卡时输入带空格的名称并重复切换，或准备两个同名模型后输入完整 ID。 | 名称可直接切换，重复选择只提示当前已使用，同名时给候选命令，由完整 ID 指定目标。 |
| [/model uses the last successfully sent numbers for the current chat](../../../test/bridge/model-command.test.js#L246) 与 [/model requires a new list after the chat unbinds and rebinds to the same session](../../../test/bridge/model-command.test.js#L329) | 让新目录排序变化且卡片发送失败，另在其他聊天尝试序号，或解绑并重新绑定原会话。 | 编号只对原聊天有效，失败卡保留上次成功的序号，重新绑定需先生成新列表。 |
| [the picker rejects clicks from a different owner, chat, or card and rejects stale choices](../../../test/bridge/model-command.test.js#L582) 与 [the picker stays stale after the chat unbinds and then returns to the same session](../../../test/bridge/model-command.test.js#L598) | 更换操作人、聊天、卡片消息 ID 或菜单令牌后回调，再验证解绑后重绑时的旧卡。 | 无效回调均返回错误，宿主模型选择和 PATCH 调用均为空。重新打开的卡能完成切换。 |
| [a session becoming busy before selection keeps the running model](../../../test/bridge/model-command.test.js#L750) 与 [model selection shares the host image admission lock and rechecks card settings](../../../test/bridge/model-command.test.js#L507) | 打开后切换会话为运行中，或让模拟宿主锁阻塞选择，关卡后再释放。 | 返回对应错误，不写入模型。 |
| [a repeated model click retries a failed card PATCH without selecting again](../../../test/bridge/model-command.test.js#L697) 与 [a stale PATCH retry is rejected after the current model changes through another entry](../../../test/bridge/model-command.test.js#L715) | 先令 PATCH 失败，再直接重选，或从其他入口换模型后重选。 | 原模型仍生效时只补发卡更新。当前模型变化时拒绝重试。 |

**真实 DSH／飞书联调（未验证）**。在目标 DSH 版本将测试私聊绑定到空闲会话，经 `/models` 和帮助卡「模型」各打开一次，确认下拉框在飞书客户端可选，选择后同一条卡显示结果。观察 DSH 当前会话、另一会话和用户配置中的默认模型，确认只改变目标会话。再验证运行中的提示、两个同名模型用完整 ID 区分，以及关闭卡片后按名称切换。宿主模型状态和飞书客户端显示仍需在该环境实测。
