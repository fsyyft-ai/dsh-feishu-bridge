// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import type { NavigationItem, NavigationMenu } from './navigation.js'
import type { ModelCatalog, ModelSelection } from './bridge/host.js'

export type ModelItem = NavigationItem & { name: string; selection: ModelSelection }

export type ModelMenu = NavigationMenu<ModelItem> & {
  model: { sessionId: string; sessionTitle: string; bindingRevision?: symbol; current?: ModelSelection; selected?: ModelItem }
}

export function modelItems(catalog: ModelCatalog): ModelItem[] {
  // Match the provider order in the DSH composer and /model popup.
  const providerRank = (id: string) => id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2
  const groups = catalog.groups.toSorted((left, right) => providerRank(left.id) - providerRank(right.id))
  return groups.flatMap(group => group.models.map(model => ({
    title: `${group.id === 'deepseek-account' ? 'DeepSeek 账号' : group.name} / ${model.name}`,
    name: model.name,
    selection: { provider: group.id, model: model.id },
  }))).map((item, index) => ({ ...item, id: String(index) }))
}

export function sameModel(a: ModelSelection | undefined, b: ModelSelection | undefined): boolean {
  return a?.provider === b?.provider && a?.model === b?.model
}

export function modelCard(menu: ModelMenu) {
  const { sessionTitle, current, selected } = menu.model
  const plain = (content: string) => ({ tag: 'plain_text', content })
  const line = (content: string) => ({ tag: 'div', text: plain(content) })
  const active = menu.items.find(item => sameModel(item.selection, current))
  const currentLabel = active?.title ?? (current ? `${current.provider} / ${current.model}` : '未知')
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: plain(selected ? '已切换模型' : '切换模型'), template: selected ? 'green' : 'blue' },
    body: { elements: selected ? [line(`会话：${sessionTitle}`), line(`已切换到 ${selected.title}。`)] : [
      line(`会话：${sessionTitle}`), line(`当前模型：${currentLabel}`),
      {
        tag: 'select_static', width: 'fill', placeholder: plain('选择模型'),
        ...(active ? { initial_option: active.id } : {}),
        options: menu.items.map((item, index) => {
          const prefix = `${index + 1}. `
          const suffix = item === active ? '（当前）' : ''
          const limit = 100 - prefix.length - suffix.length
          const title = item.title.length > limit ? `${item.title.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : item.title
          return { text: plain(prefix + title + suffix), value: item.id }
        }),
        behaviors: [{ type: 'callback', value: { token: menu.token, action: 'model-select' } }],
      },
    ] },
  }
}
