/**
 * Cloudflare Worker: отдаёт schedule.ics с правильным Content-Type.
 *
 * Зачем: GitHub Pages/raw отдают .ics как text/plain или application/octet-stream,
 * а iOS Calendar при подписке ожидает text/calendar. Воркер проксирует файл
 * и выставляет заголовки. Заодно кеширует ответ на 5 минут.
 *
 * Деплой:
 *   npm i -g wrangler
 *   wrangler deploy worker/worker.js --name raspisanie --var UPSTREAM:https://<user>.github.io/<repo>/schedule.ics
 */

export default {
  async fetch(request, env) {
    const upstream = env.UPSTREAM;
    if (!upstream) {
      return new Response("UPSTREAM не задан", { status: 500 });
    }

    const cache = caches.default;
    const cacheKey = new Request(upstream, { method: "GET" });

    let res = await cache.match(cacheKey);
    if (!res) {
      const upstreamRes = await fetch(upstream, {
        cf: { cacheTtl: 300, cacheEverything: true },
      });
      if (!upstreamRes.ok) {
        return new Response(`upstream ${upstreamRes.status}`, { status: 502 });
      }
      res = new Response(upstreamRes.body, {
        headers: {
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'inline; filename="schedule.ics"',
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=300",
        },
      });
      await cache.put(cacheKey, res.clone());
    }

    return new Response(res.body, { status: 200, headers: res.headers });
  },
};
