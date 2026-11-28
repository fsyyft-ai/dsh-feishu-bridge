// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

const displayPathRules = [
  ['/System/Volumes/Data/data/document/development', '/development'],
  ['/System/Volumes/Data/data', '/data'],
] as const

export function displayPath(path: string): string {
  for (const [prefix, replacement] of displayPathRules) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return replacement + path.slice(prefix.length)
  }
  return path
}

const replacements = new Map<string, string>(displayPathRules)
const prefixes = displayPathRules.map(([prefix]) => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const protectedLink = [
  // Bare and angle-bracket URLs, including scheme-relative hosts and file URLs.
  String.raw`\b[a-zA-Z][a-zA-Z\d+.-]*:\/\/[^\s<>"'\x60，。；！？、]+`,
  String.raw`\b(?:mailto|data|tel|urn|file):[^\s<>"'\x60，。；！？、]+`,
  String.raw`(?<![\w:/])\/\/[a-zA-Z\d[\]][^\s<>"'\x60，。；！？、]*`,
  // HTML link attributes may contain relative targets.
  String.raw`\b(?<attribute>(?:href|src)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)`,
]
const displayToken = new RegExp([
  String.raw`(?<destination>\]\([ \t\r\n]*|^ {0,3}\[[^\]\n]+\]:[ \t]*)`,
  ...protectedLink,
  // Avoid relative paths and partial directory names, while allowing prose/Markdown punctuation.
  String.raw`(?:(?<![\w./~\\-])|(?<=~~)|(?<=(?<![\w./\\~-])_{1,3}))(?<path>${prefixes})(?=/|$|[\s"'\x60<>()\[\]{}:;,!?|*~，。；：！？、（）【】「」《》]|[._](?=_*$|_*[\s"'\x60<>),，。；：！？、（）【】「」《》]))`,
].join('|'), 'gm')

function linkDestinationEnd(text: string, start: number, inline: boolean): number {
  if (text[start] === '<') {
    const target = /^<(?:\\[^\n]|[^<>\n])*?>/.exec(text.slice(start))
    return target ? start + target[0].length : start
  }
  let depth = 0
  for (let end = start; end < text.length; end++) {
    const char = text[end]
    if (char === '\\' && /[()<>\\]/.test(text.charAt(end + 1))) { end++; continue }
    if (/\s/.test(char)) return depth === 0 ? end : start
    if (char === '(') depth++
    if (char === ')' && depth-- === 0) return end
  }
  return !inline && depth === 0 ? text.length : start
}

interface DisplayEdit { start: number; end: number; replacement: string }

/** Project source ranges in order while retaining the original offsets used by historical delivery IDs. */
export function displayPathProjection(text: string): (start: number, end: number) => string {
  const edits: DisplayEdit[] = []
  const tokens = new RegExp(displayToken)
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const { destination, attribute, path } = token.groups!
    if (destination !== undefined) tokens.lastIndex = linkDestinationEnd(text, tokens.lastIndex, destination.startsWith(']('))
    if (attribute !== undefined && !/<[a-z][^<>]*$/i.test(text.slice(text.lastIndexOf('<', token.index), token.index))) {
      tokens.lastIndex = token.index + attribute.length
    }
    if (path !== undefined) {
      if (text[tokens.lastIndex] === '_' && text[token.index - 1] !== '_') continue
      edits.push({ start: token.index, end: tokens.lastIndex, replacement: replacements.get(path)! })
    }
  }
  let index = 0
  return (start, end) => {
    const fragments: string[] = []
    let cursor = start
    while (index < edits.length && edits[index].start < end) {
      const edit = edits[index]
      fragments.push(text.slice(cursor, edit.start), edit.replacement.slice(Math.max(cursor - edit.start, 0), end - edit.start))
      cursor = Math.min(edit.end, end)
      if (edit.end > end) break
      index++
    }
    fragments.push(text.slice(cursor, end))
    return fragments.join('')
  }
}

export function displayPathText(text: string): string {
  return displayPathProjection(text)(0, text.length)
}
