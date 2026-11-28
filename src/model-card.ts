// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { pageSize } from './navigation.js'
import type { NavigationItem, NavigationMenu } from './navigation.js'
import type { ModelCatalog, ModelSelection } from './bridge/host.js'

type ModelItem = NavigationItem & { selection: ModelSelection }

export type ModelMenu = NavigationMenu<ModelItem> & {
  model: { sessionId: string; sessionTitle: string; bindingRevision?: symbol; current?: ModelSelection; selected?: ModelItem }
}

export function modelItems(catalog: ModelCatalog): ModelItem[] {
  return catalog.groups.flatMap(group => group.models.map(model => ({
    title: `${group.name} / ${model.name}`,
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
  const button = (text: string, page: number, disabled: boolean) => ({
    tag: 'button', text: plain(text), type: 'default', disabled,
    behaviors: [{ type: 'callback', value: { token: menu.token, action: 'model-page', page } }],
  })
  const pages = Math.ceil(menu.items.length / pageSize)
  const start = menu.page * pageSize
  const active = menu.items.find(item => sameModel(item.selection, current))
  const pageItems = menu.items.slice(start, start + pageSize)
  const currentLabel = active?.title ?? (current ? `${current.provider} / ${current.model}` : '未知')
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: plain(selected ? '已切换模型' : '切换模型'), template: selected ? 'green' : 'blue' },
    body: { elements: selected ? [line(`会话：${sessionTitle}`), line(`已切换到 ${selected.title}。`)] : [
      line(`会话：${sessionTitle}`), line(`当前模型：${currentLabel}`),
      {
        tag: 'select_static', width: 'fill', placeholder: plain('选择模型'),
        ...(active && pageItems.includes(active) ? { initial_option: active.id } : {}),
        options: pageItems.map(item => {
          const suffix = item === active ? '（当前）' : ''
          const limit = 100 - suffix.length
          const title = item.title.length > limit ? `${item.title.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : item.title
          return { text: plain(title + suffix), value: item.id }
        }),
        behaviors: [{ type: 'callback', value: { token: menu.token, action: 'model-select' } }],
      },
      ...(pages > 1 ? [{ tag: 'column_set', flex_mode: 'none', columns: [
        button('上一页', menu.page - 1, menu.page === 0),
        line(`${menu.page + 1} / ${pages}`),
        button('下一页', menu.page + 1, menu.page + 1 === pages),
      ].map(element => ({ tag: 'column', width: 'auto', elements: [element] })) }] : []),
    ] },
  }
}
