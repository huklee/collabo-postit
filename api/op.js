// POST /api/op  { t, uid, ... } — every change to the board.
import { randomUUID } from "node:crypto";
import { P, LIMITS, COLORS, CAS, call, send, readBody, cleanPatch, str, isUid, isHex, DEFAULTS, keyOk, denied } from "./_lib.js";
import { merge } from "../public/merge.js";

// read a note, change it, write it back unless someone else wrote in between (then retry)
async function change(id, fn) {
  for (let i = 0; i < 8; i++) {
    const raw = await call("HGET", `${P}notes`, id);
    if (!raw) return null;
    const cur = JSON.parse(raw), next = fn(structuredClone(cur));
    next.v = cur.v + 1;
    if (Number(await call("EVAL", CAS, 3, `${P}ver`, `${P}notes`, `${P}rev`, id, cur.v, JSON.stringify(next)))) return next;
  }
  throw new Error("busy, try again");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405);
  try {
    const o = await readBody(req);
    if (!keyOk(req, o)) return denied(res);
    if (!isUid(o.uid)) return send(res, 400, { error: "uid" });
    switch (o.t) {
      case "presence": {
        const u = { name: str(o.name, 24)?.trim() || "손님", color: isHex(o.color) ? o.color : "#3e63dd", focus: str(o.focus, 16) ?? null, ts: Date.now() };
        await call("HSET", `${P}users`, o.uid, JSON.stringify(u));
        if (o.changed) await call("INCR", `${P}prev`); // heartbeats don't make everyone reload the list
        return send(res, 204);
      }
      case "create": {
        if (Number(await call("HLEN", `${P}notes`)) >= LIMITS.notes) return send(res, 409, { error: "보드가 꽉 찼어요" });
        const p = cleanPatch(o.note);
        // undo of a delete brings the note back under its old id, if that id is free
        const want = typeof o.note?.id === "string" && /^[0-9a-f]{8}$/.test(o.note.id) && !(await call("HGET", `${P}notes`, o.note.id)) ? o.note.id : null;
        const n = { id: want ?? randomUUID().slice(0, 8), x: 100, y: 100, ...DEFAULTS, color: COLORS[0], text: "", votes: [], z: Date.now() % 1e9, ...p, v: 0 };
        await call("HSET", `${P}ver`, n.id, 0);
        await call("HSET", `${P}notes`, n.id, JSON.stringify(n));
        await call("INCR", `${P}rev`);
        return send(res, 200, { note: n });
      }
      case "update": {
        const patch = cleanPatch(o.patch);
        const n = await change(String(o.note), (n) => {
          if (patch.text !== undefined && typeof o.base === "string") patch.text = merge(o.base, patch.text, n.text).slice(0, LIMITS.text);
          return Object.assign(n, patch);
        });
        return n ? send(res, 200, { note: n }) : send(res, 404);
      }
      case "vote": {
        const n = await change(String(o.note), (n) => {
          const v = new Set(n.votes ?? []);
          v.has(o.uid) ? v.delete(o.uid) : v.add(o.uid);
          n.votes = [...v]; return n;
        });
        return n ? send(res, 200, { note: n }) : send(res, 404);
      }
      case "delete":
        await call("HDEL", `${P}notes`, String(o.note));
        await call("HDEL", `${P}ver`, String(o.note));
        await call("INCR", `${P}rev`);
        return send(res, 204);
    }
    send(res, 400, { error: "unknown op" });
  } catch (e) { send(res, e.message === "too large" ? 413 : 500, { error: e.message }); }
}
