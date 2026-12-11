# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""在独立 Git 仓库验证复盘计划、登记、故障恢复和命令行边界。

每个用例都建立真实提交图和独立的公共目录。故障注入仅替换目标操作，
通过正式文件、运行登记和实际命令输出检查失败后仍能观察到的状态。
"""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import retrospective as app


def record(meta):
    """生成最小 Markdown 标题和 JSON 围栏，正文由具体场景补全。"""
    return '# 模拟\n\n```json\n' + json.dumps(meta) + '\n```\n'


class Progress(unittest.TestCase):
    """用位置 0 至 150 表示测试历史，传入被测工具的均为完整 SHA。"""

    def setUp(self):
        """隔离进程环境、工作目录和登记文件，并逆序恢复现场。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)
        env = patch.dict(os.environ, {k:v for k,v in os.environ.items() if not k.startswith('GIT_')}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        os.environ.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
        app.git('init', '-q', '-b', 'main')
        # fast-import 在一次进程内创建 151 个有真实文件差异的提交。
        stream = ''.join(f'commit refs/heads/main\ncommitter QA <qa@example.org> {1000000000+i} +0000\ndata 1\nx\nM 100644 inline sample\ndata 3\n{i:03}\n\n' for i in range(151))
        subprocess.run(['git', 'fast-import', '--quiet'], input=stream, text=True, check=True)
        self.sha = app.git('rev-list','--reverse','HEAD').splitlines()
        self.common = self.root / '.git'
        self.ledger = self.common / 'engineering-retrospective.json'
        for folder in app.FOLDERS.values():
            Path('docs/development',folder).mkdir(parents=True)
        (self.common/'acceptance').mkdir()
        docs = self.root / 'docs/development'
        (docs / 'subsystems').mkdir()
        (docs / 'subsystems/README.md').write_text('## 业务流程索引\n- [模拟](demo.md)\n')
        (docs / 'subsystems/demo.md').write_text('# 模拟\n')
        (docs / 'LESSONS.md').write_text('<!-- BEGIN GENERATED LESSONS -->\n<!-- END GENERATED LESSONS -->\n')
        app.lesson_index.index(docs, write=True)

    def call(self, req, write=False):
        """在单用例私有仓库直接调用登记逻辑，锁竞争由命令行测试覆盖。"""
        return app.execute(self.root, self.common, req, write)

    def draft(self, run='first', mode='incremental', start=0, end=100, count=0):
        """根据只读预览生成与该版本对应的合成证据和待登记请求。

        Args:
            run: 当前测试内唯一的运行标识。
            mode: 复盘模式，默认执行增量。
            start: 起点在提交序列中的下标。None 表示从已登记的进度续查。
            end: 截止点下标，包含该提交。
            count: 新建教训数，所有新教训共享同一模拟事件。

        Returns:
            带有草稿文件映射和完整 SHA 清单的请求。此时尚未写入正式记录。
        """
        req = dict(run=run, mode=mode, branch='refs/heads/main', end=self.sha[end], newLessons=count)
        if start is not None:
            req['start'] = self.sha[start]
        info = self.call(req)
        ref = dict(file=run+'.json', id='A')
        review = dict(T=info['start'], H=info['end'], build='demo')
        source = dict(workOrder=dict(original='模拟',id='X'), review=review,
                      evidence=[dict(**review, id='A', result='失败', reference='模拟断言')])
        (self.common/'acceptance'/ref['file']).write_text(json.dumps(source))
        ids = info['ids']
        files = {key:run+key+'.txt' for key in ids}
        meta = dict(type=app.MODES[mode], lessonIds=ids[1:], run=run, branch=req['branch'],
                    start=info['start'], end=info['end'], evidence=[ref])
        Path(files[ids[0]]).write_text(record(meta) + '\n## 实际范围与工作单\n模拟 X\n## 已核证据\nA 失败\n## 发现与关联教训\n核对完成\n## 未决项\n无\n')
        for key in ids[1:]:
            lesson = dict(eventIds=['X/E1'], eventEvidence=[dict(**ref,eventId='X/E1')],
                          subsystems=['engineering'], tags=['模拟'], stages=['测试'], level='建议',
                          decision='待决', implementation='未开始', category='验证')
            Path(files[key]).write_text(record(lesson) + ''.join('\n## '+h+'\n模拟\n' for h in ('适用条件','问题与原因','流程为何漏掉','预防动作','事件依据','处理记录','正式规范')))
        return dict(req, ids=ids, files=files, complete=True, commits=info['commits'])

    def test_new_legacy_lesson_cannot_claim_approval(self):
        """旧草稿只能以待决、未开始登记，两个状态分别改变都应在写入前被拒。"""
        req = self.draft(count=1)
        path = Path(req['files'][req['ids'][1]])
        original = path.read_text()
        info = self.call(req)
        args = (req, info, Path('docs/development'), self.common / 'acceptance')
        self.assertIn(req['ids'][1], app.prepare(*args))
        for before, after in [('待决', '采纳'), ('未开始', '已实施')]:
            with self.subTest(state=after):
                self.assertIn(json.dumps(before), original)
                path.write_text(original.replace(json.dumps(before), json.dumps(after)))
                with self.assertRaisesRegex(ValueError, '旧版新教训仅允许待决且未开始'):
                    app.prepare(*args)
                self.assertFalse(self.ledger.exists())
        path.write_text(original)
        self.assertEqual(self.call(req, True)['status'], 'done')

    def test_index_commands_and_recovery(self):
        """重建失败保留待续状态，恢复后可只读查询、校验和幂等重建。"""
        req = self.draft(count=1)
        original = app.lesson_index.index

        def fail_rebuild(docs, write=False):
            """仅在新增教训发布后模拟索引重建失败，保留登记前的只读检查。"""
            if write:
                raise OSError('read only')
            return original(docs)

        with patch.object(app.lesson_index, 'index', side_effect=fail_rebuild):
            with self.assertRaises(OSError):
                self.call(req, True)
        self.assertIsNone(app.load(self.ledger)['cursor'])
        self.call(req, True)
        initial = self.ledger.read_bytes()
        for argv, status in [(['check'], 'valid'), (['query','--keyword','模拟'], 'matched'),
                             (['rebuild','--write'], 'valid')]:
            with patch('sys.argv', ['retro', *argv]), patch('builtins.print') as output:
                app.main()
                self.assertEqual(json.loads(output.call_args.args[0])['status'], status)
        for argv in [['query','--write'], ['rebuild'], ['query','--keyword',' '], ['check','--path','x']]:
            with patch('sys.argv', ['retro', *argv]), self.assertRaises(ValueError):
                app.main()
        self.assertEqual(initial, self.ledger.read_bytes())

    def test_incremental_after_overlapping_runs(self):
        """重叠的专项、区间和回放不能改变增量起点或使旧重试回退进度。"""
        first = self.draft()
        self.assertFalse(self.ledger.exists())
        self.assertEqual(first['commits'], self.sha[1:101])
        self.call(first, True)
        for mode in ['special','range','replay']:
            self.call(self.draft(mode, mode, 80, 120), True)
        last = self.draft('next','incremental',None,150)
        self.assertEqual(last['commits'], self.sha[101:151])
        self.assertEqual(last['ids'], ['R00005'])
        self.call(last, True)
        self.assertEqual(self.call(first, True)['status'], 'done')
        self.assertEqual(app.load(self.ledger)['cursor']['end'],self.sha[150])
        self.assertEqual(self.call(dict(run='empty', mode='incremental', branch=last['branch'], end=last['end']))['status'],'skip')
        with self.assertRaisesRegex(ValueError,'分支改变'):
            self.call(dict(last,run='changed',branch='refs/heads/new'))

    def test_one_event_across_retry_special_and_clean_increment(self):
        """串联一次有发现的增量、重叠专项和无发现增量，核对进度与三种计数。

        在新教训发布后中断。两次重试复用原编号，专项只引用原教训，
        开发核查和复验来自同一工作单。所有文件和 Git 历史均在临时库。
        """
        docs = self.root / 'docs/development'
        acceptance = self.common / 'acceptance'
        before = (docs / 'LESSONS.md').read_bytes()
        first = self.draft(count=1)
        path = Path(first['files']['R00001'])
        path.write_text(path.read_text().replace('核对完成', 'X/E1 缺少线程字段，按 L000001 校验输入'))
        draft = Path(first['files']['L000001'])
        draft.write_text(draft.read_text().replace('## 预防动作\n模拟', '## 预防动作\n断言样本保留输入线程字段'))
        self.assertFalse(self.ledger.exists())
        self.assertEqual((docs / 'LESSONS.md').read_bytes(), before)
        publish = app.publish

        def interrupt(path, *args, **kwargs):
            """只在第一次发布 R 时注入故障，保留实际写出的 L 及待续登记。"""
            if path.name == 'R00001.md':
                raise OSError('模拟 R 发布中断')
            publish(path, *args, **kwargs)

        with patch.object(app, 'publish', interrupt), self.assertRaisesRegex(OSError, '发布中断'):
            self.call(first, True)
        pending = app.load(self.ledger)
        self.assertEqual(pending['runs']['first']['status'], 'pending')
        self.assertIsNone(pending['cursor'])
        lesson = docs / 'lessons/L000001.md'
        original = lesson.read_bytes()
        for _ in range(2):
            self.assertEqual(self.call(first, True)['ids'], ['R00001', 'L000001'])
        special = self.draft('overlap', 'special', 80, 120)
        path = Path(special['files']['R00002'])
        path.write_text(path.read_text().replace('"lessonIds": []', '"lessonIds": ["L000001"]')
                        .replace('核对完成', '用 L000001 的输入断言核对同一事件 X/E1'))
        source = acceptance / 'overlap.json'
        data = json.loads(source.read_text())
        data['evidence'][0].update(lessonIds=['L000001'], reference='开发核对输入线程字段失败')
        data['evidence'].append(dict(data['evidence'][0], id='B', result='通过', reference='修正样本后复验线程字段通过'))
        source.write_text(json.dumps(data))
        self.call(special, True)
        self.assertEqual(app.load(self.ledger)['cursor']['end'], self.sha[100])
        clean = self.draft('clean', 'incremental', None, 150)
        source = acceptance / 'clean.json'
        data = json.loads(source.read_text())
        data['evidence'][0].update(result='通过', reference='保留线程字段，目标与预期一致')
        source.write_text(json.dumps(data))
        path = Path(clean['files']['R00003'])
        path.write_text(path.read_text().replace('A 失败', 'A 通过')
                        .replace('核对完成', '重叠区间已核对，未发现新事件'))
        self.assertEqual(clean['commits'], self.sha[101:151])
        self.assertEqual(clean['ids'], ['R00003'])
        self.call(clean, True)
        self.assertEqual(app.load(self.ledger)['cursor']['end'], self.sha[150])
        self.assertEqual(lesson.read_bytes(), original)
        result = app.statistics(docs, acceptance)
        self.assertEqual(result['warnings'], [])
        row = result['lessons']['L000001']
        self.assertEqual((row['occurrences'], row['references'], row['checks']), (1, 2, 1))
        self.assertEqual(row['retrospectiveIds'], ['R00001', 'R00002'])
        self.assertEqual(len(row['checkSources']), 2)
        self.assertEqual(row['recommendation']['level'], 'P3')
        target = docs / 'LESSONS.md'
        expected = target.read_bytes()
        self.assertIn(b'L000001', expected)
        self.assertNotEqual(expected, before)
        target.write_bytes(before)
        app.lesson_index.index(docs, write=True)
        self.assertEqual(target.read_bytes(), expected)
        snapshot = target.read_bytes(), target.stat().st_mtime_ns
        app.lesson_index.index(docs, write=True)
        self.assertEqual((target.read_bytes(), target.stat().st_mtime_ns), snapshot)

    def test_interrupt_after_lesson_then_resume(self):
        """教训已落盘但复盘未发布时，仅原运行能沿用预留编号恢复。"""
        req = self.draft(count=1)
        real = app.publish
        def fail(path, *args, **kwargs):
            """只中断复盘文件的发布，保留此前真实写入的登记和教训。"""
            if path.name == 'R00001.md':
                raise OSError('interrupt')
            real(path,*args,**kwargs)
        with patch.object(app,'publish',fail), self.assertRaises(OSError):
            self.call(req,True)
        self.assertIsNone(app.load(self.ledger)['cursor'])
        with self.assertRaisesRegex(ValueError,'恢复'):
            self.call(dict(req,run='other'),True)
        self.assertEqual(self.call(req,True)['status'],'done')
        self.assertEqual(self.call(req,True)['ids'],['R00001','L000001'])
        self.assertEqual(app.load(self.ledger)['cursor']['end'],self.sha[100])

    def test_failure_before_final_save(self):
        """最后一次保存失败时，已发布文档不能使旧截止点提前改变。"""
        req = self.draft()
        save = app.save
        def stop(path,state):
            """允许 pending 写盘，在首次尝试持久化截止点时模拟故障。"""
            if state['cursor']:
                raise OSError('write failed')
            save(path,state)
        with patch.object(app,'save', stop), self.assertRaises(OSError):
            self.call(req, True)
        self.assertIsNone(app.load(self.ledger)['cursor'])
        self.assertEqual(self.call(req, True)['status'],'done')

    def test_block_invalid_or_stale_inputs(self):
        """拒绝未完成声明、缺项清单、未知起点和预览后被抢占的编号。"""
        req = self.draft()
        for invalid in [dict(req,complete=False),dict(req,commits=req['commits'][1:]),dict(req,start=None)]:
            with self.assertRaises(ValueError):
                self.call(invalid,True)
        collision = Path('docs/development/retrospectives/R00001.md')
        collision.write_text('other')
        with self.assertRaisesRegex(ValueError,'编号冲突'):
            self.call(req,True)
        self.assertEqual(collision.read_text(),'other')
        self.assertFalse(self.ledger.exists())

    def test_missing_source_and_dangling_reference(self):
        """缺失教训或证据时应在创建登记之前失败。"""
        req = self.draft()
        path = Path(req['files']['R00001'])
        text = path.read_text()
        path.write_text(text.replace('"lessonIds": []','"lessonIds": ["L000007"]'))
        with self.assertRaises((OSError,ValueError)):
            self.call(req,True)
        path.write_text(text.replace('first.json','absent.json'))
        with self.assertRaises(ValueError):
            self.call(req,True)
        self.assertFalse(self.ledger.exists())

    def test_cli_and_exclusive_lock(self):
        """预览不建锁，写入遇锁立即失败，释放后能登记并读取统计。"""
        import fcntl
        req = self.draft()
        Path('input.json').write_text(json.dumps(req))
        with patch('sys.argv',['retrospective.py','input.json']), patch('builtins.print') as output:
            app.main()
            self.assertEqual(json.loads(output.call_args.args[0])['status'],'preview')
            self.assertFalse(self.ledger.exists())
            self.assertFalse((self.common/'engineering-retrospective.lock').exists())
        with patch('sys.argv',['retrospective.py','input.json','--write']), patch('builtins.print'):
            with (self.common/'engineering-retrospective.lock').open('a') as lock:
                fcntl.flock(lock,fcntl.LOCK_EX)
                with self.assertRaises(BlockingIOError):
                    app.main()
            self.assertFalse(self.ledger.exists())
            app.main()
            self.assertEqual(app.load(self.ledger)['cursor']['end'],self.sha[100])
        with patch('sys.argv',['retrospective.py','stats']), patch('builtins.print') as output:
            app.main()
            self.assertEqual(json.loads(output.call_args.args[0])['lessons'],{})

    def test_abandoned_numbers_are_not_reused(self):
        """当前目录已删除的历史编号仍参与最大值计算。"""
        path = Path('docs/development/retrospectives/R00017.md')
        path.write_text('retired')
        app.git('add', str(path))
        opts = ('-c','user.name=QA','-c','user.email=qa@example.invalid','-c','commit.gpgsign=false')
        app.git(*opts,'commit','-qm','reserve')
        path.rename(self.root/'retired')
        app.git(*opts,'commit','-qam','retire')
        self.assertEqual(self.draft()['ids'], ['R00018'])

    def test_cursor_requires_previous_record(self):
        """缺失上次复盘文件时停下，避免只凭截止 SHA 跳过未核实的范围。"""
        req = self.draft()
        self.call(req, True)
        path = Path('docs/development/retrospectives/R00001.md')
        path.rename(self.root/'missing-record')
        with self.assertRaisesRegex(ValueError, '上次增量记录'):
            self.call(dict(run='next',mode='incremental',branch=req['branch'],end=self.sha[150]))

    def test_incomplete_body_and_mismatched_build(self):
        """草稿含占位符或证据构建与评审构建不符时不得登记。"""
        req = self.draft()
        path = Path(req['files']['R00001'])
        text = path.read_text()
        path.write_text(text.replace('核对完成','<填写结论>'))
        with self.assertRaisesRegex(ValueError,'未填写完整'):
            self.call(req,True)
        path.write_text(text)
        source = self.common/'acceptance/first.json'
        data = app.load(source)
        data['evidence'][0]['build'] = 'another'
        source.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError,'构建不一致'):
            self.call(req,True)
        self.assertFalse(self.ledger.exists())

    def test_replay_same_interval_as_new_run(self):
        """另一次主动回放可再次引用旧教训，同时保留原增量进度。"""
        req = self.draft(count=1)
        self.call(req,True)
        second = self.draft('second','replay',0,100)
        path = Path(second['files']['R00002'])
        path.write_text(path.read_text().replace('"lessonIds": []','"lessonIds": ["L000001"]'))
        self.call(second,True)
        self.assertEqual(app.load(self.ledger)['cursor']['run'],'first')
        report = app.statistics(self.root/'docs/development',self.common/'acceptance')
        self.assertEqual(report['lessons']['L000001']['references'],2)

    def test_sync_failure_preserves_previous_ledger(self):
        """临时文件同步失败时清理残留，保留旧登记并向上抛出原异常。"""
        previous = b'{"cursor": null, "runs": {}}'
        self.ledger.write_bytes(previous)
        before = set(self.common.iterdir())
        with patch.object(app.os, 'fsync', side_effect=OSError('disk full')):
            with self.assertRaisesRegex(OSError, 'disk full'):
                app.publish(self.ledger, b'new', replace=True)
        self.assertEqual(set(self.common.iterdir()), before)
        self.assertEqual(self.ledger.read_bytes(), previous)

    def test_publish_rejects_existing_target(self):
        """模拟预检后的抢占，直接验证硬链接发布不会替换已存在的内容。"""
        target = self.root / 'R00001.md'
        target.write_bytes(b'original')
        before = set(self.root.iterdir())
        with self.assertRaises(FileExistsError):
            app.publish(target, b'other')
        self.assertEqual(target.read_bytes(), b'original')
        self.assertEqual(set(self.root.iterdir()), before)

    def test_completed_retry_without_drafts(self):
        """同一运行仅凭标识和固定范围重试时，复核已登记文件且不重写。"""
        req = self.draft(count=1)
        self.call(req, True)
        before = self.ledger.read_bytes()
        retry = {key: req[key] for key in ('run', 'mode', 'branch', 'end', 'newLessons')}
        self.assertEqual(self.call(retry, True)['status'], 'done')
        self.assertEqual(self.ledger.read_bytes(), before)
        with self.assertRaisesRegex(ValueError, '同一运行'):
            self.call(dict(retry, end=self.sha[110]), True)

    def test_cli_statistics_before_registration_and_during_pending(self):
        """首次统计返回空集合，遇到未完成登记时命令行给出可操作的错误。"""
        output = StringIO()
        with patch('sys.argv', [app.__file__, 'stats']), redirect_stdout(output):
            runpy.run_path(app.__file__, run_name='__main__')
        self.assertEqual(json.loads(output.getvalue()), {'lessons': {}, 'warnings': []})
        self.assertFalse(self.ledger.exists())
        app.save(self.ledger, {'cursor': None, 'runs': {'a': {'status': 'pending'}}})
        with patch('sys.argv', [app.__file__, 'stats']), self.assertRaisesRegex(SystemExit, '请先续跑'):
            runpy.run_path(app.__file__, run_name='__main__')

    def test_standalone_unittest_entry_points(self):
        """两个独立测试脚本都应能从命令行选择并实际执行单个用例。"""
        cases = [('test_range.py', 'GitRangeTests.test_branch_and_sha_validation'),
                 ('test_stats.py', 'LessonStatistics.test_three_independent_counts_and_replay')]
        for name, case in cases:
            script = Path(app.__file__).with_name(name)
            output = StringIO()
            with self.subTest(script=name), patch('sys.argv', [name, '-v', case]), redirect_stderr(output):
                with self.assertRaises(SystemExit) as exit_status:
                    runpy.run_path(str(script), run_name='__main__')
                self.assertEqual(exit_status.exception.code, 0, output.getvalue())
                self.assertIn(case.split('.')[-1], output.getvalue())
                self.assertIn('Ran 1 test', output.getvalue())
