<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 经验教训总索引

[工程复盘指南](retrospectives/README.md) · [教训管理指南](lessons/README.md)

<!-- BEGIN GENERATED LESSONS -->

<!-- sha256 6aa95b8f5a7d46aefc22ed54799e5d9281326accf2d9ef70420c50bbabd80bb7 -->

## 教训摘要

- [L000001](lessons/L000001.md) 多参数负例只改变目标条件，并断言错误来源 · 验证缺口 · P3 · 接受 · 进行中 · 开发、测试、评审 · 当接口会校验多个参数或前置条件，且测试要证明某一项非法输入会被拒绝时适用。需要验证多个错误的报告顺序时，另列组合用例，写清预期先报哪个错。
- [L000002](lessons/L000002.md) 随包指南须核对正文、事实、实现和目标渠道的链接 · 验证缺口 · P3 · 接受 · 未开始 · 开发、测试、评审 · 随包指南、配置模板或示例等交付内容承诺读者可据此完成操作时适用。从骨架转为正式内容，或调整正文、实现、导出路径及发布渠道时，按各渠道对读者的承诺核查。明确标为待补的草稿只按其声明的范围检查。

## 子系统导航

通用教训见 [engineering](#engineering)。

### engineering

通用工程 · [L000001](lessons/L000001.md)、[L000002](lessons/L000002.md)

### bridge-configuration

配置与诊断 · 暂无专属教训

### startup-notification

启动通知 · 暂无专属教训

### chat-message-delivery

聊天消息与结果回传 · 暂无专属教训

### feishu-send-tool

Agent 主动发送 · 暂无专属教训

### session-navigation

工作区与会话导航 · 暂无专属教训

### session-models

会话模型切换 · 暂无专属教训

### session-questions

会话关注与待答 · 暂无专属教训

### session-approvals

工具权限审批 · 暂无专属教训

### session-stop-and-queue

会话停止与消息队列 · 暂无专属教训

### session-follow

会话跟进 · 暂无专属教训

### session-supplement

当前轮补充指令 · 暂无专属教训

### session-compaction

会话历史压缩 · 暂无专属教训

### session-result-replay

结果重发 · 暂无专属教训

<!-- END GENERATED LESSONS -->
