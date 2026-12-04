/**
 * Прогон сгенерированного виджета в Node с моком API Scriptable.
 * Ловит опечатки и обращения к несуществующим полям до установки на iPhone.
 *
 *   node tests/widget_smoke.js            # проверить три размера
 *   node tests/widget_smoke.js --dump     # ещё и напечатать дерево текста
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const DUMP = process.argv.includes("--dump");

// ---------------------------------------------------------------- мок Scriptable

class Node2 {
  constructor() {
    this.children = [];
    this.text = null;
    this.image = null;
  }
  addText(t) {
    const c = new Node2();
    c.text = String(t);
    this.children.push(c);
    return c;
  }
  addStack() {
    const c = new Node2();
    this.children.push(c);
    return c;
  }
  addImage(img) {
    const c = new Node2();
    c.image = img;
    this.children.push(c);
    return c;
  }
  addSpacer(n) {
    const c = new Node2();
    c.text = null;
    this.children.push(c);
    return c;
  }
  setPadding(...args) {
    if (args.some((a) => typeof a !== "number" || Number.isNaN(a))) {
      throw new Error("setPadding получил не число: " + JSON.stringify(args));
    }
    this.padding = args;
  }
  layoutHorizontally() {
    this.layout = "h";
  }
  layoutVertically() {
    this.layout = "v";
  }
  centerAlignContent() {
    this.center = true;
  }
  leftAlignImage() {}
  rightAlignText() {
    this.right = true;
  }
  // ВАЖНО: lineLimit и minimumScaleFactor в Scriptable — свойства, а не методы.
  // Здесь они намеренно НЕ объявлены: вызов t.lineLimit(1) должен падать,
  // как падал на реальном iPhone.
  set size(v) {
    this._size = v;
  }
  get size() {
    return this._size;
  }
}

function makeWidget() {
  const w = new Node2();
  w.refreshAfterDate = null;
  w.url = null;
  w.setPadding = Node2.prototype.setPadding;
  w.presentSmall = async () => {};
  w.presentMedium = async () => {};
  w.presentLarge = async () => {};
  return w;
}
function textOf(node, out = []) {
  if (node.text) out.push(node.text);
  for (const c of node.children) textOf(c, out);
  return out;
}

// ---------------------------------------------------------------- среда

function makeContext(family, feed) {
  const script = {
    setWidget: (w) => {
      script.widget = w;
    },
    complete: () => {},
  };

  const ctx = {
    console,
    Date,
    JSON,
    Math,
    parseInt,
    parseFloat,
    String,
    Number,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    isNaN,
    setTimeout,
    clearTimeout,
    Promise,
    decodeURIComponent,
    encodeURIComponent,

    Color: class {
      constructor(hex, alpha) {
        this.hex = hex;
        this.alpha = alpha;
      }
    },
    Font: {
      systemFont: (s) => ({ s }),
      boldSystemFont: (s) => ({ s, bold: true }),
      mediumSystemFont: (s) => ({ s }),
      systemMonospacedFont: (s) => ({ s, mono: true }),
      mediumMonospacedSystemFont: (s) => ({ s, mono: true }),
    },
    Size: class {
      constructor(w, h) {
        if (Number.isNaN(w) || Number.isNaN(h)) throw new Error("Size(NaN)");
        this.width = w;
        this.height = h;
      }
    },
    Rect: class {
      constructor(x, y, w, h) {
        this.x = x;
        this.y = y;
        this.width = w;
        this.height = h;
      }
    },
    Point: class {},
    Path: class {
      addRoundedRect() {}
    },
    DrawContext: class {
      constructor() {
        this.size = null;
      }
      setFillColor() {}
      addPath() {}
      fillPath() {}
      getImage() {
        return { mock: true };
      }
    },
    ListWidget: makeWidget,
    LinearGradient: class {
      constructor() {
        this.locations = [];
        this.colors = [];
      }
    },
    Request: class {
      constructor(url) {
        this.url = url;
      }
      async loadJSON() {
        if (feed === null) throw new Error("нет сети");
        return JSON.parse(JSON.stringify(feed));
      }
      async loadString() {
        return "";
      }
    },
    FileManager: {
      iCloud: () => ({
        documentsDirectory: () => "/tmp",
        joinPath: (a, b) => path.join(a, b),
        fileExists: () => false,
        readString: () => "",
        writeString: () => {},
      }),
    },
    Alert: class {
      constructor() {
        this.actions = [];
      }
      addAction(a) {
        this.actions.push(a);
      }
      addCancelAction(a) {
        this.actions.push(a);
      }
      async present() {
        return this.actions.length - 1;
      }
    },
    Safari: { open: () => {} },
    Script: script,
    config: { widgetFamily: family, runsInWidget: true },
  };
  ctx.globalThis = ctx;
  return { ctx, script };
}

// ---------------------------------------------------------------- запуск

function run(family, feed) {
  let src = fs.readFileSync(path.join(ROOT, "dist", "raspisanie.js"), "utf8");
  // В репозитории feed_url пустой (каждый вписывает свой) — подменяем на тестовый,
  // чтобы проверить логику виджета, а не конфиг.
  if (/const FEED_URL = "";/.test(src)) {
    src = src.replace('const FEED_URL = "";', 'const FEED_URL = "https://example.test/schedule.json";');
  }
  const { ctx, script } = makeContext(family, feed);
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: "raspisanie.js" });
  return script;
}

(async () => {
  const feed = JSON.parse(fs.readFileSync(path.join(ROOT, "public", "schedule.json"), "utf8"));
  const realNow = Date.now;

  // 3 декабря 2026 (четверг, неделя 14 = знаменатель), 11:20 МСК — идёт 3 пара.
  // По знаменателю это «Введение в специальность» (Коваленко), а не «Алгебра»:
  // двойные записи делятся по неделям, а не по подгруппам.
  const FIXED = Date.UTC(2026, 11, 3, 8, 20, 0);

  const cases = [
    { family: "small", now: FIXED, expect: ["Введение в спец."] },
    { family: "medium", now: FIXED, expect: ["Введение в спец.", "11:10–12:30"] },
    { family: "large", now: FIXED, expect: ["Введение в спец.", "Программирование"] },
    { family: "medium", now: Date.UTC(2026, 11, 3, 6, 0, 0), expect: ["Матан"] }, // 09:00 — 1 пара
    { family: "medium", now: Date.UTC(2026, 11, 3, 6, 25, 0), expect: ["через"] }, // 09:25 — перерыв
    { family: "medium", now: Date.UTC(2026, 11, 5, 15, 0, 0), expect: ["Пар нет"] }, // суббота вечер
  ];

  let failed = 0;
  for (const c of cases) {
    Date.now = () => c.now;
    let script;
    try {
      script = run(c.family, feed);
      await new Promise((r) => setTimeout(r, 0));
    } catch (e) {
      console.log(`FAIL ${c.family}: ${e.message}`);
      failed++;
      continue;
    }
    const texts = textOf(script.widget || new Node2());
    const joined = texts.join(" | ");
    const missing = c.expect.filter((e) => !joined.includes(e));
    const refresh = script.widget && script.widget.refreshAfterDate;
    const okRefresh = refresh instanceof Date && refresh.getTime() > c.now;

    if (missing.length || !okRefresh) {
      failed++;
      console.log(`FAIL ${c.family} @ ${new Date(c.now).toISOString()}`);
      if (missing.length) console.log("  нет текста:", missing.join(", "), "\n  есть:", joined);
      if (!okRefresh) console.log("  refreshAfterDate не задан или в прошлом:", refresh);
    } else {
      console.log(`ok   ${c.family} @ ${new Date(c.now).toISOString()} -> ${joined.slice(0, 90)}`);
    }

    if (DUMP) console.log("   ", texts);
  }

  // Вторая неделя (числитель) должна давать другой предмет на той же паре.
  Date.now = () => Date.UTC(2026, 11, 10, 8, 20, 0); // 10 декабря, четверг, неделя 15
  try {
    const script = run("medium", feed);
    await new Promise((r) => setTimeout(r, 0));
    const joined = textOf(script.widget || new Node2()).join(" | ");
    if (!joined.includes("Алгебра и анг.")) {
      failed++;
      console.log("FAIL числитель: ожидалась «Алгебра и анг.», есть:", joined);
    } else {
      console.log("ok   числитель @ 10.12 11:20 ->", joined.slice(0, 80));
    }
  } catch (e) {
    failed++;
    console.log("FAIL числитель:", e.message);
  }

  // Листание на другой день не должно давать «идёт сейчас».
  try {
    const CORE = require(path.join(ROOT, "src", "widget", "core.js"));
    const now = {
      key: "2026-12-03", minutes: 11 * 60 + 20, wd: 3, d: 3, mo: 12, y: 2026,
    };
    const future = CORE.build(feed, { now: now, date: "2026-12-04" });
    const past = CORE.build(feed, { now: now, date: "2026-12-02" });
    const today = CORE.build(feed, { now: now, date: "2026-12-03" });

    const problems = [];
    if (future.current || future.next) problems.push("будущий день показывает текущую/следующую пару");
    if (past.current || past.next) problems.push("прошлый день показывает текущую/следующую пару");
    if (future.isToday !== false) problems.push("isToday неверен для будущего");
    if (today.isToday !== true) problems.push("isToday неверен для сегодня");
    if (!today.current) problems.push("сегодня не определилась текущая пара");
    if (future.parts.minutes !== -1) problems.push("у будущего дня не сброшены минуты");

    if (problems.length) {
      failed++;
      console.log("FAIL листание дней:", problems.join("; "));
    } else {
      console.log("ok   листание дней: «сейчас» только для сегодня");
    }
  } catch (e) {
    failed++;
    console.log("FAIL листание дней:", e.message);
  }

  // без сети: должен молча уйти на встроенную копию и всё равно нарисовать расписание
  Date.now = () => FIXED;
  try {
    const script = run("medium", null);
    await new Promise((r) => setTimeout(r, 0));
    const texts = textOf(script.widget || new Node2()).join(" | ");
    const black = !texts.trim();
    const gaveUp = texts.includes("Нет данных");
    if (black || gaveUp) {
      failed++;
      console.log(`FAIL offline: чёрный=${black} сдался=${gaveUp}, текст:`, texts);
    } else {
      console.log("ok   offline (встроенная копия) ->", texts);
    }
  } catch (e) {
    failed++;
    console.log("FAIL offline:", e.message);
  }

  // битый фид и отсутствие кеша: скрипт не должен падать, только показать ошибку
  Date.now = () => FIXED;
  try {
    const script = run("medium", { days: null });
    await new Promise((r) => setTimeout(r, 0));
    const texts = textOf(script.widget || new Node2()).join(" | ");
    if (!texts.trim()) {
      failed++;
      console.log("FAIL broken feed: виджет пустой");
    } else {
      console.log("ok   broken feed ->", texts);
    }
  } catch (e) {
    failed++;
    console.log("FAIL broken feed:", e.message);
  }

  Date.now = realNow;
  console.log(failed ? `\n${failed} проверок упало` : "\nвсе проверки виджета прошли");
  process.exit(failed ? 1 : 0);
})();
