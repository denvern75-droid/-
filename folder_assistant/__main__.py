"""폴더 비서 실행 진입점.

  python -m folder_assistant "C:\\Users\\나\\Downloads" "D:\\업무정리"            → 미리보기
  python -m folder_assistant "C:\\Users\\나\\Downloads" "D:\\업무정리" --apply    → 실제 이동
  python -m folder_assistant "C:\\Users\\나\\Downloads" "D:\\업무정리" --watch 60 → 60초마다 자동 정리
  python -m folder_assistant --undo "D:\\업무정리\\폴더비서_이동기록.csv"         → 되돌리기
"""
import argparse
import sys
import time
from pathlib import Path

from .core import apply_plan, build_plan, load_rules, report, undo

DEFAULT_RULES = Path(__file__).with_name("rules.json")
LOG_NAME = "폴더비서_이동기록.csv"


def main() -> None:
    parser = argparse.ArgumentParser(prog="folder_assistant", description="규칙대로 파일을 정리하는 폴더 비서")
    parser.add_argument("inbox", nargs="?", help="정리할 폴더 (예: 다운로드)")
    parser.add_argument("dest", nargs="?", help="정리된 파일을 모을 폴더")
    parser.add_argument("--rules", default=str(DEFAULT_RULES), help="규칙 파일 경로")
    parser.add_argument("--apply", action="store_true", help="실제로 이동함 (생략 시 미리보기)")
    parser.add_argument("--watch", type=int, metavar="초", help="지정한 간격마다 반복 정리 (--apply 포함)")
    parser.add_argument("--report", help="결과 보고서를 저장할 .md 경로")
    parser.add_argument("--undo", metavar="이동기록.csv", help="이동 기록대로 원위치")
    args = parser.parse_args()

    if args.undo:
        print(f"원위치 완료: {undo(Path(args.undo))}건")
        return
    if not (args.inbox and args.dest):
        parser.error("정리할 폴더와 정리 위치를 함께 입력 바람")

    inbox, dest = Path(args.inbox), Path(args.dest)
    if not inbox.is_dir():
        sys.exit(f"[오류] 폴더가 없음: {inbox}")
    rules, options = load_rules(Path(args.rules))
    log = dest / LOG_NAME

    def run_once(apply: bool) -> str:
        plan = build_plan(inbox, dest, rules, options)
        if apply and plan.moves:
            dest.mkdir(parents=True, exist_ok=True)
            apply_plan(plan, log)
        return report(plan, inbox, dest, apply)

    if args.watch:
        print(f"{args.watch}초마다 자동 정리 중임. 종료: Ctrl+C")
        while True:
            text = run_once(apply=True)
            if "이동 완료: 0건" not in text:
                print(text, "\n")
            time.sleep(args.watch)

    text = run_once(args.apply)
    print(text)
    if args.report:
        Path(args.report).write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
