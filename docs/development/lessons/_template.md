<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# <一句话说明预防动作>

```json
{
  "eventIds": ["<稳定事件标识>"],
  "eventEvidence": [{"eventId": "<稳定事件标识>", "file": "<验收文件名>.json", "id": "<证据编号>"}],
  "category": "<类别>",
  "subsystems": ["<子系统>"],
  "tags": ["<检索词>"],
  "stages": ["<适用阶段>"],
  "paths": [],
  "symbols": [],
  "level": "建议",
  "decision": "待决",
  "implementation": "未开始"
}
```

## 适用条件

<用一小段话说明触发条件和排除项。这段文字直接用作检索摘要。>

## 问题与原因

<发生了什么，造成什么影响，哪些证据支持原因判断。>

## 流程为何漏掉

<原有哪一步本可发现问题，实际为何没有发现。>

## 预防动作

<触发条件、执行角色、具体动作、可观察的通过标准。>

## 事件依据

<逐项引用事件标识、验收文件名和 evidence.id，说明其支持的事实。>

## 处理记录

<按顺序追加建议理由、决策出处、实施变更与验证依据，未完成时注明下一步。>

## 正式规范

<已采纳并实施且纳入规范时，填写一条指向生效条款的相对 Markdown 链接。否则用纯文本说明现状。>
