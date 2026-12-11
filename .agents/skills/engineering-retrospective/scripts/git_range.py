# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""按本地 Git 对象图确定复盘范围，并识别仅更新索引生成区的提交。

范围计算固定两端提交，检查跟踪分支可达的完整历史。索引判断独立于
范围计算，逐个检查提交以保留先修改后还原的实质变更。
"""

import os
import re
import subprocess
from pathlib import Path


INDEX = 'docs/development/LESSONS.md'
BEGIN = b'<!-- BEGIN GENERATED LESSONS -->'
END = b'<!-- END GENERATED LESSONS -->'


def _git(root: Path, *args: str, error: str = 'Git 核查失败') -> bytes:
    """在 root 运行由 args 指定的 Git 命令，按原始字节返回标准输出。

    清除继承的 Git 环境并禁止隐式抓取，避免检查期间补齐缺失对象。
    进程无法启动或退出码非零时抛出 ValueError，保留 error 指定的核查上下文。
    """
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
    """返回 root 中本地分支或远程跟踪分支直接指向的完整提交 SHA。

    branch 必须为完整引用。for-each-ref 也可能返回指定前缀下的子引用，
    因此逐行核对全名。引用缺失、名称不合法、间接引用或非提交对象均抛出 ValueError。
    """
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
    """返回 root 中从 end 可达、从 start 不可达的提交 SHA 列表。

    branch 是完整跟踪引用，start 和 end 是完整小写提交 SHA。end 可以早于
    分支尖端。相同端点返回空列表。结果中父提交先于子提交，包含新合入的
    侧支，即使其提交时间早于起点也保留。

    历史不完整、存在替换或嫁接、端点或祖先关系无效、两次读取分支尖端
    不一致时抛出 ValueError，调用方应暂停并重新核实范围。
    """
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
    """从索引原始字节 data 中提取生成区外的前后两段，保留边界标记。

    起止标记须各占一行且顺序正确。出现空字节、缺失或重复标记、行格式
    异常时返回 None，避免把无法识别的文本误判为可跳过的生成内容。
    """
    if data.count(BEGIN) != 1 or data.count(END) != 1 or b'\0' in data:
        return None
    markers = re.search(rb'(?m)^' + BEGIN + rb'\r?\n(?s:.*?)^' + END + rb'(?=\r?$)', data)
    if markers is None:
        return None
    return data[:data.index(b'\n', markers.start()) + 1], data[data.index(END):]


def mechanical(root: Path, commits: list[str]) -> bool:
    """检查 root 中 commits 所列提交是否全部只更新了总索引生成区。

    空列表返回 True。每个提交须有且仅有一个父提交，且只修改现有的
    100644 模式索引文件。拒绝跳过合并、模式变化、其他路径或标记外变更。
    提交 SHA 格式无效或 Git 无法读取对象时抛出 ValueError。
    """
    for oid in commits:
        if not isinstance(oid, str) or not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}', oid):
            raise ValueError('索引检查需要完整提交 SHA')
        parents = _git(root, 'rev-list', '--parents', '-1', oid, '--').split()
        if len(parents) != 2:
            return False
        parent = parents[1].decode('ascii')
        # --raw -z 对单个未重命名路径输出元数据、路径和末尾空段。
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
