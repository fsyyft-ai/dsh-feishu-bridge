# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import retrospective as app


def record(meta):
    return '# 模拟\n\n```json\n' + json.dumps(meta) + '\n```\n'


class Progress(unittest.TestCase):
    def setUp(self):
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

    def call(self, req, write=False):
        return app.execute(self.root, self.common, req, write)

    def draft(self, run='first', mode='incremental', start=0, end=100, count=0):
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
                          decision='待决', implementation='未开始')
            Path(files[key]).write_text(record(lesson) + ''.join('\n## '+h+'\n模拟\n' for h in ('适用条件','问题与原因','流程为何漏掉','预防动作','事件依据','处理记录','正式规范')))
        return dict(req, ids=ids, files=files, complete=True, commits=info['commits'])

    def test_incremental_after_overlapping_runs(self):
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

    def test_interrupt_after_lesson_then_resume(self):
        req = self.draft(count=1)
        real = app.publish
        def fail(path, *args, **kwargs):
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
        req = self.draft()
        save = app.save
        def stop(path,state):
            if state['cursor']:
                raise OSError('write failed')
            save(path,state)
        with patch.object(app,'save', stop), self.assertRaises(OSError):
            self.call(req, True)
        self.assertIsNone(app.load(self.ledger)['cursor'])
        self.assertEqual(self.call(req, True)['status'],'done')

    def test_block_invalid_or_stale_inputs(self):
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
        path = Path('docs/development/retrospectives/R00017.md')
        path.write_text('retired')
        app.git('add', str(path))
        opts = ('-c','user.name=QA','-c','user.email=qa@example.invalid','-c','commit.gpgsign=false')
        app.git(*opts,'commit','-qm','reserve')
        path.rename(self.root/'retired')
        app.git(*opts,'commit','-qam','retire')
        self.assertEqual(self.draft()['ids'], ['R00018'])

    def test_cursor_requires_previous_record(self):
        req = self.draft()
        self.call(req, True)
        path = Path('docs/development/retrospectives/R00001.md')
        path.rename(self.root/'missing-record')
        with self.assertRaisesRegex(ValueError, '上次增量记录'):
            self.call(dict(run='next',mode='incremental',branch=req['branch'],end=self.sha[150]))

    def test_incomplete_body_and_mismatched_build(self):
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
        req = self.draft(count=1)
        self.call(req,True)
        second = self.draft('second','replay',0,100)
        path = Path(second['files']['R00002'])
        path.write_text(path.read_text().replace('"lessonIds": []','"lessonIds": ["L000001"]'))
        self.call(second,True)
        self.assertEqual(app.load(self.ledger)['cursor']['run'],'first')
        report = app.statistics(self.root/'docs/development',self.common/'acceptance')
        self.assertEqual(report['lessons']['L000001']['references'],2)
