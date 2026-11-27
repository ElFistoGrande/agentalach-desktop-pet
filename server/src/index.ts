// הפשקביל message board: every pet polls GET /posts, anyone can POST one.
//   GET  /posts?after=<id>&limit=<n>  → { posts: [{ id, text, name, at }] } newest `limit` posts with id > after, oldest first
//   GET  /posts?before=<id>&limit=<n> → the `limit` posts just older than id (paging back through the archive), oldest first
//   POST /posts  { text, name }       → { post } | 400 { error } | 429 { error, retryAfter }
//   DELETE /posts/<id>  (Authorization: Bearer $ADMIN_TOKEN) → { deleted } — takedown for abuse
interface Env {
  DB: D1Database;
  MAX_TEXT: string;
  MAX_NAME: string;
  POST_COOLDOWN_SEC: string;
  ADMIN_TOKEN?: string; // `wrangler secret put ADMIN_TOKEN`
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra } });

/** Single line, no control/bidi-override characters, collapsed spaces, capped length (by code point). */
function clean(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  const flat = s
    .replace(/[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...flat].slice(0, max).join("");
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const row = (r: any) => ({ id: r.id, text: r.text, name: r.name, at: r.created_at });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const del = url.pathname.match(/^\/posts\/(\d+)$/);
    if (del && req.method === "DELETE") {
      if (!env.ADMIN_TOKEN || req.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`) return json({ error: "forbidden" }, 403);
      const r = await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(Number(del[1])).run();
      return json({ deleted: r.meta.changes });
    }
    if (url.pathname !== "/posts") return json({ error: "not found" }, 404);

    if (req.method === "GET") {
      const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
      const before = Math.max(0, Number(url.searchParams.get("before")) || 0);
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 10));
      const { results } = await (before
        ? env.DB.prepare("SELECT id, text, name, created_at FROM posts WHERE id < ? ORDER BY id DESC LIMIT ?").bind(before, limit)
        : env.DB.prepare("SELECT id, text, name, created_at FROM posts WHERE id > ? ORDER BY id DESC LIMIT ?").bind(after, limit)
      ).all();
      return json({ posts: results.map(row).reverse() }, 200, { "Cache-Control": "no-store" });
    }

    if (req.method === "POST") {
      let body: any;
      try {
        body = await req.json();
      } catch {
        return json({ error: "bad json" }, 400);
      }
      const text = clean(body?.text, Number(env.MAX_TEXT));
      const name = clean(body?.name, Number(env.MAX_NAME));
      if (!text) return json({ error: "empty" }, 400);

      const ip = req.headers.get("CF-Connecting-IP") ?? "local";
      const ipHash = await sha256(`hapashkevil:${ip}`);
      const now = Date.now();
      const cooldown = Number(env.POST_COOLDOWN_SEC) * 1000;
      const last = await env.DB
        .prepare("SELECT created_at FROM posts WHERE ip_hash = ? ORDER BY created_at DESC LIMIT 1")
        .bind(ipHash)
        .first<{ created_at: number }>();
      if (last && now - last.created_at < cooldown) {
        const retryAfter = Math.ceil((cooldown - (now - last.created_at)) / 1000);
        return json({ error: "slow down", retryAfter }, 429, { "Retry-After": String(retryAfter) });
      }
      const r = await env.DB
        .prepare("INSERT INTO posts (text, name, created_at, ip_hash) VALUES (?, ?, ?, ?) RETURNING id, text, name, created_at")
        .bind(text, name, now, ipHash)
        .first();
      return json({ post: row(r) }, 201);
    }

    return json({ error: "method not allowed" }, 405);
  },
};
