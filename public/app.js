import { merge, splice } from "./merge.js";

const $ = (id) => document.getElementById(id);
const board = $("board"), scroller = $("scroller");
const COLORS = ["yellow", "pink", "green", "blue", "purple", "orange", "red", "teal", "lime", "gray"];
const COLOR_NAMES = { yellow: "노랑", pink: "분홍", green: "초록", blue: "파랑", purple: "보라", orange: "주황", red: "빨강", teal: "청록", lime: "연두", gray: "회색" };
const DEFAULT_H = 140; // matches DEFAULTS in api/_lib.js
const USER_COLORS = ["#e5484d", "#f76b15", "#d6a400", "#30a46c", "#12a594", "#0090ff", "#3e63dd", "#8e4ec6", "#d6409f", "#6e56cf"];
const ANIMALS = ["수달", "다람쥐", "고양이", "펭귄", "여우", "판다", "토끼", "부엉이", "고래", "햄스터",
  "강아지", "코알라", "기린", "코끼리", "사자", "호랑이", "치타", "하마", "얼룩말", "캥거루",
  "돌고래", "물개", "북극곰", "너구리", "고슴도치", "알파카", "라마", "미어캣", "나무늘보", "두더지",
  "오리", "참새", "앵무새", "두루미", "공작", "거북이", "개구리", "도롱뇽", "해파리", "문어"];
const GEOM = ["x", "y", "w", "h", "z", "fontSize", "color", "manual"];
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const pick = (a) => a[Math.floor(Math.random() * a.length)];

let key = ls.get("postit:key"), started = false;
let uid = ls.get("postit:uid");
if (!uid) { uid = crypto.randomUUID(); ls.set("postit:uid", uid); }
let myName = (ls.get("postit:name") || pick(ANIMALS)).replace(/^익명 /, ""); // older versions prefixed "익명 "
ls.set("postit:name", myName);
let myColor = ls.get("postit:color") || pick(USER_COLORS);
$("myName").value = myName; $("myColor").value = myColor;
$("myColor").parentElement.style.background = myColor;

const notes = new Map(); // id -> note view (see makeNote)
const deleted = new Map(); // id -> time, so a poll that was already under way doesn't bring a deleted note back
let others = []; // [{ uid, name, color, focus }]
let rev = -1, prev = -1, myFocus = null;

// ---- requests ----
async function op(body) {
  if (!started) throw new Error("locked");
  const r = await fetch("api/op", { method: "POST", headers: { "content-type": "application/json", "x-board-key": key }, body: JSON.stringify({ ...body, uid }) });
  if (r.status === 401) { lock("접속 키가 바뀌었어요. 다시 입력해 주세요."); throw new Error("locked"); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
  return r.status === 204 ? null : r.json();
}
const throttles = {};
function throttle(key, ms, fn) {
  const t = (throttles[key] ??= { last: 0, timer: null });
  t.fn = fn;
  const wait = t.last + ms - Date.now();
  if (wait <= 0 && !t.timer) { t.last = Date.now(); fn(); }
  else if (!t.timer) t.timer = setTimeout(() => { t.last = Date.now(); t.timer = null; t.fn(); }, Math.max(0, wait));
}

// ---- polling: every 0.5 s while the board is busy, every 2 s when nothing has happened for 20 s,
// every 10 s in a background tab. Any change seen, or anything this person does, makes it busy again.
let lastUsers = 0, failures = 0, busyAt = Date.now(), pollTimer = null;
const FAST = 500, IDLE = 2000, HIDDEN = 10_000, BUSY_FOR = 20_000;
function busy() {
  const wasIdle = Date.now() - busyAt >= BUSY_FOR;
  busyAt = Date.now();
  if (wasIdle && started && pollTimer) { clearTimeout(pollTimer); pollTimer = setTimeout(poll, 0); } // catch up right away
}
for (const ev of ["pointerdown", "keydown", "wheel"]) addEventListener(ev, busy, { passive: true, capture: true });
async function poll() {
  pollTimer = null;
  if (!started) return;
  try {
    const wantUsers = Date.now() - lastUsers > 10_000;
    const r = await fetch(`api/state?rev=${rev}&prev=${prev}${wantUsers ? "&users=1" : ""}`, { cache: "no-store", headers: { "x-board-key": key } });
    if (r.status === 401) { lock("접속 키가 바뀌었어요. 다시 입력해 주세요."); return; }
    if (!r.ok) throw new Error(r.status);
    const s = await r.json();
    if (s.notes) {
      if (rev !== -1) busyAt = Date.now(); // someone else changed something
      rev = s.rev;
      for (const [id, t] of deleted) if (Date.now() - t > 10_000) deleted.delete(id);
      const ids = new Set(s.notes.map((n) => n.id));
      for (const [id, n] of notes) if (!ids.has(id) && !n.fresh) removeNote(id);
      s.notes.filter((d) => !deleted.has(d.id)).forEach(incoming);
    }
    if (s.users) {
      prev = s.prev; lastUsers = Date.now();
      others = s.users.filter((u) => u.uid !== uid);
      paintPeople(); paintEditors();
    }
    failures = 0; status("연결됨", false);
  } catch { failures++; status("연결이 끊겼어요. 다시 시도 중…", true); }
  const every = document.hidden ? HIDDEN : Date.now() - busyAt < BUSY_FOR ? FAST : IDLE;
  pollTimer = setTimeout(poll, failures ? Math.min(FAST * 2 ** failures, 10_000) : every);
}
function status(text, bad) { $("conn").textContent = text; $("conn").classList.toggle("off", bad); }

// ---- presence ----
function presence(changed) {
  op({ t: "presence", name: myName, color: myColor, focus: myFocus, changed }).catch(() => {});
}
setInterval(() => { if (started) presence(false); }, 10_000);
addEventListener("pagehide", () => {
  if (started) navigator.sendBeacon?.("api/op", new Blob([JSON.stringify({ t: "presence", uid, key, name: myName, color: myColor, focus: null, changed: true })], { type: "application/json" }));
});
$("myName").addEventListener("input", (e) => {
  myName = e.target.value.trim() || "손님"; ls.set("postit:name", myName); paintPeople();
  throttle("me", 500, () => presence(true));
});
$("myColor").addEventListener("input", (e) => {
  myColor = e.target.value; ls.set("postit:color", myColor); e.target.parentElement.style.background = myColor; paintPeople();
  throttle("me", 500, () => presence(true));
});
function paintPeople() {
  const ul = $("people"); ul.replaceChildren();
  for (const u of [{ name: `${myName} (나)`, color: myColor, mine: true }, ...others]) {
    const li = document.createElement("li"); li.textContent = u.name; li.style.background = u.color;
    li.dataset.i = [...(u.name.replace(/\s*\(나\)$/, "").trim().split(/\s+/).at(-1) ?? "")][0] ?? "?"; // "익명 펭귄" -> "펭" li.title = u.name; if (u.mine) li.className = "mine"; ul.appendChild(li);
  }
}
function paintEditors() {
  for (const n of notes.values()) {
    const eds = others.filter((u) => u.focus === n.data.id);
    n.el.classList.toggle("editing", eds.length > 0);
    n.who.hidden = !eds.length;
    if (eds.length) { n.el.style.setProperty("--editor", eds[0].color); n.who.textContent = `${eds.map((u) => u.name).join(", ")} 편집 중`; }
  }
}

// ---- text sync ----
// n.known: latest server text. n.lbase: the server text the textarea's unsent edits are based on.
// One text request is in flight per note; server copies arriving meanwhile wait in n.queue.
// The textarea is never rewritten while the Korean IME is composing a syllable.
function sendText(n) {
  if (n.inflight) { n.dirty = true; return; }
  if (n.composing) { n.sendAfterIme = true; return; }
  const sent = n.ta.value;
  if (sent === n.known && n.lbase === n.known) return;
  n.inflight = true; n.dirty = false;
  const base = n.lbase; n.lbase = sent;
  op({ t: "update", note: n.data.id, patch: { text: sent }, base })
    .then((r) => { n.queue.push(r.note); })
    .catch(() => { n.lbase = base; n.dirty = true; })
    .finally(() => {
      n.inflight = false;
      n.queue.splice(0).sort((a, b) => a.v - b.v).forEach(incoming);
      reconcile(n);
      if (n.dirty) throttle(`t:${n.data.id}`, 300, () => sendText(n));
    });
}
function reconcile(n) {
  if (n.composing || n.inflight) return;
  setText(n, merge(n.lbase, n.ta.value, n.known));
  n.lbase = n.known;
  if (n.ta.value !== n.known) throttle(`t:${n.data.id}`, 300, () => sendText(n));
}
// replace the textarea value, keeping the caret next to the same text
function setText(n, nu) {
  const ta = n.ta, old = ta.value;
  if (old === nu) return;
  n.textBreak = true; // the next typing starts a new undo step
  if (document.activeElement !== ta) { ta.value = nu; n.prevVal = nu; renderView(n); autoFit(n); return; }
  const d = splice(old, nu);
  const shift = (i) => (i <= d.at ? i : i >= d.at + d.del ? i + d.ins.length - d.del : d.at + d.ins.length);
  const a = shift(ta.selectionStart), b = shift(ta.selectionEnd);
  ta.value = nu; ta.setSelectionRange(a, b); n.prevVal = nu;
  renderView(n); autoFit(n);
}
// **bold** and __underline__ are stored as markers in the text. While a note is not being edited, a
// formatted copy is drawn behind its textarea (whose own text is then transparent).
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function formatted(text) {
  return esc(text).replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<strong>$1</strong>").replace(/__(?=\S)([^\n]*?\S)__/g, "<u>$1</u>") + "\n";
}
function renderView(n) { n.view.innerHTML = formatted(n.ta.value); n.el.classList.toggle("has-fmt", /\*\*\S|__\S/.test(n.ta.value)); }
// wrap the selection in a marker, or take it off if it is already there
function toggleMark(n, mark) {
  const ta = n.ta, v = ta.value, a = ta.selectionStart, b = ta.selectionEnd, L = mark.length;
  ta.focus();
  if (v.slice(a - L, a) === mark && v.slice(b, b + L) === mark) {
    ta.setRangeText(v.slice(a, b), a - L, b + L, "select");
  } else if (a !== b && v.slice(a, a + L) === mark && v.slice(b - L, b) === mark && b - a >= 2 * L) {
    ta.setRangeText(v.slice(a + L, b - L), a, b, "select");
  } else {
    ta.setRangeText(mark + v.slice(a, b) + mark, a, b, "select");
    ta.setSelectionRange(a + L, b + L);
  }
  renderView(n); autoFit(n); recordText(n);
  throttle(`t:${n.data.id}`, 300, () => sendText(n));
}
// Until someone resizes a note by hand it grows (and shrinks back, down to the default) with its text.
// Only the person editing measures and sends the new height; everyone else gets it from the server.
function autoFit(n) {
  if (n.data.manual) return;
  const ta = n.ta, s = ta.style, top = ta.scrollTop;
  s.flex = "none"; s.height = "0px";
  const need = n.body.offsetTop + ta.scrollHeight + 2;
  s.flex = ""; s.height = ""; ta.scrollTop = top;
  const h = Math.min(900, Math.max(DEFAULT_H, Math.ceil(need)));
  if (h !== n.data.h) local(n, { h });
}

// ---- notes ----
const maxZ = () => Math.max(0, ...[...notes.values()].map((n) => n.data.z ?? 0));

// a server copy of a note (from a poll or a response)
function incoming(d) {
  if (deleted.has(d.id)) return;
  const n = notes.get(d.id);
  if (!n) { makeNote(d); return; }
  n.fresh = false;
  if (n.inflight) { n.queue.push(d); return; }
  if (d.v <= n.rev) return;
  n.rev = d.v;
  const now = Date.now();
  for (const k of GEOM) if (!(n.touched[k] > now)) n.data[k] = d[k]; // my own recent moves win for a moment
  n.data.votes = d.votes ?? [];
  paint(n);
  if (d.text !== n.known) { n.known = d.text; reconcile(n); }
}
function local(n, patch) {
  Object.assign(n.data, patch); paint(n);
  const until = Date.now() + 2500;
  for (const k of Object.keys(patch)) n.touched[k] = until;
  throttle(`g:${n.data.id}`, 200, () => {
    const p = Object.fromEntries(GEOM.filter((k) => n.touched[k] > Date.now()).map((k) => [k, n.data[k]]));
    op({ t: "update", note: n.data.id, patch: p }).then((r) => incoming(r.note)).catch(() => {});
  });
}
function paint(n) {
  const d = n.data, s = n.el.style;
  s.left = `${d.x}px`; s.top = `${d.y}px`; s.width = `${d.w}px`; s.height = `${d.h}px`; s.zIndex = d.z;
  n.el.dataset.color = d.color;
  s.background = `var(--n-${COLORS.includes(d.color) ? d.color : "yellow"})`;
  n.el.classList.toggle("manual", !!d.manual);
  const wrap = d.manual ? "off" : "soft"; // a hand-sized note scrolls both ways instead of rewrapping
  if (n.ta.wrap !== wrap) n.ta.wrap = wrap;
  n.body.style.fontSize = `${d.fontSize}px`;
  n.size.textContent = d.fontSize;
  n.colorBtn.style.background = `var(--n-${d.color})`;
  for (const b of n.palette.children) b.setAttribute("aria-pressed", b.dataset.color === d.color);
  const votes = d.votes ?? [], mine = votes.includes(uid);
  n.vote.textContent = `+${votes.length}`;
  n.vote.setAttribute("aria-pressed", mine);
  n.vote.title = mine ? "공감 취소" : "공감 (+1)";
  n.vote.setAttribute("aria-label", `공감 ${votes.length}개, ${mine ? "누르면 취소" : "누르면 공감"}`);
  drawMini();
}

function makeNote(d) {
  const el = document.createElement("div");
  el.className = "note"; el.dataset.id = d.id;
  el.innerHTML = `<div class="who" hidden></div>
    <div class="bar">
      <button class="tool color" type="button" title="색 바꾸기" aria-label="색 바꾸기" aria-expanded="false"></button>
      <button class="tool vote" type="button" data-act="vote" aria-pressed="false"></button>
      <span class="grip"></span>
      <button class="tool" type="button" data-act="smaller" title="글자 작게" aria-label="글자 작게">A−</button>
      <span class="size"></span>
      <button class="tool" type="button" data-act="bigger" title="글자 크게" aria-label="글자 크게">A+</button>
      <button class="tool" type="button" data-act="delete" title="지우기" aria-label="지우기">✕</button>
    </div>
    <div class="palette" hidden>${COLORS.map((c) => `<button type="button" data-color="${c}" style="background:var(--n-${c})" title="${COLOR_NAMES[c]}" aria-label="${COLOR_NAMES[c]}"></button>`).join("")}</div>
    <div class="fmt" role="toolbar" aria-label="서식">
      <button class="tool" type="button" data-fmt="bullet" title="글머리 기호 (줄 맨 앞에서 - 다음 띄어쓰기도 돼요)" aria-label="글머리 기호">•≡</button>
      <button class="tool" type="button" data-fmt="bold" title="굵게 (⌘B)" aria-label="굵게"><b>B</b></button>
      <button class="tool" type="button" data-fmt="underline" title="밑줄 (⌘U)" aria-label="밑줄"><u>U</u></button>
    </div>
    <div class="body"><div class="view" aria-hidden="true"></div><textarea spellcheck="false" placeholder="여기에 입력" aria-label="포스트잇 내용"></textarea></div>
    <div class="resize" title="끌어서 크기 조절 · 더블클릭하면 내용에 맞춤" aria-hidden="true"></div>`;
  const n = {
    data: { ...d }, el, ta: el.querySelector("textarea"), body: el.querySelector(".body"), view: el.querySelector(".view"), who: el.querySelector(".who"), size: el.querySelector(".size"),
    colorBtn: el.querySelector(".color"), palette: el.querySelector(".palette"), vote: el.querySelector(".vote"),
    known: d.text, lbase: d.text, prevVal: d.text, rev: d.v, inflight: false, dirty: false, composing: false, ime: 0, queue: [], touched: {},
  };
  n.ta.value = d.text; renderView(n);
  notes.set(d.id, n);
  board.appendChild(el);
  wire(n); paint(n); paintEditors();
  return n;
}
function removeNote(id) { const n = notes.get(id); if (!n) return; n.el.remove(); notes.delete(id); drawMini(); }

function wire(n) {
  const { el, ta } = n;
  function drag(e, kind) {
    if (e.button !== 0) return;
    e.preventDefault();
    if ((n.data.z ?? 0) < maxZ()) local(n, { z: maxZ() + 1 });
    const sx = e.clientX, sy = e.clientY, { x, y, w, h } = n.data;
    const keys = kind === "move" ? ["x", "y"] : ["w", "h", "manual"], before = snap(n, keys);
    const tgt = e.currentTarget; tgt.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (kind === "move") local(n, { x: Math.max(0, Math.min(3900, Math.round(x + dx))), y: Math.max(0, Math.min(2920, Math.round(y + dy))) });
      else local(n, { w: Math.max(140, Math.min(900, Math.round(w + dx))), h: Math.max(100, Math.min(900, Math.round(h + dy))), manual: true });
    };
    tgt.addEventListener("pointermove", move);
    tgt.addEventListener("pointerup", () => {
      tgt.removeEventListener("pointermove", move);
      const after = snap(n, keys);
      if (keys.some((k) => before[k] !== after[k])) record({ t: "patch", id: n.data.id, before, after });
    }, { once: true });
  }
  el.querySelector(".bar").addEventListener("pointerdown", (e) => { if (!e.target.closest("button")) drag(e, "move"); });
  el.querySelector(".resize").addEventListener("pointerdown", (e) => drag(e, "resize"));
  el.querySelector(".resize").addEventListener("dblclick", () => {
    if (!n.data.manual) return;
    const before = snap(n, ["w", "h", "manual"]); local(n, { manual: false }); autoFit(n);
    record({ t: "patch", id: n.data.id, before, after: snap(n, ["w", "h", "manual"]) });
  });

  const showPalette = (on) => { n.palette.hidden = !on; n.colorBtn.setAttribute("aria-expanded", on); };
  n.colorBtn.addEventListener("click", () => showPalette(n.palette.hidden));
  n.palette.addEventListener("click", (e) => {
    const c = e.target.closest("[data-color]")?.dataset.color;
    if (c) { act(n, { color: c }); showPalette(false); n.colorBtn.focus(); }
  });
  n.palette.addEventListener("keydown", (e) => { if (e.key === "Escape") { showPalette(false); n.colorBtn.focus(); } });
  document.addEventListener("pointerdown", (e) => { if (!n.palette.hidden && !e.target.closest(".palette, .color")) showPalette(false); });
  let armed = null;
  el.querySelector(".bar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]"), what = btn?.dataset.act;
    if (what === "bigger") act(n, { fontSize: Math.min(64, n.data.fontSize + 2) });
    else if (what === "smaller") act(n, { fontSize: Math.max(10, n.data.fontSize - 2) });
    else if (what === "vote") { vote(n); record({ t: "vote", id: n.data.id }); }
    else if (what === "delete") {
      if (!n.ta.value.trim() || armed) {
        clearTimeout(armed); record({ t: "delete", id: n.data.id, snap: deleteNote(n) }); return;
      }
      btn.textContent = "지울까요?"; armed = setTimeout(() => { btn.textContent = "✕"; armed = null; }, 2500);
    }
  });

  ta.addEventListener("focus", () => {
    el.classList.add("typing");
    if ((n.data.z ?? 0) < maxZ()) local(n, { z: maxZ() + 1 });
    myFocus = n.data.id; presence(true);
  });
  ta.addEventListener("blur", () => {
    el.classList.remove("typing"); if (myFocus === n.data.id) { myFocus = null; presence(true); } });
  // Korean IME: a syllable is "composing" until it is committed. Safari sends its last input event after
  // compositionend, and the next syllable can start in the same keystroke, so only clear the flag a tick
  // later and only if no new composition began meanwhile.
  ta.addEventListener("compositionstart", () => { n.composing = true; n.ime++; });
  ta.addEventListener("compositionend", () => {
    const seq = n.ime;
    setTimeout(() => {
      if (n.ime !== seq) return;
      n.composing = false;
      if (n.sendAfterIme) { n.sendAfterIme = false; throttle(`t:${n.data.id}`, 300, () => sendText(n)); }
      reconcile(n);
    }, 0);
  });
  ta.addEventListener("scroll", () => { n.view.scrollTop = ta.scrollTop; n.view.scrollLeft = ta.scrollLeft; });
  el.querySelector(".fmt").addEventListener("pointerdown", (e) => e.preventDefault()); // keep the caret in the text
  el.querySelector(".fmt").addEventListener("click", (e) => {
    const f = e.target.closest("[data-fmt]")?.dataset.fmt;
    if (f === "bullet") toggleBullets(n); else if (f === "bold") toggleMark(n, "**"); else if (f === "underline") toggleMark(n, "__");
  });
  ta.addEventListener("input", () => { renderView(n); autoFit(n); recordText(n); throttle(`t:${n.data.id}`, 300, () => sendText(n)); });
  ta.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229 || n.composing) return; // the IME owns this key
    const v = ta.value, a = ta.selectionStart, ls0 = v.lastIndexOf("\n", a - 1) + 1, before = v.slice(ls0, a);
    const lineEnd = v.indexOf("\n", a) === -1 ? v.length : v.indexOf("\n", a);
    let edited = false;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "b" || e.key === "u")) {
      e.preventDefault(); toggleMark(n, e.key === "b" ? "**" : "__"); return;
    }
    if (e.key === "Enter" && !e.shiftKey && /^\s*• /.test(v.slice(ls0)) && a === ta.selectionEnd) {
      e.preventDefault(); edited = true;
      if (/^\s*• $/.test(before) && lineEnd === a) ta.setRangeText("", ls0, a, "end"); // empty bullet ends the list
      else ta.setRangeText(`\n${before.match(/^\s*/)[0]}• `, a, a, "end");
    } else if (e.key === " " && /^\s*[-*]$/.test(before)) {
      e.preventDefault(); edited = true; ta.setRangeText(before.replace(/[-*]$/, "• "), ls0, a, "end");
    } else if (e.key === "Tab" && /^\s*• /.test(v.slice(ls0))) {
      e.preventDefault(); edited = true;
      if (!e.shiftKey) ta.setRangeText("  ", ls0, ls0, "preserve");
      else if (v.startsWith("  ", ls0)) ta.setRangeText("", ls0, ls0 + 2, "preserve");
    }
    if (edited) { renderView(n); autoFit(n); recordText(n); throttle(`t:${n.data.id}`, 300, () => sendText(n)); }
  });
}

function toggleBullets(n) {
  const ta = n.ta, v = ta.value;
  const a = v.lastIndexOf("\n", ta.selectionStart - 1) + 1;
  let b = v.indexOf("\n", ta.selectionEnd); if (b === -1) b = v.length;
  const lines = v.slice(a, b).split("\n");
  const on = lines.every((l) => /^\s*• /.test(l));
  const next = lines.map((l) => (on ? l.replace(/^(\s*)• /, "$1") : l.replace(/^(\s*)/, "$1• "))).join("\n");
  ta.focus(); ta.setRangeText(next, a, b, "select");
  if (lines.length === 1) ta.setSelectionRange(a + next.length, a + next.length);
  renderView(n); autoFit(n); recordText(n);
  throttle(`t:${n.data.id}`, 300, () => sendText(n));
}

async function createAt(x, y) {
  try {
    const r = await op({ t: "create", note: { x: Math.round(x), y: Math.round(y), color: pick(COLORS), z: maxZ() + 1 } });
    const n = notes.get(r.note.id) ?? makeNote(r.note);
    n.fresh = true; // a poll that started before the create must not remove it
    record({ t: "create", id: n.data.id });
    n.ta.focus();
  } catch (e) { status(`만들지 못했어요: ${e.message}`, true); }
}
$("add").addEventListener("click", () => {
  const r = scroller.getBoundingClientRect();
  createAt(scroller.scrollLeft + r.width / 2 - 90 + (Math.random() * 60 - 30), scroller.scrollTop + r.height / 2 - 70 + (Math.random() * 60 - 30));
});
board.addEventListener("dblclick", (e) => {
  if (e.target !== board) return;
  const r = board.getBoundingClientRect();
  createAt(e.clientX - r.left - 20, e.clientY - r.top - 14);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { lastUsers = 0; busy(); } });

// ---- undo / redo: this browser's own actions (create, delete, move, resize, colour, font size, text, votes) ----
const undos = [], redos = [];
const snap = (n, keys) => Object.fromEntries(keys.map((k) => [k, n.data[k]]));
function record(e) { undos.push(e); if (undos.length > 200) undos.shift(); redos.length = 0; paintHistory(); }
function paintHistory() { $("undo").disabled = !undos.length; $("redo").disabled = !redos.length; }
function act(n, patch) { // a button change, as one undo step
  const keys = [...Object.keys(patch), "h"], before = snap(n, keys);
  local(n, patch); autoFit(n);
  record({ t: "patch", id: n.data.id, before, after: snap(n, keys) });
}
function vote(n) {
  const v = new Set(n.data.votes); v.has(uid) ? v.delete(uid) : v.add(uid);
  n.data.votes = [...v]; paint(n);
  op({ t: "vote", note: n.data.id }).then((r) => incoming(r.note)).catch(() => {});
}
function deleteNote(n) {
  const s = { ...n.data, text: n.ta.value };
  deleted.set(n.data.id, Date.now());
  op({ t: "delete", note: n.data.id }).catch(() => {}); removeNote(n.data.id);
  return s;
}
async function restore(s) {
  deleted.delete(s.id);
  const { id, x, y, w, h, z, fontSize, color, text, manual } = s;
  const r = await op({ t: "create", note: { id, x, y, w, h, z: Math.max(z ?? 0, maxZ() + 1), fontSize, color, text, manual } });
  const n = notes.get(r.note.id) ?? makeNote(r.note); n.fresh = true;
}
// typing in one note is one step until a 1-second pause, another action, or someone else's change
function recordText(n) {
  const before = n.prevVal, after = n.ta.value, now = Date.now();
  if (before === after) return;
  n.prevVal = after;
  const top = undos.at(-1);
  if (top?.t === "text" && top.id === n.data.id && !n.textBreak && now - top.at < 1000) { top.after = after; top.at = now; redos.length = 0; paintHistory(); }
  else record({ t: "text", id: n.data.id, before, after, at: now });
  n.textBreak = false;
}
// apply my change from -> to on top of whatever the text is now (others' edits since are kept)
function applyText(n, from, to) {
  setText(n, merge(from, to, n.ta.value));
  throttle(`t:${n.data.id}`, 300, () => sendText(n));
}
async function step(back) {
  const from = back ? undos : redos, to = back ? redos : undos;
  while (from.length) {
    const e = from.pop(), n = notes.get(e.id);
    try {
      if (e.t === "patch") { if (!n) continue; local(n, back ? e.before : e.after); if (!n.data.manual) autoFit(n); }
      else if (e.t === "text") { if (!n || n.composing) continue; back ? applyText(n, e.after, e.before) : applyText(n, e.before, e.after); }
      else if (e.t === "vote") { if (!n) continue; vote(n); }
      else if ((e.t === "create") === back) { if (!n) continue; e.snap = deleteNote(n); } // undo a create / redo a delete
      else { if (n || !e.snap) continue; await restore(e.snap); } // undo a delete / redo a create
    } catch { continue; }
    to.push(e); break;
  }
  paintHistory();
}
$("undo").addEventListener("click", () => step(true));
$("redo").addEventListener("click", () => step(false));
document.addEventListener("keydown", (e) => {
  if (!started || !(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return;
  if (e.target.closest?.("#myName, #gateKey")) return; // these keep their own undo
  const k = e.key.toLowerCase();
  if (k === "z" || (k === "y" && e.ctrlKey && !e.metaKey)) { e.preventDefault(); step(k === "z" && !e.shiftKey); }
}, true);

// ---- export: the whole board as one Markdown file, in reading order (top to bottom, then left to right) ----
// notes keep **bold** as is; __underline__ becomes <u>…</u>, since Markdown reads __ as bold
const md = (s) => s.replace(/__(?=\S)(.*?\S)__/g, "<u>$1</u>");
function boardMarkdown() {
  const ROW = 160; // notes whose tops are this close count as one row
  const list = [...notes.values()].map((n) => ({ d: n.data, text: n.ta.value.replace(/\s+$/, "") })).filter((x) => x.text.trim());
  list.sort((a, b) => Math.floor(a.d.y / ROW) - Math.floor(b.d.y / ROW) || a.d.x - b.d.x);
  const pad = (v) => String(v).padStart(2, "0"), now = new Date();
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const out = [`# 포스트잇 보드`, "", `${stamp}에 내보냄 · 메모 ${list.length}개 · 공감 ${list.reduce((s, x) => s + (x.d.votes?.length ?? 0), 0)}개`, ""];
  const title = (x, i) => md(x.text.split("\n").find((l) => l.trim())?.replace(/^\s*• /, "").trim() ?? `메모 ${i + 1}`);
  const ranked = list.map((x, i) => ({ x, i })).filter(({ x }) => x.d.votes?.length).sort((a, b) => b.x.d.votes.length - a.x.d.votes.length);
  if (ranked.length) {
    out.push("## 공감 순위", "", "| 순위 | 메모 | 공감 |", "|---:|---|---:|");
    ranked.forEach(({ x, i }, r) => out.push(`| ${r + 1} | ${title(x, i).replace(/\|/g, "\\|")} | ${x.d.votes.length} |`));
    out.push("", "## 메모", "");
  }
  list.forEach(({ d, text }, i) => {
    const lines = text.split("\n"), first = lines[0].trim();
    const titled = first && !/^\s*• /.test(lines[0]);
    const votes = d.votes?.length ?? 0;
    out.push(`${ranked.length ? "###" : "##"} ${md(titled ? first.replace(/^#+\s*/, "") : `메모 ${i + 1}`)}`, "", `공감 ${votes}`, "");
    const body = (titled ? lines.slice(1) : lines)
      .map((l) => { const m = l.match(/^(\s*)• (.*)$/); return m ? `${"  ".repeat(Math.floor(m[1].length / 2))}- ${md(m[2])}` : l.trim() ? `${md(l.trim())}  ` : ""; });
    while (body.length && !body[0]) body.shift();
    if (body.length) out.push(...body, "");
  });
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}
$("export").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([boardMarkdown()], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a"), d = new Date(), pad = (v) => String(v).padStart(2, "0");
  a.href = url; a.download = `postit-board-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

// ---- minimap (phones only): the whole board, its notes, and the part on screen; tap or drag to move ----
const mini = $("minimap"), miniCtx = mini.getContext("2d"), BOARD_W = 4000, BOARD_H = 3000;
const phone = matchMedia("(max-width: 640px), (pointer: coarse) and (max-width: 900px)");
let miniQueued = false;
function drawMini() {
  if (!phone.matches || miniQueued) return;
  miniQueued = true;
  requestAnimationFrame(() => {
    miniQueued = false;
    const dpr = devicePixelRatio || 1, w = mini.clientWidth, h = mini.clientHeight;
    if (mini.width !== Math.round(w * dpr)) { mini.width = Math.round(w * dpr); mini.height = Math.round(h * dpr); }
    const k = (w / BOARD_W) * dpr, css = getComputedStyle(document.documentElement);
    miniCtx.clearRect(0, 0, mini.width, mini.height);
    for (const n of [...notes.values()].sort((a, b) => (a.data.z ?? 0) - (b.data.z ?? 0))) {
      const d = n.data;
      miniCtx.fillStyle = css.getPropertyValue(`--n-${d.color}`).trim() || "#fff3a6";
      miniCtx.fillRect(d.x * k, d.y * k, Math.max(2, d.w * k), Math.max(2, d.h * k));
      miniCtx.strokeStyle = "rgb(0 0 0 / .25)"; miniCtx.lineWidth = 1;
      miniCtx.strokeRect(d.x * k, d.y * k, Math.max(2, d.w * k), Math.max(2, d.h * k));
    }
    miniCtx.strokeStyle = css.getPropertyValue("--accent").trim(); miniCtx.lineWidth = 1.5 * dpr;
    miniCtx.strokeRect(scroller.scrollLeft * k, scroller.scrollTop * k, scroller.clientWidth * k, scroller.clientHeight * k);
  });
}
function miniGo(e) {
  const r = mini.getBoundingClientRect(), k = BOARD_W / r.width;
  scroller.scrollTo({ left: (e.clientX - r.left) * k - scroller.clientWidth / 2, top: (e.clientY - r.top) * k - scroller.clientHeight / 2 });
}
mini.addEventListener("pointerdown", (e) => {
  e.preventDefault(); mini.setPointerCapture(e.pointerId); miniGo(e);
  const move = (ev) => miniGo(ev);
  mini.addEventListener("pointermove", move);
  mini.addEventListener("pointerup", () => mini.removeEventListener("pointermove", move), { once: true });
});
scroller.addEventListener("scroll", drawMini, { passive: true });
addEventListener("resize", drawMini);
phone.addEventListener?.("change", drawMini);

// ---- access key: nothing loads until the server accepts it ----
const gate = $("gate"), gateKey = $("gateKey"), gateMsg = $("gateMsg");
function lock(msg) {
  started = false; key = null; ls.set("postit:key", "");
  clearTimeout(pollTimer); pollTimer = null;
  for (const n of [...notes.keys()]) removeNote(n);
  rev = -1; prev = -1;
  gate.hidden = false; gateMsg.textContent = msg ?? ""; gateKey.value = ""; gateKey.focus();
  for (const el of [document.querySelector(".top"), scroller]) el.inert = true;
}
async function enter(k) {
  try {
    const r = await fetch("api/state?rev=x&prev=x", { cache: "no-store", headers: { "x-board-key": k } });
    if (r.status === 401) return lock("접속 키가 맞지 않아요.");
    if (!r.ok) {
      const why = (await r.json().catch(() => ({}))).error;
      return lock(why === "Redis is not configured" ? "서버에 저장소(Redis)가 연결되지 않았어요. 관리자에게 알려 주세요." : `서버 오류가 났어요 (${why ?? r.status}). 잠시 후 다시 시도해 주세요.`);
    }
  } catch { return lock("서버에 연결하지 못했어요. 네트워크를 확인하고 잠시 후 다시 시도해 주세요."); }
  key = k; ls.set("postit:key", k); started = true; gate.hidden = true;
  for (const el of [document.querySelector(".top"), scroller]) el.inert = false;
  paintPeople(); presence(true); poll();
}
$("gateForm").addEventListener("submit", (e) => { e.preventDefault(); if (gateKey.value) enter(gateKey.value); });
if (key) enter(key); else lock();
