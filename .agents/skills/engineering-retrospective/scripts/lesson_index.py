# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""从教训原文构造确定性的 Markdown 导航，并为本地检索核验受管区域。

只从文件名、标题、指定章节及既有 JSON 元数据取值。查询重新计算摘要并
逐字节比对索引，避免引用过期导航。模块不访问事件、审批或核查计数器。
"""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import tempfile
import unicodedata

from git_range import _outside
from lesson_match import match
from lesson_stats import validate_record


def ensure(ok, reason):
    """拒绝有歧义的来源，错误由命令行统一报告，不能当作空库。"""
    if not ok:
        raise ValueError(reason)


def groups(docs):
    """从业务流程索引读取已登记子系统，确保每个标识能定位到实际说明。"""
    directory = docs / 'subsystems'
    text = (directory / 'README.md').read_text(encoding='utf-8')
    section = text.partition('## 业务流程索引\n')[2].split('\n## ', 1)[0]
    result = {'engineering': '通用工程'}
    for title, slug in re.findall(r'^- \[([^\]]+)\]\(([a-z0-9-]+)\.md\)', section, re.M):
        ensure(slug not in result and (directory / (slug + '.md')).is_file(), f'子系统重复或文件缺失 {slug}')
        result[slug] = title
    ensure(len(result) > 1, '无法识别业务流程索引')
    return result


def strings(values):
    """核查可为空的路径或符号列表，拒绝未替换的占位值与重复项。"""
    ensure(isinstance(values, list) and all(isinstance(v, str) and v.strip() == v and v
           and not v.startswith('<') for v in values) and len(values) == len(set(values)), '路径或符号列表无效')
    return values


def rule_link(docs, body, meta):
    """只引用已采纳且实施的本地正式条款，返回仓库相对链接或空值。

    章节无链接表示尚未纳入正式规范。即使建议级别很高，也不能推导生效状态。
    """
    links = re.findall(r'\[[^\]]+\]\(([^)]+)\)', body)
    effective = meta['implementation'] == '已纳入规范'
    if effective:
        ensure(len(links) == 1 and links[0].partition('#')[2], '已纳入规范须提供唯一章节锚点')
    if not links:
        return None
    ensure(effective or (len(links) == 1 and meta['decision'] == '采纳' and meta['implementation'] == '已实施'),
           '正式规范链接必须唯一且教训已经采纳并实施')
    file, _, anchor = links[0].partition('#')
    target = (docs / 'lessons' / file).resolve()
    ensure(not Path(file).is_absolute() and target.is_relative_to(docs.parent.parent)
           and target.suffix == '.md' and target.is_file(), '正式规范链接无效')
    if anchor:
        headings = re.findall(r'^#+ (.+)$', target.read_text(encoding='utf-8'), re.M)
        anchors = {''.join(c for c in h.lower().replace(' ', '-') if c in '-_' or
                           not unicodedata.category(c).startswith('P')) for h in headings}
        ensure(anchor in anchors, '正式规范锚点不存在')
    return target.relative_to(docs.parent.parent).as_posix() + ('#' + anchor if anchor else '')


def summary(docs, key, text, known):
    """提取单条教训的检索投影。key 来自文件名，known 是可用的导航标识。"""
    meta = validate_record(text, 'L')
    ensure(meta.get('id', key) == key, '编号与文件名不一致')
    subs = meta['subsystems']
    ensure(set(subs) <= known.keys() and ('engineering' not in subs or len(subs) == 1),
           f'无效子系统或通用标识混用 {subs}')
    category = meta.get('category')
    ensure(isinstance(category, str) and category.strip() and not category.startswith('<'), '缺少类别 category')
    paths = strings(meta.get('paths', []))
    for path in paths:
        ensure(not path.startswith('/') and '..' not in PurePosixPath(path).parts and '\\' not in path
               and PurePosixPath(path).as_posix() == path, f'源码路径须为仓库相对路径 {path}')
    condition = text.partition('\n## 适用条件\n')[2].split('\n## ', 1)[0].strip()
    ensure(condition and not condition.startswith('<'), '缺少适用条件')
    rules = text.partition('\n## 正式规范\n')[2].split('\n## ', 1)[0].strip()
    ensure(rules and not rules.startswith('<'), '缺少正式规范说明')
    return dict(id=key, title=re.search(r'^# +(.+)$', text, re.M)[1].strip(),
                condition=' '.join(condition.split()), category=category, subsystems=subs,
                tags=meta['tags'], stages=meta['stages'], paths=paths, symbols=strings(meta.get('symbols', [])),
                level=meta['level'], decision=meta['decision'], implementation=meta['implementation'],
                rule=rule_link(docs, rules, meta), location=f'docs/development/lessons/{key}.md')


def records(docs, known):
    """拒绝错名、重复和符号链接，按编号顺序返回互不重复的教训摘要。"""
    directory = docs / 'lessons'
    ensure(directory.is_dir() and not directory.is_symlink(), '教训目录无效')
    files = sorted(p for p in directory.glob('*.md') if p.name not in ('README.md', '_template.md'))
    seen = set()
    for path in files:
        prefix = re.match(r'[Ll][0-9]{6}', path.stem)
        ensure(prefix and prefix[0].upper() not in seen, f'编号重复或无效 {path.name}')
        seen.add(prefix[0].upper())
    result = []
    for path in files:
        ensure(re.fullmatch(r'L(?!000000)[0-9]{6}', path.stem) and not path.is_symlink(), f'非法教训文件 {path.name}')
        try:
            result.append(summary(docs, path.stem, path.read_text(encoding='utf-8'), known))
        except ValueError as exc:
            raise ValueError(f'{path.name}: {exc}') from exc
    return result


def plain(text):
    """转义摘要的 Markdown 控制字符，避免正文意外生成链接或标记。"""
    return re.sub(r'([\\`*_[\]<>|])', r'\\\1', ' '.join(text.split()))


def render(known, rows):
    """生成唯一摘要与分组导航。摘要指纹覆盖不直接展示的路径、符号等字段。"""
    fingerprint = hashlib.sha256(json.dumps(rows, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    lines = ['', f'<!-- sha256 {fingerprint} -->', '', '## 教训摘要', '']
    if not rows:
        lines.append('暂无教训。')
    for row in rows:
        key = row['id']
        rule = ' · [正式规范](../../' + row['rule'] + ')' if row['rule'] else ''
        lines.append(f"- [{key}](lessons/{key}.md) {plain(row['title'])} · {plain(row['category'])} · "
                     f"{row['level']} · {row['decision']} · {row['implementation']} · "
                     f"{plain('、'.join(row['stages']))} · {plain(row['condition'])}{rule}")
    lines.extend(['', '## 子系统导航', '', '通用教训见 [engineering](#engineering)。'])
    for slug, name in known.items():
        links = [f"[{r['id']}](lessons/{r['id']}.md)" for r in rows if slug in r['subsystems']]
        lines.extend(['', '### ' + slug, '', plain(name) + ' · ' + ('、'.join(links) or '暂无专属教训')])
    return '\n'.join(lines) + '\n\n'


def index(docs: Path, write=False):
    """校验或原子重建总索引，保留标记和手写区域的原始字节。

    Args:
        docs: 已解析的开发文档目录。
        write: 仅显式重建或获授权的登记持锁期间为真。

    Returns:
        已通过校验的子系统字典和教训摘要列表。

    Raises:
        ValueError: 来源、标记或派生内容无效。写入后重读校验失败也会中止。
    """
    target = docs / 'LESSONS.md'
    ensure(not target.is_symlink(), '索引不能是符号链接')
    original = target.read_bytes()
    outside = _outside(original)
    ensure(outside, '索引生成区标记缺失、重复或逆序')
    known = groups(docs)
    rows = records(docs, known)
    prefix, suffix = outside
    newline = b'\r\n' if prefix.endswith(b'\r\n') else b'\n'
    expected = prefix + render(known, rows).encode().replace(b'\n', newline) + suffix
    if expected != original:
        ensure(write, '索引过期或损坏，请核实来源并运行 rebuild --write')
        with tempfile.NamedTemporaryFile(dir=docs, delete=False) as stream:
            temp = Path(stream.name)
            try:
                stream.write(expected)
                stream.flush()
                os.fsync(stream.fileno())
                temp.chmod(target.stat().st_mode & 0o777)
                ensure(target.read_bytes() == original, '索引已被并发修改')
                os.replace(temp, target)
            finally:
                temp.unlink(missing_ok=True)
        return index(docs)
    return known, rows


def command(docs, args):
    """在查询前严格校验索引。正常空结果与结构错误使用不同的返回路径。"""
    known, rows = index(docs, write=args.request == 'rebuild')
    if args.request != 'query':
        return {'status': 'valid', 'lessons': len(rows), 'groups': len(known)}
    ensure(set(args.subsystem) <= known.keys(), '查询子系统不存在')
    hits = match(rows, subsystems=args.subsystem, keywords=args.keyword, stages=args.stage,
                 categories=args.category, paths=args.path, symbols=args.symbol)
    return {'status': 'matched' if hits else 'no-match', 'results': hits}
