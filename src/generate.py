#!/usr/bin/env python3
"""Сборка фида пар: config/schedule.json -> public/* и dist/raspisanie.js.

Без внешних зависимостей (только стандартная библиотека).

    python src/generate.py            # собрать всё
    python src/generate.py --check    # собрать + проверить, код возврата 1 при проблемах
    python src/generate.py --from 2026-12-01 --to 2026-12-14
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
WEEKDAY_RU = {
    "mon": "Пн", "tue": "Вт", "wed": "Ср", "thu": "Чт",
    "fri": "Пт", "sat": "Сб", "sun": "Вс",
}
PARITIES = {"odd", "even", "any"}


# ---------------------------------------------------------------- утилиты

def esc(text: str) -> str:
    """Экранирование текста в ICS (RFC 5545, 3.3.11)."""
    return (
        str(text)
        .replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def esc_html(text: str) -> str:
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def fold(line: str, limit: int = 75) -> str:
    """Свёртка строки по 75 октетов UTF-8 (продолжение начинается с пробела)."""
    chunks: list[str] = []
    cur = ""
    cap = limit
    for ch in line:
        if len((cur + ch).encode("utf-8")) > cap:
            chunks.append(cur)
            cur = ch
            cap = limit - 1
        else:
            cur += ch
    chunks.append(cur)
    return "\r\n ".join(chunks)


def parse_date(s: str) -> date:
    return date.fromisoformat(s)


def parse_time(s: str) -> time:
    h, m = s.split(":")[:2]
    return time(int(h), int(m))


def local_today(tz_name: str) -> date:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo(tz_name)).date()
    except Exception:
        print(f"[warn] не удалось получить время {tz_name}, беру системную дату", file=sys.stderr)
        return date.today()


def lesson_label(subject: dict) -> str:
    return subject.get("short") or subject.get("name") or "—"


def room_label(room: str) -> str:
    """'410' -> 'ауд. 410'; 'акт. зал' -> 'акт. зал'."""
    room = (room or "").strip()
    if not room:
        return ""
    return f"ауд. {room}" if room[0].isdigit() else room


# ---------------------------------------------------------------- модель

def build_lessons(cfg: dict) -> list[dict]:
    """Разворачивает конфиг в занятия по конкретным датам."""
    meta = cfg["meta"]
    grid = {int(k): v for k, v in cfg["grid"].items()}
    subjects = cfg.get("subjects", {})
    weekdays = cfg.get("weekdays", {})
    my_subgroup = meta.get("my_subgroup")

    start = parse_date(meta["semester_start"])
    end = parse_date(meta["semester_end"])
    week_base = start - timedelta(days=start.weekday())  # понедельник первой недели
    anchor_odd = meta.get("parity_anchor", "odd") == "odd"

    holidays = {parse_date(x) for x in cfg.get("holidays", [])}
    cancels = {(parse_date(c["date"]), int(c["n"])) for c in cfg.get("cancellations", [])}

    repls: list[dict] = []
    for r in cfg.get("replacements", []):
        repls.append({
            "date": parse_date(r["date"]),
            "n": int(r["n"]),
            "variant": (str(r["variant"]) if r.get("variant") not in (None, "") else None),
            "data": r,
        })

    # базовое расписание: (день недели, номер пары) -> записи
    base: dict[tuple[int, int], list[dict]] = {}
    for key, lessons in weekdays.items():
        if key not in WEEKDAY_KEYS:
            raise ValueError(f"неизвестный день недели: {key}")
        wd = WEEKDAY_KEYS.index(key)
        for ls in lessons:
            base.setdefault((wd, int(ls["n"])), []).append(ls)

    used_repls: set[int] = set()
    out: list[dict] = []

    day = start
    while day <= end:
        if day in holidays or day.weekday() == 6:
            day += timedelta(days=1)
            continue

        week_no = (day - week_base).days // 7 + 1
        is_odd = (week_no % 2 == 1) == anchor_odd
        parity = "odd" if is_odd else "even"

        # (n, variant) -> занятие
        slots: dict[tuple[int, str], dict] = {}

        for (wd, n), items in base.items():
            if wd != day.weekday():
                continue
            for ls in items:
                if (day, n) in cancels:
                    continue
                ls_parity = ls.get("parity", "any")
                if ls_parity not in PARITIES:
                    raise ValueError(f"неизвестная чётность '{ls_parity}' у пары {n}")
                if ls_parity not in ("any", parity):
                    continue
                subs = ls.get("subgroups")
                if subs and my_subgroup is not None and str(my_subgroup) not in [str(s) for s in subs]:
                    continue
                if n not in grid:
                    raise ValueError(f"{day} пара {n}: нет в сетке звонков")

                variant = str(ls.get("variant") or "")
                if (n, variant) in slots:
                    raise ValueError(
                        f"{day} пара {n} вариант '{variant}': две записи на одно место "
                        f"({slots[(n, variant)]['subject']} / {lesson_label(subjects.get(ls['subject'], {}))}). "
                        "Разведи их полем variant."
                    )

                gs, ge = grid[n]
                subject = subjects.get(ls["subject"], {"name": ls["subject"]})
                slots[(n, variant)] = {
                    "n": n,
                    "start": ls.get("start") or gs,
                    "end": ls.get("end") or ge,
                    "subject": lesson_label(subject),
                    "subject_full": subject.get("name", ls["subject"]),
                    "type": ls.get("type", ""),
                    "room": ls.get("room", ""),
                    "teacher": ls.get("teacher", ""),
                    "variant": variant,
                    "subgroup": str(my_subgroup) if subs else "",
                    "flags": [],
                    "note": "",
                }

        # замены поверх базы
        for idx, r in enumerate(repls):
            if r["date"] != day or (day, r["n"]) in cancels:
                continue
            n = r["n"]
            if n not in grid:
                raise ValueError(f"замена ссылается на пару {n}, которой нет в сетке")

            targets = [k for k in slots if k[0] == n and (r["variant"] is None or k[1] == r["variant"])]
            if not targets:
                if r["variant"] is not None or any(k[0] == n for k in slots):
                    continue  # замена не для нашего варианта
                targets = [(n, "")]

            for key in targets:
                cur = slots.get(key, {})
                subj_key = r["data"].get("subject")
                subject = subjects.get(subj_key, {"name": subj_key}) if subj_key else None
                slots[key] = {
                    "n": n,
                    "start": r["data"].get("start") or cur.get("start") or grid[n][0],
                    "end": r["data"].get("end") or cur.get("end") or grid[n][1],
                    "subject": lesson_label(subject) if subject else cur.get("subject", "—"),
                    "subject_full": (subject.get("name") if subject else cur.get("subject_full", "")),
                    "type": r["data"].get("type") or cur.get("type", ""),
                    "room": r["data"].get("room", cur.get("room", "")),
                    "teacher": r["data"].get("teacher", cur.get("teacher", "")),
                    "variant": key[1],
                    "subgroup": cur.get("subgroup", ""),
                    "flags": sorted(set(cur.get("flags", [])) | {"замена"}),
                    "note": r["data"].get("note", ""),
                }
                used_repls.add(idx)

        if slots:
            out.append({
                "date": day,
                "week_no": week_no,
                "parity": parity,
                "lessons": [slots[k] for k in sorted(slots, key=lambda k: (k[0], k[1]))],
            })

        day += timedelta(days=1)

    for idx, r in enumerate(repls):
        if idx not in used_repls:
            print(
                f"[warn] замена {r['date']} пара {r['n']}: не применилась "
                "(праздник, отмена или другой вариант)",
                file=sys.stderr,
            )

    return out


def pick_variant(lessons: list[dict], variant) -> list[dict]:
    if variant in (None, "", "all"):
        return lessons
    return [l for l in lessons if not l["variant"] or str(l["variant"]) == str(variant)]


# ---------------------------------------------------------------- ICS

def render_ics(cfg: dict, days: list[dict], dtstamp: str) -> str:
    meta = cfg["meta"]
    tzname = meta["timezone"]
    calname = meta.get("calendar_name", "Пары")
    variant = meta.get("my_variant")
    offset = meta.get("utc_offset", "+03:00")

    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//raspisaniee//RU",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{esc(calname)}",
        f"X-WR-TIMEZONE:{tzname}",
        "X-WR-CALDESC:Расписание пар",
        "X-PUBLISHED-TTL:PT1H",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "BEGIN:VTIMEZONE",
        f"TZID:{tzname}",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        f"TZOFFSETFROM:{offset.replace(':', '')}",
        f"TZOFFSETTO:{offset.replace(':', '')}",
        "TZNAME:MSK",
        "END:STANDARD",
        "END:VTIMEZONE",
    ]

    for day in days:
        d = day["date"]
        dstr = d.strftime("%Y%m%d")
        for ls in pick_variant(day["lessons"], variant):
            start = datetime.combine(d, parse_time(ls["start"]))
            end = datetime.combine(d, parse_time(ls["end"]))
            if end <= start:
                raise ValueError(f"{d}: конец пары {ls['n']} раньше начала")

            summary = f"{ls['n']} пара · {ls['subject']}"
            if "замена" in ls["flags"]:
                summary += " (замена)"
            desc_parts = [p for p in (ls["type"], ls["teacher"], ls["note"]) if p]

            uid = f"{dstr}-{ls['n']}"
            if ls["variant"]:
                uid += f"-v{ls['variant']}"

            lines.extend([
                "BEGIN:VEVENT",
                f"UID:{uid}@raspisaniee",
                f"DTSTAMP:{dtstamp}",
                f"DTSTART;TZID={tzname}:{start.strftime('%Y%m%dT%H%M%S')}",
                f"DTEND;TZID={tzname}:{end.strftime('%Y%m%dT%H%M%S')}",
                f"SUMMARY:{esc(summary)}",
                f"LOCATION:{esc(room_label(ls['room']))}",
                f"DESCRIPTION:{esc(' · '.join(desc_parts))}" if desc_parts else "DESCRIPTION:",
                "CATEGORIES:Пары",
                "STATUS:CONFIRMED",
                "SEQUENCE:0",
                "TRANSP:OPAQUE",
                "END:VEVENT",
            ])

    lines.append("END:VCALENDAR")
    return "\r\n".join(fold(line) for line in lines) + "\r\n"


# ---------------------------------------------------------------- JSON

def render_json(cfg: dict, days: list[dict], today: date) -> str:
    meta = cfg["meta"]
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "meta": {
            "timezone": meta["timezone"],
            "utc_offset": meta.get("utc_offset", "+03:00"),
            "group": meta.get("group", ""),
            "calendar_name": meta.get("calendar_name", "Пары"),
            "my_variant": meta.get("my_variant"),
            "semester_start": meta["semester_start"],
            "semester_end": meta["semester_end"],
        },
        "today": today.isoformat(),
        "days": [
            {
                "date": day["date"].isoformat(),
                "weekday": WEEKDAY_KEYS[day["date"].weekday()],
                "weekday_ru": WEEKDAY_RU[WEEKDAY_KEYS[day["date"].weekday()]],
                "week_no": day["week_no"],
                "parity": day["parity"],
                "lessons": day["lessons"],
            }
            for day in days
        ],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)


def render_preview(days: list[dict], today: date, limit_days: int = 6) -> str:
    out = [f"Расписание · сформировано {datetime.now().strftime('%d.%m.%Y %H:%M')}", ""]
    shown = 0
    for day in days:
        if day["date"] < today:
            continue
        if shown >= limit_days:
            break
        shown += 1
        mark = "  ← сегодня" if day["date"] == today else ""
        out.append(
            f"{WEEKDAY_RU[WEEKDAY_KEYS[day['date'].weekday()]]} "
            f"{day['date'].strftime('%d.%m.%Y')} · неделя {day['week_no']} · "
            f"{'числитель' if day['parity'] == 'odd' else 'знаменатель'}{mark}"
        )
        for ls in day["lessons"]:
            room = room_label(ls["room"]) or "—"
            extra = f" [{', '.join(ls['flags'])}]" if ls["flags"] else ""
            var = f" (вар. {ls['variant']})" if ls["variant"] else ""
            out.append(
                f"   {ls['n']}  {ls['start']}–{ls['end']}  {ls['subject']:<18} "
                f"{ls['type']:<13} {room}{var}{extra}"
            )
        out.append("")
    if shown == 0:
        out.append("(впереди пар нет — семестр закончился)")
    return "\n".join(out)


# ---------------------------------------------------------------- сборка веба

def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def build_day_page(cfg: dict) -> str:
    core = read(ROOT / "src" / "widget" / "core.js")
    template = read(ROOT / "src" / "web" / "day.html")
    return (
        template
        .replace("/*{{CORE}}*/", core)
        .replace("{{GROUP}}", esc_html(cfg["meta"].get("group", "")))
    )


def build_preview_page(cfg: dict, days: list[dict], today: date) -> str:
    core = read(ROOT / "src" / "widget" / "core.js")
    template = read(ROOT / "src" / "web" / "preview.html")
    snapshot = {
        "meta": {
            "group": cfg["meta"].get("group", ""),
            "utc_offset": cfg["meta"].get("utc_offset", "+03:00"),
            "my_variant": cfg["meta"].get("my_variant"),
        },
        "days": [
            {
                "date": d["date"].isoformat(),
                "week_no": d["week_no"],
                "parity": d["parity"],
                "lessons": d["lessons"],
            }
            for d in days
        ],
    }
    return (
        template
        .replace("/*{{CORE}}*/", core)
        .replace("/*{{DATA}}*/", json.dumps(snapshot, ensure_ascii=False))
    )


def build_embedded_feed(cfg: dict, days: list[dict], today: date, horizon: int = 21) -> dict:
    """Компактная копия расписания для виджета.

    Виджету нужны только ближайшие дни и минимум полей: полный фид весит ~170 КБ,
    а такой огрызок — единицы килобайт. Он же уходит в сеть как schedule.min.json
    и встраивается в скрипт как страховка на случай, если сети нет.
    """
    meta = cfg["meta"]
    out_days = []
    for day in days:
        if day["date"] < today:
            continue
        if len(out_days) >= horizon:
            break
        out_days.append({
            "date": day["date"].isoformat(),
            "week_no": day["week_no"],
            "parity": day["parity"],
            "lessons": [
                {k: ls[k] for k in ("n", "start", "end", "subject", "type", "room",
                                    "teacher", "variant", "flags")
                 if ls.get(k) not in ("", None, [])}
                for ls in day["lessons"]
            ],
        })
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "meta": {
            "timezone": meta["timezone"],
            "utc_offset": meta.get("utc_offset", "+03:00"),
            "group": meta.get("group", ""),
            "my_variant": meta.get("my_variant"),
        },
        "today": today.isoformat(),
        "days": out_days,
    }


def build_widget_script(cfg: dict, embedded: dict) -> tuple[str, list[str]]:
    """Склеивает ядро, шаблон виджета и встроенную копию фида в один файл для Scriptable."""
    core = read(ROOT / "src" / "widget" / "core.js")
    template = read(ROOT / "src" / "widget" / "widget.js")
    notes: list[str] = []

    feed_url = (cfg["meta"].get("feed_url") or "").strip()
    day_page = ""
    if feed_url:
        base = feed_url.rsplit("/", 1)[0]
        day_page = base + "/day.html"
        # виджету — компактная версия: 176 КБ не успевают скачаться за отведённое время
        feed_url = base + "/schedule.min.json"
    else:
        notes.append(
            "FEED_URL пустой: впиши адрес фида в config/schedule.json -> meta.feed_url "
            "и пересобери, иначе виджет будет жить только на встроенной копии"
        )

    # Встроенная копия: страховка от «чёрного виджета», когда сеть недоступна
    # или iOS обрывает скрипт раньше ответа GitHub.
    embedded_literal = json.dumps(embedded, ensure_ascii=False, separators=(",", ":"))

    script = (
        template
        .replace("//{{CORE}}", core)
        .replace("/*{{EMBEDDED}}*/null", embedded_literal)
        .replace("{{FEED_URL}}", feed_url)
        .replace("{{DAY_PAGE}}", day_page)
    )
    return script, notes


# ---------------------------------------------------------------- проверка

def verify(ics_text: str) -> list[str]:
    problems: list[str] = []
    raw = ics_text.encode("utf-8")

    if raw.startswith(b"\xef\xbb\xbf"):
        problems.append("есть BOM — некоторые клиенты ломаются")
    if b"\r\n" not in raw:
        problems.append("нет CRLF-переводов строк")
    if b"\n" in raw.replace(b"\r\n", b""):
        problems.append("есть одиночные LF вместо CRLF")

    for i, line in enumerate(ics_text.split("\r\n"), 1):
        if len(line.encode("utf-8")) > 75:
            problems.append(f"строка {i} длиннее 75 октетов")

    lines = [ln.strip() for ln in ics_text.split("\r\n") if ln.strip()]
    begins = sum(1 for ln in lines if ln.startswith("BEGIN:"))
    ends = sum(1 for ln in lines if ln.startswith("END:"))
    if begins != ends:
        problems.append(f"BEGIN ({begins}) != END ({ends})")

    uids: list[str] = []
    depth = 0
    cur: dict[str, str] = {}
    for ln in lines:
        if ln == "BEGIN:VEVENT":
            depth, cur = 1, {}
        elif ln == "END:VEVENT":
            depth = 0
            for req in ("UID", "DTSTAMP", "DTSTART", "SUMMARY"):
                if req not in cur:
                    problems.append(f"в событии нет {req}")
            uids.append(cur.get("UID", ""))
        elif depth and ":" in ln:
            key = ln.split(":", 1)[0].split(";")[0]
            cur.setdefault(key, ln.split(":", 1)[1])

    if not uids:
        problems.append("нет ни одного события")
    if len(uids) != len(set(uids)):
        problems.append("дублируются UID (календарь покажет задвоения)")
    return problems


def verify_assets(day_html: str, widget_js: str) -> list[str]:
    problems: list[str] = []
    for name, text, marker in (
        ("day.html", day_html, "{{CORE}}"),
        ("widget", widget_js, "{{CORE}}"),
    ):
        if marker in text:
            problems.append(f"{name}: не подставилось ядро")
    if "var CORE" not in day_html:
        problems.append("day.html: ядро не встроено")
    if "var CORE" not in widget_js:
        problems.append("widget: ядро не встроено")
    for name, text in (("day.html", day_html), ("widget", widget_js)):
        for leftover in ("{{FEED_URL}}", "{{DAY_PAGE}}", "{{GROUP}}", "{{EMBEDDED}}"):
            if leftover in text:
                problems.append(f"{name}: остался плейсхолдер {leftover}")
    if "const EMBEDDED_FEED = null" in widget_js:
        problems.append("widget: не встроена копия расписания (виджет будет чёрным без сети)")
    return problems


# ---------------------------------------------------------------- main

def main() -> int:
    ap = argparse.ArgumentParser(description="Сборка расписания: .ics, json, страница дня, виджет")
    ap.add_argument("--config", default=str(ROOT / "config" / "schedule.json"))
    ap.add_argument("--out", default=str(ROOT / "public"))
    ap.add_argument("--dist", default=str(ROOT / "dist"))
    ap.add_argument("--from", dest="date_from", default=None, help="YYYY-MM-DD")
    ap.add_argument("--to", dest="date_to", default=None, help="YYYY-MM-DD")
    ap.add_argument("--check", action="store_true", help="код возврата 1 при проблемах")
    args = ap.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    tz = cfg["meta"]["timezone"]
    today = local_today(tz)

    days = build_lessons(cfg)
    if args.date_from or args.date_to:
        lo = parse_date(args.date_from) if args.date_from else date.min
        hi = parse_date(args.date_to) if args.date_to else date.max
        days = [d for d in days if lo <= d["date"] <= hi]

    dtstamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    ics_text = render_ics(cfg, days, dtstamp)

    out_dir = Path(args.out)
    dist_dir = Path(args.dist)
    out_dir.mkdir(parents=True, exist_ok=True)
    dist_dir.mkdir(parents=True, exist_ok=True)

    day_html = build_day_page(cfg)
    preview_html = build_preview_page(cfg, days, today)
    feed_json = render_json(cfg, days, today)
    embedded = build_embedded_feed(cfg, days, today)
    widget_js, notes = build_widget_script(cfg, embedded)

    (out_dir / "schedule.ics").write_text(ics_text, encoding="utf-8", newline="")
    (out_dir / "schedule.json").write_text(feed_json, encoding="utf-8")
    (out_dir / "schedule.min.json").write_text(
        json.dumps(embedded, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (out_dir / "preview.txt").write_text(render_preview(days, today), encoding="utf-8")
    (out_dir / "preview.html").write_text(preview_html, encoding="utf-8")
    (out_dir / "day.html").write_text(day_html, encoding="utf-8")
    (dist_dir / "raspisanie.js").write_text(widget_js, encoding="utf-8", newline="\n")

    problems = verify(ics_text) + verify_assets(day_html, widget_js)
    events = ics_text.count("BEGIN:VEVENT")

    print(f"событий в .ics: {events}, дней с парами: {len(days)}")
    print("public/: schedule.ics, schedule.json, schedule.min.json, day.html, preview.html, preview.txt")
    print(f"dist/:   raspisanie.js ({len(widget_js)} символов) — файл для Scriptable")
    for note in notes:
        print(f"[!] {note}")

    if problems:
        print("\nПРОБЛЕМЫ:")
        for p in problems:
            print("  -", p)
        return 1 if args.check else 0

    print("проверка: ок")
    print()
    print(render_preview(days, today, limit_days=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
