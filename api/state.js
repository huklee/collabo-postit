// GET /api/state?rev=&prev=  — the poll.
// Redis cost: one warm function instance serves every browser's polls, so the board's version numbers
// are read once per TTL and shared by all of them. Nothing else is read unless something changed:
// the notes (one HGETALL) only when the board version moved, the people list only when it changed
// or every 10 seconds per browser (to drop people who left). Each read is shared the same way.
import { P, call, send, keyOk, denied } from "./_lib.js";

const STALE = 30_000; // presence older than this counts as gone
const TTL = 400; // ms; a change made through another instance shows up at most this much later

const cache = {}; // name -> { at, key, p }
function shared(name, key, ttl, load) {
  const c = cache[name];
  if (c && c.key === key && Date.now() - c.at < ttl) return c.p;
  const p = load();
  cache[name] = { at: Date.now(), key, p };
  p.catch(() => { if (cache[name]?.p === p) delete cache[name]; });
  return p;
}

const versions = () => shared("ver", 0, TTL, async () =>
  ((await call("MGET", `${P}rev`, `${P}prev`)) ?? []).map((v) => Number(v ?? 0)));

const notesAt = (rev) => shared("notes", rev, Infinity, async () => {
  const h = (await call("HGETALL", `${P}notes`)) ?? [], out = [];
  for (let i = 1; i < h.length; i += 2) out.push(JSON.parse(h[i]));
  return out;
});

const usersAt = (prev) => shared("users", prev, 2000, async () => {
  const h = (await call("HGETALL", `${P}users`)) ?? [], now = Date.now(), out = [], gone = [];
  for (let i = 0; i < h.length; i += 2) {
    const u = JSON.parse(h[i + 1]);
    if (now - u.ts < STALE) out.push({ uid: h[i], ...u }); else gone.push(h[i]);
  }
  if (gone.length) await call("HDEL", `${P}users`, ...gone);
  return out;
});

export default async function handler(req, res) {
  if (!keyOk(req)) return denied(res);
  try {
    const url = new URL(req.url, "http://x");
    const [rev, prev] = await versions();
    const out = { rev, prev };
    if (String(rev) !== url.searchParams.get("rev")) out.notes = await notesAt(rev);
    if (String(prev) !== url.searchParams.get("prev") || url.searchParams.get("users") === "1") out.users = await usersAt(prev);
    send(res, 200, out);
  } catch (e) { send(res, 500, { error: e.message }); }
}
