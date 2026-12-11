# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""按证据给出只读建议，独立校验用户决定及实施记录的结构。

不从严重程度推断授权，不访问外部系统。批准原文、验收结论与目标分支
包含关系必须由经授权的维护者核实，字段存在本身不能证明这些事实。
"""
import re


# 各级任一指标达到下限即可。按优先级读取，避免较低级别覆盖已命中的建议。
THRESHOLDS = {
    'P0': {'重大事件': 1},
    'P1': {'独立事件': 3, '实质引用': 5},
    'P2': {'独立事件': 2, '实质引用': 3},
}
ACCEPTED = ('接受', '调整后接受')
LEGACY = ('提示', '建议', '强制候选')


def recommend(meta: dict, confirmed: set, reviews: list) -> dict:
    """返回最高命中级别、该级全部命中原因及可追溯的重大事件编号。

    confirmed 仅含验收证据可定位且归属明确的事件。reviews 只传正式 R 的
    实质引用编号，重复读取同一 R 不增加次数。缺证事件由统计层另列待确认。
    """
    major = sorted(confirmed.intersection(meta.get('majorEventIds', [])))
    counts = {'重大事件': len(major), '独立事件': len(confirmed), '实质引用': len(set(reviews))}
    for level, limits in THRESHOLDS.items():
        reasons = [f'{name} {counts[name]} ≥ {limit}' for name, limit in limits.items()
                   if counts[name] >= limit]
        if reasons:
            return dict(level=level, reasons=reasons, majorEventIds=major)
    return dict(level='P3', reasons=['已有证据未达到升级阈值，持续观察'], majorEventIds=major)


def validate_upgrade(meta: dict) -> None:
    """检查 L 状态组合及相应证据，缺项或跨阶段声明抛出 ValueError。

    调用前由记录解析器校验 eventIds。旧格式只沿用原有枚举，不能混用新状态。
    处理历史保留在正文，当前证据字段仅对应本次决定和已完成的实施阶段。
    """
    major = meta.get('majorEventIds', [])
    if (not isinstance(major, list) or any(e not in meta['eventIds'] for e in major)
            or len(set(major)) != len(major)):
        raise ValueError('majorEventIds 须为 eventIds 的无重复子集')
    decision, state = meta.get('decision'), meta.get('implementation')
    if meta.get('level') in LEGACY:
        if decision not in ('待决', '采纳', '暂缓', '不采纳') or state not in ('未开始', '进行中', '已实施', '不适用'):
            raise ValueError('旧版 decision 或 implementation 无效')
        return
    if meta.get('level') not in (*THRESHOLDS, 'P3'):
        raise ValueError('level 无效')
    if decision not in ('待决', '暂缓', '不采纳', *ACCEPTED):
        raise ValueError('decision 无效')
    approved = decision in ACCEPTED
    allowed = ('未开始', '进行中', '已纳入规范') if approved else (
        ('不适用',) if decision == '不采纳' else ('未开始',))
    if state not in allowed:
        raise ValueError('implementation 与决定不符，未经批准不得实施')
    effective = state == '已纳入规范'
    required = dict(decisionRef=decision != '待决', approvedScope=approved,
                    workOrder=state in ('进行中', '已纳入规范'), acceptanceRef=effective,
                    mergeRef=effective, commit=effective)
    for field, needed in required.items():
        value = meta.get(field)
        if needed and (not isinstance(value, str) or not value.strip() or value.strip().startswith('<')):
            raise ValueError(f'缺少有效的 {field}')
        if not needed and field in meta:
            raise ValueError(f'当前阶段不应声明 {field}')
    if effective and (not re.fullmatch(r'[0-9a-fA-F]{40}|[0-9a-fA-F]{64}', meta['commit'])
                      or not int(meta['commit'], 16)):
        raise ValueError('commit 需要非零完整提交 SHA')


def next_action(meta: dict) -> str:
    """根据当前处理状态给出只读提示，等级重算永远不会重启已决申请。"""
    if meta['decision'] in ('暂缓', '不采纳'):
        return '无新依据不重复申请'
    if meta['implementation'] in ('已纳入规范', '已实施'):
        return '沿用原 L 观察效果，复发时重新分析并交用户决定'
    if meta['decision'] in ACCEPTED:
        return '按批准范围另单规划或核对实施证据'
    return '先查现行规范与执行缺口，核实后供用户决定'
