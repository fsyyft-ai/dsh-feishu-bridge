<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# npm 发布流程

本文记录当前开发实现中的已批准发布流程。分支推送和正式 Git 标签推送通过 CI 检查后进入同一个串行发布队列。`npm publish` 一旦成功，作业立即结束并释放队列。

只有 npm 明确拒绝重复版本时才进入冲突处理。每次重试先随机退避 30–120 秒，再查询发生冲突的确切版本。每个作业最多重试两次，每次退避消耗一次预算，即使该轮只查询了版本。预算用完仍未解决冲突时，作业失败。权限、网络等其他发布错误直接使作业失败。

## 分支预发布

作业先读取 npm 包级版本列表。已有预发布属于当前 GitHub Actions Run ID 时，跳过上传并以成功结束。否则，按基础版本分配未占用的预发布序号，在归档中写入候选版本和当前 Run ID，再使用 `pre` 标签发布。

```mermaid
flowchart TD
    start["分支推送通过 CI 检查"] --> queue["进入串行发布队列"]
    queue --> query["读取 npm 包级版本列表"]
    query -->|查询成功| sameRun{"已有预发布属于当前 Run ID？"}
    sameRun -->|是| skip["跳过上传，作业成功"]
    sameRun -->|否| allocate["按基础版本分配未占用的预发布序号"]
    allocate --> pack["写入候选版本和当前 Run ID，打包"]
    pack -->|打包成功| publish["执行 npm publish，使用 pre 标签"]
    publish --> result{"发布结果"}
    result -->|成功| success["作业成功，立即释放发布队列"]
    result -->|权限、网络或其他错误| fail["保留错误，作业失败"]
    result -->|明确拒绝重复版本| budget{"还有重试预算？"}
    budget -->|否| fail
    budget -->|是| backoff["随机退避 30–120 秒，消耗一次预算"]
    backoff --> verify["查询冲突的确切版本及其 Run ID"]
    verify --> owner{"冲突版本的归属"}
    owner -->|属于当前 Run ID| skip
    owner -->|属于其他 Run ID| exclude["排除已占用版本"]
    exclude --> query
    owner -->|暂不可见或归属无法确认| budget
    query -->|查询失败| fail
    pack -->|打包失败| fail
```

确认冲突版本属于其他 Run ID 后，先把该版本加入本次作业的排除记录，再刷新包级版本列表、重新分配、打包并发布。即使刷新后的列表仍未包含该版本，分配时也继续排除它。精确版本暂不可见或归属无法确认时，在剩余预算内继续退避并核对同一个版本。

## 正式版

Git 标签 `vX.Y.Z` 必须与所指提交中的包清单版本一致，并固定发布确切版本 `X.Y.Z`，使用 `latest` 标签。发布前已查到该版本时，跳过上传并以成功结束。npm 明确拒绝重复版本后，按同一退避和预算规则查询该确切版本，查到已存在即可跳过，存在性确认不要求 Run ID。版本暂不可见时，在剩余预算内继续核对同一版本。
