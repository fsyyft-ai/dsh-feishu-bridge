# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""隔离追溯样例。只使用合成 Git 历史、构建摘录和临时 R/L。"""
import copy
import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import historical_evidence as proof
import retrospective as app
import test_progress as fixture


class Historical(unittest.TestCase):
    """复用进度测试的临时仓库，独立生成核验单，不依赖当年的验收文件。"""

    setUp = fixture.Progress.setUp
    call = fixture.Progress.call
    draft = fixture.Progress.draft

    def command(self, action, data):
        """调用只读 CLI，检查其实际序列化输出。"""
        Path('plan.json').write_text(json.dumps(data))
        with patch('sys.argv', ['retro', action, '--plan', 'plan.json']), patch('builtins.print') as output:
            app.main()
            return json.loads(output.call_args.args[0])

    def sample(self, run='first', count=1, end=1):
        """把草稿辅助器生成的普通记录完整替换为追溯单，保留原区间。"""
        self.docs = self.root / 'docs/development'
        self.directory = self.common / 'acceptance'
        self.req = self.draft(run, 'special', 0, end, count)
        self.path = self.directory / (run + '.json')
        items = self.command('snapshots', self.req)
        self.assertEqual([item['sha'] for item in items], self.sha[:end+1])
        rows = []
        for i, item in enumerate(items):
            sha = item['sha']
            source = dict(path='sample', blob=app.git('rev-parse', sha + ':sample'))
            rows.append(dict(id=str(i), snapshot=sha, method='static', source=source,
                             observation='核对该版本夹具', result='通过', reference='sample 第 1 行'))
        rows[-1].update(result='失败', observation='负例无法区分异常来源',
                        finding=dict(eventId='X/E1', failure='多个输入同时非法', prevention='每次只改一个条件并断言错误码'))
        content = f'{sha} 42 0.1.1 {"a"*40}\n模拟 CI 14 通过 0 失败 0 跳过；发布 9 个文件'.encode()
        (self.directory / f'{run}.txt').write_bytes(content)
        source = dict(file=f'{run}.txt', runId='42', sha256=hashlib.sha256(content).hexdigest(),
                      artifact=dict(version='0.1.1', sha1='a'*40))
        rows.append(dict(id='CI', snapshot=sha, method='original', source=source, observation='14 通过 0 失败 0 跳过',
                         reference='模拟运行 42 日志第 1 行', result='通过'))
        order = dict(id='V1', basis='授权核对此范围', author='maker', time='2026-01-02T01:00:00Z',
                     question='负例是否区分异常来源', gap='实际后果无原始资料',
                     original='未知', confirmation='未知', review='未知', impact='未知')
        review = dict(reviewer='checker', time='2026-01-02T01:03:00Z', reference='逐项复查源文件和日志', result='通过')
        self.data = dict(purpose=proof.PURPOSE, verification=order, snapshots=items, evidence=rows, recheck=review)
        self.seal()

    def seal(self):
        """模拟复核人员确认摘要，同时固定 R 与新 L 的引用。"""
        digest = self.command('fingerprint', self.data)['digest']
        self.data['recheck']['digest'] = digest
        self.path.write_text(json.dumps(self.data))
        refs = [dict(file=self.path.name, id=row['id'], proofDigest=digest) for row in self.data['evidence']]
        self.review = Path(self.req['files'][self.req['ids'][0]])
        self.rewrite(self.review, evidence=refs, lessonIds=['L000001'])
        if self.req['newLessons']:
            self.lesson = Path(self.req['files']['L000001'])
            self.rewrite(self.lesson, eventEvidence=[dict(refs[-2], eventId='X/E1')])

    def rewrite(self, path, **changes):
        """仅替换元数据，保留模板要求的全部正文章节。"""
        text = path.read_text()
        old = text.split('```json\n')[1].split('\n```')[0]
        path.write_text(text.replace(old, json.dumps(dict(json.loads(old), **changes))))

    def test_retry_overlap_and_use(self):
        """中断重试、同一事件补证与跨版本再查均不增加发生次数或推进游标。"""
        self.sample()
        with patch('os.link', side_effect=OSError('中断')), self.assertRaisesRegex(OSError, '中断'):
            self.call(self.req, True)
        self.assertEqual(app.load(self.ledger)['runs']['first']['status'], 'pending')
        for _ in range(2):
            self.assertEqual(self.call(self.req, True)['status'], 'done')
        self.sample('again', 0, 2)
        self.call(self.req, True)
        self.assertIsNone(app.load(self.ledger)['cursor'])
        stats = app.statistics(self.docs, self.directory)
        self.assertFalse(stats['warnings'])
        lesson = stats['lessons']['L000001']
        self.assertEqual((lesson['occurrences'], lesson['references'], lesson['checks']), (1, 2, None))
        with patch('sys.argv', ['retro', 'query', '--keyword', '模拟']), patch('builtins.print') as output:
            app.main()
            self.assertEqual(json.loads(output.call_args.args[0])['status'], 'matched')
        plan = dict(workOrder='DEV', complexity='中', required=['核查负例'], candidates=[dict(
            id='L000001', basis='同一路径回归', relation='直接', severity=3, regression=True)])
        self.assertEqual(self.command('select', plan)['selected'][0]['id'], 'L000001')
        self.assertEqual(self.draft('incremental', end=3)['commits'], self.sha[1:4])
        # 补证引用同一事件。任一出处有效就应保留，全部失效才撤销确认。
        path = self.docs / 'lessons/L000001.md'
        first = app.validate_record(path.read_text(), 'L')['eventEvidence'][0]
        second = dict(eventId='X/E1', file='again.json', id='2', proofDigest=proof.fingerprint(self.data))
        self.rewrite(path, eventEvidence=[first, second])
        self.assertEqual(len(app.statistics(self.docs, self.directory)['lessons']['L000001']['eventSources']), 2)
        self.rewrite(path, eventEvidence=[dict(first, proofDigest='stale'), second])
        self.assertIn('摘要', app.statistics(self.docs, self.directory)['warnings'][0])
        self.rewrite(path, eventEvidence=[first, second])
        (self.directory / 'first.txt').write_bytes(b'changed')
        self.assertEqual(app.statistics(self.docs, self.directory)['lessons']['L000001']['occurrences'], 1)
        (self.directory / 'again.txt').write_bytes(b'changed')
        self.assertIsNone(app.statistics(self.docs, self.directory)['lessons']['L000001']['occurrences'])

    def test_wrong_associations(self):
        """分别替换根证据、快照、运行、来源和事件；不能靠摘要错误掩盖关联错误。"""
        self.sample()
        original = self.data
        for reason, mutate in [
            ('未核验的快照', lambda d: d['evidence'].pop(0)),
            ('范围外', lambda d: d['evidence'][0].update(snapshot=self.sha[2])),
            ('无法定位静态', lambda d: d['evidence'][0]['source'].update(path='absent')),
            ('对象不符', lambda d: d['evidence'][0]['source'].update(blob='a'*40)),
            ('构建 SHA', lambda d: d['evidence'][-1]['source'].update(runId='43')),
            ('构建 SHA', lambda d: d['evidence'][-1]['source']['artifact'].update(version='0.1.2')),
            ('快照或父链', lambda d: d['snapshots'][1].update(parents=[])),
            ('快照或父链', lambda d: d['snapshots'].reverse()),
            ('复核字段', lambda d: d['recheck'].update(T=self.sha[0])),
            ('事件缺少', lambda d: d['evidence'][1].pop('finding')),
            ('prevention', lambda d: d['evidence'][1]['finding'].update(prevention='未知')),
            ('无法定位附件', lambda d: d['evidence'][-1]['source'].update(file='missing.txt')),
            ('basis', lambda d: d['verification'].pop('basis')),
            ('original', lambda d: d['verification'].update(original='')),
            ('独立', lambda d: d['recheck'].update(reviewer='maker')),
            ('复核早于', lambda d: d['recheck'].update(time='2025-01-02T01:00:00Z')),
            ('混入合并', lambda d: d.update(review={})),
            ('未知类型', lambda d: d.update(purpose='other')),
            ('未验证', lambda d: d['evidence'][0].update(result='未知')),
        ]:
            with self.subTest(reason=reason):
                self.data = copy.deepcopy(original)
                mutate(self.data)
                self.seal()
                with self.assertRaisesRegex(ValueError, reason):
                    self.call(self.req, True)
                self.assertFalse(self.ledger.exists())

    def test_legacy_nested_mixture(self):
        """检查省略用途的合法旧单与隐藏在相同单据中的追溯附件。"""
        request = self.draft(end=1)
        path = self.common / 'acceptance/first.json'
        data = app.load(path)
        data['evidence'][0]['attachments'] = [{'purpose': proof.PURPOSE}]
        path.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, '混合证据'):
            self.call(request)

    def test_reference_integrity(self):
        """复核后换内容、漏引以及无包体的隔离复跑走各自校验分支。"""
        self.sample()
        self.data['verification']['question'] = '改过的问题'
        self.path.write_text(json.dumps(self.data))
        with self.assertRaisesRegex(ValueError, '复核摘要'):
            self.call(self.req)
        replay = self.data['evidence'][-1]
        replay.update(method='replay', observation='本次复跑通过', reference='隔离日志')
        replay['source'].pop('artifact')
        content = f'{self.sha[1]} 42\n本次复跑通过'.encode()
        replay['source']['sha256'] = hashlib.sha256(content).hexdigest()
        (self.directory / 'first.txt').write_bytes(content)
        self.seal()
        self.assertEqual(self.call(self.req)['status'], 'preview')
        refs = app.validate_record(self.review.read_text(), 'R')['evidence']
        for rows, reason in [(refs[1:], '未完整'), (refs + refs, '重复引用'), ([dict(refs[0], proofDigest='')], '摘要')]:
            self.rewrite(self.review, evidence=rows)
            with self.assertRaisesRegex(ValueError, reason):
                self.call(self.req)
