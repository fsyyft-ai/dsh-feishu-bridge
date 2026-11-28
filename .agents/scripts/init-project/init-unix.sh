#!/usr/bin/env bash
# Copyright (c) 2027 fsyyft-ai
# Licensed under the MIT License. See the LICENSE file in the project root.
# SPDX-License-Identifier: MIT

# macOS 和 Linux 共用 Python 初始化实现，入口可以从任意工作目录调用。
set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  printf '%s\n' '请先安装 Python 3，并确保 python3 位于 PATH 中。' >&2
  exit 1
fi

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec python3 "$script_dir/initialize.py"
