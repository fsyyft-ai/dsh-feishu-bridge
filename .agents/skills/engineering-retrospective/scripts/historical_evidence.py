# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""校验本次追溯核验单、逐快照证据和独立复核摘要。

本模块只读本地 Git 对象和脱敏附件。不请求网络，不执行被查版本代码。
摘要固定复核过的内容，不能代替人员对原始出处、结论及独立性的核实。
"""
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path

from git_range import _git

PURPOSE = 'historical-verification'
HISTORY_KEYS = {'verification', 'snapshots', 'recheck', 'snapshot', 'method',
                'observation', 'source', 'finding', 'proofDigest'}


def require(condition, detail):
    """拒绝不完整记录；即使解释器禁用断言，证据检查也必须执行。"""
    if not condition:
        raise ValueError(f'追溯核验：{detail}')


def text(obj, key):
    """取有实质内容的字符串；历史未知项另行允许字面值“未知”。"""
    value = obj.get(key)
    require(isinstance(value, str) and value.strip() == value and value not in ('', '未知')
            and not re.fullmatch(r'<.*>', value), f'{key} 缺失或无效')
    return value


def stamp(obj):
    """用带时区的 ISO 时间比较核验、独立复核的顺序。"""
    value = datetime.fromisoformat(text(obj, 'time').replace('Z', '+00:00'))
    require(value.tzinfo, 'time 必须包含时区')
    return value


def fingerprint(data):
    """对复核声明以外的核验内容计算稳定摘要，忽略 JSON 排版差异。"""
    payload = {k: v for k, v in data.items() if k != 'recheck'}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False,
                                     separators=(',', ':')).encode()).hexdigest()


def check_attachment(directory, row, source):
    """核对独立保存的本地摘录、构建归属和可选包摘要。

    附件为同目录的普通 .txt 文件，首行是固定格式的构建定位信息，
    后续为脱敏原始输出。只校验绑定和字节完整性，不从文字推断测试数字。
    """
    name = text(source, 'file')
    require(re.fullmatch(r'[A-Za-z0-9_-]+\.txt', name), '附件必须是直属 txt 文件')
    path = directory / name
    require(not path.is_symlink() and path.is_file(), '无法定位附件')
    content = path.read_bytes()
    require(hashlib.sha256(content).hexdigest() == source.get('sha256'), '附件摘要不符')
    run = text(source, 'runId')
    require(re.fullmatch(r'[1-9][0-9]*', run), '运行编号无效')
    header = [row['snapshot'], run]
    if 'artifact' in source:
        artifact = source['artifact']
        require(isinstance(artifact, dict) and set(artifact) == {'version', 'sha1'}, '包信息不完整')
        require(re.fullmatch(r'[0-9a-f]{40}', text(artifact, 'sha1')), '包摘要无效')
        header.extend([text(artifact, 'version'), artifact['sha1']])
    line, _, body = content.decode().partition('\n')
    require(line == ' '.join(header) and body.strip(), '构建 SHA、运行编号、包版本或摘要与附件不符，或无正文')


def check_row(root, directory, row, allowed):
    """绑定单条结论到范围内版本及可复查出处，返回该版本的完整 SHA。"""
    required = {'id', 'snapshot', 'method', 'source', 'observation', 'result', 'reference'}
    require(required <= row.keys() <= required | {'finding'}, '证据行缺字段或混入其他用途')
    sha = text(row, 'snapshot')
    require(sha in allowed, '证据快照在核验范围外')
    text(row, 'observation')
    text(row, 'reference')
    require(row['result'] in ('通过', '失败'), '未验证的结论只能列为缺口')
    if 'finding' in row:
        finding = row['finding']
        require(isinstance(finding, dict) and set(finding) == {'eventId', 'failure', 'prevention'},
                '事件须说明标识、工程缺口与预防动作')
        for key in ('eventId', 'failure', 'prevention'):
            text(finding, key)
    source = row['source']
    require(isinstance(source, dict), '缺少结构化来源')
    if row['method'] == 'static':
        # 固定 Git 对象，路径须对应该提交内的真实 blob，禁止执行文件内容。
        require(set(source) == {'path', 'blob'}, '静态核查需给出 Git 路径和对象号')
        path = text(source, 'path')
        blob = _git(root, 'rev-parse', '--verify', f'{sha}:{path}', error='无法定位静态来源').decode().strip()
        require(blob == source['blob'] and _git(root, 'cat-file', '-t', blob).strip() == b'blob',
                '来源文件与快照对象不符')
    else:
        require(row['method'] in ('original', 'replay'), '未知核验方法')
        require(set(source) <= {'file', 'sha256', 'runId', 'artifact'}, '附件字段无效')
        check_attachment(directory, row, source)
    return sha


def validate(data: dict, root: Path, directory: Path):
    """检查完整的追溯单并返回复核摘要，供登记与统计共同使用。

    每份单据必须覆盖自己声明的全部快照；登记时另与 Git 重算范围比较。
    非追溯的旧记录仍按原路径处理，不能借删掉用途字段把追溯行降为旧证据。
    """
    if data.get('purpose') != PURPOSE:
        # 与两种合并入口保持相同的保留字段，嵌套附件也不能作为降级通道。
        pending = [data]
        while pending:
            obj = pending.pop()
            if isinstance(obj, dict):
                require(not HISTORY_KEYS.intersection(obj) and obj.get('purpose', 'merge-acceptance') == 'merge-acceptance'
                        and 'type' not in obj and 'recordType' not in obj, '未知类型或混合证据')
                pending.extend(obj.values())
            elif isinstance(obj, list):
                pending.extend(obj)
        return None
    require(set(data) == {'purpose', 'verification', 'snapshots', 'evidence', 'recheck'}, '核验单缺项或混入合并字段')
    order, review = data['verification'], data['recheck']
    require(isinstance(order, dict) and isinstance(review, dict), '缺少核验单或独立复核')
    require(set(order) <= {'id', 'basis', 'question', 'gap', 'author', 'time', 'original', 'confirmation', 'review', 'impact'}
            and set(review) == {'time', 'reviewer', 'reference', 'result', 'digest'}, '核验或复核字段不符')
    for key in ('id', 'basis', 'question', 'gap'):
        text(order, key)
    for key in ('original', 'confirmation', 'review', 'impact'):
        if order.get(key) != '未知':
            text(order, key)
    require(text(order, 'author').casefold() != text(review, 'reviewer').casefold(), '制证与复核必须独立')
    require(stamp(order) <= stamp(review), '复核早于制证')
    require(review.get('result') == '通过' and text(review, 'reference'), '独立复核未通过')
    items = data['snapshots']
    require(isinstance(items, list) and items, '快照不能为空')
    allowed = set()
    for item in items:
        require(isinstance(item, dict) and set(item) == {'sha', 'parents'}, '快照结构无效')
        sha = text(item, 'sha')
        require(re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', sha) and sha not in allowed, '快照重复或 SHA 非法')
        parents = _git(root, 'rev-list', '--parents', '-1', sha, '--', error='快照无法定位').decode().split()
        require(parents[:1] == [sha] and parents[1:] == item['parents'],
                '快照或父链与 Git 不符')
        allowed.add(sha)
    covered = {check_row(root, directory, row, allowed) for row in data['evidence']}
    require(covered == allowed, '存在未核验的快照（含根快照）')
    digest = fingerprint(data)
    require(review.get('digest') == digest, '核验内容与独立复核摘要不符')
    return digest
