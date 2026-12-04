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

//{{CORE}}

const FEED_URL = "{{FEED_URL}}";
const DAY_PAGE = "{{DAY_PAGE}}";
const CACHE_FILE = "raspisanie-cache.json";

/* Встроенная копия расписания на момент сборки: страховка, если сети нет.
   Обновляется командой python src/generate.py. */
const EMBEDDED_FEED = /*{{EMBEDDED}}*/null;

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
  // В Scriptable lineLimit и minimumScaleFactor — свойства, а не методы.
  t.lineLimit = 1;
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
