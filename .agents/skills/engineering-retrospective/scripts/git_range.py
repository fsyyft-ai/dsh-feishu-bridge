# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""按 Git 可达历史核定复盘范围，保守识别纯索引生成提交。"""

import os
import re
import subprocess
from pathlib import Path


INDEX = 'docs/development/LESSONS.md'
BEGIN = b'<!-- BEGIN GENERATED LESSONS -->'
END = b'<!-- END GENERATED LESSONS -->'


def _git(root: Path, *args: str, error: str = 'Git 核查失败') -> bytes:
    # 不能受调用方 Git 钩子遗留的 GIT_DIR、索引或替换规则影响。
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='')
    try:
        result = subprocess.run(['git', '-c', 'core.commitGraph=false', *args],
                                cwd=root, env=env, capture_output=True, check=False)
    except OSError as exc:
        raise ValueError(f'{error}：{exc}') from exc
    if result.returncode:
        detail = result.stderr.decode(errors='replace').strip()
        raise ValueError(f'{error}：{detail}' if detail else error)
    return result.stdout


def _tip(root: Path, branch: str) -> str:
    if not isinstance(branch, str) or not branch.startswith(('refs/heads/', 'refs/remotes/')):
        raise ValueError('跟踪分支须使用完整 refs/heads/ 或 refs/remotes/ 引用')
    _git(root, 'check-ref-format', branch, error='跟踪分支格式非法')
    rows = _git(root, 'for-each-ref', '--format=%(refname)%09%(objecttype)%09%(objectname)%09%(symref)', branch)
    for row in rows.splitlines():
        ref, kind, oid, symbolic = row.split(b'\t')
        if ref == os.fsencode(branch) and not symbolic and kind == b'commit':
            return oid.decode('ascii')
    raise ValueError(f'跟踪分支不存在、为符号引用或未指向提交：{branch}')


def history(root: Path, branch: str, start: str, end: str) -> list[str]:
    """返回 start..end 的拓扑正序，包含合入的侧支，允许截止早于分支尖端。"""
    if _git(root, 'rev-parse', '--is-shallow-repository').strip() != b'false':
        raise ValueError('浅仓库历史不完整，请补全历史后重试')
    grafts = Path(os.fsdecode(_git(root, 'rev-parse', '--git-path', 'info/grafts').rstrip(b'\n')))
    if (root / grafts).exists() or _git(root, 'for-each-ref', '--count=1', 'refs/replace/'):
        raise ValueError('存在 grafts 或替换引用，无法确认原始历史')
    tip = _tip(root, branch)
    for label, oid in [('起点', start), ('截止点', end)]:
        if not isinstance(oid, str) or len(oid) != len(tip) or not re.fullmatch('[0-9a-f]+', oid):
            raise ValueError(f'{label}须指定完整小写提交 SHA')
        if _git(root, 'cat-file', '-t', oid, error=f'{label}对象缺失').strip() != b'commit':
            raise ValueError(f'{label}必须指向提交')
    # 仅检查 start..end 会遗漏起点之前或其他合入分支中的缺失对象。
    objects = _git(root, 'rev-list', '--objects', '--no-object-names', '--missing=print', tip,
                   error='跟踪分支历史不完整')
    if b'?' in objects:
        raise ValueError('跟踪分支历史不完整，存在缺失对象')
    _git(root, 'merge-base', '--is-ancestor', end, tip, error='截止点不在跟踪分支可达历史中')
    _git(root, 'merge-base', '--is-ancestor', start, end, error='起点不是截止点的祖先')
    commits = _git(root, 'rev-list', '--topo-order', '--reverse', f'{start}..{end}', '--')
    if _tip(root, branch) != tip:
        raise ValueError('计算期间跟踪分支发生变化，请重新核对')
    return commits.decode('ascii').splitlines()


def _outside(data: bytes):
    if data.count(BEGIN) != 1 or data.count(END) != 1 or b'\0' in data:
        return None
    markers = re.search(rb'(?m)^' + BEGIN + rb'\r?\n(?s:.*?)^' + END + rb'(?=\r?$)', data)
    if markers is None:
        return None
    return data[:data.index(b'\n', markers.start()) + 1], data[data.index(END):]


def mechanical(root: Path, commits: list[str]) -> bool:
    """逐个比较，避免区间首尾相同掩盖中途的实质变更。"""
    for oid in commits:
        if not isinstance(oid, str) or not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}', oid):
            raise ValueError('索引检查需要完整提交 SHA')
        parents = _git(root, 'rev-list', '--parents', '-1', oid, '--').split()
        if len(parents) != 2:
            return False
        parent = parents[1].decode('ascii')
        delta = _git(root, 'diff-tree', '--no-commit-id', '--no-renames', '--raw',
                     '--no-abbrev', '-r', '-z', parent, oid, '--').split(b'\0')
        if len(delta) != 3 or delta[1] != INDEX.encode():
            return False
        old_mode, mode, old, new, op = delta[0].split()
        if old_mode != b':100644' or mode != b'100644' or op != b'M':
            return False
        before = _outside(_git(root, 'cat-file', 'blob', old.decode('ascii')))
        if before is None or before != _outside(_git(root, 'cat-file', 'blob', new.decode('ascii'))):
            return False
    return True
