<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书会话桥功能对标与优化建议

2026-12-03。以 `dsh-feishu-bridge` 源码 `724dcd5` 和 npm `0.1.5-pre.r003` 为基线。npm 稳定标签仍为 `0.1.4`。对标 Agents Anywhere `v2.2.0` 和 cc-connect `v1.5.4` 两个 GitHub 正式版本。Agents Anywhere 独立 DSH 插件的公共 npm `latest` 实查为 `2.1.0`，下表所列基础 DSH 功能也见于 `v2.1.0` 插件文档。依据发布说明、官方文档及本地代码，未对两个竞品执行安装或实机测试。 [Agents Anywhere 插件 npm 标签](https://registry.npmjs.org/-/package/@agents-anywhere%2Fdsh-bridge-next/dist-tags) · [v2.1.0 插件文档](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.1.0/dsh-bridge-next/README.md) [飞书桥 npm 标签](https://registry.npmjs.org/-/package/@fsyyft-ai%2fdsh-feishu-bridge/dist-tags) · [Agents Anywhere 发布](https://github.com/anywhere-labs/Agents-Anywhere/releases/tag/v2.2.0) · [cc-connect 发布](https://github.com/chenhg5/cc-connect/releases/tag/v1.5.4)

## 功能差距

| 场景 | 当前飞书桥 | Agents Anywhere | cc-connect |
| --- | --- | --- | --- |
| 远程续聊与历史 | 工作区及会话卡、新建和切换，原请求回复保留，支持结果重发。飞书入口暂无按页读取近期会话历史。 [项目说明](../README.md#飞书导航与帮助) · [命令路由](../src/bridge.ts#L480) | 桌面、手机与 Web 打开同一工作设备上的会话，集中切换设备、项目、会话。DSH 桥同步会话时间线。 [官网](https://www.agents-anywhere.com/) · [DSH 插件文档](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md) | `/list`、`/switch`、`/current`、`/history`。支持能力随 Agent 而异。 [使用指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#session-management) |
| 运行中干预 | 普通消息排队，可查状态。飞书命令未暴露停止、移除队列项和运行中补充指令。 [命令路由](../src/bridge.ts#L480) · [提交请求](../src/bridge.ts#L790) | 自有工作台继续已有会话，根据当前 DSH 会话能力选择模型、权限和 Agent 模式。 [DSH 插件文档](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md#可以做什么) | `/stop`、`/ps` 或 `/btw`，并可按适配器切换模型或权限模式。运行中补充受后端和版本约束。 [使用指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#session-management) |
| 待答与权限 | 显式提问可在飞书作答，支持关注、已答状态和重启恢复。普通工具权限审批会私聊提醒原发起人，审批在 DSH 完成。 [项目说明](../README.md#启动通知与会话待答) · [审批通知代码](../src/bridge.ts#L900) | DSH 插件文档明确支持回复显式提问和单次操作审批。 [DSH 插件文档](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md#可以做什么) | 对由适配器提供的权限请求，飞书可通过交互卡或文本完成确认，卡片可关闭并回退文本。 [飞书接入指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md) |
| 群聊并行 | 群里共享聊天级会话绑定。待答关注按聊天、用户、会话记录。 [绑定实现](../src/bridge.ts#L1384) · [待答存储](../src/questions/question-store.ts#L87) | 设备与工作台维度的项目、会话管理。此对标未验证飞书群话题能力。 [官网](https://www.agents-anywhere.com/) | 可按飞书话题或根消息隔离会话。多工作区模式可独立绑定，未显式绑定的话题继承群默认配置。支持指定群免 `@`。 [飞书接入指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md) |
| 内容与运维 | 已有图文、文件、进度卡、重发、启动通知、设置页诊断和凭据服务。 [项目说明](../README.md#日志与运行状态) · [发送工具](feishu-send.md) | 有跨设备文件与终端工作台，DSH 插件包含启动前诊断、设备连接状态与日志。 [官网](https://www.agents-anywhere.com/) · [DSH 插件文档](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md) | 飞书明确支持扫码建机器人或绑定已有凭据、连续图片合批、按提及暂存话题附件，另提供飞书语音转写和语音回复。通用功能含定时任务和管理面板。 [飞书接入指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md) · [使用指南](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#voice-messages-speech-to-text) |

## 建议顺序与验收

| 优先级 | 建议 | 第一版及验收 |
| --- | --- | --- |
| P0 | 运行控制与队列 | 在任务卡提供「停止本轮」和「取消我的排队项」，并明确区分运行中、排队、等待用户、停止中、已停止。先复用 DSH `cancel`、`updateQueue`，绑定到明确请求。检查旧卡、重复点击、结束竞态和他人点击均不会误停；确认停止本轮保留其他排队项。之后再加明确的「补充到本轮」，由 DSH `steer` 确认提交，界面说明已受理或已排队。 [宿主接口与限制](#宿主接口与限制) · [对标 cc-connect](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#session-management) |
| P0 | 可恢复的任务详情与诊断 | 在现有 `/status` 和任务卡基础上，显示最近进展、是否等回复或等审批、最终回复是否到达以及可重发入口。用短请求号串起卡片、事件、投递及重连记录。验收覆盖断线、更新卡失败、重启后「未提交」和「已提交但结果未知」的区别，保留现有去重与不重复执行的行为。首次选会话时显示闪回仍待复现，可用同卡更新记录辅助定位。 [飞书桥现有诊断](../README.md#日志与运行状态) · [对标 AA 启动前诊断](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md#可以做什么) |
| P1 | 私聊交接卡与近期历史 | 在切换或从待答返回时提供可折叠的最近公开消息及待处理摘要，用户点开后调用宿主历史分页。默认私聊、限制条数，排除内部推理、工具原始参数及其他人的历史。验收覆盖旧会话打开、分页稳定、群聊不会带出私聊记录。 [现有会话导航](../README.md#飞书导航与帮助) · [对标 cc-connect `/history`](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#session-management) |
| P1 | 群话题隔离 | 做成按群启用的选项。保留群默认绑定，话题可单独选择工作区和会话。同步隔离队列、卡片操作、重发和待答，避免只改会话路由。用同群两个话题同时执行、交叉点卡、重启恢复验收。 [当前聊天绑定](../src/bridge.ts#L1384) · [对标 cc-connect 飞书话题](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md) |
| P1（接入） | 配置向导与诊断自检 | 先支持已有应用的配置校验、连接测试、首条私聊回执和卡片回调检查，明确区分长连在线、确实收到事件、成功回复和卡片回调可用。继续用 DSH 凭据服务。再验证扫码建应用的授权条件和部署可用性。 [当前配置流程](feishu-bot-setup.md) · [cc-connect 飞书快速配置](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md#快速配置推荐) |
| P1（需单独设计） | 飞书私聊单次权限审批 | 首先完善等待详情与宿主入口。若加入飞书审批，使用 DSH 支持的审批答复链，分开配置审批人和普通发言权限，绑定精确请求、发起人和会话，处理桌面与飞书竞争、失效和一次性结算。先做一次允许与拒绝。验收覆盖普通群成员不能批准、过期卡不能批准、同一批准只生效一次。 [当前审批边界](../README.md#启动通知与会话待答) · [AA 的单次操作审批](https://github.com/anywhere-labs/Agents-Anywhere/blob/v2.2.0/dsh-bridge-next/README.md#可以做什么) |
| P2 | 移动输入和自动化入口 | 先做同话题连续多图合批、附件与说明组合，再按移动端需求试点语音转写。定时任务优先复用 DSH 能力，先验证任务所有权、停机语义与飞书发送目标，避免另建一套调度服务。 [cc-connect 飞书附件](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md) · [cc-connect 定时任务](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/usage.md#scheduled-tasks-cron) |

## 宿主接口与限制

- 已安装 DSH 的 `@deepseek-ai/dsh-api-session-controller` 提供 `prompt`（`queue` 或 `steer`）、`updateQueue`（修改待处理项）、`cancel`（取消活动回合，保留待处理收件箱）、`events`（历史分页）和 `state`（被动状态）。已核实安装包接口，未在本调研中执行这些动作。`cancel` 只接收会话 ID，桥接需在调用前校验当前回合归属。`updateQueue` 接收具体队列项 ID。桥接当前普通消息提交使用 `queue`。 [桥接提交实现](../src/bridge.ts#L790)
- DSH 的 `sessionController.state().pendingInput` 可确认会话里存在某类待输入项；它没有逐审批 ID 的状态，也不确认前端已经渲染。现有提醒可使用它查证会话级待审批。飞书直接审批需要使用审批请求和答复链，并单独校验权限。 [当前桥接实现](../src/bridge.ts#L900)
- 现有聊天归属检查、群聊待答开关、`feishu_send` 仅发回有效来源及已发送结果重发，都是后续设计需要保留的行为。cc-connect 的 `v1.5.4` 源码中，请求者门控依赖可提取用户 ID 的会话键，共享群和话题键走其他校验。可借鉴话题隔离，但应继续要求卡片动作匹配实际发起人。 [当前导航校验](../src/navigation.ts#L68) · [发送工具边界](feishu-send.md#使用条件) · [cc-connect 请求者判断](https://github.com/chenhg5/cc-connect/blob/v1.5.4/platform/feishu/feishu.go#L4697-L4727)
- cc-connect `v1.5.4` 的飞书长连 SDK 用尽内部重试后，仍有重建客户端的退避逻辑。它没有承诺补回从未投递到机器人的断线消息。建议把长连恢复和已受理消息恢复分开显示、测试，并优先利用现有本地队列和回执。 [cc-connect 飞书重连](https://github.com/chenhg5/cc-connect/blob/v1.5.4/docs/feishu.md#L494-L498) · [当前日志与状态](../README.md#日志与运行状态)
- 本轮优先级以飞书里能看清、接管和恢复 DSH 任务为准。Agents Anywhere 的远程工作台、文件与终端可作为专用入口。cc-connect 的多平台接入、独立运行进程和管理面板适合另有明确使用场景时再评估。 [Agents Anywhere 官网](https://www.agents-anywhere.com/) · [cc-connect 项目说明](https://github.com/chenhg5/cc-connect/tree/v1.5.4)
