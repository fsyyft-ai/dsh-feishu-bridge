<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# <一句话说明预防动作>

```json
{
  "eventIds": ["<稳定事件标识>"],
  "majorEventIds": [],
  "eventEvidence": [{"eventId": "<稳定事件标识>", "file": "<验收文件名>.json", "id": "<证据编号>"}],
  "category": "<类别>",
  "subsystems": ["<子系统>"],
  "tags": ["<检索词>"],
  "stages": ["<适用阶段>"],
  "paths": [],
  "symbols": [],
  "level": "P3",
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

<逐项引用事件标识、记录文件名和 evidence.id，说明其支持的事实。按[历史追溯核验](../retrospectives/progress.md#历史追溯核验)新增时，每项 eventEvidence 从本次 R 复制 file、id、proofDigest，补入对应 finding.eventId 作为 eventId。说明可还原的事件、工程缺口和可验证的预防动作。同一事件沿用原标识。重大事件说明实际后果，核实后加入 majorEventIds。>

## 处理记录

<按[建议与处理](README.md#建议与处理)逐次追加，保留原结论和先前决定。只填已发生的步骤，元数据中省略未到阶段的字段，删除占位提示。>

- 建议及日期 — 本条 L、关联 R、事实与统计出处、分级理由与缺证项。按核实结果更新 level，P3 仅为模板初值。
- 方案 — 现行条款、执行缺口、拟改条款、验证方法、成本。
- 决策 — 用户决定、出处、理由和复查条件。非待决补 decisionRef，接受类补 approvedScope，注明调整项。
- 实施 — 记录规划与原单核对。进行中补独立实施单 workOrder，已纳入规范时保留单号，补验收依据 acceptanceRef、合入依据 mergeRef、完整提交 SHA commit 和生效章节。

## 效果观察

<生效版本、观察范围、测试提前拦截、评审发现、合入后复发、用户反馈及其证据。无反馈仍在观察。复发沿用原 L，记录失效环节与证据，改进另请用户决定。>

## 正式规范

<核实已纳入规范后填写一条带章节锚点的相对 Markdown 链接。否则用纯文本说明现状。>
