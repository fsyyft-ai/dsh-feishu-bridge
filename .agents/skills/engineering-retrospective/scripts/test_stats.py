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

    def staged(self, entries, **changes):
        """以固定工作单、最终评审版本和独立核查章节重新生成隔离验收记录。"""
        self.acceptance.mkdir(exist_ok=True)
        section = dict(mode="普通", basis="同路径回归", entries=entries)
        data = dict(workOrder=dict(id="W"), review=dict(T="a" * 40, H="c" * 40, build="B2"),
                    evidence=[], lessonChecks=section)
        data.update(changes)
        (self.acceptance / "staged.json").write_text(json.dumps(data), encoding="utf-8")
        return statistics(self.docs, self.acceptance)

    def entry(self, **changes):
        """返回单条可重写的历史核查，初始版本早于最终独立评审版本。"""
        row = dict(id="E1", lessonIds=["L000001"], stage="开发", action="断言轮次一致",
                   T="a" * 40, H="b" * 40, build="B1", result="失败", reference="模拟断言行 8",
                   checkedAt="2026-01-01")
        return dict(row, **changes)

    def test_major_requires_confirmed_fact(self):
        """一次误发有实际证据才命中 P0。缺证、普通阅读及无效重大事件标记均不成立。"""
        self.lesson(level='P3', majorEventIds=['W/E1'], eventEvidence=[self.link])
        self.evidence(result='仅读取')
        self.assertEqual(self.stats()['recommendation']['level'], 'P3')
        self.evidence(result='失败', reference='合成误发回放，接收方错误')
        self.assertEqual(self.stats()['recommendation'], dict(
            level='P0', reasons=['重大事件 1 ≥ 1'], majorEventIds=['W/E1']))
        for bad in ('W/E1', ['W/E2'], ['W/E1', 'W/E1']):
            self.lesson(level='P3', majorEventIds=bad)
            with self.assertRaisesRegex(ValueError, 'majorEventIds'):
                self.stats()

    def test_reference_boundaries_and_replay(self):
        """同一事件被多份 R 实质引用时逐档升级，回放、旁注与重复统计不增计。"""
        self.lesson(level='P3', eventEvidence=[self.link], decision='暂缓', decisionRef='模拟暂缓意见')
        self.evidence()
        self.review('R00006', [])
        for number, expected in enumerate(['P3', 'P3', 'P2', 'P2', 'P1'], 1):
            for _ in range(2):
                self.review(f'R{number:05}', ['L000001'])
                row = self.stats()
                self.assertEqual((row['occurrences'], row['references']), (1, number))
                self.assertEqual(row['recommendation']['level'], expected)
                self.assertEqual(row['nextAction'], '无新依据不重复申请')
        self.lesson(level='P0', eventEvidence=[self.link], majorEventIds=['W/E1'])
        self.assertEqual(self.stats()['recommendation']['level'], 'P0')

    def test_planning_requires_explicit_scope(self):
        """接受后仅提示规划，重复统计不能写入实施单或自动改变已批准的范围。"""
        self.lesson(level='P2', decision='调整后接受', decisionRef='模拟决定', approvedScope='仅核对字段')
        before = {p: p.read_bytes() for p in self.docs.rglob('*.md')}
        for _ in range(2):
            self.assertIn('按批准范围另单规划', self.stats()['nextAction'])
        self.assertEqual(before, {p: p.read_bytes() for p in self.docs.rglob('*.md')})
        for decision, state in [('暂缓', '进行中'), ('待决', '不适用'), ('不采纳', '未开始')]:
            self.lesson(level='P0', decision=decision, implementation=state)
            with self.assertRaisesRegex(ValueError, 'implementation'):
                self.stats()

    def test_independent_recurrence_after_merge(self):
        """生效后同类复发沿用原 L，增加有独立证据的事件，保留已合入事实。"""
        ids, links = [], []
        for number, expected in enumerate(['P3', 'P2', 'P1'], 1):
            name = f'W{number}.json'
            self.evidence(name, order=f'W{number}', result='失败')
            ids.append(f'W{number}/E1')
            links.append(dict(self.link, file=name, eventId=ids[-1]))
            self.lesson(level='P3', eventIds=ids, eventEvidence=links, decision='接受',
                        decisionRef='模拟批准', approvedScope='仅增加断言', workOrder='模拟单',
                        implementation='已纳入规范', acceptanceRef='模拟验收', mergeRef='模拟合入',
                        commit='a' * 40)
            report = statistics(self.docs, self.acceptance)['lessons']
            self.assertEqual(list(report), ['L000001'])
            self.assertEqual(report['L000001']['recommendation']['level'], expected)
            self.assertIn('沿用原 L', report['L000001']['nextAction'])

    def test_stage_progression(self):
        """仅读取不计，失败开始计次，复验和独立评审保留版本且同单不重复计数。"""
        self.lesson("L000002")
        entries = [self.entry(id="R", result="仅读取", action="阅读适用条件"), self.entry(),
                   self.entry(id="E2", stage="复验", H="c" * 40, build="B2", result="通过",
                              checkedAt="2026-01-02", lessonIds=["L000001", "L000002"]),
                   self.entry(id="E3", stage="独立评审", H="c" * 40, build="B2", result="通过",
                              checkedAt="2026-01-03", reference="独立复核行 4")]
        for size, count in enumerate([0, 1, 1, 1], start=1):
            result = self.staged(entries[:size])
            self.assertEqual(result["warnings"], [])
            lesson = result["lessons"]["L000001"]
            self.assertEqual(lesson["checks"], count)
            self.assertEqual(len(lesson["checkSources"]), size)
            self.assertIsNone(lesson["occurrences"])
            self.assertEqual(lesson["references"], 0)
            for source, original in zip(lesson["checkSources"], entries):
                expected = {k: v for k, v in original.items() if k != "lessonIds"}
                self.assertEqual(source, dict(expected, file="staged.json", workOrderId="W", mode="普通",
                                              basis="同路径回归", counted=original["result"] != "仅读取"))
        self.assertEqual(result["lessons"]["L000002"]["checks"], 1)
        with self.assertRaises(ValueError):
            check_source(self.acceptance, "staged.json", "E1")

    def test_legacy_and_staged_share_order(self):
        """保留旧来源日期和新阶段行，并验证同一工作单跨格式、跨文件仅核查一次。"""
        self.evidence(checkedAt="2025-06-30")
        rows = [self.entry(id="A", stage="提交前", T="a" * 64, H="b" * 64),
                self.entry(id="B", result="跳过"), self.entry(id="C", result="未验证")]
        section = dict(mode="严格", basis="明确要求严格", entries=rows)
        result = self.staged([], lessonChecks=section)
        self.assertEqual(result["warnings"], [])
        lesson = result["lessons"]["L000001"]
        self.assertEqual(lesson["checks"], 1)
        self.assertEqual(lesson["checkSources"][0]["checkedAt"], "2025-06-30")
        self.assertEqual([s["counted"] for s in lesson["checkSources"]], [True, True, False, False])

    def test_invalid_section_or_stage(self):
        """无效章节、重复编号和坏行只产生警告，保留独立有效的未执行项。"""
        for change in (dict(lessonChecks=None), dict(workOrder={}), dict(lessonChecks=dict(mode="普通")),
                       dict(lessonChecks=dict(mode="其他", basis="模拟", entries=[])),
                       dict(lessonChecks=dict(mode="严格", basis="模拟", entries={}))):
            result = self.staged([], **change)
            self.assertIn("staged.json/lessonChecks", result["warnings"][0])
            self.assertIsNone(result["lessons"]["L000001"]["checks"])
        invalid = [None, {}, self.entry(), self.entry()]
        for number, change in enumerate((dict(stage="猜测"), dict(lessonIds=[]), dict(lessonIds=["L999999"]),
                                         dict(lessonIds=["L1"]), dict(result="完成"), dict(action=" "),
                                         dict(T="a" * 7), dict(H="g" * 40), dict(H="0" * 40),
                                         dict(checkedAt="2025-02-29"), dict(checkedAt="20260101"))):
            invalid.append(self.entry(id=f"bad-{number}", **change))
        report = self.staged(invalid + [self.entry(id="ok", result="跳过")])
        self.assertEqual(len(report["warnings"]), len(invalid))
        self.assertEqual(report["lessons"]["L000001"]["checks"], 0)
        self.assertEqual(len(report["lessons"]["L000001"]["checkSources"]), 1)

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
        # 始终取同一条有效证据 A，只复制该行，避免查无此项掩盖重复校验失效。
        duplicate = self.acceptance / "bad.json"
        self.evidence(name=duplicate.name, result="失败")
        data = json.loads(duplicate.read_text(encoding="utf-8"))
        self.assertEqual(check_source(self.acceptance, duplicate.name, "A"), data["evidence"][0])
        data["evidence"].append(data["evidence"][0].copy())
        duplicate.write_text(json.dumps(data), encoding="utf-8")
        for name, reason in (("alias.json", "缺失或不是普通文件"),
                             ("bad.json", "evidence[.]id 缺失或重复"),
                             ("../acceptance/dev.json", "验收目录直属 JSON 文件名"),
                             ("absent.json", "缺失或不是普通文件")):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, reason):
                check_source(self.acceptance, name, "A")
        warnings = statistics(self.docs, self.acceptance)["warnings"]
        self.assertEqual(len(warnings), 2)
        self.assertCountEqual(warnings, ["alias.json 缺失或不是普通文件", "bad.json evidence.id 缺失或重复"])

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
