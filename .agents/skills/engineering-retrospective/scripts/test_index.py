# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""基于临时目录中真实 Markdown 文件核验索引生成、检索和写入边界。"""
from argparse import Namespace
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import lesson_index as catalog


class IndexTests(unittest.TestCase):
    """在无正式编号、无真实进度的临时文档树中构造跨系统教训。"""

    def setUp(self):
        """创建手写前后缀、混合换行和三个独立子系统，便于检查受管边界。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.docs = Path(tmp.name).resolve() / 'docs/development'
        self.lessons = self.docs / 'lessons'
        self.lessons.mkdir(parents=True)
        subs = self.docs / 'subsystems'
        subs.mkdir()
        names = ['session-follow', 'session-stop-and-queue', 'session-models']
        (subs / 'README.md').write_text('## 业务流程索引\n' + ''.join(f'- [{s}]({s}.md)\n' for s in names))
        for name in names:
            (subs / (name + '.md')).write_text('# demo')
        self.target = self.docs / 'LESSONS.md'
        self.prefix = b'handwritten\n<!-- BEGIN GENERATED LESSONS -->\r\n'
        self.suffix = b'<!-- END GENERATED LESSONS -->\r\ntail'
        self.target.write_bytes(self.prefix + self.suffix)
        self.meta = dict(eventIds=['WO/E1'], category='异步时序', subsystems=names[:2],
                         tags=['轮次'], stages=['开发', '评审'], paths=['src/bridge.ts'],
                         symbols=['onEnd'], level='建议', decision='待决', implementation='未开始')

    def lesson(self, name='L000001', rule='尚未纳入', title='结束事件核对轮次',
               condition='存在延迟结束事件', **changes):
        """生成合成教训，保留正文单一来源并允许逐项注入无效字段。"""
        text = f'# {title}\n\n```json\n' + json.dumps(dict(self.meta, **changes))
        text += f'\n```\n\n## 适用条件\n{condition}\n\n## 正式规范\n' + rule + '\n'
        (self.lessons / (name + '.md')).write_text(text, encoding='utf-8')

    def command(self, request='query', **opts):
        """模拟与命令行相同的参数默认值。"""
        args = dict(request=request, subsystem=[], keyword=[], stage=[], category=[], path=[], symbol=[])
        return catalog.command(self.docs, Namespace(**dict(args, **opts)))

    def snapshot(self):
        """比较所有文件的内容与修改时间，检测重写相同内容的副作用。"""
        return {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in self.docs.rglob('*') if p.is_file()}

    def test_empty_stable_and_stale(self):
        """空库保留所有锚点，重复生成无改动，过期或破损不伪装无匹配。"""
        self.assertEqual(self.command('rebuild')['lessons'], 0)
        before = self.snapshot()
        self.command('rebuild')
        self.assertEqual(self.command()['status'], 'no-match')
        self.assertEqual(self.snapshot(), before)
        self.assertTrue(self.target.read_bytes().startswith(self.prefix))
        self.assertTrue(self.target.read_bytes().endswith(self.suffix))
        self.assertIn('### session-models', self.target.read_text())
        self.lesson()
        with self.assertRaisesRegex(ValueError, '过期'):
            self.command(keyword=['无关'])
        self.command('rebuild')
        self.lesson(symbols=['onChanged'])
        with self.assertRaisesRegex(ValueError, '过期'):
            self.command('check')
        self.target.write_bytes(self.prefix * 2 + self.suffix)
        with self.assertRaisesRegex(ValueError, '标记'):
            self.command('rebuild')
        self.assertEqual(self.target.read_bytes(), self.prefix * 2 + self.suffix)

    def test_cross_system_deduplication(self):
        """两处入口与共享符号都返回同一编号，排除同文件另一无关函数。"""
        self.lesson()
        self.lesson('L000002', subsystems=['session-models'], symbols=['onModel'],
                    title='核对模型绑定', condition='切换模型时', tags=['模型'], eventIds=['WO/E2'])
        self.command('rebuild')
        before = self.snapshot()
        for slug in self.meta['subsystems']:
            section = self.target.read_text().split('### ' + slug + '\n')[1].split('###')[0]
            self.assertIn('[L000001](lessons/L000001.md)', section)
            self.assertEqual(self.command(subsystem=[slug])['results'][0]['id'], 'L000001')
        result = self.command(subsystem=self.meta['subsystems'], keyword=['轮次'], stage=['评审'],
                              path=['src/bridge.ts'], symbol=['onEnd'])['results']
        self.assertEqual([r['id'] for r in result], ['L000001'])
        self.assertIn('源码符号 onEnd', result[0]['reasons'])
        self.assertEqual(self.command(symbol=['onEnd'])['results'][0]['condition'], '存在延迟结束事件')
        self.assertEqual(self.command(path=['src/bridge.ts'])['status'], 'no-match')
        self.assertEqual(self.command(keyword=['无关'])['status'], 'no-match')
        self.command('rebuild')
        self.assertEqual(before, self.snapshot())

    def test_invalid_sources(self):
        """禁止从坏编号、未知子系统、越界相对路径和错误审批组合生成导航。"""
        for changes in [dict(subsystems=['missing']), dict(subsystems=['engineering','session-follow']),
                        dict(category=''), dict(paths=['../secret']), dict(symbols=['x','x']),
                        dict(id='L000002'), dict(rule='[条款](../README.md)')]:
            self.lesson(**changes)
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'L000001.md'):
                self.command('rebuild')
        self.lesson()
        self.lesson('L000001-copy')
        with self.assertRaisesRegex(ValueError, '重复'):
            self.command('rebuild')
        self.assertEqual(self.target.read_bytes(), self.prefix + self.suffix)

    def test_rule_requires_valid_target(self):
        """只显示明确生效并可解析的正式规范，拒绝无效锚点。"""
        (self.docs / 'README.md').write_text('## 正式条款\n')
        for suffix in ['', '#正式条款', '#错误']:
            self.lesson(rule=f'[条款](../README.md{suffix})', decision='采纳', implementation='已实施')
            if suffix == '#错误':
                with self.assertRaisesRegex(ValueError, '锚点'):
                    self.command('rebuild')
            else:
                self.command('rebuild')
                self.assertEqual(self.command()['results'][0]['rule'], 'docs/development/README.md' + suffix)
                self.assertIn(f'[正式规范](../../docs/development/README.md{suffix})', self.target.read_text())

    def test_decision_and_effective_rule(self):
        """隔离模拟调整后接受、实施、合入三步，缺批准或缺合入依据不得提前公开条款。"""
        (self.docs / 'README.md').write_text('## 正式条款\n')
        rule = '[条款](../README.md#正式条款)'
        agreed = dict(level='P1', decision='调整后接受', decisionRef='模拟意见', approvedScope='只改测试')
        active = dict(agreed, implementation='进行中', workOrder='模拟单')
        done = dict(active, implementation='已纳入规范', acceptanceRef='模拟验收通过',
                    mergeRef='模拟合入位置', commit='a' * 40, rule=rule)
        for changes in [dict(level='P0', implementation='进行中'), dict(level='P2', decision='采纳'),
                        dict(level='P3', workOrder='未批准'), dict(agreed, approvedScope=' '),
                        dict(active, rule=rule), dict(done, rule='未合入'), dict(done, rule='[条款](../README.md)'),
                        dict(done, commit='0' * 40), dict(done, commit='abcd'),
                        *[{k: v for k, v in done.items() if k != field}
                          for field in ('decisionRef', 'workOrder', 'acceptanceRef', 'mergeRef', 'commit')]]:
            self.lesson(**changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.command('rebuild')
        self.assertEqual(self.target.read_bytes(), self.prefix + self.suffix)
        for changes in [dict(level='P0', decision='不采纳', decisionRef='模拟决定', implementation='不适用'),
                        agreed, active, done]:
            self.lesson(**changes)
            self.command('rebuild')
            row = self.command()['results'][0]
            self.assertEqual(row['rule'], 'docs/development/README.md#正式条款' if changes == done else None)
            self.assertIn(f"{row['level']} · {row['decision']} · {row['implementation']}", self.target.read_text())

    def test_replace_failure(self):
        """发布失败应保留旧索引且清理临时文件。"""
        before = self.snapshot()
        with patch.object(catalog.os, 'replace', side_effect=OSError('read only')):
            with self.assertRaises(OSError):
                self.command('rebuild')
        self.assertEqual(before, self.snapshot())
