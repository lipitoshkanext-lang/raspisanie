"""Проверки генератора: python -m unittest discover -s tests -v"""
from __future__ import annotations

import json
import sys
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import generate  # noqa: E402


def cfg(**over) -> dict:
    base = {
        "meta": {
            "timezone": "Europe/Moscow",
            "calendar_name": "Пары",
            "semester_start": "2026-08-31",
            "semester_end": "2026-09-13",
            "parity_anchor": "odd",
            "my_subgroup": "1",
        },
        "grid": {"1": ["10:00", "10:50"], "2": ["11:40", "12:30"]},
        "subjects": {"m": {"name": "Математический анализ", "short": "Матан"}},
        "weekdays": {"thu": [{"n": 2, "subject": "m", "room": "410"}]},
        "replacements": [],
        "cancellations": [],
        "holidays": [],
    }
    base.update(over)
    return base


class TestParity(unittest.TestCase):
    def test_odd_week_has_lesson_even_does_not(self):
        c = cfg()
        c["weekdays"]["thu"][0]["parity"] = "odd"
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertIn(date(2026, 9, 3), days)       # неделя 1 — числитель
        self.assertNotIn(date(2026, 9, 10), days)   # неделя 2 — знаменатель

    def test_even_parity(self):
        c = cfg()
        c["weekdays"]["thu"][0]["parity"] = "even"
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertNotIn(date(2026, 9, 3), days)
        self.assertIn(date(2026, 9, 10), days)

    def test_anchor_even_flips_weeks(self):
        c = cfg()
        c["meta"]["parity_anchor"] = "even"
        c["weekdays"]["thu"][0]["parity"] = "odd"
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertNotIn(date(2026, 9, 3), days)
        self.assertIn(date(2026, 9, 10), days)


class TestFilters(unittest.TestCase):
    def test_subgroup_filter(self):
        c = cfg()
        c["weekdays"]["thu"].append({"n": 1, "subject": "m", "subgroups": ["2"]})
        lessons = generate.build_lessons(c)[0]["lessons"]
        self.assertEqual([ls["n"] for ls in lessons], [2])

    def test_cancellation_removes_lesson(self):
        c = cfg()
        c["cancellations"] = [{"date": "2026-09-03", "n": 2}]
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertNotIn(date(2026, 9, 3), days)

    def test_holiday_is_empty(self):
        c = cfg()
        c["holidays"] = ["2026-09-03"]
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertNotIn(date(2026, 9, 3), days)

    def test_sunday_never_has_lessons(self):
        c = cfg()
        c["weekdays"]["sun"] = [{"n": 2, "subject": "m"}]
        days = generate.build_lessons(c)
        self.assertFalse([d for d in days if d["date"].weekday() == 6])


class TestReplacement(unittest.TestCase):
    def test_replacement_overrides_room_and_marks_flag(self):
        c = cfg()
        c["replacements"] = [{"date": "2026-09-03", "n": 2, "room": "401", "start": "12:00"}]
        day = generate.build_lessons(c)[0]
        ls = day["lessons"][0]
        self.assertEqual(ls["room"], "401")
        self.assertEqual(ls["start"], "12:00")
        self.assertIn("замена", ls["flags"])

    def test_replacement_can_add_lesson_to_empty_day(self):
        c = cfg()
        c["replacements"] = [{"date": "2026-09-04", "n": 1, "subject": "m", "room": "202"}]
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertEqual(len(days[date(2026, 9, 4)]["lessons"]), 1)

    def test_cancellation_wins_over_replacement(self):
        c = cfg()
        c["replacements"] = [{"date": "2026-09-03", "n": 2, "room": "401"}]
        c["cancellations"] = [{"date": "2026-09-03", "n": 2}]
        days = {d["date"]: d for d in generate.build_lessons(c)}
        self.assertNotIn(date(2026, 9, 3), days)


class TestIcs(unittest.TestCase):
    def render(self, c=None) -> str:
        c = c or cfg()
        days = generate.build_lessons(c)
        return generate.render_ics(c, days, "20260901T000000Z")

    def test_no_problems(self):
        self.assertEqual(generate.verify(self.render()), [])

    def test_crlf_only(self):
        raw = self.render().encode("utf-8")
        self.assertEqual(raw.count(b"\n"), raw.count(b"\r\n"))

    def test_escaping(self):
        c = cfg()
        c["subjects"]["m"]["short"] = "Матан, часть 2; спец"
        ics = self.render(c)
        self.assertIn("Матан\\, часть 2\\; спец", ics)

    def test_timezone_defined(self):
        ics = self.render()
        self.assertIn("BEGIN:VTIMEZONE", ics)
        self.assertIn("TZID:Europe/Moscow", ics)
        self.assertNotIn("TZID:Europe/Moscow:2026", ics)

    def test_stable_uids(self):
        ics = self.render()
        self.assertIn("UID:20260903-2@raspisaniee", ics)

    def test_line_folding_utf8(self):
        c = cfg()
        c["subjects"]["m"]["short"] = "Очень длинное название предмета для проверки свёртки строк"
        ics = self.render(c)
        self.assertEqual(generate.verify(ics), [])
        self.assertIn("\r\n ", ics)


class TestVariants(unittest.TestCase):
    def test_two_variants_on_same_slot_both_kept(self):
        c = cfg()
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "room": "410", "variant": "1"},
            {"n": 2, "subject": "m", "room": "411", "variant": "2"},
        ]
        lessons = generate.build_lessons(c)[0]["lessons"]
        self.assertEqual([ls["room"] for ls in lessons], ["410", "411"])

    def test_duplicate_slot_without_variant_is_error(self):
        c = cfg()
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "room": "410"},
            {"n": 2, "subject": "m", "room": "411"},
        ]
        with self.assertRaises(ValueError):
            generate.build_lessons(c)

    def test_ics_keeps_only_selected_variant(self):
        c = cfg()
        c["meta"]["my_variant"] = "1"
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "room": "410", "variant": "1"},
            {"n": 2, "subject": "m", "room": "411", "variant": "2"},
        ]
        days = generate.build_lessons(c)
        ics = generate.render_ics(c, days, "20260901T000000Z")
        self.assertIn("ауд. 410", ics)
        self.assertNotIn("ауд. 411", ics)
        self.assertEqual(ics.count("BEGIN:VEVENT"), 2)  # по одному на каждую неделю семестра

    def test_ics_uid_includes_variant(self):
        c = cfg()
        c["meta"]["my_variant"] = "all"
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "variant": "1"},
            {"n": 2, "subject": "m", "variant": "2"},
        ]
        days = generate.build_lessons(c)
        ics = generate.render_ics(c, days, "20260901T000000Z")
        self.assertIn("UID:20260903-2-v1@raspisaniee", ics)
        self.assertIn("UID:20260903-2-v2@raspisaniee", ics)
        self.assertEqual(generate.verify(ics), [])


class TestParityDoubles(unittest.TestCase):
    """Двойные записи на одной паре делятся по неделям: числитель / знаменатель."""

    def make(self, **meta):
        c = cfg()
        c["meta"].update(meta)
        c["meta"]["semester_end"] = "2026-09-24"
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "room": "410", "parity": "odd"},
            {"n": 2, "subject": "m", "room": "411", "parity": "even"},
        ]
        return c

    def test_odd_week_shows_only_odd_entry(self):
        days = {d["date"]: d for d in generate.build_lessons(self.make())}
        lessons = days[date(2026, 9, 3)]["lessons"]  # неделя 1 — числитель
        self.assertEqual(len(lessons), 1)
        self.assertEqual(lessons[0]["room"], "410")

    def test_even_week_shows_only_even_entry(self):
        days = {d["date"]: d for d in generate.build_lessons(self.make())}
        lessons = days[date(2026, 9, 10)]["lessons"]  # неделя 2 — знаменатель
        self.assertEqual(len(lessons), 1)
        self.assertEqual(lessons[0]["room"], "411")

    def test_no_day_has_both_entries(self):
        for day in generate.build_lessons(self.make()):
            rooms = [ls["room"] for ls in day["lessons"]]
            self.assertEqual(len(rooms), len(set(rooms)), f"{day['date']}: две пары на одном месте")

    def test_two_any_entries_still_error(self):
        c = self.make()
        c["weekdays"]["thu"] = [
            {"n": 2, "subject": "m", "room": "410"},
            {"n": 2, "subject": "m", "room": "411"},
        ]
        with self.assertRaises(ValueError):
            generate.build_lessons(c)


class TestWeeks(unittest.TestCase):
    def test_week_numbering_starts_from_monday_of_start_week(self):
        c = cfg()
        c["meta"]["semester_start"] = "2026-09-02"  # среда
        c["meta"]["semester_end"] = "2026-09-16"
        days = {d["date"]: d for d in generate.build_lessons(c)}
        # 3 сентября — та же неделя, что и 2 сентября => неделя 1
        self.assertEqual(days[date(2026, 9, 3)]["week_no"], 1)
        self.assertEqual(days[date(2026, 9, 10)]["week_no"], 2)


class TestAssets(unittest.TestCase):
    def test_day_page_and_widget_are_assembled(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = generate.build_lessons(c)
        embedded = generate.build_embedded_feed(c, days, date(2026, 12, 3))
        day_html = generate.build_day_page(c)
        widget_js, notes = generate.build_widget_script(c, embedded)
        self.assertIn("var CORE", day_html)
        self.assertIn("var CORE", widget_js)
        self.assertNotIn("{{CORE}}", day_html)
        self.assertNotIn("{{CORE}}", widget_js)
        self.assertEqual(generate.verify_assets(day_html, widget_js), [])
        if not c["meta"].get("feed_url"):
            self.assertTrue(notes, "пустой feed_url должен давать предупреждение")

    def test_widget_uses_compact_feed_and_has_embedded_copy(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = generate.build_lessons(c)
        embedded = generate.build_embedded_feed(c, days, date(2026, 12, 3))
        widget_js, _ = generate.build_widget_script(c, embedded)

        # виджет не должен качать полный 170-килобайтный фид
        self.assertIn("schedule.min.json", widget_js)
        # и должен уметь работать без сети
        self.assertNotIn("const EMBEDDED_FEED = null", widget_js)
        self.assertIn('"days":', widget_js.replace(" ", ""))

        # встроенная копия ограничена горизонтом и не тянет лишние поля
        self.assertLessEqual(len(embedded["days"]), 21)
        self.assertTrue(embedded["days"])
        for day in embedded["days"]:
            for lesson in day["lessons"]:
                self.assertNotIn("subject_full", lesson)
                self.assertNotIn("note", lesson)
                self.assertNotIn("subgroup", lesson)

    def test_embedded_feed_is_compact(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = generate.build_lessons(c)
        embedded = generate.build_embedded_feed(c, days, date(2026, 12, 3))
        size = len(json.dumps(embedded, ensure_ascii=False, separators=(",", ":")))
        self.assertLess(size, 20000, f"встроенная копия слишком большая: {size} байт")

    def test_preview_page_embeds_snapshot(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = generate.build_lessons(c)
        page = generate.build_preview_page(c, days, date(2026, 12, 3))
        self.assertIn("var DATA =", page)
        self.assertNotIn("{{DATA}}", page)
        self.assertIn("var CORE", page)


class TestShippedConfig(unittest.TestCase):
    def test_real_config_generates_clean_ics(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = generate.build_lessons(c)
        self.assertTrue(days)
        ics = generate.render_ics(c, days, "20260901T000000Z")
        self.assertEqual(generate.verify(ics), [])
        self.assertGreater(ics.count("BEGIN:VEVENT"), 0)

    def test_grid_covers_all_lesson_numbers(self):
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        grid = {int(k) for k in c["grid"]}
        for day, lessons in c["weekdays"].items():
            for ls in lessons:
                self.assertIn(ls["n"], grid, f"{day}: пары {ls['n']} нет в сетке")
                self.assertIn(ls["subject"], c["subjects"], f"{day}: неизвестный предмет")

    def test_shipped_config_has_no_duplicate_slots(self):
        """В расписании К312/2 двойные записи должны быть разведены по чётности недели."""
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        seen = {}
        for day, lessons in c["weekdays"].items():
            for ls in lessons:
                key = (day, ls["n"], ls.get("parity", "any"))
                self.assertNotIn(key, seen, f"{day} пара {ls['n']}: дубль без разведения по неделям")
                seen[key] = ls["subject"]

    def test_shipped_config_matches_current_week(self):
        """4 декабря 2026 — пятница недели 14 (знаменатель): должны быть пары знаменателя."""
        c = json.loads((ROOT / "config" / "schedule.json").read_text(encoding="utf-8"))
        days = {d["date"]: d for d in generate.build_lessons(c)}
        friday = days[date(2026, 12, 4)]
        self.assertEqual(friday["parity"], "even")
        subjects = {ls["n"]: ls["subject"] for ls in friday["lessons"]}
        self.assertEqual(subjects[1], "Основы рос. гос.")   # нижняя запись — знаменатель
        self.assertEqual(subjects[2], "Матан")
        self.assertEqual(subjects[3], "Программирование")
        self.assertEqual(subjects[4], "Алгебра и анг.")


if __name__ == "__main__":
    unittest.main()
