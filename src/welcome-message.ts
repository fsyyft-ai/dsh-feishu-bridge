// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

const issuesUrl = 'https://github.com/fsyyft-ai/dsh-feishu-bridge/issues'

const introduction = '欢迎使用 @fsyyft-ai/dsh-feishu-bridge 飞书桥接插件，有需求或问题可到'
const invitation = '反馈。'
const issuesLink = `[${issuesUrl}](${issuesUrl})`

export const welcomeText = `${introduction} ${issuesUrl} ${invitation}`
export const welcomeMarkdown = `${introduction} ${issuesLink} ${invitation}`
export const mutedWelcomeMarkdown = `<font color="grey">${introduction}</font> ${issuesLink} <font color="grey">${invitation}</font>`
