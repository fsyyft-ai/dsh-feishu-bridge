# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""从已校验的教训摘要中检索与工作单或补丁相关的候选项。

本模块只处理内存中的元数据，不读文件、不变更审批状态或统计。命中表示
存在可复查的关联，调用方仍需根据适用条件判断当前工作是否受影响。
"""

from copy import deepcopy


def match(records: list[dict], *, subsystems=(), keywords=(), stages=(),
          paths=(), symbols=(), categories=()) -> list[dict]:
    """按阶段和类别过滤，再合并子系统、关键词和源码线索的命中结果。

    Args:
        records: 已通过索引校验的摘要，每个编号只能出现一次。
        subsystems: 子系统标识。指定任意子系统时也考虑通用教训。
        keywords: 工作单关键词，按子串匹配标题、适用条件或标签，忽略大小写。
        stages: 允许的阶段，至少匹配其中一项。留空表示不限制阶段。
        paths: 相对仓库根目录的实际变更路径，按完整路径区分大小写。
        symbols: 改动涉及的函数等符号，按原名精确匹配。
        categories: 允许的类别，与阶段过滤同时生效。留空表示不限制类别。

    Returns:
        按输入记录顺序返回独立副本，附加 reasons 数组。多个线索命中同一
        编号时合并理由。没有召回条件时列出所有符合过滤条件的记录。
    """
    systems, terms, phases = set(subsystems), set(keywords), set(stages)
    files, names, kinds = set(paths), set(symbols), set(categories)
    targeted = bool(systems or terms or files or names)
    results = []
    for row in records:
        common_stages = phases.intersection(row['stages'])
        if phases and not common_stages:
            continue
        if kinds and row['category'] not in kinds:
            continue

        reasons = []
        if systems and 'engineering' in row['subsystems']:
            reasons.append('通用教训（engineering）')
        for system in sorted(systems.intersection(row['subsystems']) - {'engineering'}):
            reasons.append(f'子系统 {system}')
        fields = [row['title'], row['condition'], *row['tags']]
        for term in sorted(terms):
            if any(term.casefold() in field.casefold() for field in fields):
                reasons.append(f'关键词 {term}')

        # 同一文件可包含多个独立业务入口。记录明确限定符号时，路径只能
        # 缩小同名符号的范围，不能单独触发该条源码关联。
        common_paths = files.intersection(row['paths'])
        common_symbols = names.intersection(row['symbols'])
        if row['symbols']:
            if common_symbols and (not files or not row['paths'] or common_paths):
                for symbol in sorted(common_symbols):
                    reasons.append(f'源码符号 {symbol}')
                for path in sorted(common_paths):
                    reasons.append(f'源码路径 {path}')
        else:
            for path in sorted(common_paths):
                reasons.append(f'源码路径 {path}')

        # 过滤器只能限制候选范围，不能让未命中任何线索的条目入选。
        if targeted and not reasons:
            continue
        for stage in sorted(common_stages):
            reasons.append(f'适用阶段 {stage}')
        if kinds:
            reasons.append(f"类别 {row['category']}")
        results.append(dict(deepcopy(row), reasons=reasons or ['未限定检索条件，列出全部教训']))
    return results
