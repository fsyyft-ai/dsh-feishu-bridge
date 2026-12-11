# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""从正式复盘、教训与本地验收记录重算统计，不写入缓存或进度。"""

import json
import re
from collections import defaultdict
from pathlib import Path


def _unique(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复 JSON 字段 {key}")
        obj[key] = value
    return obj


def _invalid_constant(value):
    raise ValueError(f"非标准 JSON 常量 {value}")


def _object(text):
    obj = json.loads(text, object_pairs_hook=_unique, parse_constant=_invalid_constant)
    if not isinstance(obj, dict):
        raise ValueError("需要 JSON 对象")
    return obj


def _string(value):
    return (isinstance(value, str) and bool(value) and value.strip() == value
            and not re.fullmatch(r"<[^>]*>", value))


def _strings(record, key):
    values = record.get(key)
    if (not isinstance(values, list) or not all(map(_string, values))
            or len(set(values)) != len(values) or (not values and key != "lessonIds")):
        raise ValueError(f"{key} 需要不重复的非空字符串数组")
    if key == "lessonIds" and any(not re.fullmatch(r"L(?!000000)[0-9]{6}", v) for v in values):
        raise ValueError("lessonIds 含非法教训编号")
    return values


def _filename(name):
    if not _string(name) or not re.fullmatch(r"[^/\\\x00]+\.json", name):
        raise ValueError("file 必须是验收目录直属 JSON 文件名")


def validate_record(text: str, kind: str) -> dict:
    """校验首个一级标题后的 JSON 元数据，原样返回扩展字段。"""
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
    for field, choices in {
        "level": ("提示", "建议", "强制候选"),
        "decision": ("待决", "采纳", "暂缓", "不采纳"),
        "implementation": ("未开始", "进行中", "已实施", "不适用"),
    }.items():
        if data.get(field) not in choices:
            raise ValueError(f"{field} 无效，允许值为 {choices}")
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


def _acceptance(directory, name):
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
    return order.get("id") if isinstance(order, dict) else None, index


def _verified(row):
    return row.get("result") in ("通过", "失败") and _string(row.get("reference"))


def check_source(acceptance: Path, file: str, id: str) -> dict:
    """核对一条实际执行的验收证据。旧记录可没有 5.6 的核查字段。"""
    _, rows = _acceptance(acceptance, file)
    if not _string(id) or id not in rows or not _verified(rows[id]):
        raise ValueError(f"{file} evidence.id={id} 缺失、未实际执行或缺少出处")
    return rows[id]


def _records(directory, kind, width):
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
    """按独立事件、实质引用和工作单分别去重。保留可复查的脱敏出处。"""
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
            order, rows = _acceptance(acceptance, path.name)
        except ValueError as exc:
            warnings.append(str(exc))
            continue
        for key, row in rows.items():
            source = dict(file=path.name, id=key, result=row.get("result"), reference=row.get("reference"))
            if _verified(row):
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
                checks[lesson].append(dict(source, workOrderId=order, counted=_verified(row)))

    result = {}
    for lesson, meta in lessons.items():
        links = meta.get("eventEvidence", [])
        # 同一证据被标为多个独立事件时无法自动拆分，等待人工核定。
        claims = defaultdict(set)
        for link in links:
            claims[link["file"], link["id"]].add(link["eventId"])
        events = []
        for key, ids in claims.items():
            if key not in sources or len(ids) != 1:
                warnings.append(f"{lesson} {key[0]}/{key[1]} 事件依据缺失或归属不明，待确认")
                continue
            events.append(dict(sources[key], eventId=next(iter(ids))))
        confirmed = {item["eventId"] for item in events}
        orders = {item["workOrderId"] for item in checks[lesson] if item["counted"]}
        result[lesson] = dict(
            occurrences=len(confirmed) or None, references=len(refs[lesson]),
            checks=len(orders) if checks[lesson] else None,
            eventSources=events, pendingEvents=sorted(set(meta["eventIds"]) - confirmed),
            retrospectiveIds=refs[lesson], checkSources=checks[lesson],
        )
    return dict(lessons=result, warnings=warnings)
