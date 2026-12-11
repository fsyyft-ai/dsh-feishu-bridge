# Copyright (c) 2027 fsyyft-ai
# SPDX-License-Identifier: MIT
"""隔离演练工程教训的三类统计及证据约束。"""

import json
import tempfile
import unittest
from pathlib import Path

from lesson_stats import check_source, statistics, validate_record


def markdown(meta):
    return f"# 合成记录\n\n```json\n{json.dumps(meta)}\n```\n\n旁注 L000001\n"


class LessonStatistics(unittest.TestCase):
    def setUp(self):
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
        (self.lessons / f"{name}.md").write_text(markdown({**self.meta, **extra}), encoding="utf-8")

    def review(self, name, ids):
        (self.reviews / f"{name}.md").write_text(markdown(dict(type="专项", lessonIds=ids)), encoding="utf-8")

    def evidence(self, name="dev.json", order="W", result="通过", **extra):
        self.acceptance.mkdir(exist_ok=True)
        row = dict(id="A", result=result, reference="模拟报告", lessonIds=["L000001"])
        row.update(extra)
        data = dict(workOrder=dict(id=order), evidence=[row])
        (self.acceptance / name).write_text(json.dumps(data), encoding="utf-8")

    def stats(self):
        return statistics(self.docs, self.acceptance)["lessons"]["L000001"]

    def test_three_independent_counts_and_replay(self):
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
        self.lesson("L000002")
        self.evidence(result="失败", lessonIds=["L000001", "L000002"])
        self.evidence("other.json", order="V")
        result = statistics(self.docs, self.acceptance)["lessons"]
        self.assertEqual(result["L000001"]["checks"], 2)
        self.assertEqual(result["L000002"]["checks"], 1)
        self.assertEqual(result["L000002"]["checkSources"][0]["result"], "失败")

    def test_no_source_is_unknown_and_read_only(self):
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
        self.lesson(eventEvidence=[self.link])
        for status in ("仅读取", "跳过", "未验证"):
            with self.subTest(status=status):
                self.evidence(result=status)
                self.assertEqual(self.stats()["checks"], 0)
                self.assertIsNone(self.stats()["occurrences"])
                with self.assertRaises(ValueError):
                    check_source(self.acceptance, "dev.json", "A")

    def test_ambiguous_identity_and_partial_confirmation(self):
        self.evidence()
        self.lesson(eventIds=["W/E1", "W/E2"], eventEvidence=[self.link, dict(self.link, eventId="W/E2")])
        self.assertEqual(self.stats()["pendingEvents"], ["W/E1", "W/E2"])
        self.lesson(eventIds=["W/E1", "W/E2"], eventEvidence=[self.link, dict(self.link, eventId="W/E2", id="B")])
        self.assertEqual(self.stats()["occurrences"], 1)
        self.assertEqual(self.stats()["pendingEvents"], ["W/E2"])

    def test_invalid_evidence_is_reported(self):
        self.evidence(result="失败")
        self.assertEqual(check_source(self.acceptance, "dev.json", "A")["result"], "失败")
        (self.acceptance / "alias.json").symlink_to("dev.json")
        (self.acceptance / "bad.json").write_text('{"evidence":[{"id":"X"},{"id":"X"}]}', encoding="utf-8")
        for name in ("alias.json", "bad.json", "../acceptance/dev.json", "absent.json"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_source(self.acceptance, name, "A")
        self.assertEqual(len(statistics(self.docs, self.acceptance)["warnings"]), 2)

    def test_record_validation(self):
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


if __name__ == "__main__":
    unittest.main()
