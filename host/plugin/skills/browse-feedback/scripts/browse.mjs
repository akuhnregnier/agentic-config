#!/usr/bin/env node
// browse-feedback CDP client. Run `browse` with no arguments for usage.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildTrace } from './trace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, pos = [];
const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[camel(rest[i].slice(2))] = rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? true : rest[++i];
  else pos.push(rest[i]);
}
const SETTING_FLAGS = ['port', 'dir', 'url', 'serve', 'urlFromOutput', 'readyPath', 'readyTimeout', 'stateExpr', 'hitTestExpr', 'reloadAfter', 'radius', 'dock', 'bufferSeconds', 'sampleMs', 'epsilon', 'hotkey', 'recordKeys', 'recordDom', 'domKeyframe', 'recordConsole', 'frames', 'frameMs', 'frameWidth', 'frameQuality', 'hiresMs', 'traceMaxKB', 'retention', 'logMaxBytes'];
const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
{ const known = new Set([...SETTING_FLAGS, 'project', 'config', 'state', 'hit', 'olderThan', 'dryRun', 'chrome', 'noBuild', 'all', 'status', 'help']);
  const bad = Object.keys(flags).filter((k) => !known.has(k));
  if (bad.length) console.error(`unknown flag${bad.length > 1 ? 's' : ''} ignored: ${bad.map((k) => '--' + kebab(k)).join(', ')}\nknown flags: ${[...known].map((k) => '--' + kebab(k)).join(' ')}`); }
const project = fs.realpathSync(path.resolve(flags.project || '.'));
const cfgFile = path.resolve(flags.config || path.join(project, '.browse-feedback.json'));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const fileCfg = readJson(cfgFile);
const DEFAULTS = { port: 9222, dir: '.browse-feedback', radius: 40, readyPath: '', readyTimeout: 60, dock: 'top', bufferSeconds: 5, sampleMs: 100, epsilon: 0.01, recordDom: true, domKeyframe: true, recordConsole: 'error,warn', frames: true, frameMs: 500, frameWidth: 480, frameQuality: 40, hiresMs: 2000, hotkey: 'alt+shift+F', recordKeys: false, traceMaxKB: 2048, retention: '1h', logMaxBytes: 5 * 1024 * 1024 };
const localFile = (c) => path.resolve(project, c.dir || DEFAULTS.dir, 'local.json');
const layered = () => ({ ...DEFAULTS, ...fileCfg, ...readJson(localFile({ ...DEFAULTS, ...fileCfg, ...(flags.dir && { dir: flags.dir }) })) });   // defaults < .browse-feedback.json < <dir>/local.json (flags on top, below)
const cfg = layered();
for (const k of SETTING_FLAGS)
  if (flags[k] !== undefined) cfg[k] = flags[k];
if (flags.state) cfg.stateExpr = flags.state;
if (flags.hit) cfg.hitTestExpr = flags.hit;
for (const k of ['port', 'radius', 'bufferSeconds', 'sampleMs', 'epsilon', 'traceMaxKB', 'frameMs', 'frameWidth', 'frameQuality', 'hiresMs', 'logMaxBytes']) cfg[k] = +cfg[k];
const on = (v) => v === true || v === 'true';
cfg.recordKeys = on(cfg.recordKeys); cfg.recordDom = cfg.recordDom !== false && cfg.recordDom !== 'false'; cfg.domKeyframe = cfg.domKeyframe !== false && cfg.domKeyframe !== 'false'; cfg.frames = cfg.frames !== false && cfg.frames !== 'false';
// recordConsole: 'off' | comma list of levels (error,warn,log,info,debug) | 'all'
const consoleLevels = (() => { const v = String(cfg.recordConsole); return v === 'false' || v === 'off' ? [] : v === 'all' ? ['error', 'warn', 'log', 'info', 'debug'] : v.split(',').map((x) => x.trim().replace('warning', 'warn')); })();
const dir = path.resolve(project, cfg.dir), inbox = path.join(dir, 'inbox.jsonl'), shots = path.join(dir, 'shots');
const qfile = path.join(dir, 'questions.jsonl'), stateFile = path.join(dir, 'state.json'), logFile = path.join(dir, 'server.log');
const key = crypto.createHash('sha1').update(project).digest('hex').slice(0, 8);   // tab id: window.name = bf:<key>
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
// Every writer of inbox.jsonl / questions.jsonl (appends here, the rewrite in prune) holds this lock, so a `done` or `ask` appended during a prune is never lost.
function withLock(fn) {
  fs.mkdirSync(dir, { recursive: true });
  const l = path.join(dir, '.lock'), t0 = Date.now();
  for (;;) {
    try { fs.mkdirSync(l); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    try { if (Date.now() - fs.statSync(l).mtimeMs > 10000) fs.rmSync(l, { recursive: true, force: true }); } catch {}   // stale: its owner died
    if (Date.now() - t0 > 15000) throw new Error(`lock ${l} busy for 15 s`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
  try { return fn(); } finally { fs.rmSync(l, { recursive: true, force: true }); }
}
const appendTo = (f, o) => withLock(() => fs.appendFileSync(f, JSON.stringify(o) + '\n'));
const appendQ = (o) => appendTo(qfile, o), append = (o) => appendTo(inbox, o);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const writeState = (s) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 1)); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdpUp = async () => { try { return (await fetch(`http://127.0.0.1:${cfg.port}/json/version`)).ok; } catch { return false; } };

// ---- retention: deterministic pruning of old notes and artifacts, only inside <dir>
const parseDuration = (v) => {   // seconds; "off"/0 -> 0 (disabled)
  if (v === undefined || v === null || v === false) return 0;
  const m = String(v).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/);
  if (!m) { if (String(v).trim().toLowerCase() === 'off') return 0; throw new Error(`bad duration "${v}": use seconds or 30m, 1h, 2d, or off`); }
  return +m[1] * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] || 's'];
};
const HARD_CAP = 24;   // unhandled notes and open questions survive until this many times the retention
const sizeOf = (p) => { let n = 0; try { const st = fs.lstatSync(p); if (st.isDirectory()) for (const f of fs.readdirSync(p)) n += sizeOf(path.join(p, f)); else n = st.size; } catch {} return n; };
const idTime = (id) => { const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})/.exec(id); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : null; };
function prune({ retention, dry = false } = {}) {
  const secs = parseDuration(retention ?? cfg.retention), out = { removed: [], notes: 0, lines: 0, bytes: 0, refused: [], off: !secs };
  if (!fs.existsSync(dir)) return out;
  if (cfg.logMaxBytes > 0 && fs.existsSync(logFile) && fs.statSync(logFile).size > cfg.logMaxBytes) {   // keep the newest half; the server appends (O_APPEND), so truncating under it is safe
    const keep = Math.floor(cfg.logMaxBytes / 2), sz = fs.statSync(logFile).size, b = Buffer.alloc(keep), fd = fs.openSync(logFile, 'r');
    fs.readSync(fd, b, 0, keep, sz - keep); fs.closeSync(fd);
    out.bytes += sz - keep; out.removed.push(`${path.relative(dir, logFile)} (log trimmed to the newest ${keep} B)`);
    if (!dry) { fs.truncateSync(logFile, 0); fs.appendFileSync(logFile, b); }
  }
  if (!secs) return out;
  const root = fs.realpathSync(dir), now = Date.now(), old = (t) => now - t > secs * 1000, ancient = (t) => now - t > secs * 1000 * HARD_CAP;
  const rm = (p, what) => {   // deletes only real files/dirs inside <dir>; a symlink or a path that resolves outside is refused
    let st; try { st = fs.lstatSync(p); } catch { return; }
    const real = st.isSymbolicLink() ? null : fs.realpathSync(p);
    if (!real || !(real + path.sep).startsWith(root + path.sep)) { out.refused.push(`${p} (${st.isSymbolicLink() ? 'symlink' : 'outside ' + root})`); return; }
    const n = sizeOf(p); out.bytes += n; out.removed.push(`${path.relative(dir, p)} (${what}, ${n} B)`);
    if (!dry) fs.rmSync(p, { recursive: true, force: true });
  };
  return dry ? body() : withLock(body);
  function body() {
  const inb = readJsonl(inbox), q = readJsonl(qfile);
  const notes = new Map(inb.filter((e) => e.note !== undefined && e.ts).map((e) => [e.id, e]));
  const handled = new Set(inb.filter((e) => e.note === undefined && (e.status === 'done' || e.status === 'wontfix')).map((e) => e.id));
  const dismissed = new Set(q.filter((e) => e.kind === 'dismiss').map((e) => e.ref));
  const openRef = new Set(q.filter((e) => e.kind === 'question' && !dismissed.has(e.id)).map((e) => e.ref));
  const drop = new Set();
  for (const [id, e] of notes) {
    const t = Date.parse(e.ts), keep = !handled.has(id) || openRef.has(id);
    if (old(t) && (!keep || ancient(t))) drop.add(id);
  }
  // artifacts on disk named by note id: of dropped notes, and orphans (no inbox entry) older than retention by the time inside the id
  for (const sub of ['traces', 'shots']) {
    const d = path.join(dir, sub); if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      const id = (/^(\d{17}[a-z0-9]{3})/.exec(f) || [])[1]; if (!id) continue;
      const t = idTime(id);
      if (drop.has(id) || (!notes.has(id) && t !== null && old(t))) rm(path.join(d, f), 'note artifact');
    }
  }
  const keepIn = inb.filter((e) => { const gone = drop.has(e.id) || (!notes.has(e.id) && e.note === undefined && e.ts && old(Date.parse(e.ts))); if (gone) out.lines++; return !gone; });
  const keepQ = q.filter((e) => { const t = Date.parse(e.ts); const gone = e.kind === 'dismiss' ? old(t) || !q.some((x) => x.id === e.ref)
      : old(t) && (e.kind === 'status' || dismissed.has(e.id) || ancient(t)); if (gone) out.lines++; return !gone; });
  out.notes = drop.size;
  if (!dry) {
    const wr = (f, a, was) => { if (a.length === was) return; const tmp = f + '.tmp'; fs.writeFileSync(tmp, a.map((e) => JSON.stringify(e)).join('\n') + (a.length ? '\n' : '')); fs.renameSync(tmp, f); };
    wr(inbox, keepIn, inb.length); wr(qfile, keepQ, q.length);
  }
  return out;
  }
}
const seenRefusals = new Set();   // a refusal repeats on every pass; print each distinct one once
const prunePass = (why) => { try { const r = prune(), fresh = r.refused.filter((x) => !seenRefusals.has(x)); fresh.forEach((x) => seenRefusals.add(x));
  if (r.removed.length || fresh.length) console.error(`prune (${why}): ${r.notes} notes, ${r.lines} lines, ${r.removed.length} paths, ${(r.bytes / 1024).toFixed(0)} KB freed${fresh.length ? `; refused: ${fresh.join(', ')}` : ''}`); } catch (e) { console.error('prune failed: ' + e.message); } };

async function ensureChrome() {
  if (await cdpUp()) return 'reused chrome on ' + cfg.port;
  const cands = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const chrome = cands.find((c) => c && fs.existsSync(c));
  if (!chrome) throw new Error('no Chrome found; set CHROME=/path/to/chrome');
  const profile = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'browse-feedback', `profile-${cfg.port}`);   // throwaway, never the real profile
  fs.mkdirSync(profile, { recursive: true });
  spawn(chrome, [`--remote-debugging-port=${cfg.port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 100; i++) { if (await cdpUp()) return `started chrome on ${cfg.port}, profile ${profile}`; await sleep(200); }
  throw new Error(`chrome did not open port ${cfg.port}`);
}
const normUrl = (s) => (/^\d+$/.test(s) ? `http://localhost:${s}` : /^[a-z]+:\/\//i.test(s) ? s : `http://${s}`);
function checkProtocol(u) {   // waitReady probes with fetch, which only speaks http(s): fail now, not after readyTimeout
  const proto = new URL(u).protocol;
  if (proto !== 'http:' && proto !== 'https:') { console.error(`unsupported URL protocol ${proto} — serve the folder over http (e.g. python3 -m http.server) and pass that URL`); process.exit(2); }
}
async function waitReady(url, secs) {
  const probe = new URL(cfg.readyPath || '', url).href;
  for (let i = 0; i < secs * 5; i++) { try { await fetch(probe); return; } catch {} await sleep(200); }
  throw new Error(`not ready after ${secs}s: ${probe} (see ${path.relative(process.cwd(), logFile)})`);
}
async function ensureServer(st) {
  if (st.server && alive(st.server.pid)) return st.url;
  if (!cfg.serve) { if (!cfg.url) throw new Error('no URL: pass --url U, or set serve + urlFromOutput in .browse-feedback.json (see reference.md, Settings)'); return normUrl(cfg.url); }
  fs.mkdirSync(dir, { recursive: true });
  const off = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0, fd = fs.openSync(logFile, 'a');
  const child = spawn('sh', ['-c', cfg.serve], { cwd: project, detached: true, stdio: ['ignore', fd, fd] });
  child.unref(); st.server = { pid: child.pid, cmd: cfg.serve }; writeState(st);
  let url = cfg.url && normUrl(cfg.url);
  for (let i = 0; !url; i++) {
    if (!alive(child.pid)) throw new Error(`serve command exited; see ${logFile}`);
    if (!cfg.urlFromOutput) throw new Error('serve needs url or urlFromOutput');
    const m = fs.readFileSync(logFile, 'utf8').slice(off).match(new RegExp(cfg.urlFromOutput));
    if (m) url = normUrl(m[1] ?? m[0]);
    else if (i > cfg.readyTimeout * 5) throw new Error(`urlFromOutput never matched; see ${logFile}`);
    else await sleep(200);
  }
  return url;
}
const watchServe = () => {   // report a dead serve child once, whether or not url was given (the viewer just stops answering otherwise)
  let told = false;
  setInterval(() => { const sv = readState().server; if (sv && !alive(sv.pid) && !told) { told = true; console.error(`serve command exited (pid ${sv.pid}, \`${sv.cmd}\`); the page will stop answering. See ${path.relative(process.cwd(), logFile)}; fix it, then run browse start again`); } else if (sv && alive(sv.pid)) told = false; }, 2000);
};
const connect = async () => {
  let browser;
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${cfg.port}`); }
  catch {   // a Chrome with no window left (macOS keeps the process) refuses the attach: open a blank tab and retry
    await fetch(`http://127.0.0.1:${cfg.port}/json/new?about:blank`, { method: 'PUT' }).catch(() => {});
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cfg.port}`);
  }
  const ctx = browser.contexts()[0];
  const tab = async () => { for (const p of ctx.pages()) if (await p.evaluate(() => window.name).catch(() => '') === 'bf:' + key) return p; };
  return { browser, ctx, tab };
};
const mustTab = async (c) => (await c.tab()) || (() => { throw new Error('no tab for this project; run: browse start'); })();
const line = (e) => `[${e.id}] ${e.event} @${e.x},${e.y}${e.x2 != null ? '->' + e.x2 + ',' + e.y2 : ''} ${e.element?.selector || '-'} :: ${e.note}`;


const safe = async (fn) => { try { const v = await fn(); const j = JSON.stringify(v); return j === undefined ? undefined : JSON.parse(j); } catch (e) { return { error: String(e.message || e) }; } };   // always plain JSON: circular/BigInt become {error}, never lose a note
const getState = (page) => (cfg.stateExpr ? safe(() => page.evaluate((e) => (0, eval)(e), cfg.stateExpr)) : null);
const hitAt = (page, x, y, info) => (cfg.hitTestExpr ? safe(() => page.evaluate(([e, x, y, r, canvas]) => {
  const v = new Function('x', 'y', 'r', 'canvas', `return (${e})`)(x, y, r, canvas);
  return typeof v === 'function' ? v({ x, y, r, canvas }) : v;
}, [cfg.hitTestExpr, x, y, cfg.radius, info?.canvas ?? null])) : null);

async function cdpClient(ctx, page) {
  fs.mkdirSync(shots, { recursive: true });
  const live = () => { const c = layered(); if (flags.dock !== undefined) c.dock = flags.dock; return c; };
  const overlay = () => {
    const c = live();
    const pub = { dock: c.dock, bannerCollapsed: !!c.bannerCollapsed, bannerSize: c.bannerSize, bufferSeconds: cfg.bufferSeconds, sampleMs: cfg.sampleMs, hotkey: cfg.hotkey, recordKeys: cfg.recordKeys, binding: '__bf_' + key, recordDom: cfg.recordDom, domKeyframe: cfg.domKeyframe, stateExpr: cfg.stateExpr || null };
    return `window.__bfCfg=${JSON.stringify(pub)};\nif (!window.name) window.name = 'bf:${key}';\n` + fs.readFileSync(path.join(here, 'overlay.js'), 'utf8');
  };
  const undismissed = () => { const q = readJsonl(qfile), gone = new Set(q.filter((e) => e.kind === 'dismiss').map((e) => e.ref)); return q.filter((e) => !gone.has(e.id)); };
  const open = () => undismissed().filter((e) => e.kind === 'question').map((e) => e.id);   // questions not yet dismissed in the page
  const items = () => {
    const inb = readJsonl(inbox), note = (id) => inb.find((e) => e.id === id)?.note?.slice(0, 80);
    return undismissed().filter((e) => e.kind === 'question' || e.kind === 'status').slice(-8).map((e) => ({ ...e, excerpt: note(e.ref) }));
  };
  const push = () => { page.evaluate((l) => window.__bf?.setItems(l), items()).catch(() => {}); };
  const sig = () => [qfile, inbox].map((f) => (fs.existsSync(f) ? fs.statSync(f).size : 0)).join();
  let last = sig(); setInterval(() => { const s = sig(); if (s !== last) { last = s; push(); } }, 300);
  const clog = [];   // console + page errors, last bufferSeconds, CDP client memory only
  const addLog = (level, text) => { const now = Date.now(); clog.push({ t: now, level, text: String(text).slice(0, 400) }); while (clog.length && (clog[0].t < now - cfg.bufferSeconds * 1000 || clog.length > 300)) clog.shift(); };
  page.on('console', (m) => { const l = m.type() === 'warning' ? 'warn' : m.type(); if (consoleLevels.includes(l)) addLog(l, m.text()); });
  page.on('pageerror', (e) => { if (consoleLevels.includes('error')) addLog('error', 'uncaught: ' + (e.message || e)); });
  // rolling frames: low-res every frameMs, hi-res every hiresMs, JPEG via CDP, CDP client memory only; backs off like the state sampler
  const fr = { active: 0, lo: [], hi: [], loMs: cfg.frameMs, hiMs: cfg.hiresMs, loCost: 0, hiCost: 0, loN: 0, hiN: 0, loBytes: 0, hiBytes: 0, backoffs: 0, paused: false };
  const cdp = (cfg.frames || cfg.hiresMs > 0) ? await ctx.newCDPSession(page).catch(() => null) : null;
  // Page.captureScreenshot with a clip scale applies a temporary device-metrics override and restores it afterwards. Two overlapping
  // captures (lo + hi spinners, a frame still in flight after the 2 s race, the hotkey page.screenshot) restore each other's state wrongly
  // and leave the page laid out at the frame width (~480 px) for good. So ALL captures run one at a time through `exclusive()`.
  let tail = Promise.resolve();
  const exclusive = (fn) => { const r = tail.then(fn, fn); tail = r.then(() => {}, () => {}); return r; };
  const grab = async (width, quality) => {
    const r = await Promise.race([exclusive(async () => {   // the lock is held until Chrome answers; only the caller stops waiting after 2 s
      const m = await cdp.send('Page.getLayoutMetrics'), v = m.cssVisualViewport;
      return cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, clip: { x: 0, y: 0, width: v.clientWidth, height: v.clientHeight, scale: Math.min(1, width / v.clientWidth) } });
    }), sleep(2000).then(() => null)]);
    return r && Buffer.from(r.data, 'base64');
  };
  const spin = (kind, intervalKey, width, quality) => {
    const run = async () => {
      const t = Date.now(), t0 = performance.now();
      if (!fr.paused) {
        fr.active++;
        try {
          const buf = await grab(width(), quality());
          const cost = performance.now() - t0;
          if (buf) { fr[kind].push({ t, buf }); fr[kind + 'Bytes'] += buf.length; fr[kind + 'Cost'] = fr[kind + 'N'] ? fr[kind + 'Cost'] * 0.8 + cost * 0.2 : cost; fr[kind + 'N']++; }
          const base = kind === 'lo' ? cfg.frameMs : cfg.hiresMs, cap = Math.max(2000, base);
          if (cost > fr[intervalKey] * 0.2 && fr[intervalKey] < cap) { fr[intervalKey] = Math.min(cap, fr[intervalKey] * 2); fr.backoffs++; }
          else if (cost < fr[intervalKey] * 0.05 && fr[intervalKey] > base) fr[intervalKey] = Math.max(base, fr[intervalKey] / 2);
          const cut = Date.now() - cfg.bufferSeconds * 1000 - 500;
          while (fr[kind].length && fr[kind][0].t < cut) fr[kind].shift();
        } catch {}
        fr.active--;
      }
      setTimeout(run, fr[intervalKey]);
    };
    run();
  };
  if (cdp && cfg.frames) spin('lo', 'loMs', () => cfg.frameWidth, () => cfg.frameQuality);
  if (cdp && cfg.hiresMs > 0) spin('hi', 'hiMs', () => 4096, () => 80);
  const pending = new Map();   // id -> everything captured at hotkey time, waiting for the note text
  // a reload or close while the note dialog is open destroys the dialog: its captured files would stay forever
  const dropPending = () => { for (const e of pending.values()) for (const f of [e.shot, e.crop]) fs.rmSync(f, { force: true }); pending.clear(); };
  page.on('load', dropPending); page.on('close', dropPending);
  const sess = await ctx.newCDPSession(page), bname = '__bf_' + key;
  const handle = async (p) => {
    if (p.sync) { push(); const c = live(); return { prefs: { dock: c.dock, bannerCollapsed: c.bannerCollapsed, bannerSize: c.bannerSize } }; }
    if (p.pref) {   // the page (or any iframe in it) can call this binding: accept only the banner keys, never serve/reloadAfter/hitTestExpr, which would be code execution
      const q = p.pref, ok = {};
      if (['top', 'right', 'bottom', 'left'].includes(q.dock)) ok.dock = q.dock;
      if (typeof q.bannerCollapsed === 'boolean') ok.bannerCollapsed = q.bannerCollapsed;
      if (['normal', 'max'].includes(q.bannerSize)) ok.bannerSize = q.bannerSize;
      const f = localFile(cfg), cur = readJson(f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ ...cur, ...ok }, null, 1)); return;
    }
    if (p.dismiss) { appendQ({ id: 'd' + Date.now().toString(36), kind: 'dismiss', ref: p.dismiss, ts: new Date().toISOString() }); return; }
    if (p.cancel) { const e = pending.get(p.cancel); pending.delete(p.cancel); if (e) for (const f of [e.shot, e.crop]) fs.rmSync(f, { force: true }); return; }
    if (p.shoot) {   // hotkey: state, hit and screenshots first; the dialog is only shown after this returns
      const s = p.shoot, id = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17) + Math.random().toString(36).slice(2, 5);
      const state = await getState(page), hit = await hitAt(page, s.x, s.y, s.info), hit2 = s.x2 != null ? await hitAt(page, s.x2, s.y2, s.info2) : undefined;
      const shot = path.join(shots, `${id}.png`), crop = path.join(shots, `${id}-crop.png`);
      const sealed = { lo: fr.lo.slice(), hi: fr.hi.slice(), stats: { loMs: fr.loMs, hiMs: fr.hiMs, loCost: fr.loCost, hiCost: fr.hiCost, backoffs: fr.backoffs } };   // frames up to the hotkey press
      fr.paused = true; while (fr.active) await sleep(20);   // no frame may show the markers
      let aria;
      await safe(async () => {
        await page.evaluate((pts) => window.__bf.mark(pts), [[s.x, s.y], ...(s.x2 != null ? [[s.x2, s.y2]] : [])]);
        await exclusive(() => page.screenshot({ path: shot }));
        if (cfg.domKeyframe) {
          aria = await page.locator('body').ariaSnapshot({ timeout: 3000 }).catch(() => undefined);
          if (aria !== undefined) aria = await page.evaluate((t) => window.__bf.redactAria(t), aria).catch(() => undefined);   // secret field values masked; if that fails, no aria at all
        }
        const W = s.viewport.w, H = s.viewport.h, S = 300, cx = s.x2 != null ? (s.x + s.x2) / 2 : s.x, cy = s.y2 != null ? (s.y + s.y2) / 2 : s.y;
        const x0 = Math.max(0, Math.min(W - S, Math.round(cx - S / 2))), y0 = Math.max(0, Math.min(H - S, Math.round(cy - S / 2)));
        await exclusive(() => page.screenshot({ path: crop, clip: { x: x0, y: y0, width: Math.min(S, W), height: Math.min(S, H) } }));
      });
      await page.evaluate(() => window.__bf.unmark()).catch(() => {});
      fr.paused = false;
      while (pending.size >= 5) { const [k, e] = pending.entries().next().value; pending.delete(k); for (const f of [e.shot, e.crop]) fs.rmSync(f, { force: true }); }   // the page can call this binding at will: bound what it can park on disk
      pending.set(id, { sealed, aria, consoleLog: clog.filter((c) => c.t >= s.snap.now - cfg.bufferSeconds * 1000), s, state, hit, hit2, shot, crop, openQuestions: open() });
      return id;
    }
    if (p.note) {
      const e0 = pending.get(p.id); if (!e0) return;
      pending.delete(p.id);
      const { s, state, hit, hit2, shot, crop, openQuestions, consoleLog, sealed, aria } = e0, id = p.id;
      const tdir = path.join(dir, 'traces'), raw = path.join(tdir, id), files = [], put = (f, data, what) => { if (data === undefined) return; fs.mkdirSync(path.dirname(path.join(raw, f)), { recursive: true }); fs.writeFileSync(path.join(raw, f), data); if (what) files.push([`${id}/${f}`, what]); };
      const now = s.snap.now, lo = sealed.lo.filter((f) => f.t >= now - cfg.bufferSeconds * 1000 - 300), hi = sealed.hi.filter((f) => f.t >= now - cfg.bufferSeconds * 1000 - 300);
      const nm = (f, i, dirn) => `${dirn}/${String(i).padStart(3, '0')}-t-${Math.max(0, now - f.t)}.jpg`;
      lo.forEach((f, i) => put(nm(f, i, 'frames'), f.buf));
      hi.forEach((f, i) => put(nm(f, i, 'hires'), f.buf));
      let sheet = null;
      if (lo.length) {
        const pick = lo.length > 24 ? lo.filter((_, i) => i % Math.ceil(lo.length / 24) === 0) : lo;
        sheet = await safe(() => page.evaluate(([fs_, cols, cw]) => window.__bf.sheet(fs_, cols, cw), [pick.map((f) => ({ label: `t-${((now - f.t) / 1000).toFixed(2)}s`, b64: f.buf.toString('base64') })), 4, 360]));
        if (typeof sheet === 'string') put('contact-sheet.jpg', Buffer.from(sheet, 'base64'), `the whole window in ONE image (${pick.length} low-res frames, oldest first, time burned in); view this first for anything visual`);
      }
      if (lo.length) files.push([`${id}/frames/`, `${lo.length} low-res JPEGs (${cfg.frameWidth}px wide), file name = ms before the hotkey; open one for a closer look at a moment from the sheet`]);
      if (hi.length) files.push([`${id}/hires/`, `${hi.length} full-size JPEGs, about one per ${cfg.hiresMs} ms; open when text or fine detail matters`]);
      const tr = buildTrace({ id, note: p.note, ev: { type: s.type, x: s.x, y: s.y, x2: s.x2, y2: s.y2 }, snap: s.snap, epsilon: cfg.epsilon, maxBytes: cfg.traceMaxKB * 1024, consoleLog: consoleLevels.length ? consoleLog : undefined,
        files: [...(s.snap.samples.length ? [[`${id}/state.json`, 'every distinct raw stateExpr sample in the window (full state, dt in ms before the hotkey); open to read exact values the summary rounds or groups']] : []),
          ...(s.snap.html ? [[`${id}/dom.html`, 'serialized DOM at the hotkey (outerHTML, overlay removed, capped at 1 MiB); open for exact markup, attributes, classes, inline styles']] : []),
          ...(aria ? [[`${id}/aria.yml`, 'accessibility tree at the hotkey (roles, names, states); open to see what a user or screen reader perceives']] : []),
          ...(s.snap.dom ? [[`${id}/mutations.json`, 'raw DOM mutation log (selector, kind, old/new, dt ms); open when the DOM section is merged or truncated']] : []),
          ...(consoleLevels.length ? [[`${id}/console.json`, `raw console/page-error log (${cfg.recordConsole})`]] : []),
          [`${id}/pointer.json`, 'raw pointer trail, pointer events and keys (if recorded)'], ...files] });
      put('state.json', s.snap.samples.length ? tr.state : undefined); put('dom.html', s.snap.html); put('aria.yml', aria); put('mutations.json', tr.mutations); put('console.json', tr.console); put('pointer.json', tr.pointer);
      const fst = sealed.stats, sz = (a) => Math.round(a.reduce((n, f) => n + f.buf.length, 0) / 1024);
      const extra = `\n## Recorder cost\nframes: ${lo.length} low-res (${sz(lo)} KB, now every ${fst.loMs} ms, avg capture ${fst.loCost.toFixed(1)} ms), ${hi.length} hires (${sz(hi)} KB, avg capture ${fst.hiCost.toFixed(1)} ms), frame back-offs ${fst.backoffs}; state sampling avg ${s.snap.avgCostMs} ms per sample.\n`;
      fs.mkdirSync(tdir, { recursive: true }); fs.writeFileSync(path.join(tdir, id + '.md'), tr.md + extra);
      const e = { id, status: 'new', ts: new Date().toISOString(), note: p.note, event: s.type, x: s.x, y: s.y, x2: s.x2, y2: s.y2, url: s.url, element: s.info, elementEnd: s.info2, viewport: s.viewport,
        state, hit, hitEnd: hit2, openQuestions, console: consoleLevels.length ? { errors: consoleLog.filter((c) => c.level === 'error').length, warnings: consoleLog.filter((c) => c.level === 'warn').length } : undefined, screenshot: path.relative(project, shot), crop: path.relative(project, crop),
        traceMd: path.relative(project, path.join(tdir, id + '.md')), trace: path.relative(project, raw) + '/', contactSheet: typeof sheet === 'string' ? path.relative(project, path.join(raw, 'contact-sheet.jpg')) : undefined };
      append(e);
      console.log(line(e));
      prunePass('note');
      page.evaluate((m) => window.__bf.say(m), 'sent: ' + id).catch(() => {});
    }
  };
  await sess.send('Runtime.addBinding', { name: bname });
  sess.on('Runtime.bindingCalled', async (ev) => {
    if (ev.name !== bname) return;
    const { id, args } = JSON.parse(ev.payload); let r;
    try { r = await handle(args); } catch (e) {
      console.error('handler failed: ' + (e.stack || e));
      if (args.note) try { append({ id: args.id, status: 'new', ts: new Date().toISOString(), note: args.note, event: 'point', error: 'capture failed: ' + (e.message || e) }); } catch {}   // never lose the user's text
    }
    sess.send('Runtime.evaluate', { expression: `window.__bfReply&&window.__bfReply(${id},${JSON.stringify(r === undefined ? null : r)})`, contextId: ev.executionContextId }).catch(() => {});
  });
  const ov = overlay();
  await page.addInitScript(ov);
  await page.evaluate(ov).catch(() => {});   // the already-open document
  push();
}

const watch = (all) => {
  watchServe();
  let off = all ? 0 : (fs.existsSync(inbox) ? fs.statSync(inbox).size : 0), buf = '';
  const pump = () => {
    if (!fs.existsSync(inbox)) return;
    const size = fs.statSync(inbox).size;
    if (size < off) { off = size; buf = ''; return; }   // prune rewrote the file
    if (size === off) return;
    const fd = fs.openSync(inbox, 'r'), b = Buffer.alloc(size - off);
    fs.readSync(fd, b, 0, b.length, off); fs.closeSync(fd); off = size; buf += b;
    const ls = buf.split('\n'); buf = ls.pop();
    for (const l of ls) { try { const e = JSON.parse(l); if (e.status === 'new') console.log(line(e)); } catch {} }
  };
  pump(); setInterval(pump, 300);
};

const killGroup = (pid, sig = 'SIGTERM') => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} } };

if (cmd === 'start') {
  if (cfg.url) checkProtocol(normUrl(cfg.url));
  console.error(await ensureChrome());
  const st = readState();
  const url = await ensureServer(st);
  checkProtocol(url);
  await waitReady(url, +cfg.readyTimeout);
  st.url = url; st.port = cfg.port; st.key = key;
  if (st.cdpClient && alive(st.cdpClient) && st.cdpClient !== process.pid) {
    console.error(`reusing running CDP client (pid ${st.cdpClient}) for ${project}; watching ${path.relative(project, inbox)}`);
    watch(false);
    setInterval(() => { const b = readState().cdpClient; if (!b || !alive(b)) { console.error('CDP client gone'); process.exit(0); } }, 1000);
  } else {
    const c = await connect();
    let page = await c.tab();
    if (!page) {
      page = c.ctx.pages().find((p) => p.url() === 'about:blank') || (await c.ctx.newPage());
      await page.evaluate((k) => { window.name = 'bf:' + k; }, key);
      await page.goto(url);
    }
    if (page.url() === 'about:blank') await page.goto(url);
    await page.bringToFront();
    if (await page.evaluate(() => !!window.__bf).catch(() => false)) await page.reload({ waitUntil: 'load' });   // a left-over overlay from a dead CDP client: start clean
    watchServe(); prunePass('start'); setInterval(() => prunePass('periodic'), 5 * 60 * 1000);
    await cdpClient(c.ctx, page);
    st.cdpClient = process.pid; writeState(st);
    const bye = () => { const s = readState(); if (s.cdpClient === process.pid) { delete s.cdpClient; writeState(s); } process.exit(0); };
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, bye);
    c.browser.on('disconnected', bye);
    page.on('close', () => { console.error('tab closed; run browse start again'); bye(); });
    console.error(`ready: ${url} (${cfg.hotkey} in the page = note; recorder keeps the last ${cfg.bufferSeconds}s in page memory); inbox ${path.relative(project, inbox)}`);
    await new Promise(() => {});
  }
} else if (cmd === 'stop') {
  const st = readState();
  if (st.cdpClient && alive(st.cdpClient)) process.kill(st.cdpClient, 'SIGTERM');
  if (st.server && alive(st.server.pid)) killGroup(st.server.pid);
  if (await cdpUp()) {
    try {   // never close the last tab: a window-less Chrome cannot be attached to again
      const c = await connect(); const p = await c.tab();
      if (p) { if (c.ctx.pages().length > 1) await p.close().catch(() => {}); else { await p.evaluate(() => { window.name = ''; }).catch(() => {}); await p.goto('about:blank').catch(() => {}); } }
      await c.browser.close().catch(() => {});
    } catch {}
    if (flags.chrome) {   // quit the shared Chrome via the raw browser endpoint
      const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${cfg.port}/json/version`)).json()).webSocketDebuggerUrl);
      await new Promise((r) => { ws.onopen = () => ws.send('{"id":1,"method":"Browser.close"}'); ws.onclose = r; ws.onerror = r; setTimeout(r, 3000); });
    }
  }
  fs.rmSync(stateFile, { force: true });
  console.log('stopped');
} else if (cmd === 'config') {
  console.log(JSON.stringify(cfg, null, 1));
} else if (cmd === 'watch') {
  watch(!!flags.all);
} else if (cmd === 'reload') {
  if (cfg.reloadAfter && !flags.noBuild) execSync(cfg.reloadAfter, { cwd: project, stdio: 'inherit' });
  const c = await connect(); const p = await mustTab(c);
  await p.reload({ waitUntil: 'load' }); console.log('reloaded ' + p.url()); await c.browser.close();
} else if (cmd === 'shot') {
  const c = await connect(); const p = await mustTab(c);
  const out = path.resolve(pos[0] || path.join(shots, `shot-${Date.now()}.png`));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await p.screenshot({ path: out }); console.log(out); await c.browser.close();
} else if (cmd === 'hit') {
  const [x, y] = pos.map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('usage: browse hit X Y   (viewport CSS px)');
  const c = await connect(); const p = await mustTab(c);
  const info = await p.evaluate(([x, y]) => window.__bf?.info(x, y) ?? null, [x, y]);
  console.log(JSON.stringify({ x, y, r: cfg.radius, canvas: info?.canvas ?? null, hit: (await hitAt(p, x, y, info)) ?? null, state: (await getState(p)) ?? null }, null, 1));
  await c.browser.close();
} else if (cmd === 'prune') {
  const r = prune({ retention: flags.olderThan ?? cfg.retention, dry: !!flags.dryRun });
  if (r.off) console.log('retention is off: notes kept (set retention, or pass --older-than 1h)');
  { for (const x of r.removed) console.log((flags.dryRun ? 'would remove ' : 'removed ') + x); for (const x of r.refused) console.log('refused ' + x);
    console.log(`${flags.dryRun ? 'would free' : 'freed'} ${(r.bytes / 1024).toFixed(0)} KB: ${r.notes} notes, ${r.lines} log lines`); }
} else if (cmd === 'say') {
  appendQ({ id: 's' + Date.now().toString(36), kind: 'status', text: pos.join(' '), ts: new Date().toISOString() });
} else if (cmd === 'ask') {
  appendQ({ id: 'q' + Date.now().toString(36), kind: 'question', ref: pos[0], text: pos.slice(1).join(' '), ts: new Date().toISOString() });
} else if (cmd === 'done') {
  append({ id: pos[0], status: flags.status || 'done', ts: new Date().toISOString(), msg: pos.slice(1).join(' ') });
} else {
  console.log(`usage: browse <cmd> [--project DIR] [--port 9222]
  start [--url U | --serve CMD] [--url-from-output RE] [--state EXPR] [--hit EXPR]
        ensure Chrome + server + tab + overlay, then print one line per note (run in background; idempotent)
  stop [--chrome]            kill this project's CDP client, server and tab (--chrome also quits the shared Chrome)
  watch [--all]              print new notes only (no CDP client)
  ask NOTE_ID TEXT           question in the page banner (the user replies with an ordinary note; its openQuestions lists it)
  say TEXT                   status message in the page banner
  config                     print the effective settings (defaults < .browse-feedback.json < <dir>/local.json < flags)
  hit X Y                    run hitTestExpr at viewport CSS px X,Y and stateExpr on the live tab, print JSON (no note made)
  reload [--no-build] | shot [FILE]
  prune [--older-than 1h] [--dry-run]   delete notes and artifacts older than retention (handled notes only; unhandled ones live 24x longer)
  done ID [msg] [--status done|wontfix|asked]
config: <project>/.browse-feedback.json, <dir>/local.json (wins), flags (win over both; --config FILE replaces the json); every setting and default is in reference.md (Settings table).`);
  if (cmd && !['help', '--help', '-h'].includes(cmd)) { console.error(`unknown command: ${cmd}`); process.exitCode = 1; }
}
