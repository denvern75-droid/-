import os
import tempfile
import time
import unittest
from pathlib import Path

from folder_assistant.core import apply_plan, build_plan, load_rules, report, undo

RULES = Path(__file__).resolve().parents[1] / "folder_assistant" / "rules.json"


class FolderAssistantTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.inbox, self.dest = root / "다운로드", root / "업무정리"
        self.inbox.mkdir()
        self.rules, self.options = load_rules(RULES)

    def tearDown(self):
        self.tmp.cleanup()

    def touch(self, name, mtime=None):
        p = self.inbox / name
        p.write_text("x", encoding="utf-8")
        if mtime:
            os.utime(p, (mtime, mtime))
        return p

    def plan(self):
        return build_plan(self.inbox, self.dest, self.rules, self.options)

    def test_worklog_by_name_and_month_from_filename(self):
        self.touch("근무기록부_홍길동_2026-06.xlsx")
        self.touch("2026년 7월 근무일지 김영희.hwpx")
        targets = {m.source.name: m.destination.relative_to(self.dest).parent.as_posix() for m in self.plan().moves}
        self.assertEqual(targets["근무기록부_홍길동_2026-06.xlsx"], "매력일자리/근무기록부/2026년 06월/홍길동")
        self.assertEqual(targets["2026년 7월 근무일지 김영희.hwpx"], "매력일자리/근무일지/2026년 07월/김영희")

    def test_month_falls_back_to_modified_date(self):
        t = time.mktime((2026, 3, 15, 12, 0, 0, 0, 0, -1))
        self.touch("협조 요청 공문.pdf", mtime=t)
        (mv,) = self.plan().moves
        self.assertEqual(mv.destination.parent.relative_to(self.dest).as_posix(), "공문/2026년 03월")

    def test_unmatched_and_skipped_files_stay(self):
        self.touch("메모.txt")
        self.touch("다운로드중.pdf.crdownload")
        self.touch("~$근무기록부_홍길동.xlsx")
        plan = self.plan()
        self.assertEqual([p.name for p in plan.unmatched], ["메모.txt"])
        self.assertEqual(len(plan.skipped), 2)
        self.assertEqual(plan.moves, [])

    def test_dry_run_does_not_touch_files(self):
        src = self.touch("근무기록부_홍길동_2026-06.xlsx")
        text = report(self.plan(), self.inbox, self.dest, applied=False)
        self.assertIn("이동 예정: 1건", text)
        self.assertTrue(src.exists())
        self.assertFalse(self.dest.exists())

    def test_apply_never_overwrites_then_undo_restores(self):
        self.touch("근무기록부_홍길동_2026-06.xlsx")
        existing = self.dest / "매력일자리/근무기록부/2026년 06월/홍길동/근무기록부_홍길동_2026-06.xlsx"
        existing.parent.mkdir(parents=True)
        existing.write_text("기존", encoding="utf-8")
        log = self.dest / "기록.csv"
        self.assertEqual(apply_plan(self.plan(), log), 1)
        self.assertEqual(existing.read_text(encoding="utf-8"), "기존")
        self.assertTrue(existing.with_name("근무기록부_홍길동_2026-06 (2).xlsx").exists())
        self.assertEqual(list(self.inbox.iterdir()), [])
        self.assertEqual(undo(log), 1)
        self.assertTrue((self.inbox / "근무기록부_홍길동_2026-06.xlsx").exists())


if __name__ == "__main__":
    unittest.main()
