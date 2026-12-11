// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

import { Buffer } from 'node:buffer'

const fenceStart = /^ {0,3}(`{3,}|~{3,})/

// Mask escape pairs before looking for structural pipes, including after a doubled backslash.
function cells(line: string) {
  const value = line.trim().replace(/\\./g, 'x')
  return value.includes('|') ? value.replace(/^\||\|$/g, '').split('|') : []
}

/** UTF-16 offsets in the displayed text, excluding the last row's line ending. */
export function tableRanges(text: string): { start: number; end: number }[] {
  const lines = Array.from(text.matchAll(/[^\n]*\n|[^\n]+$/g), match => ({ start: match.index, line: match[0].replace(/\r?\n$/, '') }))
  const ranges = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const { start, line } = lines[i]
    const marker = fenceStart.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      continue
    }
    if (marker) { fence = marker; continue }
    if (!line.includes('|') || i + 1 === lines.length) continue
    const delimiter = cells(lines[i + 1].line)
    if (!delimiter.length || !delimiter.every(cell => /^\s*:?-+:?\s*$/.test(cell)) || cells(line).length !== delimiter.length) continue
    i++
    while (i + 1 < lines.length && !fenceStart.test(lines[i + 1].line) && cells(lines[i + 1].line).length) i++
    ranges.push({ start, end: lines[i].start + lines[i].line.length })
  }
  return ranges
}

const size = (value: string) => Buffer.byteLength(JSON.stringify(value)) - 2

/** Leave prose and oversized individual rows to the existing byte and code-fence splitter. */
export function splitTables(text: string, maxTables: number, maxBytes = 7968): string[] {
  const tables = tableRanges(text)
  if (!tables.length || (tables.length <= maxTables && size(text) <= maxBytes)) return [text]
  const chunks: string[] = []
  let current = '', count = 0, offset = 0
  function flush() {
    if (!current.trim()) return
    chunks.push(current)
    current = ''
    count = 0
  }
  function appendProse(value: string) {
    if (size(current) + size(value) > maxBytes && (value.trim() || offset + value.length < text.length)) flush()
    current += value
  }
  for (const { start, end } of tables) {
    appendProse(text.slice(offset, start))
    offset = end
    const table = text.slice(start, end)
    if (count >= maxTables || size(current) + size(table) > maxBytes) flush()
    if (size(table) <= maxBytes) {
      current += table
    } else {
      const lines = table.split(/(?<=\n)/)
      const header = lines.slice(0, 2).join('')
      current += header
      let bytes = size(current)
      for (let i = 2; i < lines.length; i++) {
        const row = lines[i]
        if (i > 2 && bytes + size(row) > maxBytes) {
          flush()
          current = header
          bytes = size(header)
        }
        current += row
        bytes += size(row)
      }
    }
    count++
  }
  appendProse(text.slice(offset))
  chunks.push(current)
  return chunks
}
