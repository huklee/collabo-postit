// Shared by the browser and the API. Two people editing the same text: each side is reduced to one
// splice against the common base, and `mine` is shifted past `theirs` (overlaps keep both, theirs first).
export function splice(a, b) {
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  if (p && /[\uD800-\uDBFF]/.test(a[p - 1])) p--; // never split an emoji
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (s && /[\uDC00-\uDFFF]/.test(a[a.length - s])) s--;
  return { at: p, del: a.length - p - s, ins: b.slice(p, b.length - s) };
}
export function merge(base, mine, theirs) {
  if (base === theirs) return mine;
  if (base === mine) return theirs;
  const m = splice(base, mine), t = splice(base, theirs);
  let at = m.at, del = m.del;
  if (m.at + m.del <= t.at) {} // before their change
  else if (m.at >= t.at + t.del) at = m.at + t.ins.length - t.del; // after it
  else { at = t.at + t.ins.length; del = Math.max(0, m.at + m.del - (t.at + t.del)); } // overlap
  return theirs.slice(0, at) + m.ins + theirs.slice(at + del);
}
