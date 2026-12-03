// Local server: static public/ + api/*.js (the same handlers Vercel runs).
// Without Upstash env vars it also serves a small Redis stand-in at /__redis, saved to data/redis.json.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { CAS } from "./api/_lib.js";

const ROOT = path.dirname(new URL(import.meta.url).pathname);
// local settings (BOARD_KEY, PORT, optionally Upstash) from .env.local, which is not committed
try {
  for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
} catch {}
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";
const DATA = path.join(ROOT, "data", "redis.json");
const fake = !(process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL);

// ---- Redis stand-in (only the commands the API uses) ----
const db = new Map();
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(DATA, "utf8")))) db.set(k, typeof v === "object" ? new Map(Object.entries(v)) : v); } catch {}
let saveTimer;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DATA), { recursive: true });
    const o = Object.fromEntries([...db].map(([k, v]) => [k, v instanceof Map ? Object.fromEntries(v) : v]));
    fs.writeFileSync(DATA + ".tmp", JSON.stringify(o)); fs.renameSync(DATA + ".tmp", DATA);
  }, 300);
}
const hash = (k) => { if (!db.has(k)) db.set(k, new Map()); return db.get(k); };
function redis([c, ...a]) {
  switch (c.toUpperCase()) {
    case "MGET": return a.map((k) => db.get(k) ?? null);
    case "INCR": { const n = Number(db.get(a[0]) ?? 0) + 1; db.set(a[0], String(n)); saveSoon(); return n; }
    case "HSET": hash(a[0]).set(a[1], a[2]); saveSoon(); return 1;
    case "HGET": return db.get(a[0])?.get(a[1]) ?? null;
    case "HGETALL": return [...(db.get(a[0]) ?? new Map())].flat();
    case "HLEN": return db.get(a[0])?.size ?? 0;
    case "HDEL": { let n = 0; for (const f of a.slice(1)) n += db.get(a[0])?.delete(f) ? 1 : 0; saveSoon(); return n; }
    case "EVAL": {
      if (a[0] !== CAS) return { error: "unknown script" };
      const [ver, notes, rev, id, v, json] = a.slice(2);
      if (Number(db.get(ver)?.get(id) ?? -1) !== Number(v)) return 0;
      hash(ver).set(id, String(Number(v) + 1)); hash(notes).set(id, json);
      return redis(["INCR", rev]);
    }
  }
  return { error: `unsupported ${c}` };
}
if (fake) { process.env.KV_REST_API_URL = `http://127.0.0.1:${PORT}/__redis`; process.env.KV_REST_API_TOKEN = "local"; }

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (fake && url.pathname === "/__redis") {
    if (!["127.0.0.1", "::ffff:127.0.0.1", "::1"].includes(req.socket.remoteAddress)) { res.writeHead(403).end(); return; }
    let raw = ""; for await (const c of req) raw += c;
    const r = redis(JSON.parse(raw));
    res.end(JSON.stringify(r?.error ? r : { result: r }));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    const name = url.pathname.slice(5).replace(/[^a-z]/g, "");
    const file = path.join(ROOT, "api", `${name}.js`);
    if (!name || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    (await import(file)).default(req, res);
    return;
  }
  const p = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.join(ROOT, "public", path.normalize(p));
  if (!file.startsWith(path.join(ROOT, "public") + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, b) => {
    if (err) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(b);
  });
}).listen(PORT, HOST, () => console.log(`collabo-postit on http://${HOST}:${PORT}${fake ? " (local Redis stand-in)" : ""}${process.env.BOARD_KEY ? "" : " — BOARD_KEY is not set, so every request is refused"}`));
