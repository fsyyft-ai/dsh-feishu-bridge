# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""为历史追溯证据生成可复核的提交及父链清单，不修改复盘进度或预览。"""

from pathlib import Path

from git_range import _git, history


def snapshots(root: Path, info: dict) -> list[dict]:
    """在原始 Git 对象图上重算追溯范围，返回按拓扑正序排列的快照。

    参数 root 是被查仓库，info 提供预览的 branch、start、end、mode 和
    commits。先沿用 history 校验完整性、分支可达性和原区间，再逐项比较
    提交列表。根快照只在返回的证据清单中出现，不写回原始 commits。

    同端点表示单个快照。不同端点时，只有 special 从唯一根出发才拼接
    根快照及后续区间，range 和 replay 沿用左开右闭区间。每项包含 sha
    和 Git 原顺序的 parents，保留指向区间外的父提交，根的父列表为空。

    模式不适用、清单缺项、顺序错误或区间引入其他根时抛出 ValueError。
    """
    mode = info['mode']
    if mode not in ('special', 'range', 'replay'):
        raise ValueError('追溯清单仅支持专项、指定区间或回放')
    start, end = info['start'], info['end']
    commits = history(root, info['branch'], start, end)
    if info['commits'] != commits:
        raise ValueError('追溯提交清单与 Git 起止区间的拓扑正序不一致')

    # 使用固定 SHA 读取完整父链，避免逐笔调用 Git 或仅沿第一父提交遍历。
    start_row = _git(root, 'rev-list', '--parents', '-1', start, '--').decode('ascii').split()
    if start == end:
        return [{'sha': start, 'parents': start_row[1:]}]

    output = _git(root, 'rev-list', '--topo-order', '--reverse', '--parents',
                  f'{start}..{end}', '--')
    rows = [line.split() for line in output.decode('ascii').splitlines()]
    if [row[0] for row in rows] != commits:
        raise ValueError('追溯父链与已核对的提交清单不一致')
    # start 及其祖先都已被区间排除，若仍有无父提交，说明合入了其他根。
    if any(len(row) == 1 for row in rows):
        raise ValueError('追溯区间引入多个根提交，不能拼接为单根历史')
    if mode == 'special' and len(start_row) == 1:
        rows.insert(0, start_row)
    return [{'sha': sha, 'parents': parents} for sha, *parents in rows]
