<!--
Copyright (c) 2027 fsyyft-ai
Licensed under the MIT License. See the LICENSE file in the project root.
SPDX-License-Identifier: MIT
-->

# 飞书机器人创建与权限配置

本文用于在飞书开放平台创建企业自建应用并配置机器人。按顺序完成应用创建、权限申请、事件与回调订阅，最后创建并发布应用版本。

## 1. 创建应用并添加机器人

1. 登录[飞书开放平台开发者后台](https://open.feishu.cn/app)，选择 **创建企业自建应用**，填写应用名称和描述。
2. 进入该应用，在 **添加应用能力** 中添加 **机器人**。
3. 在 **凭证与基础信息** 中查看 **App ID** 和 **App Secret**，后续接入插件时使用。妥善保存 App Secret。

[企业自建应用开发流程](https://open.feishu.cn/document/develop-process/self-built-application-development-process?lang=zh-CN)

## 2. 导入 API 权限

进入应用的 **权限管理**，选择 **批量导入/导出权限**，将下方完整 JSON 粘贴到导入界面。分别核对 **应用身份权限**（`tenant`）与 **用户身份权限**（`user`），然后点击 **申请开通**。`offline_access` 保留在 `user` 下。需要审核的权限在应用版本审核通过后生效。

[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction?lang=zh-CN)

```json
{
  "scopes": {
    "tenant": [
      "application:app_slash_command:read",
      "application:app_slash_command:write",
      "application:application:self_manage",
      "application:bot.basic_info:read",
      "application:bot.menu:write",
      "cardkit:card:read",
      "cardkit:card:write",
      "contact:contact.base:readonly",
      "docs:document.comment:create",
      "docs:document.comment:delete",
      "docs:document.comment:read",
      "docs:document.comment:update",
      "docs:document.comment:write_only",
      "docx:document.block:convert",
      "docx:document:readonly",
      "docx:document:write_only",
      "drive:drive.metadata:readonly",
      "im:chat.members:bot_access",
      "im:chat.members:read",
      "im:chat:create",
      "im:chat:read",
      "im:chat:readonly",
      "im:chat:update",
      "im:message.group_at_msg.include_bot:readonly",
      "im:message.group_at_msg:readonly",
      "im:message.p2p_msg:readonly",
      "im:message.pins:read",
      "im:message.pins:write_only",
      "im:message.reactions:read",
      "im:message.reactions:write_only",
      "im:message:readonly",
      "im:message:send_as_bot",
      "im:message:send_multi_users",
      "im:message:send_sys_msg",
      "im:message:update",
      "im:resource",
      "wiki:node:read"
    ],
    "user": [
      "offline_access"
    ]
  }
}
```

## 3. 配置事件与回调

进入 **事件与回调**，在 **事件配置** 和 **回调配置** 中分别选择订阅方式，再添加对应条目。选择长连接时，先用当前应用的凭证启动接收端并保持在线，再保存配置。选择将请求发送至开发者服务器时，先准备可公网访问的请求地址并完成飞书的地址校验。

[事件概述](https://open.feishu.cn/document/server-docs/event-subscription-guide/overview?lang=zh-CN) · [回调概述](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/callback-overview)

### 事件

在 **事件配置** 中选择 **添加事件**，按下方标识逐项核对。

```text
im.chat.access_event.bot_p2p_chat_entered_v1
im.chat.disbanded_v1
im.chat.member.bot.added_v1
im.chat.member.bot.deleted_v1
im.chat.member.user.added_v1
im.chat.member.user.deleted_v1
im.chat.member.user.withdrawn_v1
im.chat.updated_v1
im.message.bot_muted_v1
im.message.message_read_v1
im.message.reaction.created_v1
im.message.reaction.deleted_v1
im.message.recalled_v1
im.message.receive_v1
p2p_chat_create
```

### 回调

在 **回调配置** 中选择 **添加回调**，按下方标识逐项核对。

```text
card.action.trigger
url.preview.get
profile.view.get
```

## 4. 创建并发布版本

在 **版本管理与发布** 中选择 **创建版本**，填写版本号与更新说明，并核对应用的可用范围。需要在组织外使用机器人时，先完成企业或团队认证，或按飞书要求完成个人实名认证，再在版本详情的 **对外共享** 区域检查以下三项。第三项按实际部署要求选择是否审核。

```text
允许机器人被添加到外部群中使用
允许外部用户与机器人单聊
外部用户首次开启单聊时，是否需应用所有者审核
```

提交版本发布。若企业要求审批，待审批通过后，使用应用可用范围内的账号检查机器人是否可见。启用了外部使用时，再按已选择的选项验证外部群或外部单聊。

[企业自建应用开发流程](https://open.feishu.cn/document/develop-process/self-built-application-development-process?lang=zh-CN) · [机器人支持外部群和外部用户单聊](https://open.feishu.cn/document/develop-robots/add-bot-to-external-group?lang=zh-CN)