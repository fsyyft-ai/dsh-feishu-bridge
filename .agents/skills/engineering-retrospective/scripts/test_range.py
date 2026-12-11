# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""在独立临时仓库中构造真实提交图，不触碰项目引用。"""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from git_range import history, mechanical


MAIN = 'refs/heads/main'
INDEX = 'docs/development/LESSONS.md'
PAGE = '# Index\n<!-- BEGIN GENERATED LESSONS -->\n{}<!-- END GENERATED LESSONS -->\n'


class GitRangeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'source'
        self.root.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.base = self.commit(INDEX, PAGE.format(''))

    def git(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        return subprocess.check_output(
            ['git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', *args],
            cwd=self.root, env=env, text=True).strip()

    def commit(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
        self.git('add', '--', name)
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def test_all_reachable_commits_including_older_side_branch(self):
        self.git('switch', '-qc', 'topic')
        side = self.commit('topic', '1')
        second = self.commit('topic', '2')
        self.git('switch', '-q', 'main')
        start = self.commit('main', 'start')
        with self.assertRaisesRegex(ValueError, '祖先'):
            history(self.root, MAIN, side, start)
        with self.assertRaisesRegex(ValueError, '可达'):
            history(self.root, MAIN, self.base, second)
        self.git('merge', '--no-ff', '-qm', 'merge', 'topic')
        end = self.git('rev-parse', 'HEAD')
        self.commit('main', 'after cutoff')
        self.assertEqual(history(self.root, MAIN, start, end), [side, second, end])
        self.assertEqual(history(self.root, MAIN, start, start), [])
        self.assertFalse(mechanical(self.root, [end]))

    def test_branch_and_sha_validation(self):
        remote = 'refs/remotes/origin/main'
        self.git('update-ref', remote, self.base)
        self.git('symbolic-ref', 'refs/remotes/origin/HEAD', remote)
        self.assertEqual(history(self.root, remote, self.base, self.base), [])
        for ref in ['main', 'refs/remotes/origin/HEAD', 'refs/tags/main', 'refs/heads/nope']:
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                history(self.root, ref, self.base, self.base)
        for sha in ['', 'HEAD', self.base[:10], self.git('rev-parse', 'HEAD^{tree}')]:
            with self.subTest(sha=sha), self.assertRaises(ValueError):
                history(self.root, MAIN, sha, self.base)

    def test_shallow_clone_and_replaced_history(self):
        end = self.commit('extra', '1')
        shallow = self.root.parent / 'shallow'
        self.git('clone', '-q', '--depth=1', self.root.as_uri(), str(shallow))
        with self.assertRaisesRegex(ValueError, '浅仓库'):
            history(shallow, MAIN, end, end)
        self.git('replace', end, self.base)
        with self.assertRaisesRegex(ValueError, '替换'):
            history(self.root, MAIN, self.base, end)

    def test_missing_blob_even_before_start(self):
        end = self.commit(INDEX, PAGE.format('1\n'))
        blob = self.git('rev-parse', self.base + ':' + INDEX)
        obj = self.root / '.git' / 'objects' / blob[:2] / blob[2:]
        obj.rename(self.root / 'detached-blob')
        with self.assertRaisesRegex(ValueError, '历史不完整'):
            history(self.root, MAIN, end, end)

    def test_only_generated_body_changes_are_mechanical(self):
        first = self.commit(INDEX, PAGE.format('one\n'))
        second = self.commit(INDEX, PAGE.format('two\n'))
        self.assertTrue(mechanical(self.root, []))
        self.assertTrue(mechanical(self.root, [first, second]))
        outside = self.commit(INDEX, PAGE.format('two\n') + 'manual\n')
        revert = self.commit(INDEX, PAGE.format('two\n'))
        self.assertFalse(mechanical(self.root, [first, outside, revert]))
        (self.root / 'extra').write_text('manual', encoding='utf-8')
        self.git('add', 'extra')
        mixed = self.commit(INDEX, PAGE.format('three\n'))
        self.assertFalse(mechanical(self.root, [mixed]))
        duplicate = self.commit(INDEX, PAGE.format('<!-- BEGIN GENERATED LESSONS -->\n'))
        self.assertFalse(mechanical(self.root, [duplicate]))


if __name__ == '__main__':
    unittest.main()
