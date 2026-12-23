"""폴더 비서 핵심 로직 — 규칙 판정, 미리보기 계획, 실행, 되돌리기.

원칙
- 기본은 미리보기(Dry Run)이며 파일을 건드리지 않음
- 실행 시에도 삭제·덮어쓰기 없음 (같은 이름이 있으면 '(2)' 붙임)
- 실행 내역을 CSV로 남겨 언제든 되돌릴 수 있음
"""
import csv
import datetime as dt
import json
import re
import shutil
from dataclasses import dataclass
from pathlib import Path

LOG_FIELDS = ["시각", "원래위치", "옮긴위치", "규칙"]


@dataclass(frozen=True)
class Rule:
    name: str
    target: str
    extensions: tuple[str, ...] = ()
    pattern: re.Pattern | None = None


@dataclass(frozen=True)
class Move:
    source: Path
    destination: Path
    rule: str


@dataclass
class Plan:
    moves: list[Move]
    unmatched: list[Path]
    skipped: list[Path]


def load_rules(path: Path) -> tuple[list[Rule], dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    rules = []
    for r in data["rules"]:
        rules.append(Rule(
            name=r["name"],
            target=r["target"],
            extensions=tuple(e.lower() for e in r.get("extensions", [])),
            pattern=re.compile(r["pattern"]) if r.get("pattern") else None,
        ))
    return rules, data


def _fields_for(file: Path, match: re.Match | None) -> dict:
    modified = dt.datetime.fromtimestamp(file.stat().st_mtime)
    fields = {"year": f"{modified.year}", "month": f"{modified.month:02d}", "name": file.stem}
    if match:
        fields.update({k: v for k, v in match.groupdict().items() if v})
    # 파일명에 연월(2026-06, 202606, 2026년 6월)이 있으면 수정일보다 우선함
    ym = re.search(r"(20\d{2})\s*[-._년]?\s*(\d{1,2})\s*월?", file.stem)
    if ym and 1 <= int(ym.group(2)) <= 12:
        fields["year"], fields["month"] = ym.group(1), f"{int(ym.group(2)):02d}"
    return fields


def match_rule(file: Path, rules: list[Rule]) -> tuple[Rule, dict] | None:
    for rule in rules:
        if rule.extensions and file.suffix.lower() not in rule.extensions:
            continue
        m = None
        if rule.pattern:
            m = rule.pattern.search(file.stem)
            if not m:
                continue
        return rule, _fields_for(file, m)
    return None


def _free_path(path: Path, taken: set[Path]) -> Path:
    candidate, n = path, 2
    while candidate.exists() or candidate in taken:
        candidate = path.with_name(f"{path.stem} ({n}){path.suffix}")
        n += 1
    return candidate


def build_plan(inbox: Path, dest_root: Path, rules: list[Rule], options: dict) -> Plan:
    skip_names = {s.lower() for s in options.get("skip_names", [])}
    partial = tuple(s.lower() for s in options.get("skip_partial_downloads", []))
    plan = Plan([], [], [])
    taken: set[Path] = set()
    for file in sorted(p for p in Path(inbox).iterdir() if p.is_file()):
        if file.name.lower() in skip_names or file.name.lower().endswith(partial) or file.name.startswith("~$"):
            plan.skipped.append(file)
            continue
        hit = match_rule(file, rules)
        if not hit:
            plan.unmatched.append(file)
            continue
        rule, fields = hit
        try:
            folder = rule.target.format(**fields)
        except KeyError:
            plan.unmatched.append(file)
            continue
        dest = _free_path(Path(dest_root) / folder / file.name, taken)
        taken.add(dest)
        plan.moves.append(Move(file, dest, rule.name))
    return plan


def apply_plan(plan: Plan, log_path: Path) -> int:
    log_path = Path(log_path)
    new_log = not log_path.exists()
    done = 0
    with log_path.open("a", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        if new_log:
            writer.writerow(LOG_FIELDS)
        for mv in plan.moves:
            if not mv.source.exists():
                continue
            dest = _free_path(mv.destination, set())
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(mv.source), str(dest))
            writer.writerow([dt.datetime.now().isoformat(timespec="seconds"), mv.source, dest, mv.rule])
            done += 1
    return done


def undo(log_path: Path) -> int:
    log_path = Path(log_path)
    with log_path.open(encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    restored = 0
    for row in reversed(rows):
        moved, original = Path(row["옮긴위치"]), Path(row["원래위치"])
        if moved.exists() and not original.exists():
            original.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(moved), str(original))
            restored += 1
    log_path.rename(log_path.with_suffix(".되돌림완료.csv"))
    return restored


def report(plan: Plan, inbox: Path, dest_root: Path, applied: bool) -> str:
    title = "실행 결과" if applied else "미리보기(실제 이동 없음)"
    lines = [
        f"# 폴더 비서 {title}",
        "",
        f"- 대상 폴더: {inbox}",
        f"- 정리 위치: {dest_root}",
        f"- 이동 {'완료' if applied else '예정'}: {len(plan.moves)}건 / 규칙 미해당: {len(plan.unmatched)}건 / 제외: {len(plan.skipped)}건",
        "",
    ]
    if plan.moves:
        lines += ["## 이동 목록", "", "| 파일 | 규칙 | 옮길 위치 |", "|---|---|---|"]
        for mv in plan.moves:
            rel = mv.destination.relative_to(dest_root)
            lines.append(f"| {mv.source.name} | {mv.rule} | {rel.parent} |")
        lines.append("")
    if plan.unmatched:
        lines += ["## 규칙 미해당 (그대로 둠)", ""] + [f"- {p.name}" for p in plan.unmatched] + [""]
    if not applied and plan.moves:
        lines.append("※ 실제로 옮기려면 같은 명령에 --apply 를 붙여 다시 실행함")
    return "\n".join(lines)
