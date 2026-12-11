<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# <复盘主题>

```json
{
  "type": "<复盘类型>",
  "run": "<运行标识>",
  "branch": "<完整跟踪引用>",
  "start": "<起点完整 SHA>",
  "end": "<截止完整 SHA>",
  "evidence": [{"file": "<验收文件名>.json", "id": "<证据编号>"}],
  "lessonIds": []
}
```

## 实际范围与工作单

| 工作单或 Issue | 起点完整 SHA | 终点完整 SHA | 核查范围与排除项 |
| --- | --- | --- | --- |
| <出处> | <起点> | <终点> | <边界> |

## 已核证据

<使用[历史追溯核验](progress.md#历史追溯核验)时，将上方 evidence 换成核验单全部证据行的引用，每项填 file、id 和 proofDigest。在范围表写本次核验依据及根快照是否纳入。当年资料缺失写“未知”。>

| 记录文件与单号 | 验收 T/H 或追溯快照、方法及构建 | evidence.id 与脱敏出处 | 实际结果及证明范围 |
| --- | --- | --- | --- |
| <记录> | <对应版本> | <编号及 reference> | <结果与限制> |

## 发现与关联教训

<写明证据编号、观察和结论。按编号引用适用的 L，并将实质引用填入 lessonIds。无新发现时写明核查结论。>

## 未决项

<待核事实、缺少的证据与下一步，无则填“无”。>
