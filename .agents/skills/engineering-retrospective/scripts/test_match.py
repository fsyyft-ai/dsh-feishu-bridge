# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""隔离验证教训摘要的组合筛选、共享符号召回和只读语义。"""

from copy import deepcopy
import unittest

from lesson_match import match


class LessonMatchTests(unittest.TestCase):
    """以同一文件内的两个业务符号为反例，验证命中理由与候选边界。"""

    def setUp(self):
        """构造跨子系统、同文件不同符号、通用三类互相独立的样例。"""
        self.end = dict(
            id='L000001', title='结束事件核对轮次', condition='异步回调跨轮次到达',
            category='时序', subsystems=['session-follow', 'session-stop-and-queue'],
            tags=['TurnID', '回调'], stages=['开发', '评审'], paths=['src/bridge.ts'],
            symbols=['onTurnEnd'], level='建议', rule=None, location='lessons/L000001.md',
        )
        self.other = dict(
            self.end, id='L000002', title='模型绑定检查', condition='切换模型',
            category='状态', subsystems=['session-models'], tags=['绑定'], stages=['开发'],
            symbols=['setModel'], location='lessons/L000002.md',
        )
        self.general = dict(
            self.other, id='L000003', title='保留原始样本', condition='构造测试输入',
            category='验证', subsystems=['engineering'], tags=['夹具'], stages=['测试'],
            paths=[], symbols=[], rule='docs/development/README.md', location='lessons/L000003.md',
        )
        self.records = [self.end, self.other, self.general]

    def test_multiple_subsystems_and_keywords(self):
        """从两个子系统分别可达同一条教训，重复线索合并为稳定理由。"""
        for system in self.end['subsystems']:
            self.assertEqual(match(self.records, subsystems=[system])[0]['id'], 'L000001')
        result = match(self.records, subsystems=self.end['subsystems'],
                       keywords=['turnid', 'turnid'], stages=['评审'])
        expected = ['子系统 session-follow', '子系统 session-stop-and-queue',
                    '关键词 turnid', '适用阶段 评审']
        self.assertEqual(result, [dict(self.end, reasons=expected)])

    def test_keyword_fields_and_filters(self):
        """标题、条件、标签均可召回，阶段和类别分别组内取并集、组间取交集。"""
        for term in ['结束事件', '跨轮次', 'TURNid']:
            self.assertEqual(match(self.records, keywords=[term, '无关'])[0]['id'], 'L000001')
        result = match(self.records, stages=['评审', '开发'], categories=['时序', '验证'])
        self.assertEqual(result, [dict(self.end, reasons=['适用阶段 开发', '适用阶段 评审', '类别 时序'])])
        self.assertEqual(match(self.records, keywords=['无关'], stages=['开发']), [])

    def test_shared_symbol_and_path_constraints(self):
        """共享函数跨系统召回，同文件其他符号及同名异路径都不能误命中。"""
        result = match(self.records, subsystems=['session-navigation'], paths=['src/bridge.ts'],
                       symbols=['onTurnEnd'], stages=['开发'])
        self.assertEqual(result, [dict(self.end, reasons=[
            '源码符号 onTurnEnd', '源码路径 src/bridge.ts', '适用阶段 开发'])])
        self.assertEqual(match(self.records, paths=['src/bridge.ts']), [])
        self.assertEqual(match(self.records, paths=['other/bridge.ts'], symbols=['onTurnEnd']), [])
        self.assertEqual(match(self.records, symbols=['onTurnEnd']),
                         [dict(self.end, reasons=['源码符号 onTurnEnd'])])
        self.assertEqual(match(self.records, symbols=['onturnend']), [])

    def test_source_without_second_constraint(self):
        """路径级教训按文件匹配，未限定文件的符号教训可跨任意路径召回。"""
        file_only = dict(self.end, symbols=[])
        name_only = dict(self.other, paths=[])
        self.assertEqual(match([file_only, name_only], paths=['src/bridge.ts'], symbols=['setModel']),
                         [dict(file_only, reasons=['源码路径 src/bridge.ts']),
                          dict(name_only, reasons=['源码符号 setModel'])])
        self.assertEqual(match([file_only], paths=['bridge.ts']), [])

    def test_general_and_read_only(self):
        """通用项保留正式规范链接，调用方改动返回的嵌套列表不会影响输入。"""
        before = deepcopy(self.records)
        result = match(self.records, subsystems=['session-models'], keywords=['轮次'])
        self.assertEqual([row['id'] for row in result], ['L000001', 'L000002', 'L000003'])
        self.assertEqual(result[-1], dict(self.general, reasons=['通用教训（engineering）']))
        result[0]['tags'].append('修改副本')
        self.assertEqual(self.records, before)
        self.assertEqual(match([]), [])
        self.assertEqual(match([self.end]), [dict(self.end, reasons=['未限定检索条件，列出全部教训'])])
