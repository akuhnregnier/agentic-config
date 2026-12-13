// Deterministic trace writer: page-buffer snapshot -> traces/<id>.json (raw) + traces/<id>.md (readable change log). No LLM.

const IDKEYS = ['id', 'key', 'name'];
const idKeyOf = (arr) => {   // arrays of objects whose items all carry a unique scalar id/key/name are matched by it, else by index
  if (!arr.length || !arr.every((o) => o && typeof o === 'object' && !Array.isArray(o))) return null;
  for (const k of IDKEYS) {
    if (!arr.every((o) => typeof o[k] === 'string' || typeof o[k] === 'number')) continue;
    if (new Set(arr.map((o) => String(o[k]))).size === arr.length) return k;
  }
  return null;
};
export const flatten = (v, p = '', out = new Map()) => {
  if (Array.isArray(v)) {
    if (!v.length) out.set(p, '[]');
    const k = idKeyOf(v);
    v.forEach((x, i) => flatten(x, `${p}[${k ? k + '=' + x[k] : i}]`, out));
  } else if (v && typeof v === 'object') {
    const ks = Object.keys(v);
    if (!ks.length) out.set(p, '{}');
    for (const k of ks) flatten(v[k], p ? `${p}.${k}` : k, out);
  } else out.set(p, v);
  return out;
};
const gen = (p) => p.replace(/\[[^\]]*\]/g, '[*]');
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (v) => {
  if (v === undefined) return '(absent)';
  if (num(v)) return String(+v.toPrecision(6));
  const s = JSON.stringify(v) ?? 'null';
  return s.length > 48 ? s.slice(0, 45) + '...' : s;
};
const rel = (ms) => `t-${(Math.max(0, ms) / 1000).toFixed(1)}s`;
const SMALL = 3;   // a group of at most this many paths is listed path by path, so a lone change (selection, mode) never hides in a count

// changes of `cur` against the reported baseline `base` (updated in place); numbers within eps of the baseline are noise
const diff = (base, cur, eps) => {
  const ch = [];
  for (const [p, v] of cur) {
    const b = base.has(p) ? base.get(p) : undefined;
    if (b === undefined && !base.has(p)) ch.push({ p, old: undefined, now: v });
    else if (num(v) && num(b) ? Math.abs(v - b) > eps : v !== b) ch.push({ p, old: b, now: v });
    else continue;
    base.set(p, v);
  }
  for (const [p, b] of base) if (!cur.has(p)) { ch.push({ p, old: b, now: undefined }); base.delete(p); }
  return ch;
};
const groups = (ch) => {
  const g = new Map();
  for (const c of ch) { const k = gen(c.p); (g.get(k) || g.set(k, []).get(k)).push(c); }
  return [...g].sort((a, b) => b[1].length - a[1].length);
};
const groupLine = (k, cs) => {
  const d = cs.filter((c) => num(c.old) && num(c.now)).map((c) => Math.abs(c.now - c.old));
  if (d.length === cs.length) return `${cs.length} paths under ${k} changed, max |delta| ${fmt(Math.max(...d))}`;
  const a = cs.filter((c) => c.old === undefined).length, r = cs.filter((c) => c.now === undefined).length;
  return `${cs.length} paths under ${k} changed${a || r ? ` (${a} added, ${r} removed)` : ''} (e.g. ${cs[0].p}: ${fmt(cs[0].old)} -> ${fmt(cs[0].now)})`;
};
// within a big numeric group, the paths that moved far more than the typical member (a dragged node among animated ones) are listed on their own
const outliers = (cs, eps) => {
  const d = cs.map((c) => (num(c.old) && num(c.now) ? { c, d: Math.abs(c.now - c.old) } : null));
  if (d.some((x) => !x)) return [];
  const med = d.map((x) => x.d).sort((a, b) => a - b)[d.length >> 1];
  return d.filter((x) => x.d > 5 * med && x.d > 10 * eps).sort((a, b) => b.d - a.d).slice(0, 3).map((x) => x.c);
};
const summary = (m) => {   // keyframe: every leaf when small, else one line per generalised path
  if (m.size <= 40) return [...m].map(([p, v]) => `${p || '(root)'} = ${fmt(v)}`);
  const g = new Map();
  for (const [p, v] of m) { const k = gen(p); (g.get(k) || g.set(k, []).get(k)).push(v); }
  const rows = [...g].sort((a, b) => b[1].length - a[1].length), out = [];
  for (const [k, vs] of rows.slice(0, 25)) {
    if (vs.every(num)) out.push(`${k}: ${vs.length} numbers, range ${fmt(Math.min(...vs))}..${fmt(Math.max(...vs))}`);
    else if (vs.length === 1) out.push(`${k} = ${fmt(vs[0])}`);
    else out.push(`${k}: ${vs.length} values, e.g. ${[...new Set(vs.map(fmt))].slice(0, 3).join(', ')}`);
  }
  if (rows.length > 25) out.push(`... ${rows.length - 25} more path groups`);
  return out;
};

export function buildTrace({ id, note, ev, snap, epsilon, maxBytes, consoleLog, files = [] }) {
  const now = snap.now, T = (t) => rel(now - t);
  const parsed = snap.samples.map((s) => { try { return { t: s.t, v: JSON.parse(s.s) }; } catch { return { t: s.t, v: null }; } });
  // raw state samples (deduped, full), thinned oldest-first when over the cap; first = keyframe and last = current always stay
  const rel0 = (t) => t - now;
  const stateDoc = { windowSeconds: snap.window, sampleMs: snap.interval, baseSampleMs: snap.base, backoffs: snap.backoffs, avgSampleCostMs: snap.avgCostMs, recorderError: snap.error ?? undefined,
    samples: parsed.map((s) => ({ dt: rel0(s.t), state: s.v })) };
  let state = JSON.stringify(stateDoc);
  while (state.length > maxBytes && stateDoc.samples.length > 2) {
    stateDoc.thinned = (stateDoc.thinned || 0) + 1;
    const mid = stateDoc.samples.slice(1, -1), half = Math.ceil(mid.length / 2);
    stateDoc.samples = [stateDoc.samples[0], ...mid.slice(0, half).filter((_, i) => i % 2), ...mid.slice(half), stateDoc.samples[stateDoc.samples.length - 1]];
    state = JSON.stringify(stateDoc);
  }
  const pointer = JSON.stringify({ unit: 'dt in ms relative to the hotkey press; trail = [dt,x,y]', trail: snap.trail.map((p) => [rel0(p.t), p.x, p.y]),
    events: snap.events.map((e) => ({ ...e, t: rel0(e.t), t0: e.t0 != null ? rel0(e.t0) : undefined })), keys: snap.keys.map((k) => ({ dt: rel0(k.t), key: k.key })) });
  const mutations = snap.dom ? JSON.stringify(snap.dom.map((d) => ({ ...d, t: rel0(d.t) }))) : undefined;
  const consoleJson = consoleLog ? JSON.stringify(consoleLog.map((c) => ({ ...c, t: rel0(c.t) }))) : undefined;

  const L = [`# note ${id}`, '', note, '', `Pointer ${ev.type} at ${ev.x},${ev.y}${ev.x2 != null ? ` -> ${ev.x2},${ev.y2}` : ''}. Times are relative to the hotkey press (t-0.0s). `
    + `Window ${snap.window}s, ${parsed.length} distinct state samples (sampling every ${snap.interval} ms${snap.backoffs ? `, backed off ${snap.backoffs}x from ${snap.base} ms because sampling was costly` : ''}), epsilon ${epsilon}.`
    + ' Changes below are between consecutive samples; a change faster than the sampling interval can be missed.'];
  if (files.length) L.push('', '## Raw files (relative to this file; open one when the summary below is not enough)', ...files.map(([f, what]) => `- \`${f}\`: ${what}`));
  if (snap.error) L.push('', `Recorder error: ${snap.error}`);
  if (!parsed.length) L.push('', 'No state samples (no stateExpr, or it never returned).');
  else {
    const first = flatten(parsed[0].v), base = new Map(first);
    L.push('', `## State at window start (${T(parsed[0].t)}${now - parsed[0].t > snap.window * 1000 ? ', last sample before the window' : ''})`, ...summary(first).map((l) => '- ' + l));
    L.push('', '## Changes');
    let any = false;
    for (let i = 1; i < parsed.length; i++) {
      const ch = diff(base, flatten(parsed[i].v), epsilon);
      if (!ch.length) continue;
      any = true;
      for (const [k, cs] of groups(ch))
        if (cs.length <= SMALL) for (const c of cs) L.push(`${T(parsed[i].t)} ${c.p || '(root)'}: ${fmt(c.old)} -> ${fmt(c.now)}`);
        else { L.push(`${T(parsed[i].t)} ${groupLine(k, cs)}`); for (const c of outliers(cs, epsilon)) L.push(`${T(parsed[i].t)}   outlier ${c.p}: ${fmt(c.old)} -> ${fmt(c.now)}`); }
    }
    if (!any) L.push('(no state change beyond epsilon in the window)');
  }
  const trail = snap.trail, step = Math.max(1, Math.ceil(trail.length / 24));
  const tr = trail.filter((_, i) => i % step === 0 || i === trail.length - 1).map((p) => `${T(p.t)} ${p.x},${p.y}`);
  L.push('', `## Pointer trail (${trail.length} moves, thinned to ${tr.length})`);
  for (let i = 0; i < tr.length; i += 6) L.push(tr.slice(i, i + 6).join(' | '));
  if (!tr.length) L.push('(pointer did not move)');
  L.push('', '## Pointer events');
  for (const e of snap.events) L.push(`${T(e.t)} ${e.type} ${e.x},${e.y}${e.x2 != null ? ` -> ${e.x2},${e.y2} (${((e.t - e.t0) / 1000).toFixed(1)}s)` : ''}`);
  if (!snap.events.length) L.push('(none)');
  if (snap.dom) {
    let d = snap.dom.map((e) => ({ ...e, n: 1 }));
    const raw = (v) => (v === undefined ? '(absent)' : v);
    const line = (e) => e.kind === 'burst' ? `${T(e.t)} ${e.sel}: ${e.n} mutations in one batch` : `${T(e.t)} ${e.sel} ${e.kind}${e.n > 1 ? ` x${e.n}` : ''}: ${e.old !== undefined ? raw(e.old) + ' -> ' : ''}${e.now !== undefined ? raw(e.now) : '(removed)'}`;
    if (d.length > 120) {   // too many: merge consecutive same selector+kind, keeping first old and last new
      const m = [];
      for (const e of d) { const l = m[m.length - 1]; if (l && l.sel === e.sel && l.kind === e.kind && e.kind !== 'burst') { l.now = e.now; l.n++; } else m.push({ ...e }); }
      d = m;
    }
    L.push('', `## DOM changes (${snap.dom.length} mutations${d.length < snap.dom.length ? `, merged to ${d.length}` : ''}; overlay excluded)`, ...d.slice(0, 120).map(line));
    if (d.length > 120) L.push(`... ${d.length - 120} more in ${id}/mutations.json`);
    if (!d.length) L.push('(none)');
  }
  if (snap.digest) L.push('', `## DOM at note time (visible elements: selector, role, own text, x,y wxh in viewport CSS px)`, ...snap.digest.map((l) => '- ' + l));
  if (consoleLog) { L.push('', `## Console and page errors (${consoleLog.length})`); for (const c of consoleLog) L.push(`${T(c.t)} ${c.level}: ${c.text}`); if (!consoleLog.length) L.push('(none)'); }
  if (snap.keys.length) L.push('', '## Keys', ...snap.keys.map((k) => `${T(k.t)} ${k.key}`));
  return { md: L.join('\n') + '\n', state, pointer, mutations, console: consoleJson };
}
