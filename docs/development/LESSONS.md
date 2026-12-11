<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 经验教训总索引

[工程复盘指南](retrospectives/README.md) · [教训管理指南](lessons/README.md)

<!-- BEGIN GENERATED LESSONS -->

<!-- sha256 23f19c5b17d00a6daee05368385e7c093af4f3e25fbf9a760d92d3cbec630fa8 -->

## 教训摘要

- [L000001](lessons/L000001.md) 多参数负例只改变目标条件，并断言错误来源 · 验证缺口 · P3 · 接受 · 进行中 · 开发、测试、评审 · 当接口会校验多个参数或前置条件，且测试要证明某一项非法输入会被拒绝时适用。需要验证多个错误的报告顺序时，另列组合用例，写清预期先报哪个错。
- [L000002](lessons/L000002.md) 随包指南须核对正文、事实、实现和目标渠道的链接 · 验证缺口 · P3 · 接受 · 未开始 · 开发、测试、评审 · 随包指南、配置模板或示例等交付内容承诺读者可据此完成操作时适用。从骨架转为正式内容，或调整正文、实现、导出路径及发布渠道时，按各渠道对读者的承诺核查。明确标为待补的草稿只按其声明的范围检查。
- [L000003](lessons/L000003.md) 显式重发失败后，原样使用新提示和按钮找回同一结果 · 状态一致性 · P3 · 接受 · 未开始 · 开发、测试、评审 · 已送达结果允许用户主动再次发送，且每次发送可能更换投递标识时适用。分别检查初次失败的续发与已送达后再发失败的恢复路径。
- [L000004](lessons/L000004.md) 在回执淘汰后重用最早的键，核对同一请求的去重承诺 · 状态一致性 · P3 · 接受 · 未开始 · 开发、测试、评审 · 发送工具按请求和键承诺幂等，回执、缓存或历史列表又有容量限制时适用。区分同一有效请求内的重用和另一请求独立使用同名键。
- [L000005](lessons/L000005.md) 分别验证原卡更新、文字回退与用户看到的操作结果 · 状态一致性 · P3 · 接受 · 未开始 · 开发、测试、评审 · 按钮操作需要更新原卡，主通道失败时还会尝试其他回复方式，并向用户报告结果时适用。对有业务副作用的按钮，还要区分操作是否已完成与界面是否成功更新。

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

Agent 主动发送 · [L000004](lessons/L000004.md)

### session-navigation

工作区与会话导航 · [L000005](lessons/L000005.md)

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

结果重发 · [L000003](lessons/L000003.md)

<!-- END GENERATED LESSONS -->
