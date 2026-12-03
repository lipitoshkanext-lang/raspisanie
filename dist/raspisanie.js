/*
 * Виджет «Пары» для Scriptable (iPhone, без Mac и без Xcode).
 *
 * Что делает:
 *   1. Берёт данные: сеть (короткий таймаут) -> локальный кеш -> встроенная копия.
 *      Поэтому виджет рисует пары даже без интернета и никогда не висит чёрным.
 *   2. Сам считает по текущему времени, какая пара идёт сейчас и сколько до конца.
 *   3. Просит iOS перерисовать себя ровно на границе пары (refreshAfterDate).
 *   4. По нажатию открывает полное расписание на сегодня (day.html).
 *
 * Установка: сохранить этот файл в Scriptable как «Расписание», добавить виджет.
 */

/*
 * Ядро расчёта расписания. Один и тот же код работает:
 *   - в Scriptable (виджет на iPhone)
 *   - в браузере (страница дня, превью)
 * Никаких зависимостей и ES-новинок, которые не переваривает JavaScriptCore.
 */
var CORE = (function () {
  var WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  var WEEKDAYS_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
  var MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** '+03:00' -> 180 (минуты) */
  function offsetMinutes(utcOffset) {
    var m = /^([+-])(\d{1,2}):?(\d{2})$/.exec(String(utcOffset || '+00:00').trim());
    if (!m) return 0;
    var sign = m[1] === '-' ? -1 : 1;
    return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
  }

  /**
   * Текущие дата/время в часовом поясе расписания.
   * Считаем через смещение, а не через Intl: в Scriptable это надёжнее,
   * а Москва не переходит на летнее время.
   */
  function nowParts(utcOffset) {
    var off = offsetMinutes(utcOffset);
    var nowMs = Date.now();
    var wall = new Date(nowMs + off * 60000);
    var minutes = wall.getUTCHours() * 60 + wall.getUTCMinutes();
    return {
      y: wall.getUTCFullYear(),
      mo: wall.getUTCMonth() + 1,
      d: wall.getUTCDate(),
      h: wall.getUTCHours(),
      mi: wall.getUTCMinutes(),
      wd: (wall.getUTCDay() + 6) % 7, // 0 = понедельник
      minutes: minutes,
      key: wall.getUTCFullYear() + '-' + pad2(wall.getUTCMonth() + 1) + '-' + pad2(wall.getUTCDate()),
      hhmm: pad2(wall.getUTCHours()) + ':' + pad2(wall.getUTCMinutes())
    };
  }

  function parseHM(s) {
    var p = String(s).split(':');
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function hm(min) {
    return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
  }

  function duration(min) {
    min = Math.max(0, Math.round(min));
    var h = Math.floor(min / 60);
    var m = min % 60;
    if (h && m) return h + ' ч ' + m + ' мин';
    if (h) return h + ' ч';
    return m + ' мин';
  }

  function plural(n, one, few, many) {
    var n10 = n % 10;
    var n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
    return many;
  }

  function dayTitle(parts) {
    return WEEKDAYS[parts.wd] + ' ' + parts.d + ' ' + MONTHS[parts.mo - 1];
  }

  function dayTitleFull(parts) {
    return WEEKDAYS_FULL[parts.wd] + ', ' + parts.d + ' ' + MONTHS[parts.mo - 1];
  }

  function parseKey(key) {
    var p = String(key).split('-');
    var y = parseInt(p[0], 10), mo = parseInt(p[1], 10), d = parseInt(p[2], 10);
    var wd = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7;
    return { y: y, mo: mo, d: d, wd: wd, key: key };
  }

  function shiftKey(key, days) {
    var p = String(key).split('-');
    var t = Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)) + days * 86400000;
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }

  function findDay(data, key) {
    var days = (data && data.days) || [];
    for (var i = 0; i < days.length; i++) {
      if (days[i].date === key) return days[i];
    }
    return null;
  }

  /** Пары выбранного варианта; записи без variant подходят всегда. */
  function lessonsFor(day, variant) {
    var list = (day && day.lessons) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      if (l.variant && variant && String(l.variant) !== String(variant)) continue;
      out.push(l);
    }
    out.sort(function (a, b) {
      var d = parseHM(a.start) - parseHM(b.start);
      return d !== 0 ? d : a.n - b.n;
    });
    return out;
  }

  /** Альтернативные записи на той же паре (другая подгруппа/вариант). */
  function alternativesFor(day, variant) {
    var list = (day && day.lessons) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      if (l.variant && variant && String(l.variant) !== String(variant)) out.push(l);
    }
    return out;
  }

  /**
   * Состояние на момент now (минуты от полуночи):
   * current — идёт сейчас, next — ближайшая впереди, prev — только что закончилась.
   */
  function stateFor(lessons, nowMinutes) {
    var current = null, next = null, prev = null;
    for (var i = 0; i < lessons.length; i++) {
      var l = lessons[i];
      var s = parseHM(l.start), e = parseHM(l.end);
      if (nowMinutes >= s && nowMinutes < e) current = l;
      else if (nowMinutes < s && next === null) next = l;
      if (nowMinutes >= e) prev = l;
    }
    var state = {
      lessons: lessons,
      current: current,
      next: next,
      prev: prev,
      finished: !current && !next,
      progress: 0,
      minutesLeft: 0,
      minutesToNext: 0
    };
    if (current) {
      var cs = parseHM(current.start), ce = parseHM(current.end);
      state.progress = Math.max(0, Math.min(1, (nowMinutes - cs) / (ce - cs)));
      state.minutesLeft = ce - nowMinutes;
    }
    if (next) state.minutesToNext = parseHM(next.start) - nowMinutes;
    return state;
  }

  /** Сколько миллисекунд до ближайшей границы (начало следующей / конец текущей). */
  function msToBoundary(nowMinutes, state) {
    if (nowMinutes === null || nowMinutes === undefined || nowMinutes < 0) return null;
    var target = null;
    if (state.current) target = parseHM(state.current.end);
    if (state.next) {
      var ns = parseHM(state.next.start);
      if (target === null || ns < target) target = ns;
    }
    if (target === null) return null;
    var off = offsetMinutes(state.utcOffset);
    var nowMs = Date.now();
    var wall = new Date(nowMs + off * 60000);
    var midnight = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
    var boundaryMs = midnight + target * 60000;
    var delay = boundaryMs - (nowMs + off * 60000);
    return delay > 0 ? delay : null;
  }

  /** Миллисекунды до первой пары следующего учебного дня (когда сегодня уже всё). */
  function msUntilNextStart(state, data) {
    var days = (data && data.days) || [];
    var off = offsetMinutes(state.utcOffset);
    var nowLocal = Date.now() + off * 60000;
    for (var i = 0; i < days.length; i++) {
      var d = days[i];
      if (d.date <= state.parts.key) continue;
      var ls = lessonsFor(d, state.variant);
      if (!ls.length) continue;
      var p = String(d.date).split('-');
      var targetLocal = Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)) +
        parseHM(ls[0].start) * 60000;
      var delay = targetLocal - nowLocal;
      return delay > 0 ? delay : null;
    }
    return null;
  }

  /** Полная модель для отрисовки: день, состояние, ближайшие события. */
  function build(data, options) {
    options = options || {};
    var offset = (data && data.meta && data.meta.utc_offset) || options.utcOffset || '+03:00';
    var variant = options.variant !== undefined
      ? options.variant
      : (data && data.meta ? data.meta.my_variant : null);

    var now = options.now || nowParts(offset);
    var key = options.date || now.key;
    var day = findDay(data, key);
    var parts = parseKey(key);
    // минуты от полуночи осмысленны только для «сегодня»
    parts.minutes = key === now.key ? now.minutes : -1;
    var lessons = lessonsFor(day, variant);
    var state = stateFor(lessons, now.minutes);
    state.now = now;
    state.utcOffset = offset;
    state.day = day;
    state.parts = parts;
    state.variant = variant;
    state.alternatives = alternativesFor(day, variant);
    state.group = (data && data.meta && data.meta.group) || '';
    state.isToday = key === now.key;
    return state;
  }

  return {
    WEEKDAYS: WEEKDAYS,
    MONTHS: MONTHS,
    pad2: pad2,
    offsetMinutes: offsetMinutes,
    nowParts: nowParts,
    parseHM: parseHM,
    hm: hm,
    duration: duration,
    plural: plural,
    dayTitle: dayTitle,
    dayTitleFull: dayTitleFull,
    parseKey: parseKey,
    shiftKey: shiftKey,
    findDay: findDay,
    lessonsFor: lessonsFor,
    alternativesFor: alternativesFor,
    stateFor: stateFor,
    msToBoundary: msToBoundary,
    msUntilNextStart: msUntilNextStart,
    build: build
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CORE;


const FEED_URL = "https://lipitoshkanext-lang.github.io/raspisanie/schedule.min.json";
const DAY_PAGE = "https://lipitoshkanext-lang.github.io/raspisanie/day.html";
const CACHE_FILE = "raspisanie-cache.json";

/* Встроенная копия расписания на момент сборки: страховка, если сети нет.
   Обновляется командой python src/generate.py. */
const EMBEDDED_FEED = {"generated_at":"2026-12-03T22:39:44+00:00","meta":{"timezone":"Europe/Moscow","utc_offset":"+03:00","group":"К312/2","my_variant":"1"},"today":"2026-12-04","days":[{"date":"2026-12-04","week_no":14,"parity":"even","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю.","variant":"1"},{"n":1,"start":"08:00","end":"09:20","subject":"Основы рос. гос.","type":"лекция","room":"131","teacher":"Капшук А.Ю.","variant":"2"},{"n":2,"start":"09:30","end":"10:50","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И.","variant":"1"},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О.","variant":"2"},{"n":3,"start":"11:10","end":"12:30","subject":"Программирование","type":"практика","room":"106а","teacher":"Макеева Е.Е."},{"n":4,"start":"12:40","end":"14:00","subject":"Алгебра и анг.","type":"практика","room":"133","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-05","week_no":14,"parity":"even","lessons":[{"n":3,"start":"11:10","end":"12:30","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":4,"start":"12:40","end":"14:00","subject":"Основы рос. гос.","type":"практика","room":"150","teacher":"Безрученко Д.А."},{"n":5,"start":"14:10","end":"15:30","subject":"Иностранный язык","type":"практика","teacher":"Семерджиди В.Н."}]},{"date":"2026-12-08","week_no":15,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И."},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"практика","room":"100С","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-09","week_no":15,"parity":"odd","lessons":[{"n":2,"start":"09:30","end":"10:50","subject":"Программирование","type":"практика","room":"105","teacher":"Макеева Е.Е."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю."},{"n":4,"start":"12:40","end":"14:00","subject":"Дискретная мат.","type":"практика","room":"147","teacher":"Костенко К.И."},{"n":5,"start":"14:10","end":"15:30","subject":"Физра (эл.)","type":"лекция","variant":"1"},{"n":5,"start":"14:10","end":"15:30","subject":"Физкультура","type":"лекция","variant":"2"}]},{"date":"2026-12-10","week_no":15,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":2,"start":"09:30","end":"10:50","subject":"Введение в спец.","type":"лаборатория","room":"1076","teacher":"Акиньшина В.А."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю.","variant":"1"},{"n":3,"start":"11:10","end":"12:30","subject":"Введение в спец.","type":"лекция","room":"131","teacher":"Коваленко А.В.","variant":"2"},{"n":4,"start":"12:40","end":"14:00","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю."}]},{"date":"2026-12-11","week_no":15,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю.","variant":"1"},{"n":1,"start":"08:00","end":"09:20","subject":"Основы рос. гос.","type":"лекция","room":"131","teacher":"Капшук А.Ю.","variant":"2"},{"n":2,"start":"09:30","end":"10:50","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И.","variant":"1"},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О.","variant":"2"},{"n":3,"start":"11:10","end":"12:30","subject":"Программирование","type":"практика","room":"106а","teacher":"Макеева Е.Е."},{"n":4,"start":"12:40","end":"14:00","subject":"Алгебра и анг.","type":"практика","room":"133","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-12","week_no":15,"parity":"odd","lessons":[{"n":3,"start":"11:10","end":"12:30","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":4,"start":"12:40","end":"14:00","subject":"Основы рос. гос.","type":"практика","room":"150","teacher":"Безрученко Д.А."},{"n":5,"start":"14:10","end":"15:30","subject":"Иностранный язык","type":"практика","teacher":"Семерджиди В.Н."}]},{"date":"2026-12-15","week_no":16,"parity":"even","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И."},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"практика","room":"100С","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-16","week_no":16,"parity":"even","lessons":[{"n":2,"start":"09:30","end":"10:50","subject":"Программирование","type":"практика","room":"105","teacher":"Макеева Е.Е."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю."},{"n":4,"start":"12:40","end":"14:00","subject":"Дискретная мат.","type":"практика","room":"147","teacher":"Костенко К.И."},{"n":5,"start":"14:10","end":"15:30","subject":"Физра (эл.)","type":"лекция","variant":"1"},{"n":5,"start":"14:10","end":"15:30","subject":"Физкультура","type":"лекция","variant":"2"}]},{"date":"2026-12-17","week_no":16,"parity":"even","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":2,"start":"09:30","end":"10:50","subject":"Введение в спец.","type":"лаборатория","room":"1076","teacher":"Акиньшина В.А."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю.","variant":"1"},{"n":3,"start":"11:10","end":"12:30","subject":"Введение в спец.","type":"лекция","room":"131","teacher":"Коваленко А.В.","variant":"2"},{"n":4,"start":"12:40","end":"14:00","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю."}]},{"date":"2026-12-18","week_no":16,"parity":"even","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю.","variant":"1"},{"n":1,"start":"08:00","end":"09:20","subject":"Основы рос. гос.","type":"лекция","room":"131","teacher":"Капшук А.Ю.","variant":"2"},{"n":2,"start":"09:30","end":"10:50","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И.","variant":"1"},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О.","variant":"2"},{"n":3,"start":"11:10","end":"12:30","subject":"Программирование","type":"практика","room":"106а","teacher":"Макеева Е.Е."},{"n":4,"start":"12:40","end":"14:00","subject":"Алгебра и анг.","type":"практика","room":"133","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-19","week_no":16,"parity":"even","lessons":[{"n":3,"start":"11:10","end":"12:30","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":4,"start":"12:40","end":"14:00","subject":"Основы рос. гос.","type":"практика","room":"150","teacher":"Безрученко Д.А."},{"n":5,"start":"14:10","end":"15:30","subject":"Иностранный язык","type":"практика","teacher":"Семерджиди В.Н."}]},{"date":"2026-12-22","week_no":17,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И."},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"практика","room":"100С","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-23","week_no":17,"parity":"odd","lessons":[{"n":2,"start":"09:30","end":"10:50","subject":"Программирование","type":"практика","room":"105","teacher":"Макеева Е.Е."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю."},{"n":4,"start":"12:40","end":"14:00","subject":"Дискретная мат.","type":"практика","room":"147","teacher":"Костенко К.И."},{"n":5,"start":"14:10","end":"15:30","subject":"Физра (эл.)","type":"лекция","variant":"1"},{"n":5,"start":"14:10","end":"15:30","subject":"Физкультура","type":"лекция","variant":"2"}]},{"date":"2026-12-24","week_no":17,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":2,"start":"09:30","end":"10:50","subject":"Введение в спец.","type":"лаборатория","room":"1076","teacher":"Акиньшина В.А."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"лекция","room":"131","teacher":"Пелипенко Е.Ю.","variant":"1"},{"n":3,"start":"11:10","end":"12:30","subject":"Введение в спец.","type":"лекция","room":"131","teacher":"Коваленко А.В.","variant":"2"},{"n":4,"start":"12:40","end":"14:00","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю."}]},{"date":"2026-12-25","week_no":17,"parity":"odd","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Программирование","type":"лекция","room":"131","teacher":"Добровольская Н.Ю.","variant":"1"},{"n":1,"start":"08:00","end":"09:20","subject":"Основы рос. гос.","type":"лекция","room":"131","teacher":"Капшук А.Ю.","variant":"2"},{"n":2,"start":"09:30","end":"10:50","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И.","variant":"1"},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О.","variant":"2"},{"n":3,"start":"11:10","end":"12:30","subject":"Программирование","type":"практика","room":"106а","teacher":"Макеева Е.Е."},{"n":4,"start":"12:40","end":"14:00","subject":"Алгебра и анг.","type":"практика","room":"133","teacher":"Кобыльская Н.Ю."}]},{"date":"2026-12-26","week_no":17,"parity":"odd","lessons":[{"n":3,"start":"11:10","end":"12:30","subject":"Матан","type":"лаборатория","room":"149","teacher":"Савин В.Н."},{"n":4,"start":"12:40","end":"14:00","subject":"Основы рос. гос.","type":"практика","room":"150","teacher":"Безрученко Д.А."},{"n":5,"start":"14:10","end":"15:30","subject":"Иностранный язык","type":"практика","teacher":"Семерджиди В.Н."}]},{"date":"2026-12-29","week_no":18,"parity":"even","lessons":[{"n":1,"start":"08:00","end":"09:20","subject":"Дискретная мат.","type":"лекция","room":"131","teacher":"Костенко К.И."},{"n":2,"start":"09:30","end":"10:50","subject":"Матан","type":"лекция","room":"131","teacher":"Чубырь Н.О."},{"n":3,"start":"11:10","end":"12:30","subject":"Алгебра и анг.","type":"практика","room":"100С","teacher":"Кобыльская Н.Ю."}]}]};

const ACCENT = new Color("#0A84FF");
const ACCENT_SOFT = new Color("#6CB2FF");
const MUTED = new Color("#8B93A7");
const TEXT = new Color("#F2F4F8");
const WARN = new Color("#FFB340");

// ------------------------------------------------------------ данные

/* FileManager.local() быстрее iCloud и не требует синхронизации:
   в виджете у скрипта всего несколько секунд. */
function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
}

function readCache() {
  try {
    const fm = FileManager.local();
    const path = cachePath();
    if (!fm.fileExists(path)) return null;
    const data = JSON.parse(fm.readString(path));
    return data && data.days ? data : null;
  } catch (e) {
    return null;
  }
}

function writeCache(data) {
  try {
    const fm = FileManager.local();
    fm.writeString(cachePath(), JSON.stringify(data));
  } catch (e) {
    /* кеш — не критично */
  }
}

function embeddedData() {
  return EMBEDDED_FEED && EMBEDDED_FEED.days && EMBEDDED_FEED.days.length ? EMBEDDED_FEED : null;
}

/**
 * Цепочка источников. Возвращает { data, source, error, ms }.
 * timeoutInterval намеренно короткий: iOS отбирает виджет раньше,
 * чем сработает длинный таймаут, и экран остаётся чёрным.
 */
async function loadData() {
  const started = Date.now();

  if (FEED_URL) {
    try {
      const req = new Request(FEED_URL);
      req.timeoutInterval = 4;
      req.headers = { "Cache-Control": "no-cache" };
      const data = await req.loadJSON();
      if (data && data.days && data.days.length) {
        writeCache(data);
        return { data: data, source: "net", ms: Date.now() - started };
      }
      throw new Error("пустой фид");
    } catch (e) {
      const cached = readCache();
      if (cached) return { data: cached, source: "cache", error: e, ms: Date.now() - started };
      const embedded = embeddedData();
      if (embedded) return { data: embedded, source: "embedded", error: e, ms: Date.now() - started };
      return { data: null, source: "none", error: e, ms: Date.now() - started };
    }
  }

  const cached = readCache();
  if (cached) return { data: cached, source: "cache", ms: Date.now() - started };
  const embedded = embeddedData();
  if (embedded) return { data: embedded, source: "embedded", ms: Date.now() - started };
  return { data: null, source: "none", ms: Date.now() - started };
}

function sourceLabel(source) {
  if (source === "net") return "сеть";
  if (source === "cache") return "кеш";
  if (source === "embedded") return "встроенная копия";
  return "нет данных";
}

function nextDayWithLessons(data, fromKey) {
  const days = (data && data.days) || [];
  for (let i = 0; i < days.length; i++) {
    if (days[i].date > fromKey && days[i].lessons && days[i].lessons.length) return days[i];
  }
  return null;
}

// ------------------------------------------------------------ отрисовка

function text(container, value, size, color, weight) {
  const t = container.addText(String(value));
  t.font = weight === "bold"
    ? Font.boldSystemFont(size)
    : weight === "medium"
      ? Font.mediumSystemFont(size)
      : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit(1);
  t.minimumScaleFactor = 0.75;
  return t;
}

function progressBar(width, height, fraction) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const radius = height / 2;
  const bg = new Path();
  bg.addRoundedRect(new Rect(0, 0, width, height), radius, radius);
  ctx.setFillColor(new Color("#2C3242", 1));
  ctx.addPath(bg);
  ctx.fillPath();

  const filled = Math.max(height, Math.round(width * Math.max(0, Math.min(1, fraction))));
  const fg = new Path();
  fg.addRoundedRect(new Rect(0, 0, filled, height), radius, radius);
  ctx.setFillColor(ACCENT);
  ctx.addPath(fg);
  ctx.fillPath();

  return ctx.getImage();
}

function subjectLine(lesson) {
  const parts = [lesson.subject];
  if (lesson.room) parts.push("ауд. " + lesson.room);
  return parts.join(" · ");
}

function statusLine(state) {
  if (state.current) {
    const left = CORE.duration(state.minutesLeft);
    return { text: "до " + state.current.end + " · осталось " + left, color: ACCENT_SOFT };
  }
  if (state.next) {
    const mins = state.minutesToNext;
    return {
      text: "через " + CORE.duration(mins) + " · " + state.next.start,
      color: MUTED,
    };
  }
  if (state.prev) return { text: "на сегодня всё", color: MUTED };
  return { text: "пар нет", color: MUTED };
}

function emptyDay(stack, state, data, compact) {
  const nextDay = nextDayWithLessons(data, state.parts.key);
  text(stack, "Пар нет", compact ? 15 : 17, TEXT, "bold");
  if (nextDay) {
    const parts = CORE.parseKey(nextDay.date);
    const count = CORE.lessonsFor(nextDay, state.variant).length;
    text(
      stack,
      CORE.dayTitle(parts) + " · " + count + " " + CORE.plural(count, "пара", "пары", "пар"),
      compact ? 11 : 12,
      MUTED
    );
    const first = CORE.lessonsFor(nextDay, state.variant)[0];
    if (first && !compact) text(stack, first.start + " · " + first.subject, 12, ACCENT_SOFT);
  } else {
    text(stack, "впереди пусто", compact ? 11 : 12, MUTED);
  }
}

function buildSmall(widget, state, data) {
  widget.setPadding(12, 14, 12, 14);

  text(widget, CORE.dayTitle(state.parts), 11, MUTED, "medium");
  widget.addSpacer(4);

  if (state.current) {
    text(widget, state.current.n + " пара", 11, ACCENT, "bold");
    widget.addSpacer(1);
    text(widget, state.current.subject, 16, TEXT, "bold");
    widget.addSpacer(2);
    text(widget, "до " + state.current.end, 12, ACCENT_SOFT, "medium");
  } else if (state.next) {
    text(widget, "Сейчас нет", 11, MUTED, "bold");
    widget.addSpacer(1);
    text(widget, state.next.subject, 15, TEXT, "bold");
    widget.addSpacer(2);
    text(widget, state.next.start + " · " + state.next.n + " пара", 12, ACCENT_SOFT, "medium");
  } else {
    emptyDay(widget, state, data, true);
  }

  widget.addSpacer();
  if (state.current) {
    const img = progressBar(120, 4, state.progress);
    const bar = widget.addImage(img);
    bar.imageSize = new Size(120, 4);
    bar.leftAlignImage();
  }
}

function buildMedium(widget, state, data) {
  widget.setPadding(14, 16, 14, 16);

  const head = widget.addStack();
  head.layoutHorizontally();
  head.centerAlignContent();
  text(head, CORE.dayTitle(state.parts), 12, MUTED, "medium");
  head.addSpacer();
  if (state.group) text(head, state.group, 11, MUTED);

  widget.addSpacer(8);

  if (state.current) {
    const line = widget.addStack();
    line.layoutHorizontally();
    line.centerAlignContent();
    text(line, state.current.n + " пара", 12, ACCENT, "bold");
    line.addSpacer(6);
    text(line, state.current.subject, 19, TEXT, "bold");

    widget.addSpacer(3);
    const meta = [state.current.type, state.current.room ? "ауд. " + state.current.room : ""]
      .filter(Boolean)
      .join(" · ");
    const sub = widget.addStack();
    sub.layoutHorizontally();
    text(sub, state.current.start + "–" + state.current.end, 13, ACCENT_SOFT, "medium");
    sub.addSpacer(6);
    if (meta) text(sub, meta, 12, MUTED);

    widget.addSpacer(6);
    const img = progressBar(240, 4, state.progress);
    const bar = widget.addImage(img);
    bar.imageSize = new Size(240, 4);
    bar.leftAlignImage();

    widget.addSpacer(4);
    const st = statusLine(state);
    text(widget, st.text, 11, st.color);
  } else if (state.next) {
    text(widget, "Сейчас пары нет", 13, MUTED, "medium");
    widget.addSpacer(4);
    const line = widget.addStack();
    line.layoutHorizontally();
    line.centerAlignContent();
    text(line, state.next.n + " пара", 12, ACCENT, "bold");
    line.addSpacer(6);
    text(line, state.next.subject, 18, TEXT, "bold");
    widget.addSpacer(3);
    const meta = [
      "в " + state.next.start,
      state.next.type,
      state.next.room ? "ауд. " + state.next.room : "",
    ]
      .filter(Boolean)
      .join(" · ");
    text(widget, meta, 12, MUTED);
    widget.addSpacer(4);
    text(widget, statusLine(state).text, 11, ACCENT_SOFT);
  } else {
    emptyDay(widget, state, data, false);
  }

  widget.addSpacer();
}

function buildLarge(widget, state, data) {
  widget.setPadding(16, 16, 14, 16);

  const head = widget.addStack();
  head.layoutHorizontally();
  head.centerAlignContent();
  text(head, CORE.dayTitleFull(state.parts), 14, TEXT, "bold");
  head.addSpacer();
  if (state.group) text(head, state.group, 11, MUTED);
  widget.addSpacer(10);

  const lessons = state.lessons;
  if (!lessons.length) {
    emptyDay(widget, state, data, false);
  }

  for (let i = 0; i < lessons.length; i++) {
    const l = lessons[i];
    const isCurrent = !!state.current && state.current.n === l.n && state.current.start === l.start;
    const isPast = !isCurrent && CORE.parseHM(l.end) <= state.parts.minutes;

    const row = widget.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();

    const badge = row.addStack();
    badge.size = new Size(20, 20);
    badge.cornerRadius = 6;
    badge.backgroundColor = isCurrent ? ACCENT : new Color("#252B3A", 1);
    badge.centerAlignContent();
    text(badge, String(l.n), 11, isCurrent ? new Color("#FFFFFF", 1) : MUTED, "bold");

    row.addSpacer(8);

    const body = row.addStack();
    body.layoutVertically();
    const name = text(body, l.subject, 14, isCurrent ? TEXT : isPast ? MUTED : TEXT, isCurrent ? "bold" : "regular");
    if (l.flags && l.flags.length) name.textColor = WARN;
    const meta = [l.type, l.room ? "ауд. " + l.room : ""].filter(Boolean).join(" · ");
    if (meta) text(body, meta, 10.5, MUTED);

    row.addSpacer();
    const times = row.addStack();
    times.layoutVertically();
    const t1 = times.addText(l.start);
    t1.font = Font.mediumMonospacedSystemFont(11);
    t1.textColor = isCurrent ? ACCENT_SOFT : MUTED;
    t1.rightAlignText();
    const t2 = times.addText(l.end);
    t2.font = Font.systemMonospacedFont(11);
    t2.textColor = MUTED;
    t2.rightAlignText();

    widget.addSpacer(7);
  }

  widget.addSpacer();
  if (state.current) {
    const img = progressBar(280, 4, state.progress);
    const bar = widget.addImage(img);
    bar.imageSize = new Size(280, 4);
    bar.leftAlignImage();
    widget.addSpacer(4);
  }
  text(widget, state.current ? statusLine(state).text : "нажми — всё расписание на сегодня", 10.5, MUTED);
}

// ------------------------------------------------------------ сборка

function fatalWidget(message) {
  const w = new ListWidget();
  const g = new LinearGradient();
  g.locations = [0, 1];
  g.colors = [new Color("#1B1F2A", 1), new Color("#0D1017", 1)];
  w.backgroundGradient = g;
  w.setPadding(14, 16, 14, 16);
  w.addSpacer();
  const t = w.addText("Пары");
  t.font = Font.boldSystemFont(14);
  t.textColor = TEXT;
  w.addSpacer(4);
  const s = w.addText(String(message).slice(0, 120));
  s.font = Font.systemFont(10);
  s.textColor = MUTED;
  w.addSpacer();
  w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
  return w;
}

async function main() {
  const loaded = await loadData();
  const data = loaded.data;
  const error = loaded.error;

  const widget = new ListWidget();
  const gradient = new LinearGradient();
  gradient.locations = [0, 1];
  gradient.colors = [new Color("#1B1F2A", 1), new Color("#0D1017", 1)];
  widget.backgroundGradient = gradient;
  widget.url = DAY_PAGE || undefined;

  if (!data) {
    widget.setPadding(14, 16, 14, 16);
    text(widget, "Нет данных", 15, TEXT, "bold");
    widget.addSpacer(4);
    text(widget, error ? String(error.message || error) : "проверь FEED_URL", 11, MUTED);
    widget.addSpacer();
    text(widget, "нажми, чтобы открыть расписание", 10, MUTED);
  } else {
    const state = CORE.build(data);
    state.offline = loaded.source !== "net";
    const family = config.widgetFamily || "medium";

    if (family === "small") buildSmall(widget, state, data);
    else if (family === "large") buildLarge(widget, state, data);
    else buildMedium(widget, state, data);

    // Перерисовка ровно на границе пары — виджет «сам» переключается по времени.
    let delayMs = CORE.msToBoundary(state.parts.minutes, state);
    if (!delayMs) delayMs = CORE.msUntilNextStart(state, data);
    if (!delayMs) delayMs = 30 * 60000;
    // +5 c, чтобы не попасть ровно в границу; не чаще минуты и не реже 3 часов
    delayMs = Math.min(Math.max(delayMs + 5000, 60000), 3 * 3600000);
    widget.refreshAfterDate = new Date(Date.now() + delayMs);
  }

  if (config.runsInWidget) {
    Script.setWidget(widget);
  } else {
    // Запуск из приложения Scriptable: превью + меню.
    const menu = new Alert();
    menu.title = "Пары";
    menu.message =
      "Данные: " + sourceLabel(loaded.source) + " (" + loaded.ms + " мс)" +
      (error ? "\nСеть: " + String(error.message || error) : "");
    menu.addAction("Показать виджет (средний)");
    menu.addAction("Показать виджет (большой)");
    menu.addAction("Показать виджет (маленький)");
    menu.addAction("Открыть расписание на сегодня");
    menu.addCancelAction("Отмена");
    const choice = await menu.present();

    if (choice === 0) await widget.presentMedium();
    else if (choice === 1) await widget.presentLarge();
    else if (choice === 2) await widget.presentSmall();
    else if (choice === 3 && DAY_PAGE) Safari.open(DAY_PAGE);
  }
  Script.complete();
}

/* В виджете любое исключение = чёрный квадрат на домашнем экране.
   Поэтому ловим всё и в худшем случае рисуем заглушку с текстом ошибки. */
if (config.runsInWidget) {
  main().catch((e) => {
    try {
      Script.setWidget(fatalWidget(e && e.message ? e.message : e));
    } catch (e2) {
      /* совсем плохо — пусть iOS покажет своё */
    }
    Script.complete();
  });
} else {
  main().catch(async (e) => {
    const a = new Alert();
    a.title = "Ошибка";
    a.message = String((e && e.stack) || (e && e.message) || e);
    a.addAction("OK");
    await a.present();
    Script.complete();
  });
}
