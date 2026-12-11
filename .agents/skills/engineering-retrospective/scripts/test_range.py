# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""在独立临时仓库中验证复盘范围与索引生成区判断。

通过真实提交、分支和对象文件构造边界条件，避免依赖项目历史或修改项目引用。
"""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import git_range
from git_range import history, mechanical


MAIN = 'refs/heads/main'
INDEX = 'docs/development/LESSONS.md'
PAGE = '# Index\n<!-- BEGIN GENERATED LESSONS -->\n{}<!-- END GENERATED LESSONS -->\n'


class GitRangeTests(unittest.TestCase):
    """为每个用例建立独立历史，核对结果和拒绝执行的原因。"""

    def setUp(self):
        """初始化 main 分支，将带空生成区的索引提交作为共同起点。"""
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'source'
        self.root.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.base = self.commit(INDEX, PAGE.format(''))

    def git(self, *args):
        """在隔离仓库执行 Git 参数序列，返回去除首尾空白的文本输出。

        忽略宿主的 Git 配置并使用合成身份。命令失败时由 CalledProcessError
        直接中止用例，防止把夹具构造失败误当作范围检查生效。
        """
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        return subprocess.check_output(
            ['git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', *args],
            cwd=self.root, env=env, text=True).strip()

    def commit(self, name, text):
        """将 text 写入仓库相对路径 name，提交暂存区并返回完整 SHA。"""
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
        self.git('add', '--', name)
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def test_all_reachable_commits_including_older_side_branch(self):
        """拒绝分叉端点，合入后纳入侧支，排除截止点之后的提交。"""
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
        """接受实际远程跟踪分支，拒绝符号引用、简写和非提交端点。"""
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
        """浅克隆和替换引用均不能提供可信的完整提交图。"""
        end = self.commit('extra', '1')
        shallow = self.root.parent / 'shallow'
        self.git('clone', '-q', '--depth=1', self.root.as_uri(), str(shallow))
        with self.assertRaisesRegex(ValueError, '浅仓库'):
            history(shallow, MAIN, end, end)
        self.git('replace', end, self.base)
        with self.assertRaisesRegex(ValueError, '替换'):
            history(self.root, MAIN, self.base, end)

    def test_missing_blob_even_before_start(self):
        """即使增量为空，起点历史缺失文件对象也应阻止范围确认。"""
        end = self.commit(INDEX, PAGE.format('1\n'))
        blob = self.git('rev-parse', self.base + ':' + INDEX)
        obj = self.root / '.git' / 'objects' / blob[:2] / blob[2:]
        obj.rename(self.root / 'detached-blob')
        with self.assertRaisesRegex(ValueError, '历史不完整'):
            history(self.root, MAIN, end, end)

    def test_only_generated_body_changes_are_mechanical(self):
        """只跳过纯生成区变更，保留中间还原、混合路径及重复标记的提交。"""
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

    def test_missing_working_directory(self):
        """工作目录不存在时保留 Git 启动异常及核查上下文。"""
        with self.assertRaisesRegex(ValueError, 'Git 核查失败') as caught:
            history(self.root / 'missing', MAIN, self.base, self.base)
        self.assertIsInstance(caught.exception.__cause__, FileNotFoundError)

    def test_branch_advances_during_history(self):
        """在首次读取尖端后推进真实分支，确保末次核对拒绝变化。"""
        read_tip = git_range._tip

        def advance_once(root, branch):
            """返回实际读取的尖端，仅在读到初始提交时追加一次提交。"""
            tip = read_tip(root, branch)
            if tip == self.base:
                self.commit('concurrent', 'new tip')
            return tip

        with patch.object(git_range, '_tip', advance_once):
            with self.assertRaisesRegex(ValueError, '计算期间跟踪分支发生变化'):
                history(self.root, MAIN, self.base, self.base)
        self.assertNotEqual(self.git('rev-parse', MAIN), self.base)

    def test_inline_marker_is_not_a_boundary(self):
        """标记即使唯一，混入行内正文时也不能充当生成区边界。"""
        inline = self.commit(INDEX, PAGE.format('').replace('<!-- BEGIN', '正文 <!-- BEGIN'))
        self.assertFalse(mechanical(self.root, [inline]))

    def test_mechanical_requires_full_sha(self):
        """拒绝把当前仓库可以解析的短 SHA 当作固定提交标识。"""
        short = self.git('rev-parse', '--short', self.base)
        with self.assertRaisesRegex(ValueError, '完整提交 SHA'):
            mechanical(self.root, [short])

    def test_index_mode_change_is_substantive(self):
        """即使索引内容完全相同，执行位变化也应进入复盘范围。"""
        self.git('update-index', '--chmod=+x', '--', INDEX)
        self.git('commit', '-qm', 'mode change')
        changed = self.git('rev-parse', 'HEAD')
        self.assertEqual(self.git('rev-parse', changed + ':' + INDEX),
                         self.git('rev-parse', self.base + ':' + INDEX))
        self.assertFalse(mechanical(self.root, [changed]))


if __name__ == '__main__':
    unittest.main()
