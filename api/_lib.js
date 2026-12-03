import { createHash, timingSafeEqual } from "node:crypto";
// Upstash Redis over REST, plus the board's data model. Keys use the `cp:` prefix.
//   cp:notes  hash  id -> note JSON (with `v`, bumped on every change)
//   cp:ver    hash  id -> v (checked by the compare-and-set script)
//   cp:rev    int   board version, bumped on any note change (polls compare it)
//   cp:users  hash  uid -> { name, color, focus, ts }
//   cp:prev   int   presence version, bumped when someone joins, renames or starts editing a note
export const P = "cp:";
export const LIMITS = { notes: 300, text: 5000, boardW: 4000, boardH: 3000 };
export const COLORS = ["yellow", "pink", "green", "blue", "purple", "orange", "red", "teal", "lime", "gray"];
export const DEFAULTS = { w: 180, h: 140, fontSize: 14 };

// The board is behind one shared access key (env BOARD_KEY). Browsers send it as the x-board-key header
// (or `key` in the body, for sendBeacon). Without BOARD_KEY set, every request is refused.
export function keyOk(req, body) {
  const want = process.env.BOARD_KEY, got = req.headers["x-board-key"] ?? body?.key;
  if (!want || typeof got !== "string") return false;
  const h = (s) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(want), h(got));
}
export async function denied(res) { await new Promise((r) => setTimeout(r, 400)); send(res, 401, { error: "접속 키가 맞지 않아요" }); }

export async function call(...cmd) {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Redis is not configured");
  const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(cmd.map(String)) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

// write a note only if nobody changed it since we read version `v`; returns the new board rev, or 0 on conflict
export const CAS = `if tonumber(redis.call('HGET', KEYS[1], ARGV[1]) or '-1') ~= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], tonumber(ARGV[2]) + 1)
redis.call('HSET', KEYS[2], ARGV[1], ARGV[3])
return redis.call('INCR', KEYS[3])`;

export const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined);
export const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : undefined);
export const isUid = (u) => typeof u === "string" && /^[a-z0-9-]{8,40}$/i.test(u);
export const isHex = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);

export function cleanPatch(p = {}) {
  const out = {
    x: num(p.x, 0, LIMITS.boardW - 100), y: num(p.y, 0, LIMITS.boardH - 80),
    w: num(p.w, 140, 900), h: num(p.h, 100, 900), z: num(p.z, 0, 1e9),
    fontSize: num(p.fontSize, 10, 64), text: str(p.text, LIMITS.text),
    color: COLORS.includes(p.color) ? p.color : undefined,
    manual: typeof p.manual === "boolean" ? p.manual : undefined, // true once someone resized the note by hand
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

export function send(res, status, body) {
  res.setHeader("cache-control", "no-store");
  if (body === undefined) { res.statusCode = status; res.end(); return; }
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.statusCode = status; res.end(JSON.stringify(body));
}
export async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  let raw = ""; for await (const c of req) { raw += c; if (raw.length > 64_000) throw new Error("too large"); }
  return JSON.parse(raw || "{}");
}
