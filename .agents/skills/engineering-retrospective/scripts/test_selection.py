# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""在同一批合成教训上比较两种核查模式，所有写入限定在临时 Git 仓库。"""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from lesson_index import index
from lesson_match import match
from lesson_selection import rank, rotate, selection
import retrospective as app


def fixture(root):
    """生成八条带可执行断言的合成教训和一份工作单，不涉及产品实现。

    前三项分别覆盖正式规范、直接高风险、同路径回归。最后一项属于
    独立的主题切换路径，在仅涉及订单的工作单中不能执行其验证。
    """
    docs = root / 'docs/development'
    for folder in ('subsystems', 'lessons', 'retrospectives'):
        (docs / folder).mkdir(parents=True)
    (docs / 'subsystems/README.md').write_text('## 业务流程索引\n- [订单](orders.md)\n- [主题](theme.md)\n')
    (docs / 'subsystems/orders.md').write_text('# 订单')
    (docs / 'subsystems/theme.md').write_text('# 主题')
    (docs / 'README.md').write_text('## 原样保留订单号\n')
    (docs / 'LESSONS.md').write_text('<!-- BEGIN GENERATED LESSONS -->\n<!-- END GENERATED LESSONS -->\n')
    candidates = []
    fields = ['id', 'owner', 'turn', 'address', 'note', 'currency', 'region', 'theme']
    for i, field in enumerate(fields, 1):
        key = f'L{i:06}'
        meta = dict(category='数据验证', subsystems=['theme' if i == 8 else 'orders'],
                    tags=[field], stages=['开发'], eventIds=[f'W{i}/E1'], level='建议',
                    symbols=['sharedRoute' if i == 7 else field],
                    decision='采纳' if i == 1 else '待决', implementation='已实施' if i == 1 else '未开始')
        rule = '[条款](../README.md#原样保留订单号)' if i == 1 else '未纳入'
        text = f'# 保留 {field}\n\n```json\n{json.dumps(meta)}\n```\n'
        text += f'\n## 适用条件\n{meta["subsystems"][0]} 导出 {field}\n\n## 预防动作\n核对输入输出 {field} 相等。\n\n## 正式规范\n{rule}\n'
        (docs / 'lessons' / f'{key}.md').write_text(text, encoding='utf-8')
        candidates.append(dict(id=key, basis=f'核对订单契约和 {field} 的调用方',
                               relation='无关' if i == 8 else '直接', severity=3 if i == 2 else 2, regression=i == 3))
    index(docs, write=True)
    return dict(workOrder='WO-56', complexity='中', required=['原单字段', '矩阵自动化', '原单字段'],
                candidates=candidates)


class SelectionTests(unittest.TestCase):
    """逐项验证选择结果、阅读范围、复算稳定性和命令行边界。"""

    def setUp(self):
        """隔离工作目录与公共验收目录，避免读取真实历史。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)
        app.git('init', '-q', '-b', 'main')
        self.plan = fixture(self.root)
        self.docs = self.root / 'docs/development'
        self.acc = self.root / '.git/acceptance'
        self.acc.mkdir()

    def choose(self, **changes):
        """保持历史和工作单不变，仅覆盖本例需要的参数。"""
        return selection(self.docs, self.acc, dict(self.plan, **changes))

    def test_rotation_and_mandatory(self):
        """必查全部保留，失败也刷新历史；换工作单后优先名额稳定，轮换向少查项移动。"""
        first = self.choose()
        self.assertEqual(first, self.choose())
        self.assertEqual(first['required'], ['原单字段', '矩阵自动化'])
        self.assertEqual(first['counts'], dict(mandatory=3, optional=4, priority=1, rotation=1))
        self.assertEqual([r['id'] for r in first['selected']], ['L000002','L000001','L000003','L000004','L000005'])
        row = dict(id='E', lessonIds=['L000005'], stage='开发', action='检查 note', T='a'*40, H='b'*40,
                   build='demo', result='失败', reference='断言输出', checkedAt='2026-01-01')
        data = dict(workOrder={'id': 'WO-56'}, evidence=[], lessonChecks=dict(mode='普通', basis='轮换', entries=[row]))
        (self.acc / 'demo.json').write_text(json.dumps(data))
        second = self.choose(workOrder='WO-57')
        self.assertEqual(second['selected'][:-1], first['selected'][:-1])
        self.assertEqual(second['selected'][-1]['id'], 'L000006')
        self.assertEqual(second['deferred'][0]['last'], '2026-01-01')
        self.assertEqual(self.choose(complexity='高', priorityPercent=60)['counts']['priority'], 2)
        self.assertEqual(self.choose(samplePercent=1)['counts']['rotation'], 1)

    def test_strict_read_and_verify(self):
        """逐字读取八份正文，实际核验七个适用字段，拒绝对无关字段执行断言。"""
        strict = dict(mode='严格', userRequest='请严格模式检查订单导出')
        incomplete = self.choose(candidates=self.plan['candidates'][:1], **strict)
        self.assertEqual(len(incomplete['unread']), 8)
        expected = dict(id=1, owner='QA', turn=2, address='A', note='N', currency='C', region='R')
        # 使用固定的脱敏输出，与上面的契约断言独立构造。
        observed = json.loads('{"region":"R","note":"N","address":"A","owner":"QA","id":1,"turn":2,"currency":"C"}')
        fields = {}
        for choice in self.plan['candidates']:
            key = choice['id']
            text = (self.docs / 'lessons' / (key + '.md')).read_text(encoding='utf-8')
            fields[key] = text.split('核对输入输出 ')[1].split(' 相等。')[0]
            choice['read'] = True
        report = self.choose(**strict)
        self.assertEqual(set(report['readScope']), set(fields))
        self.assertEqual(report['unread'], [])
        self.assertEqual(report['deferred'], [])
        checked = []
        for item in report['selected']:
            field = fields[item['id']]
            self.assertEqual(observed[field], expected[field])
            checked.append(field)
        self.assertCountEqual(checked, expected.keys())
        self.assertEqual(report['excluded'][0]['id'], 'L000008')
        broken = dict(observed)
        del broken['turn']
        self.assertEqual([key for key in checked if broken.get(key) != expected[key]], ['turn'])

    def test_acceptance_example(self):
        """用验收指南中的真实 JSON 片段逐阶段复算，检查展示示例与工具契约一致。"""
        guide = Path(__file__).resolve().parents[4] / 'docs/development/baseline-sync.md'
        section = guide.read_text(encoding='utf-8').split('### 经验教训核查\n', 1)[1]
        data = json.loads(section.split('```json\n', 1)[1].split('```', 1)[0])
        entries = data['lessonChecks']['entries']
        for length, count in enumerate((0, 1, 1, 1), start=1):
            data['lessonChecks']['entries'] = entries[:length]
            (self.acc / 'demo.json').write_text(json.dumps(data))
            report = app.statistics(self.docs, self.acc)
            self.assertEqual(report['warnings'], [])
            lesson = report['lessons']['L000001']
            self.assertEqual(lesson['checks'], count)
            self.assertEqual([s['result'] for s in lesson['checkSources']], ['仅读取','失败','通过','通过'][:length])

    def test_patch_expands_scope(self):
        """开工只知部分字段，实际补丁加入共享函数后补查并升级同路径风险。"""
        initial = self.plan['candidates'][:6]
        self.assertNotIn('L000007', self.choose(candidates=initial)['readScope'])
        path = self.root / 'synthetic.txt'
        path.write_text('sharedRoute\n')
        app.git('add', 'synthetic.txt')
        symbol = app.git('diff', '--cached', '--unified=0').splitlines()[-1][1:]
        hits = match(index(self.docs)[1], symbols=[symbol])
        self.assertEqual([r['id'] for r in hits], ['L000007'])
        extra = dict(self.plan['candidates'][6], regression=True)
        revised = self.choose(candidates=initial + [extra])
        self.assertEqual(revised['counts']['mandatory'], 4)
        self.assertIn(extra['id'], revised['readScope'])

    def test_order_and_small_pools(self):
        """核对发生次数、引用、历史日期、空集合和单候选的顺序。"""
        a = dict(relation='间接', severity=2, occurrences=1, references=3, id='a', checks=1, last='2026-03-01')
        b = dict(a, id='b', occurrences=2, references=1, last='2025-03-01')
        self.assertLess(rank(b), rank(a))
        self.assertLess(rank(a), rank(dict(a, references=2)))
        self.assertEqual(rotate([a,b], 1)[0]['id'], 'b')
        self.assertEqual(self.choose(candidates=[])['selected'], [])
        self.assertEqual(self.choose(candidates=self.plan['candidates'][3:4])['counts']['rotation'], 1)

    def test_cli_and_invalid_requests(self):
        """校验命令行只读、用户授权依据、重复编号及可调比例边界。"""
        Path('plan.json').write_text(json.dumps(self.plan))
        output = StringIO()
        with patch('sys.argv', ['retro','select','--plan','plan.json']), redirect_stdout(output):
            app.main()
        self.assertEqual(json.loads(output.getvalue()), self.choose())
        self.assertEqual(list(self.acc.iterdir()), [])
        for changes in [dict(mode='严格'), dict(priorityPercent=100), dict(samplePercent=False),
                        dict(candidates=self.plan['candidates'] * 2), dict(complexity='未知')]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.choose(**changes)
