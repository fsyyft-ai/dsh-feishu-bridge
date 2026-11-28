// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { displayPathText } from '../display-path.js'

const textTags = new Set(['markdown', 'lark_md', 'plain_text'])
const cardChildren = ['body', 'header', 'elements', 'columns', 'actions', 'title', 'subtitle', 'text', 'placeholder', 'options', 'confirm', 'alt', 'hint', 'fields'] as const
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** Copy display fields along the card schema. Callback values and link targets remain opaque. */
export function cardDisplayPaths(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cardDisplayPaths)
  const node = record(value)
  if (!node) return value
  const displayed = { ...node }
  if (typeof node.tag === 'string' && textTags.has(node.tag) && typeof node.content === 'string') displayed.content = displayPathText(node.content)
  for (const key of cardChildren) {
    if (Object.hasOwn(node, key)) displayed[key] = cardDisplayPaths(node[key])
  }
  const config = record(node.config)
  const summary = record(config?.summary)
  if (typeof summary?.content === 'string') displayed.config = { ...config, summary: { ...summary, content: displayPathText(summary.content) } }
  return displayed
}
