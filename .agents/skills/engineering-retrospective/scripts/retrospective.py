# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""只读规划、核查和可恢复的复盘登记。所有路径以当前工作树为准。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from git_range import _git, history, mechanical
from lesson_stats import check_source, statistics, validate_record

FOLDERS = {'R': 'retrospectives', 'L': 'lessons'}
WIDTH = {'R': 5, 'L': 6}
MODES = {'incremental': '增量', 'special': '专项', 'range': '指定区间', 'replay': '回放'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args):
    return _git(Path.cwd(), *args).decode().strip()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def publish(path, data, replace=False):
    """同目录写完再发布。正式编号只能创建，不能替换。"""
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
    publish(path, json.dumps(state, ensure_ascii=False, indent=2).encode(), replace=True)


def locate(docs, key):
    path = docs / FOLDERS[key[0]] / (key + '.md')
    require(path.resolve() == path, f'{key} 路径含符号链接')
    return path


def allocate(docs, runs, count):
    # 历史中撤销、删除的编号也不可复用。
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


def validate_sources(meta, acceptance, info):
    evidence = meta.get('evidence')
    require(isinstance(evidence, list) and evidence, 'R 缺少验收来源')
    for ref in evidence:
        name = ref['file']
        row = check_source(acceptance, name, ref['id'])
        source = load(acceptance / name)
        review = source['review']
        require(all(review[k] and row[k] == review[k] for k in ('T','H','build')), '证据版本或构建不一致')
        original = source['workOrder']['original']
        require(isinstance(original, str) and original.strip() and review['H'] in (info['commits'] or [info['end']]),
                '验收工作单或版本与复盘范围不符')


def prepare(request, info, docs, acceptance):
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
        headings = ('实际范围与工作单','已核证据','发现与关联教训','未决项') if key[0] == 'R' else (
            '适用条件','问题与原因','流程为何漏掉','预防动作','事件依据','处理记录','正式规范')
        for heading in headings:
            body = text.partition('\n## ' + heading + '\n')[2].split('\n## ', 1)[0].strip()
            require(body and not re.search(r'<[^<>\n]+>', body), f'{key} 未填写完整章节 {heading}')
    record = meta[ids[0]]
    require(record['type'] == MODES[info['mode']], '复盘类型不符')
    for field in ('run', 'branch', 'start', 'end'):
        require(record.get(field) == info[field], f'R 的 {field} 与预览不符')
    validate_sources(record, acceptance, info)
    require(set(ids[1:]) <= set(record['lessonIds']), '有新教训未被本次复盘引用')
    for key in record['lessonIds']:
        if key not in meta:
            meta[key] = validate_record(locate(docs, key).read_text(encoding='utf-8'), 'L')
        lesson = meta[key]
        sources = lesson.get('eventEvidence', [])
        require(sources and {s['eventId'] for s in sources} == set(lesson['eventIds']), f'{key} 事件依据待确认')
        claims = {}
        for source in sources:
            event = claims.setdefault((source['file'],source['id']),source['eventId'])
            require(event == source['eventId'], f'{key} 事件归属待确认')
            check_source(acceptance, source['file'], source['id'])
    return data


def verify_cursor(docs, state):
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
    require(prepare(request, info, docs, acceptance) == data, '草稿已改变')
    require(history(root, info['branch'], info['start'], info['end']) == info['commits'], '历史已改变')
    for key, expected in hashes.items():
        require(digest(locate(docs, key).read_bytes()) == expected, f'{key} 被并发修改')
    if info['mode'] == 'incremental':
        state['cursor'] = dict(branch=info['branch'], end=info['end'], run=run)
    state['runs'][run]['status'] = info['status'] = 'done'
    save(ledger, state)
    return info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('request', help='请求 JSON 路径，或 stats')
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    root = Path.cwd()
    require(Path(git('rev-parse', '--show-toplevel')).resolve() == root, '请从工作树根目录运行')
    common = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
    if args.request == 'stats':
        require(not args.write, '统计仅支持只读')
        ledger = common / 'engineering-retrospective.json'
        if ledger.exists():
            require(not any(r['status'] == 'pending' for r in load(ledger)['runs'].values()), '存在中断的运行，请先续跑')
        result = statistics(root / 'docs/development', common / 'acceptance')
    elif args.write:
        import fcntl
        with (common / 'engineering-retrospective.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = execute(root, common, load(Path(args.request)), True)
    else:
        result = execute(root, common, load(Path(args.request)))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(f'复盘停止，核对输入、并发锁及证据后重试。{error}') from error
