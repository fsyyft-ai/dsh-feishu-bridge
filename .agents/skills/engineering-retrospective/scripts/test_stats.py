# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""在独立临时目录验证工程教训的统计与证据约束。

用合成 Markdown 和验收 JSON 区分独立事件、复盘引用和工作单核查。
异常样例分别核实必须中止的正式记录错误和可保留其他结果的验收来源警告。
"""

import json
import tempfile
import unittest
from pathlib import Path

from lesson_stats import check_source, statistics, validate_record


def markdown(meta):
    """将元数据 meta 包装成合成 Markdown，附加正文旁注以验证引用只取元数据。"""
    return f"# 合成记录\n\n```json\n{json.dumps(meta)}\n```\n\n旁注 L000001\n"


class LessonStatistics(unittest.TestCase):
    """逐例构造隔离的复盘、教训和证据目录，避免依赖真实项目状态。"""

    def setUp(self):
        """创建基础教训和两份非编号说明文件，保留验收目录缺失的初始状态。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.docs = Path(tmp.name) / "docs" / "development"
        self.acceptance = Path(tmp.name) / "acceptance"
        self.lessons = self.docs / "lessons"
        self.reviews = self.docs / "retrospectives"
        for folder in (self.lessons, self.reviews):
            folder.mkdir(parents=True)
            (folder / "README.md").write_text("忽略", encoding="utf-8")
        self.meta = dict(eventIds=["W/E1"], subsystems=["engineering"], tags=["目录"],
                         stages=["开发"], level="提示", decision="待决", implementation="未开始")
        self.link = dict(eventId="W/E1", file="dev.json", id="A")
        self.lesson()

    def lesson(self, name="L000001", **extra):
        """以 name 为编号写入教训，用 extra 覆盖事件、分类或状态字段。"""
        (self.lessons / f"{name}.md").write_text(markdown({**self.meta, **extra}), encoding="utf-8")

    def review(self, name, ids):
        """写入编号为 name 的专项复盘，以 ids 明确指定实质引用列表。"""
        (self.reviews / f"{name}.md").write_text(markdown(dict(type="专项", lessonIds=ids)), encoding="utf-8")

    def evidence(self, name="dev.json", order="W", result="通过", **extra):
        """在文件 name 写入工作单 order 的模拟核查，用 result 和 extra 设置证据行。"""
        self.acceptance.mkdir(exist_ok=True)
        row = dict(id="A", result=result, reference="模拟报告", lessonIds=["L000001"])
        row.update(extra)
        data = dict(workOrder=dict(id=order), evidence=[row])
        (self.acceptance / name).write_text(json.dumps(data), encoding="utf-8")

    def stats(self):
        """重新扫描隔离目录并返回默认教训的统计明细。"""
        return statistics(self.docs, self.acceptance)["lessons"]["L000001"]

    def test_three_independent_counts_and_replay(self):
        """验证同一事件、两份实质引用和同单三份核查重算后始终为 1、2、1。"""
        self.evidence(result="失败")
        self.evidence("retest.json")
        self.evidence("review.json")
        self.lesson(eventEvidence=[self.link, dict(self.link, file="retest.json")])
        self.review("R00001", ["L000001"])
        self.review("R00002", ["L000001"])
        self.review("R00003", [])
        report = self.stats()
        self.assertEqual(report, self.stats())
        self.assertEqual((report["occurrences"], report["references"], report["checks"]), (1, 2, 1))
        self.assertEqual(report["retrospectiveIds"], ["R00001", "R00002"])
        self.assertEqual(len(report["eventSources"]), 2)
        self.assertEqual([s["result"] for s in report["checkSources"]], ["失败", "通过", "通过"])
        self.assertEqual(report["pendingEvents"], [])

    def test_one_work_order_per_lesson_and_failure_alone(self):
        """验证一次失败也计入核查，同单核查多条教训时分别计数。"""
        self.lesson("L000002")
        self.evidence(result="失败", lessonIds=["L000001", "L000002"])
        self.evidence("other.json", order="V")
        result = statistics(self.docs, self.acceptance)["lessons"]
        self.assertEqual(result["L000001"]["checks"], 2)
        self.assertEqual(result["L000002"]["checks"], 1)
        self.assertEqual(result["L000002"]["checkSources"][0]["result"], "失败")

    def test_no_source_is_unknown_and_read_only(self):
        """验证缺证时保留未知值且不建目录，区分事件出处和工作单核查资格。"""
        report = self.stats()
        self.assertIsNone(report["checks"])
        self.assertIsNone(report["occurrences"])
        self.assertEqual(report["pendingEvents"], ["W/E1"])
        self.assertFalse(self.acceptance.exists())
        self.evidence(order=None)
        self.assertIsNone(self.stats()["checks"])
        self.assertEqual(check_source(self.acceptance, "dev.json", "A")["result"], "通过")
        self.evidence(reference=" ")
        self.assertIsNone(self.stats()["checks"])

    def test_unexecuted_inputs_do_not_count(self):
        """验证仅读取、跳过和未验证的证据既不增加核查次数，也不能确认事件。"""
        self.lesson(eventEvidence=[self.link])
        for status in ("仅读取", "跳过", "未验证"):
            with self.subTest(status=status):
                self.evidence(result=status)
                self.assertEqual(self.stats()["checks"], 0)
                self.assertIsNone(self.stats()["occurrences"])
                with self.assertRaises(ValueError):
                    check_source(self.acceptance, "dev.json", "A")

    def test_ambiguous_identity_and_partial_confirmation(self):
        """验证共用一项证据的多个事件待确认，独立有效的依据仍可单独计数。"""
        self.evidence()
        self.lesson(eventIds=["W/E1", "W/E2"], eventEvidence=[self.link, dict(self.link, eventId="W/E2")])
        self.assertEqual(self.stats()["pendingEvents"], ["W/E1", "W/E2"])
        self.lesson(eventIds=["W/E1", "W/E2"], eventEvidence=[self.link, dict(self.link, eventId="W/E2", id="B")])
        self.assertEqual(self.stats()["occurrences"], 1)
        self.assertEqual(self.stats()["pendingEvents"], ["W/E2"])

    def test_invalid_evidence_is_reported(self):
        """验证无效路径及重复证据编号阻止直接取证，批量统计保留可读警告。"""
        self.evidence(result="失败")
        self.assertEqual(check_source(self.acceptance, "dev.json", "A")["result"], "失败")
        (self.acceptance / "alias.json").symlink_to("dev.json")
        (self.acceptance / "bad.json").write_text('{"evidence":[{"id":"X"},{"id":"X"}]}', encoding="utf-8")
        for name in ("alias.json", "bad.json", "../acceptance/dev.json", "absent.json"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_source(self.acceptance, name, "A")
        self.assertEqual(len(statistics(self.docs, self.acceptance)["warnings"]), 2)

    def test_record_validation(self):
        """验证扩展字段保留，拒绝无效状态、重复键、错误编号和悬空引用。"""
        extended = dict(self.meta, future=True)
        self.assertEqual(validate_record(markdown(extended), "L"), extended)
        for patch in (dict(tags=[]), dict(stages=[1]), dict(eventIds=["X", "X"]),
                      dict(level="未知"), dict(decision=""), dict(implementation=None),
                      dict(eventEvidence=[dict(self.link, eventId="W/E2")])):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                validate_record(markdown(dict(self.meta, **patch)), "L")
        for ids in (None, ["L000000"], ["L1"], ["L000001", "L000001"]):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                validate_record(markdown(dict(type="专项", lessonIds=ids)), "R")
        with self.assertRaisesRegex(ValueError, "重复"):
            validate_record('# 标题\n```json\n{"type":"a","type":"b","lessonIds":[]}\n```', 'R')
        self.review("R00001", ["L999999"])
        with self.assertRaisesRegex(ValueError, "R00001.md.*L999999"):
            self.stats()

    def test_invalid_metadata_envelopes(self):
        """逐项核对标题、围栏、标准 JSON 对象与复盘类型错误的诊断。"""
        cases = [
            ("## 缺标题", "R", "一级标题"),
            ("# <主题>\n", "R", "一级标题"),
            ("# 主题\n正文", "R", "围栏"),
            (markdown([]), "R", "JSON 对象"),
            (markdown({"other": float("nan")}), "R", "非标准 JSON 常量 NaN"),
            (markdown({"lessonIds": []}), "R", "type"),
            (markdown({}), "X", "kind"),
        ]
        for text, kind, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                validate_record(text, kind)

    def test_invalid_event_links(self):
        """拒绝非数组事件依据和同一事件、文件、证据编号的重复关联。"""
        for links, reason in ((self.link, "必须是数组"), ([self.link, dict(self.link)], "重复")):
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                validate_record(markdown(dict(self.meta, eventEvidence=links)), "L")

    def test_unreadable_and_incomplete_acceptance(self):
        """验证损坏 JSON 和缺少证据数组的文件带有明确出处且不影响其他工作单。"""
        self.evidence()
        for name, text, reason in (("broken.json", "{", "无法读取验收记录"),
                                   ("missing.json", "{}", "缺少 evidence 数组")):
            (self.acceptance / name).write_text(text, encoding="utf-8")
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, name + ".*" + reason):
                check_source(self.acceptance, name, "A")
        report = statistics(self.docs, self.acceptance)
        self.assertEqual(len(report["warnings"]), 2)
        self.assertEqual(report["lessons"]["L000001"]["checks"], 1)

    def test_invalid_check_links_preserve_source(self):
        """验证错误核查编号产生定位警告，同时保留独立有效的事件来源和其他核查。"""
        self.evidence(lessonIds=["L1"])
        self.evidence("valid.json", order="V")
        self.lesson(eventEvidence=[self.link])
        report = statistics(self.docs, self.acceptance)
        self.assertEqual(report["warnings"], ["dev.json/A: lessonIds 含非法教训编号"])
        lesson = report["lessons"]["L000001"]
        self.assertEqual((lesson["occurrences"], lesson["checks"]), (1, 1))
        self.assertEqual([s["file"] for s in lesson["checkSources"]], ["valid.json"])

    def test_symlink_record_directory(self):
        """验证统计拒绝经符号链接访问正式记录目录。"""
        target = self.docs / "original"
        self.reviews.rename(target)
        self.reviews.symlink_to(target, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "retrospectives.*符号链接"):
            self.stats()

    def test_zero_number(self):
        """验证全零编号不能作为正式复盘参与统计。"""
        self.review("R00000", [])
        with self.assertRaisesRegex(ValueError, "R00000.md.*编号"):
            self.stats()

    def test_invalid_record_context(self):
        """验证正式文件的元数据错误包含文件名与字段名。"""
        self.lesson(tags=[])
        with self.assertRaisesRegex(ValueError, "L000001.md.*tags"):
            self.stats()


if __name__ == "__main__":
    unittest.main()
