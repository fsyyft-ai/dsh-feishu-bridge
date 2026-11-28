// Copyright (c) 2027 fsyyft-ai
// Licensed under the MIT License. See the LICENSE file in the project root.
// SPDX-License-Identifier: MIT

export function workspaceDisplayPath(path: string): string {
  const prefix = '/System/Volumes/Data/data'
  return path === prefix || path.startsWith(`${prefix}/`) ? `/data${path.slice(prefix.length)}` : path
}

export function sessionDisplayPath(path: string): string {
  const prefix = '/System/Volumes/Data/data/document/development'
  return path === prefix || path.startsWith(`${prefix}/`) ? `/development${path.slice(prefix.length)}` : workspaceDisplayPath(path)
}
