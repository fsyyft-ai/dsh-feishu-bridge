# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""计算复盘范围，核查证据，并在显式授权写入时登记结果。

正式 R/L 文档属于当前工作树。验收来源、运行登记和写入锁位于各工作树
共享的 Git 公共目录。写入按 pending、发布文档、done 的顺序进行，
中途退出时保留已成功发布的文件和运行摘要，供同一次运行核对及续跑。

命令行参数和草稿中的相对路径从当前工作树根目录解析。
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from git_range import _git, history, mechanical
import lesson_index
from lesson_selection import selection
from lesson_upgrade import LEGACY
from lesson_stats import check_source, checked_document, statistics, validate_record, _object
from historical_range import snapshots
from historical_evidence import fingerprint

FOLDERS = {'R': 'retrospectives', 'L': 'lessons'}
WIDTH = {'R': 5, 'L': 6}
MODES = {'incremental': '增量', 'special': '专项', 'range': '指定区间', 'replay': '回放'}


def require(ok, message):
    """校验业务前置条件，失败时抛出带有核对提示的 ValueError。

    这些检查保护正式记录和进度，在 Python 优化模式下也必须执行。
    """
    if not ok:
        raise ValueError(message)


def git(*args):
    """在当前工作树调用隔离环境的 Git，返回去除首尾空白的文本。"""
    return _git(Path.cwd(), *args).decode().strip()


def digest(data):
    """计算原始文件字节的 SHA-256，使重试可检测换行或编码变化。"""
    return hashlib.sha256(data).hexdigest()


def load(path):
    """读取 UTF-8 JSON，向调用方保留文件和解析错误。"""
    return json.loads(path.read_text(encoding='utf-8'))


def publish(path, data, replace=False):
    """先同步临时文件的数据，再在同一文件系统发布完整内容。

    Args:
        path: 最终文件路径，父目录必须已经存在。
        data: 要写入的原始字节。
        replace: 仅更新运行登记时允许原子替换。正式记录使用硬链接创建，
            即使预检后有其他进程抢占文件名，已有文件也不会被替换。

    Raises:
        FileExistsError: 禁止替换且目标已存在。
        OSError: 写入、同步或发布失败。调用方应保留原进度并核对后重试。
    """
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        if replace:
            os.replace(tmp, path)
        else:
            os.link(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def save(path, state):
    """一次替换整份运行登记，保证增量截止点与完成状态一起可见。"""
    publish(path, json.dumps(state, ensure_ascii=False, indent=2).encode(), replace=True)


def locate(docs, key):
    """将已通过格式校验的编号映射到正式文档，拒绝符号链接重定向。"""
    path = docs / FOLDERS[key[0]] / (key + '.md')
    require(path.resolve() == path, f'{key} 路径含符号链接')
    return path


def allocate(docs, runs, count):
    """预分配一份复盘及本次新增教训的编号。

    Args:
        docs: 当前工作树中开发文档的根目录。
        runs: 公共登记中的所有运行，包含中断后仍需保留的编号。
        count: 新教训数量，复用旧教训不占用编号。

    Returns:
        首项为 R 编号，其余为 L 编号的列表。预览本身不持久化编号。

    Raises:
        ValueError: 任一编号序列超出规定位宽，或 Git 无法读取历史。
    """
    # 合并时可能删除一侧的记录。遍历所有引用及合并父提交，避免回收旧号。
    names = git('log', '--all', '--full-history', '-m', '--format=', '--name-only', '--no-renames', '--',
                'docs/development/lessons', 'docs/development/retrospectives').splitlines()
    used = {Path(name).stem for name in names}
    for folder in FOLDERS.values():
        used.update(p.stem for p in (docs / folder).glob('*.md'))
    for run in runs.values():
        used.update(run['ids'])
    result = []
    for kind, size in [('R', 1), ('L', count)]:
        width = WIDTH[kind]
        high = max((int(s[1:]) for s in used if re.fullmatch(kind + '[0-9]{%d}' % width, s)), default=0)
        require(high + size < 10 ** width, f'{kind} 编号不足')
        result.extend(f'{kind}{i:0{width}d}' for i in range(high + 1, high + size + 1))
    return result


def plan(root, docs, state, request):
    """根据请求、可达历史与已完成进度生成只读计划。

    同一 run 的重试沿用其冻结范围。新增量从已登记截止点继续，专项、
    指定区间和回放使用各自的显式起点。仅机械索引更新的增量不分配编号。

    Args:
        root: 工作树根目录，也是进程当前目录。
        docs: 开发文档根目录。
        state: 包含 cursor 和 runs 的登记快照。
        request: 运行标识、模式、完整分支引用、截止 SHA 及可选起点和数量。

    Returns:
        包含固定起止点、拓扑有序提交列表、预分配编号和运行状态的字典。

    Raises:
        ValueError: 重试参数不符、起点不明确、跟踪分支变化或历史不可用。
    """
    run = request['run']
    mode = request['mode']
    branch, end = request['branch'], request['end']
    count = request.get('newLessons', 0)
    require(type(count) is int and count >= 0, 'newLessons 应为非负整数')
    require(isinstance(run, str) and run and run.strip() == run and mode in MODES, '运行标识或类型无效')
    old = state['runs'].get(run)
    cursor = state['cursor']
    start = request.get('start')
    if old:
        start = start or old['start']
        require([mode, branch, start, end, count] == [old[k] for k in ('mode','branch','start','end','newLessons')],
                '同一运行不能更换范围或数量，主动重查请换 run')
    elif mode == 'incremental' and cursor:
        require(branch == cursor['branch'], '跟踪分支改变，停止增量')
        require(start is None or start == cursor['end'], '起点与已登记的增量截止点不符')
        start = cursor['end']
    require(start, '首次增量或独立复盘必须确认 start 完整 SHA')
    commits = history(root, branch, start, end)
    skip = mode == 'incremental' and mechanical(root, commits)
    ids = old['ids'] if old else ([] if skip else allocate(docs, state['runs'], count))
    return dict(run=run, mode=mode, branch=branch, start=start, end=end, newLessons=count,
                commits=commits, ids=ids, status='skip' if skip else old['status'] if old else 'preview')


def validate_sources(meta, acceptance, info, root):
    """核对复盘元数据所列的每条验收来源及其版本归属。

    Args:
        meta: 复盘草稿的 JSON 元数据。
        acceptance: 公共验收记录目录。
        info: 已解析的复盘计划，包含实际可达提交。
        root: 当前仓库，供追溯路径重算清单并读取 Git 对象。

    Raises:
        ValueError: 证据缺失、版本或构建不匹配，或验收提交不属于本次范围。
        KeyError: 记录缺少必需字段。
    """
    evidence = meta.get('evidence')
    require(isinstance(evidence, list) and evidence, 'R 缺少验收来源')
    documents = {}
    remaining = {}
    for ref in evidence:
        name = ref['file']
        if name not in documents:
            documents[name] = checked_document(root, acceptance, name)
        source, rows, proof = documents[name]
        row = check_source(acceptance, name, ref['id'], document=documents[name])
        require(ref.get('proofDigest') == proof, 'R 的追溯摘要与复核内容不符')
        if proof:
            if name not in remaining:
                require(source['snapshots'] == snapshots(root, info), '核验清单与 Git 快照或父链不符')
                remaining[name] = set(rows)
            require(ref['id'] in remaining[name], '重复引用追溯证据')
            remaining[name].remove(ref['id'])
            continue
        review = source['review']
        require(all(review[k] and row[k] == review[k] for k in ('T','H','build')), '证据版本或构建不一致')
        original = source['workOrder']['original']
        require(isinstance(original, str) and original.strip() and review['H'] in (info['commits'] or [info['end']]),
                '验收工作单或版本与复盘范围不符')
    require(not any(remaining.values()), '未完整引用核验单证据')
    return documents


def prepare(request, info, docs, acceptance):
    """校验完整提交清单、草稿正文、复盘引用和教训事件依据。

    Args:
        request: 明确声明核查完成且包含草稿路径映射的请求。
        info: 本次重新计算的计划，用于发现预览后发生的编号或范围变化。
        docs: 查找已存在教训的开发文档目录。
        acceptance: 本地验收证据目录。

    Returns:
        新编号到草稿原始字节的映射。旧教训仅参与校验，不进入写入集合。

    Raises:
        ValueError: 草稿不完整、引用不一致、证据无效或事件归属不明。
        OSError: 草稿或关联文件不可读。
    """
    ids = info['ids']
    require(request['ids'] == ids, '编号冲突，请重新预览并核对引用')
    require(request['commits'] == info['commits'], '核查提交列表不完整或范围已改变')
    require(request.get('complete') is True, '复盘尚未完成')
    files = request['files']
    require(set(files) == set(ids), '草稿与分配编号不一致')
    data = {key: Path(files[key]).read_bytes() for key in ids}
    meta = {}
    for key, value in data.items():
        text = value.decode().replace('\r\n', '\n')
        meta[key] = validate_record(text, key[0])
        # 只约束本轮分配的新编号。引用历史 L 时仍可读取旧状态，避免反向改写历史。
        if key.startswith('L') and meta[key]['level'] in LEGACY:
            require((meta[key]['decision'], meta[key]['implementation']) == ('待决', '未开始'),
                    '旧版新教训仅允许待决且未开始，请按当前格式补齐决策与实施依据')
        headings = ('实际范围与工作单','已核证据','发现与关联教训','未决项') if key[0] == 'R' else (
            '适用条件','问题与原因','流程为何漏掉','预防动作','事件依据','处理记录','正式规范')
        for heading in headings:
            body = text.partition('\n## ' + heading + '\n')[2].split('\n## ', 1)[0].strip()
            require(body and not re.search(r'<[^<>\n]+>', body), f'{key} 未填写完整章节 {heading}')
    record = meta[ids[0]]
    require(record['type'] == MODES[info['mode']], '复盘类型不符')
    for field in ('run', 'branch', 'start', 'end'):
        require(record.get(field) == info[field], f'R 的 {field} 与预览不符')
    root = docs.parent.parent
    documents = validate_sources(record, acceptance, info, root)
    reviewed = set(documents)
    require(set(ids[1:]) <= set(record['lessonIds']), '有新教训未被本次复盘引用')
    for key in record['lessonIds']:
        if key not in meta:
            meta[key] = validate_record(locate(docs, key).read_text(encoding='utf-8'), 'L')
        lesson = meta[key]
        sources = lesson.get('eventEvidence', [])
        require(sources and {s['eventId'] for s in sources} == set(lesson['eventIds']), f'{key} 事件依据待确认')
        # 同一 L 下，一项证据不能单独证明两次独立发生。不同 L 可以共享事件。
        claims = {}
        for source in sources:
            event = claims.setdefault((source['file'],source['id']),source['eventId'])
            require(event == source['eventId'], f'{key} 事件归属待确认')
            name = source['file']
            if name not in documents:
                documents[name] = checked_document(root, acceptance, name)
            row = check_source(acceptance, name, source['id'], document=documents[name])
            proof = documents[name][2]
            require(source.get('proofDigest') == proof, 'L 的证据摘要不符')
            if proof:
                require(row.get('finding', {}).get('eventId') == event, '追溯事件缺少对应发现或标识不一致')
            if key in ids[1:] and (proof or any(documents[n][2] for n in reviewed)):
                require(name in reviewed and proof, '新教训必须引用本轮已核验的追溯事件')
    return data


def verify_cursor(docs, state):
    """验证全局截止点对应完整增量链末端，且关联文件仍可用。

    复盘文件按登记摘要核对。教训允许后续更新决策和实施记录，因此按
    当前元数据重新校验。记录缺失或进度不一致时停止，避免跳过历史。
    """
    cursor = state['cursor']
    completed = [r for r in state['runs'].values() if r['mode'] == 'incremental' and r['status'] == 'done']
    if not completed:
        require(cursor is None, '缺少截止点对应的完整增量运行')
        return
    require(cursor and cursor['run'] in state['runs'], '进度与完整增量记录不符')
    run = state['runs'][cursor['run']]
    require(run in completed and not any(r['start'] == run['end'] for r in completed), '进度未指向完整增量链末端')
    require(all(run[k] == cursor[k] for k in ('branch','end')), '进度与运行范围不符')
    path = locate(docs, run['ids'][0])
    require(path.is_file() and digest(path.read_bytes()) == run['hashes'][path.stem], '上次增量记录缺失或变更')
    for key in validate_record(path.read_text(encoding='utf-8'), 'R')['lessonIds']:
        validate_record(locate(docs, key).read_text(encoding='utf-8'), 'L')


def execute(root, common, request, write=False):
    """规划、预检或登记一次复盘，必要时恢复中断的同一运行。

    Args:
        root: 与当前目录一致的工作树绝对路径。
        common: 仓库 Git 公共目录的绝对路径。
        request: 已解析的 JSON 请求。提供 files 时，预览也会核对草稿。
        write: 是否登记。调用方执行写入前必须持有公共目录的独占锁。

    Returns:
        本次计划及状态。重复登记已完成的运行不会再次推进进度。

    Raises:
        ValueError: 输入、进度或文件与登记不符，或存在其他中断的运行。
        OSError: 文件读写失败。已登记的 pending 运行可使用原始输入续跑。
    """
    docs = root / 'docs/development'
    acceptance = common / 'acceptance'
    ledger = common / 'engineering-retrospective.json'
    state = load(ledger) if ledger.exists() else {'cursor': None, 'runs': {}}
    if request['mode'] == 'incremental':
        verify_cursor(docs, state)
    info = plan(root, docs, state, request)
    if info['status'] == 'skip' or (not write and 'files' not in request):
        return info
    run = info['run']
    old = state['runs'].get(run)
    if old and old['status'] == 'done':
        path = locate(docs, old['ids'][0])
        require(path.is_file() and digest(path.read_bytes()) == old['hashes'][path.stem], '已登记复盘文件缺失或改变')
        for key in validate_record(path.read_text(encoding='utf-8'), 'R')['lessonIds']:
            validate_record(locate(docs, key).read_text(encoding='utf-8'), 'L')
        if 'files' in request:
            require(old['hashes'] == {k: digest(Path(v).read_bytes()) for k, v in request['files'].items()},
                    '已完成的运行不能替换草稿')
        return info
    pending = [k for k, v in state['runs'].items() if v['status'] == 'pending']
    require(not pending or pending == [run], f'请先恢复中断的运行 {pending}')
    require('files' in request, '写入前请填写预览结果、完整草稿和 complete')
    data = prepare(request, info, docs, acceptance)
    # 在预留编号前拦截无效关联，避免不可恢复的坏草稿占用 pending 运行。
    # 首次登记前拒绝过期索引，允许调用者在尚未持久化 pending 时独立修复。
    # 中断后，部分 L 可能已发布，此时只验证分组，最后重新生成派生区。
    known = lesson_index.groups(docs) if old else lesson_index.index(docs)[0]
    for key in info['ids'][1:]:
        lesson_index.summary(docs, key, data[key].decode().replace('\r\n', '\n'), known)
    hashes = {k: digest(v) for k, v in data.items()}
    if old:
        require(old['hashes'] == hashes and old['commits'] == info['commits'], '续跑内容与登记不符')
    for key in data:
        path = locate(docs, key)
        require(not path.is_symlink() and (not path.exists() or old and path.read_bytes() == data[key]),
                f'{key} 编号冲突，未覆盖')
    if not write:
        return info
    if not old:
        state['runs'][run] = dict(info, status='pending', hashes=hashes, root=str(root))
        save(ledger, state)
    require(state['runs'][run]['root'] == str(root), '请回到原工作树续跑')
    # 先落教训，最后发布 R。异常保留 pending，按原始内容重试。
    for key in reversed(info['ids']):
        path = locate(docs, key)
        if not path.exists():
            publish(path, data[key])
        require(path.read_bytes() == data[key], f'{key} 写入校验失败')
    # 缩小检查与使用之间的时间窗口。锁仅约束协作写入者，外部编辑器和
    # Git 引用更新仍可能在文件发布期间改变输入，因此推进前再次核对。
    require(prepare(request, info, docs, acceptance) == data, '草稿已改变')
    require(history(root, info['branch'], info['start'], info['end']) == info['commits'], '历史已改变')
    for key, expected in hashes.items():
        require(digest(locate(docs, key).read_bytes()) == expected, f'{key} 被并发修改')
    # 新增 L 时同步派生区。复用旧教训时只校验，不能暗中改写其他任务的索引。
    lesson_index.index(docs, write=bool(info['newLessons']))
    if info['mode'] == 'incremental':
        state['cursor'] = dict(branch=info['branch'], end=info['end'], run=run)
    state['runs'][run]['status'] = info['status'] = 'done'
    save(ledger, state)
    return info


def main():
    """解析命令行并向标准输出写出 JSON，只有显式写入才申请独占锁。

    锁为非阻塞模式，发生竞争时将 BlockingIOError 交给命令行入口报告。
    统计遇到未完成登记时停止，避免将已发布的部分记录作为完整结果。
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('request', help='请求 JSON 路径，或 stats、query、select、check、rebuild、snapshots、fingerprint')
    parser.add_argument('--plan', help='核查计划、范围预览或追溯核验单 JSON')
    filters = ('subsystem', 'keyword', 'stage', 'category', 'path', 'symbol')
    for name in filters:
        parser.add_argument('--' + name, action='append', default=[])
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    root = Path.cwd()
    require(Path(git('rev-parse', '--show-toplevel')).resolve() == root, '请从工作树根目录运行')
    common = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
    terms = [term for name in filters for term in getattr(args, name)]
    require((args.request in ('select', 'snapshots', 'fingerprint')) == bool(args.plan), 'select、snapshots、fingerprint 需要 --plan')
    require(not terms or (args.request == 'query' and all(t.strip() for t in terms)), '查询参数仅用于 query 且不能为空')
    docs = root / 'docs/development'
    ledger = common / 'engineering-retrospective.json'
    if args.request in ('snapshots', 'fingerprint'):
        require(not args.write, '追溯清单和摘要仅支持只读')
        payload = _object(Path(args.plan).read_text(encoding='utf-8'))
        result = snapshots(root, payload) if args.request == 'snapshots' else {'digest': fingerprint(payload)}
    elif args.request in ('stats', 'query', 'check', 'select'):
        require(not args.write, '统计、查询与校验仅支持只读')
        if ledger.exists():
            require(not any(r['status'] == 'pending' for r in load(ledger)['runs'].values()), '存在中断的运行，请先续跑')
        if args.request == 'select':
            result = selection(docs, common / 'acceptance', load(Path(args.plan)))
        else:
            result = statistics(docs, common / 'acceptance') if args.request == 'stats' else lesson_index.command(docs, args)
    elif args.write:
        import fcntl
        with (common / 'engineering-retrospective.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if args.request == 'rebuild':
                require(not ledger.exists() or not any(r['status'] == 'pending' for r in load(ledger)['runs'].values()),
                        '存在中断的运行，请先续跑')
                result = lesson_index.command(docs, args)
            else:
                result = execute(root, common, load(Path(args.request)), True)
    else:
        require(args.request != 'rebuild', '重建须显式指定 --write')
        result = execute(root, common, load(Path(args.request)))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(f'复盘停止，核对输入、并发锁及证据后重试。{error}') from error
