# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""使用临时 Git 对象图核对追溯清单的范围、原始父序和错误拒绝行为。"""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from historical_range import snapshots


class HistoricalRangeTests(unittest.TestCase):
    """模拟一个根、两次合入及十五笔提交，完全隔离项目真实分支和证据。"""

    def setUp(self):
        """以空树生成真实提交对象，使同一文件树的不同快照也必须逐笔保留。"""
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git('init', '-q', '-b', 'main')
        self.tree = self.git('write-tree')
        self.base = self.commit('root')
        tip = self.base
        self.expected = [{'sha': tip, 'parents': []}]
        for stage, count in enumerate((7, 5)):
            first = tip
            for i in range(count):
                parent = tip
                tip = self.commit(f'side-{stage}-{i}', parent)
                self.expected.append({'sha': tip, 'parents': [parent]})
            second = tip
            tip = self.commit(f'merge-{stage}', first, second)
            self.expected.append({'sha': tip, 'parents': [first, second]})
        self.git('update-ref', 'refs/heads/main', tip)
        self.ids = [row['sha'] for row in self.expected]
        self.info = dict(mode='special', branch='refs/heads/main', start=self.base,
                         end=tip, commits=self.ids[1:])

    def git(self, *args):
        """在临时库运行 Git，屏蔽继承的仓库路径、用户配置和个人身份。"""
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        return subprocess.check_output(
            ['git', '-c', 'user.name=Fixture', '-c', 'user.email=qa@example.invalid', *args],
            cwd=self.root, env=env, text=True).strip()

    def commit(self, message, *parents):
        """按调用方给出的父序创建提交，不移动分支或检出工作目录。"""
        args = [arg for parent in parents for arg in ('-p', parent)]
        return self.git('commit-tree', self.tree, *args, '-m', message)

    def test_special_matches_full_history_without_changing_preview(self):
        """专项从根开始时覆盖所有父链，重复核对仍保留十四笔预览输入。"""
        actual = snapshots(self.root, self.info)
        self.assertEqual(actual, self.expected)
        lines = [' '.join([row['sha'], *row['parents']]) for row in reversed(actual)]
        self.assertEqual(lines, self.git('rev-list', '--topo-order', '--parents', 'HEAD').splitlines())
        self.assertEqual(len(set(self.ids)), 15)
        self.assertEqual(self.info['commits'], self.ids[1:])
        self.assertEqual(snapshots(self.root, self.info), actual)

    def test_snapshots_and_open_start(self):
        """同端点保留原始父链，普通区间和回放不拼根，非根专项亦排除起点。"""
        for i in (0, 1, 8):
            point = dict(self.info, start=self.ids[i], end=self.ids[i], commits=[])
            self.assertEqual(snapshots(self.root, point), [self.expected[i]])
        for mode in ('range', 'replay'):
            self.assertEqual(snapshots(self.root, dict(self.info, mode=mode)), self.expected[1:])
        later = dict(self.info, start=self.ids[8], commits=self.ids[9:])
        self.assertEqual(snapshots(self.root, later), self.expected[9:])

    def test_bad_preview_and_parent_mismatch(self):
        """拒绝增量、漏项、重复、重排、手动加根和二次读取时父链缺项。"""
        with self.assertRaisesRegex(ValueError, '仅支持'):
            snapshots(self.root, dict(self.info, mode='incremental'))
        for ids in (self.ids[2:], self.ids[1:] + self.ids[-1:], self.ids[:0:-1], self.ids):
            with self.assertRaisesRegex(ValueError, '拓扑正序'):
                snapshots(self.root, dict(self.info, commits=ids))
        with patch('historical_range._git', side_effect=[self.base.encode(), b'']):
            with self.assertRaisesRegex(ValueError, '父链'):
                snapshots(self.root, self.info)

    def test_unrelated_root_in_merge(self):
        """另一棵历史经合并进入范围时，不能将任一根声明为唯一初始快照。"""
        other = self.commit('unrelated')
        end = self.commit('merge-unrelated', self.ids[-1], other)
        self.git('update-ref', self.info['branch'], end)
        ids = self.git('rev-list', '--reverse', '--topo-order', f'{self.base}..{end}').splitlines()
        with self.assertRaisesRegex(ValueError, '多个根'):
            snapshots(self.root, dict(self.info, end=end, commits=ids))
