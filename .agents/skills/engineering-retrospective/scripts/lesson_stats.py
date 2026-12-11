# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""从正式复盘、教训与本地验收记录重算三类统计。

按每条教训分别汇总有依据的事件、实质引用它的复盘和实际核查它的工作单。
正式记录异常会中止统计。本地验收来源不全时保留警告和可核查部分，避免
把缺证误报成零次。所有入口均只读，调用方负责确认事件独立性与出处真实性。
"""

import json
import re
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from lesson_upgrade import next_action, recommend, validate_upgrade
import historical_evidence as historical


def _unique(pairs):
    """将 JSON 解码器提供的键值对还原为字典，遇重复键抛出 ValueError。"""
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复 JSON 字段 {key}")
        obj[key] = value
    return obj


def _invalid_constant(value):
    """遇到 NaN 或正负 Infinity 时抛出 ValueError，禁止写入非标准 JSON 值。"""
    raise ValueError(f"非标准 JSON 常量 {value}")


def _object(text):
    """解析 JSON 文本并返回顶层字典。

    语法错误、任一层重复字段、非标准数值常量或顶层非对象均抛出 ValueError。
    """
    obj = json.loads(text, object_pairs_hook=_unique, parse_constant=_invalid_constant)
    if not isinstance(obj, dict):
        raise ValueError("需要 JSON 对象")
    return obj


def _string(value):
    """判断值是否为无首尾空白的非空字符串，排除整个字段仍为尖括号占位符的情况。"""
    return (isinstance(value, str) and bool(value) and value.strip() == value
            and not re.fullmatch(r"<[^>]*>", value))


def _strings(record, key):
    """校验并返回记录中 key 对应的原始字符串列表。

    仅 lessonIds 可为空，表示没有实质引用。字段缺失、成员重复、字符串
    无效或教训编号不符合六位非零编号约定时抛出 ValueError。
    """
    values = record.get(key)
    if (not isinstance(values, list) or not all(map(_string, values))
            or len(set(values)) != len(values) or (not values and key != "lessonIds")):
        raise ValueError(f"{key} 需要不重复的非空字符串数组")
    if key == "lessonIds" and any(not re.fullmatch(r"L(?!000000)[0-9]{6}", v) for v in values):
        raise ValueError("lessonIds 含非法教训编号")
    return values


def _filename(name):
    """检查验收文件名，遇路径分隔符、空字符或非 .json 后缀时抛出 ValueError。"""
    if not _string(name) or not re.fullmatch(r"[^/\\\x00]+\.json", name):
        raise ValueError("file 必须是验收目录直属 JSON 文件名")


def validate_record(text: str, kind: str) -> dict:
    """读取 Markdown 正文 text 中首个一级标题后的 JSON 元数据。

    kind 为 R 时校验复盘类型及实质引用，为 L 时校验事件、分类、状态与
    证据关联。返回保留扩展字段的字典。标题、围栏、类型、字段或关联格式
    无效时抛出 ValueError。此处仅校验结构，证据文件由 check_source 核对。
    """
    text = text.replace("\r\n", "\n")
    title = re.search(r"^# +(.+)$", text, re.M)
    if not title or not _string(title[1].strip()):
        raise ValueError("缺少有效一级标题")
    fence = re.search(r"^```json[ \t]*\n(.*?)^```[ \t]*$", text[title.end():], re.M | re.S)
    if not fence:
        raise ValueError("缺少 json 元数据围栏")
    data = _object(fence[1])
    if kind == "R":
        if not _string(data.get("type")):
            raise ValueError("type 必须是非空字符串")
        _strings(data, "lessonIds")
        return data
    if kind != "L":
        raise ValueError("kind 只接受 R 或 L")
    for field in ("eventIds", "subsystems", "tags", "stages"):
        _strings(data, field)
    validate_upgrade(data)
    links = data.get("eventEvidence", [])
    if not isinstance(links, list):
        raise ValueError("eventEvidence 必须是数组")
    seen = set()
    for link in links:
        if (not isinstance(link, dict) or link.get("eventId") not in data["eventIds"]
                or not _string(link.get("id"))):
            raise ValueError("eventEvidence 需引用已登记的 eventId 和有效 id")
        _filename(link.get("file"))
        key = link["eventId"], link["file"], link["id"]
        if key in seen:
            raise ValueError("eventEvidence 重复")
        seen.add(key)
    return data


def _acceptance(directory, name, *, include_checks=False):
    """读取直属验收文件，默认返回工作单标识与证据行索引。

    统计时传入 include_checks 额外取得同一次读取的完整记录，避免两次读取
    之间文件发生变化。独立核查条目不能用作原有 evidence.id 的取证来源。
    索引键为文件内唯一的 evidence.id。旧记录可缺少工作单标识，此时返回
    None 作为首项。符号链接、文件读取失败、JSON 无效、证据数组缺失或
    证据编号有歧义时抛出 ValueError，避免同名证据覆盖先前结果。
    """
    _filename(name)
    path = directory / name
    if directory.is_symlink() or path.is_symlink() or not path.is_file():
        raise ValueError(f"{name} 缺失或不是普通文件")
    try:
        data = _object(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"{name} 无法读取验收记录: {exc}") from exc
    rows = data.get("evidence")
    if not isinstance(rows, list):
        raise ValueError(f"{name} 缺少 evidence 数组")
    index = {}
    for row in rows:
        if (not isinstance(row, dict) or not _string(row.get("id"))
                or row["id"] in index):
            raise ValueError(f"{name} evidence.id 缺失或重复")
        index[row["id"]] = row
    order = data.get("workOrder")
    pair = (order.get("id") if isinstance(order, dict) else None, index)
    return (*pair, data) if include_checks else pair


def _valid_day(value):
    """仅接受真实的 YYYY-MM-DD 日期，排除周历、紧凑日期和非字符串。"""
    try:
        return date.fromisoformat(value).isoformat() == value
    except (ValueError, TypeError):
        return False


def _stage_sources(data, name, order, lessons, warnings):
    """按核查章节中的原顺序生成教训编号和对应来源，保留不同历史版本。

    Args:
        data: 含可选 lessonChecks 章节的验收记录。
        name: 脱敏后的验收文件名，用于定位错误和实际依据。
        order: 跨阶段稳定的工作单标识。
        lessons: 本次扫描得到的正式教训字典。
        warnings: 接收章节或行级警告的列表。

    Yields:
        每个关联编号及其来源。重复行号的全部记录、未知关联和无效版本均
        不参与统计。有效的仅读取、跳过和未验证条目保留，counted 为假。
    """
    if "lessonChecks" not in data:
        return
    section = data["lessonChecks"]
    if (not isinstance(section, dict) or not _string(order) or not _string(section.get("basis"))
            or section.get("mode") not in ("普通", "严格") or not isinstance(section.get("entries"), list)):
        warnings.append(f"{name}/lessonChecks 缺有效工作单、模式、选取依据或核查数组")
        return
    entries = section["entries"]
    counts = Counter(row["id"] for row in entries if isinstance(row, dict) and _string(row.get("id")))
    fields = ("id", "stage", "action", "T", "H", "build", "result", "reference", "checkedAt")
    for pos, row in enumerate(entries):
        try:
            if not isinstance(row, dict) or not all(_string(row.get(k)) for k in fields):
                raise ValueError("核查字段缺失或不是有效字符串")
            if counts[row["id"]] != 1:
                raise ValueError("核查 id 重复")
            ids = _strings(row, "lessonIds")
            if not ids or not set(ids) <= lessons.keys():
                raise ValueError("lessonIds 为空或引用不存在的教训")
            if row["stage"] not in ("开发", "提交前", "复验", "独立评审"):
                raise ValueError("stage 无效")
            if row["result"] not in ("通过", "失败", "仅读取", "未验证", "跳过"):
                raise ValueError("result 无效")
            if not _valid_day(row["checkedAt"]):
                raise ValueError("checkedAt 需要有效的 YYYY-MM-DD 日期")
            if (len(row["T"]) != len(row["H"]) or not all(
                    re.fullmatch(r"[0-9a-fA-F]{40}|[0-9a-fA-F]{64}", row[k]) and int(row[k], 16)
                    for k in ("T", "H"))):
                raise ValueError("T/H 需要同一格式的完整提交 SHA")
        except ValueError as exc:
            warnings.append(f"{name}/lessonChecks.entries[{pos}]: {exc}")
            continue
        for lesson in ids:
            yield lesson, dict({k: row[k] for k in fields}, file=name, workOrderId=order,
                               mode=section["mode"], basis=section["basis"], counted=_verified(row))


def _verified(row):
    """判断证据行是否具备有效出处和明确的执行结果，失败与通过均表示实际核查。"""
    return row.get("result") in ("通过", "失败") and _string(row.get("reference"))


def checked_document(root, directory, name):
    """一次解析核验文件，返回原文对象、唯一证据索引及追溯专用摘要。"""
    _, rows, data = _acceptance(directory, name, include_checks=True)
    return data, rows, historical.validate(data, root, directory)


def check_source(acceptance: Path, file: str, id: str, *, document=None) -> dict:
    """按验收目录 acceptance、直属文件名 file 和证据编号 id 返回实际执行的原始行。

    文件不可用、证据缺失、结果未确定或缺少出处时抛出 ValueError。旧记录
    不要求有工作单标识或 lessonIds，仍可支持事件判断，但不能据此增加核查次数。
    """
    _, rows, _ = document or checked_document(Path.cwd(), acceptance, file)
    if not _string(id) or id not in rows or not _verified(rows[id]):
        raise ValueError(f"{file} evidence.id={id} 缺失、未实际执行或缺少出处")
    return rows[id]


def _records(directory, kind, width):
    """按文件名顺序生成正式记录的编号与元数据字典。

    directory 为记录目录，kind 指定前缀，width 指定数字位数。跳过模板和
    其他非匹配文件。符号链接目录、无效记录或全零编号抛出 ValueError，
    正式文件读取失败时向调用方传递 OSError。
    """
    if directory.is_symlink():
        raise ValueError(f"{directory} 不能是符号链接")
    for path in sorted(directory.glob(f"{kind}*.md")):
        if not re.fullmatch(rf"{kind}[0-9]{{{width}}}\.md", path.name):
            continue
        if not int(path.stem[1:]) or path.is_symlink() or not path.is_file():
            raise ValueError(f"{path.name} 编号或文件类型无效")
        try:
            yield path.stem, validate_record(path.read_text(encoding="utf-8"), kind)
        except ValueError as exc:
            raise ValueError(f"{path.name}: {exc}") from exc


def statistics(docs: Path, acceptance: Path) -> dict:
    """按独立事件、实质引用和工作单重算每条教训的统计。

    docs 指向开发文档目录，acceptance 指向公共 Git 目录下的验收记录目录。
    返回含 lessons 和 warnings 的字典。每条教训附事件依据、待确认事件、
    复盘编号与核查来源。无已确认事件或无核查输入时对应次数为 None。

    正式记录无效或引用悬空时抛出 ValueError。无法读取正式文件时传递
    OSError。单个验收文件或核查关联异常时保留警告，继续处理其余来源。
    """
    lessons = dict(_records(docs / "lessons", "L", 6))
    refs = defaultdict(list)
    for review, meta in _records(docs / "retrospectives", "R", 5):
        for lesson in meta["lessonIds"]:
            if lesson not in lessons:
                raise ValueError(f"{review}.md lessonIds 引用不存在的 {lesson}")
            refs[lesson].append(review)

    warnings = []
    sources = {}
    checks = defaultdict(list)
    for path in sorted(acceptance.glob("*.json")):
        try:
            order, rows, data = _acceptance(acceptance, path.name, include_checks=True)
            proof = historical.validate(data, docs.parent.parent, acceptance)
        except (OSError, ValueError) as exc:
            warnings.append(str(exc))
            continue
        for key, row in rows.items():
            source = dict(file=path.name, id=key, result=row.get("result"), reference=row.get("reference"))
            if proof:
                # 核验本身不算开发工作单。只能按独立复核过的事件标识确认发生次数。
                source.update(proofDigest=proof, finding=row.get('finding', {}).get('eventId'))
            if _verified(row):
                # 事件依据按文件和证据编号定位，旧记录不必具备核查扩展字段。
                sources[path.name, key] = source
            if "lessonIds" not in row:
                continue
            try:
                ids = _strings(row, "lessonIds")
            except ValueError as exc:
                warnings.append(f"{path.name}/{key}: {exc}")
                continue
            for lesson in ids:
                if (lesson not in lessons or not _string(order) or not _string(row.get("result"))
                        or not _string(row.get("reference"))):
                    warnings.append(f"{path.name}/{key}: {lesson} 缺有效教训、工作单、结果或出处")
                    continue
                check = dict(source, workOrderId=order, counted=_verified(row))
                if _valid_day(row.get("checkedAt")):
                    check["checkedAt"] = row["checkedAt"]
                checks[lesson].append(check)
        for lesson, source in _stage_sources(data, path.name, order, lessons, warnings):
            checks[lesson].append(source)

    result = {}
    for lesson, meta in lessons.items():
        links = meta.get("eventEvidence", [])
        # 同一证据被标为多个独立事件时无法自动拆分，等待人工核定。
        claims = defaultdict(set)
        for link in links:
            original = sources.get((link['file'], link['id']), {})
            if (original.get('proofDigest') != link.get('proofDigest') or
                    ('finding' in original and original['finding'] != link['eventId'])):
                warnings.append(f"{lesson} {link['file']}/{link['id']} 追溯摘要或事件归属不符")
                continue
            claims[link["file"], link["id"]].add(link["eventId"])
        events = []
        for key, ids in claims.items():
            if key not in sources or len(ids) != 1:
                warnings.append(f"{lesson} {key[0]}/{key[1]} 事件依据缺失或归属不明，待确认")
                continue
            events.append(dict(sources[key], eventId=next(iter(ids))))
        confirmed = {item["eventId"] for item in events}
        # 保留各阶段的原始核查结果，仅在计算次数时合并同一工作单。
        orders = {item["workOrderId"] for item in checks[lesson] if item["counted"]}
        result[lesson] = dict(
            recommendation=recommend(meta, confirmed, refs[lesson]), nextAction=next_action(meta),
            occurrences=len(confirmed) or None, references=len(refs[lesson]),
            checks=len(orders) if checks[lesson] else None,
            eventSources=events, pendingEvents=sorted(set(meta["eventIds"]) - confirmed),
            retrospectiveIds=refs[lesson], checkSources=checks[lesson],
        )
    return dict(lessons=result, warnings=warnings)
