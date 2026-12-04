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
   *
   * nowMinutes === null означает «это не сегодня»: тогда никакая пара не может
   * быть текущей или следующей — иначе при листании дней всё подсвечивалось бы
   * как «сейчас».
   */
  function stateFor(lessons, nowMinutes) {
    var hasNow = nowMinutes !== null && nowMinutes !== undefined && nowMinutes >= 0;
    var current = null, next = null, prev = null;
    if (hasNow) {
      for (var i = 0; i < lessons.length; i++) {
        var l = lessons[i];
        var s = parseHM(l.start), e = parseHM(l.end);
        if (nowMinutes >= s && nowMinutes < e) current = l;
        else if (nowMinutes < s && next === null) next = l;
        if (nowMinutes >= e) prev = l;
      }
    }
    var state = {
      lessons: lessons,
      current: current,
      next: next,
      prev: prev,
      hasNow: hasNow,
      finished: hasNow && !current && !next,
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
    // «сейчас» существует только для сегодняшнего дня: иначе при листании
    // на завтрашний день любая пара подсвечивалась бы как идущая.
    var isToday = key === now.key;
    parts.minutes = isToday ? now.minutes : -1;
    var lessons = lessonsFor(day, variant);
    var state = stateFor(lessons, isToday ? now.minutes : null);
    state.now = now;
    state.utcOffset = offset;
    state.day = day;
    state.parts = parts;
    state.variant = variant;
    state.alternatives = alternativesFor(day, variant);
    state.group = (data && data.meta && data.meta.group) || '';
    state.isToday = isToday;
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
