# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""根据已评估的适用性和历史证据生成核查计划，不执行验证或更改统计。

开发者和独立评审者各自判断相关性、严重性与路径风险。选择器只落实
确定性的顺序和名额，无法从文件名推断业务风险或证明操作者读过正文。
"""
from math import ceil
from pathlib import Path

from lesson_index import ensure, index
from lesson_stats import statistics


RATES = {'低': 25, '中': 50, '高': 75}


def percent(plan, key, default):
    """读取整数百分比，排除布尔值和会彻底取消某一类抽样的端点。"""
    value = plan.get(key, default)
    ensure(type(value) is int and 0 < value < 100, f'{key} 应为 1 至 99 的整数')
    return value


def rank(item):
    """按业务影响优先排序，次数未知排在已知值后，同分按编号稳定排序。"""
    return (item['relation'] != '直接', -item['severity'],
            -item['occurrences'] if item['occurrences'] is not None else 1,
            -item['references'], item['id'])


def assess(row, choice, history):
    """合并一次人工适用性判断与同一编号的历史统计。

    同路径回归、已生效规则和直接高风险均不参与名额竞争。历史次数
    取自实际核查的工作单，读取与跳过不会刷新最后核查日期。
    """
    relation, severity = choice['relation'], choice['severity']
    ensure(relation in ('直接', '间接') and type(severity) is int and severity in (1, 2, 3),
           '适用项需标明直接或间接及严重性 1 至 3')
    regression = choice.get('regression', False)
    ensure(type(regression) is bool, 'regression 需要布尔值')
    reasons = []
    if row['rule']:
        reasons.append('适用正式规范')
    if relation == '直接' and severity == 3:
        reasons.append('直接高风险')
    if regression:
        reasons.append('同路径回归')
    last = max((s.get('checkedAt', '') for s in history['checkSources'] if s['counted']), default='')
    return dict(id=row['id'], relation=relation, severity=severity, basis=choice['basis'],
                rule=row['rule'], occurrences=history['occurrences'], references=history['references'],
                checks=history['checks'], last=last or None, reasons=reasons)


def rotate(pool, count):
    """从剩余候选中兼顾少查与久未查，返回两种名次之和最小的项目。

    同值共享名次。以更早的最后核查日和编号打破平局，避免依赖系统时钟。
    """
    frequency = sorted(r['checks'] or 0 for r in pool)
    dates = sorted(r['last'] or '' for r in pool)
    for item in pool:
        item['rotationRank'] = frequency.index(item['checks'] or 0) + dates.index(item['last'] or '')
    return sorted(pool, key=lambda r: (r['rotationRank'], r['last'] or '', r['id']))[:count]


def selection(docs: Path, acceptance: Path, plan: dict) -> dict:
    """根据同一库、证据快照和人工判断复算只读选择清单。

    Args:
        docs: 当前工作树开发文档目录。
        acceptance: Git 公共验收目录。
        plan: 工作单、模式、复杂度、必测动作和按 L 编号提交的判断。

    Returns:
        独立于抽样的必测动作、待核查项目、未入样项目和未读缺口。
        严格模式总是列出完整阅读范围，不把计划当作执行结论。

    Raises:
        ValueError: 输入歧义、严格模式无用户依据、编号不存在或索引失效。
    """
    mode = plan.get('mode', '普通')
    strict = mode == '严格'
    ensure(mode in ('严格', '普通') and plan['complexity'] in RATES, '模式或复杂度无效')
    ensure(not strict or isinstance(plan.get('userRequest'), str) and plan['userRequest'].strip(),
           '严格模式须列出用户明确要求')
    ensure(isinstance(plan['workOrder'], str) and plan['workOrder'].strip(), '缺少工作单标识')
    required = plan['required']
    ensure(isinstance(required, list) and all(isinstance(x, str) and x.strip() for x in required), '必测清单格式错误')
    _, rows = index(docs)
    source = statistics(docs, acceptance)
    lookup = {row['id']: row for row in rows}
    decisions = {}
    choices = plan['candidates']
    ensure(isinstance(choices, list), 'candidates 应为数组')
    for choice in choices:
        key = choice['id']
        ensure(key in lookup and key not in decisions, f'未知或重复编号 {key}，先合并命中依据')
        ensure(isinstance(choice['basis'], str) and choice['basis'].strip(), f'{key} 缺判断依据')
        ensure(type(choice.get('read', False)) is bool, 'read 需要布尔值')
        decisions[key] = choice
    mandatory, pool, excluded, unread = [], [], [], []
    for key, row in lookup.items():
        choice = decisions.get(key)
        if strict and not (choice and choice.get('read')):
            unread.append(key)
        if not choice:
            continue
        if choice['relation'] == '无关':
            excluded.append(dict(id=key, basis=choice['basis']))
            continue
        item = assess(row, choice, source['lessons'][key])
        if strict:
            item['reasons'].append('严格模式适用项')
        (mandatory if item['reasons'] else pool).append(item)
    mandatory.sort(key=rank)
    pool.sort(key=rank)
    rate = percent(plan, 'samplePercent', RATES[plan['complexity']])
    share = percent(plan, 'priorityPercent', 50)
    size = min(len(pool), max(2, ceil(len(pool) * rate / 100)))
    priority = min(max(1, ceil(size * share / 100)), max(0, size - 1))
    first = pool[:priority]
    rest = rotate(pool[priority:], size - priority)
    for item in first:
        item['reasons'].append('优先抽样')
    for item in rest:
        item['reasons'].append('轮换抽样')
    selected = mandatory + first + rest
    return dict(mode=mode, workOrder=plan['workOrder'], complexity=plan['complexity'],
                required=list(dict.fromkeys(required)), selected=selected,
                deferred=[r for r in pool if not r['reasons']], excluded=excluded,
                readScope=list(lookup) if strict else [r['id'] for r in selected],
                unread=unread, warnings=source['warnings'],
                counts=dict(mandatory=len(mandatory), optional=len(pool), priority=len(first), rotation=len(rest)))
