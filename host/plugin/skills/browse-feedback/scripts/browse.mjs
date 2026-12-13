#!/usr/bin/env node
// browse-feedback: serve | watch | reload | shot | say | done.  Run `node feedback.mjs` for usage.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, pos = [];
const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[camel(rest[i].slice(2))] = rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? true : rest[++i];
  else pos.push(rest[i]);
}
const project = fs.realpathSync(path.resolve(flags.project || '.'));
const cfgFile = path.resolve(flags.config || path.join(project, '.browse-feedback.json'));
const fileCfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
if (fileCfg.hitExpr && !fileCfg.hitTestExpr) fileCfg.hitTestExpr = fileCfg.hitExpr;
const cfg = { port: 9222, dir: '.browse-feedback', radius: 40, readyPath: '', readyTimeout: 60, ...fileCfg };
for (const k of ['port', 'dir', 'url', 'serve', 'urlFromOutput', 'readyPath', 'readyTimeout', 'stateExpr', 'hitTestExpr', 'reloadAfter', 'radius'])
  if (flags[k] !== undefined) cfg[k] = flags[k];
if (flags.state) cfg.stateExpr = flags.state;
if (flags.hit) cfg.hitTestExpr = flags.hit;
cfg.port = +cfg.port; cfg.radius = +cfg.radius;
const dir = path.resolve(project, cfg.dir), inbox = path.join(dir, 'inbox.jsonl'), shots = path.join(dir, 'shots');
const qfile = path.join(dir, 'questions.jsonl'), stateFile = path.join(dir, 'state.json'), logFile = path.join(dir, 'server.log');
const key = crypto.createHash('sha1').update(project).digest('hex').slice(0, 8);   // tab id: window.name = bf:<key>
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const appendTo = (f, o) => { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(f, JSON.stringify(o) + '\n'); };
const appendQ = (o) => appendTo(qfile, o), append = (o) => appendTo(inbox, o);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const writeState = (s) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 1)); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdpUp = async () => { try { return (await fetch(`http://127.0.0.1:${cfg.port}/json/version`)).ok; } catch { return false; } };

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
async function waitReady(url, secs) {
  const probe = new URL(cfg.readyPath || '', url).href;
  for (let i = 0; i < secs * 5; i++) { try { await fetch(probe); return; } catch {} await sleep(200); }
  throw new Error(`not ready after ${secs}s: ${probe} (see ${path.relative(process.cwd(), logFile)})`);
}
async function ensureServer(st) {
  if (st.server && alive(st.server.pid)) return st.url;
  if (!cfg.serve) { if (!cfg.url) throw new Error('need --url, or a serve command (+ urlFromOutput) in .browse-feedback.json'); return normUrl(cfg.url); }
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
const connect = async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cfg.port}`);
  const ctx = browser.contexts()[0];
  const tab = async () => { for (const p of ctx.pages()) if (await p.evaluate(() => window.name).catch(() => '') === 'bf:' + key) return p; };
  return { browser, ctx, tab };
};
const mustTab = async (c) => (await c.tab()) || (() => { throw new Error('no tab for this project; run: browse start'); })();
const line = (e) => e.event === 'answer' ? `[${e.id}] ANSWER to ${e.question} (note ${e.ref}) :: ${e.note}` : `[${e.id}] ${e.event} @${e.x},${e.y}${e.x2 != null ? '->' + e.x2 + ',' + e.y2 : ''} ${e.element?.selector || '-'} :: ${e.note}`;


const safe = async (fn) => { try { const v = await fn(); const j = JSON.stringify(v); return j === undefined ? undefined : JSON.parse(j); } catch (e) { return { error: String(e.message || e) }; } };   // always plain JSON: circular/BigInt become {error}, never lose a note
const getState = (page) => (cfg.stateExpr ? safe(() => page.evaluate((e) => (0, eval)(e), cfg.stateExpr)) : null);
const hitAt = (page, x, y, info) => (cfg.hitTestExpr ? safe(() => page.evaluate(([e, x, y, r, canvas]) => {
  const v = new Function('x', 'y', 'r', 'canvas', `return (${e})`)(x, y, r, canvas);
  return typeof v === 'function' ? v({ x, y, r, canvas }) : v;
}, [cfg.hitTestExpr, x, y, cfg.radius, info?.canvas ?? null])) : null);

async function bridge(ctx, page) {
  fs.mkdirSync(shots, { recursive: true });
  const overlay = `if (!window.name) window.name = 'bf:${key}';\n` + fs.readFileSync(path.join(here, 'overlay.js'), 'utf8');
  const items = () => {
    const inb = readJsonl(inbox), answered = new Set(inb.filter((e) => e.event === 'answer').map((e) => e.question));
    const note = (id) => inb.find((e) => e.id === id)?.note?.slice(0, 80);
    return readJsonl(qfile).filter((q) => q.kind !== 'question' || !answered.has(q.id)).slice(-8).map((q) => ({ ...q, excerpt: note(q.ref) }));
  };
  const push = () => { page.evaluate((l) => window.__bf?.setItems(l), items()).catch(() => {}); };
  const sig = () => [qfile, inbox].map((f) => (fs.existsSync(f) ? fs.statSync(f).size : 0)).join();
  let last = sig(); setInterval(() => { const s = sig(); if (s !== last) { last = s; push(); } }, 300);
  await page.exposeBinding('__bfSend', async ({ page }, p) => {
    if (p.getState) return getState(page);
    if (p.sync) { page.evaluate((l) => window.__bf?.setItems(l), items()).catch(() => {}); return; }
    if (p.answer) {
      const e = { id: 'a' + Date.now().toString(36), status: 'new', ts: new Date().toISOString(), event: 'answer', note: p.answer, question: p.question, ref: p.ref, url: p.url, x: '-', y: '-' };
      append(e); console.log(line(e)); return;
    }
    const id = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17) + Math.random().toString(36).slice(2, 5);
    const state = await getState(page);
    const hit = await hitAt(page, p.x, p.y, p.info);
    const hit2 = p.x2 != null ? await hitAt(page, p.x2, p.y2, p.info2) : undefined;
    const shot = path.join(shots, `${id}.png`), crop = path.join(shots, `${id}-crop.png`);
    await safe(async () => {
      await page.evaluate((pts) => window.__bf.mark(pts), [[p.x, p.y], ...(p.x2 != null ? [[p.x2, p.y2]] : [])]);
      await page.screenshot({ path: shot });
      const W = p.viewport.w, H = p.viewport.h, S = 300, cx = p.x2 != null ? (p.x + p.x2) / 2 : p.x, cy = p.y2 != null ? (p.y + p.y2) / 2 : p.y;
      const x0 = Math.max(0, Math.min(W - S, Math.round(cx - S / 2))), y0 = Math.max(0, Math.min(H - S, Math.round(cy - S / 2)));
      await page.screenshot({ path: crop, clip: { x: x0, y: y0, width: Math.min(S, W), height: Math.min(S, H) } });
      await page.evaluate(() => window.__bf.unmark());
    });
    const e = { id, status: 'new', ts: new Date().toISOString(), note: p.note, event: p.type, x: p.x, y: p.y, x2: p.x2, y2: p.y2,
      url: p.url, element: p.info, elementEnd: p.info2, viewport: p.viewport, stateBefore: p.stateBefore, state, hit, hitEnd: hit2,
      screenshot: path.relative(project, shot), crop: path.relative(project, crop) };
    append(e);
    console.log(line(e));
    page.evaluate((m) => window.__bf.say(m), 'sent: ' + id).catch(() => {});
  });
  await page.addInitScript(overlay);
  await page.evaluate(overlay).catch(() => {});   // the already-open document
  page.evaluate((l) => window.__bf?.setItems(l), items()).catch(() => {});
}

const watch = (all) => {
  let off = all ? 0 : (fs.existsSync(inbox) ? fs.statSync(inbox).size : 0), buf = '';
  const pump = () => {
    if (!fs.existsSync(inbox)) return;
    const size = fs.statSync(inbox).size;
    if (size <= off) return;
    const fd = fs.openSync(inbox, 'r'), b = Buffer.alloc(size - off);
    fs.readSync(fd, b, 0, b.length, off); fs.closeSync(fd); off = size; buf += b;
    const ls = buf.split('\n'); buf = ls.pop();
    for (const l of ls) { try { const e = JSON.parse(l); if (e.status === 'new') console.log(line(e)); } catch {} }
  };
  pump(); setInterval(pump, 300);
};

const killGroup = (pid, sig = 'SIGTERM') => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} } };

if (cmd === 'start') {
  console.error(await ensureChrome());
  const st = readState();
  const url = await ensureServer(st);
  await waitReady(url, +cfg.readyTimeout);
  st.url = url; st.port = cfg.port; st.key = key;
  if (st.bridge && alive(st.bridge) && st.bridge !== process.pid) {
    console.error(`reusing running bridge (pid ${st.bridge}) for ${project}; watching ${path.relative(project, inbox)}`);
    watch(false);
    setInterval(() => { const b = readState().bridge; if (!b || !alive(b)) { console.error('bridge gone'); process.exit(0); } }, 1000);
  } else {
    const c = await connect();
    let page = await c.tab();
    if (!page) {
      page = c.ctx.pages().find((p) => p.url() === 'about:blank') || (await c.ctx.newPage());
      await page.evaluate((k) => { window.name = 'bf:' + k; }, key);
      await page.goto(url);
    }
    await page.bringToFront();
    await bridge(c.ctx, page);
    st.bridge = process.pid; writeState(st);
    const bye = () => { const s = readState(); if (s.bridge === process.pid) { delete s.bridge; writeState(s); } process.exit(0); };
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, bye);
    c.browser.on('disconnected', bye);
    page.on('close', () => { console.error('tab closed; run browse start again'); bye(); });
    console.error(`ready: ${url} (alt+shift+F in the page = feedback mode); inbox ${path.relative(project, inbox)}`);
    await new Promise(() => {});
  }
} else if (cmd === 'stop') {
  const st = readState();
  if (st.bridge && alive(st.bridge)) process.kill(st.bridge, 'SIGTERM');
  if (st.server && alive(st.server.pid)) killGroup(st.server.pid);
  if (await cdpUp()) {
    try { const c = await connect(); const p = await c.tab(); if (p) await p.close().catch(() => {}); await c.browser.close().catch(() => {}); } catch {}
    if (flags.chrome) {   // quit the shared Chrome via the raw browser endpoint
      const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${cfg.port}/json/version`)).json()).webSocketDebuggerUrl);
      await new Promise((r) => { ws.onopen = () => ws.send('{"id":1,"method":"Browser.close"}'); ws.onclose = r; ws.onerror = r; setTimeout(r, 3000); });
    }
  }
  fs.rmSync(stateFile, { force: true });
  console.log('stopped');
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
  stop [--chrome]            kill this project's bridge, server and tab (--chrome also quits the shared Chrome)
  watch [--all]              print new notes only (no bridge)
  ask NOTE_ID TEXT           question in the page banner; the answer arrives as an inbox entry (event answer)
  say TEXT                   status message in the page banner
  hit X Y                    run hitTestExpr at viewport CSS px X,Y and stateExpr on the live tab, print JSON (no note made)
  reload [--no-build] | shot [FILE]
  done ID [msg] [--status done|wontfix|asked]
config <project>/.browse-feedback.json (all optional, flags override): port dir url serve urlFromOutput readyPath readyTimeout
  stateExpr hitTestExpr radius reloadAfter. hitTestExpr: JS expression over x,y,r,canvas, or a function taking {x,y,r,canvas}.`);
}
