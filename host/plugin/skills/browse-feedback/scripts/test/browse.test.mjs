// Run from the skill dir: node --test scripts/test/   (node:test only; the browser tests skip when no Chrome is found)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BROWSE = path.join(here, '..', 'browse.mjs'), OVERLAY = path.join(here, '..', 'overlay.js');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-test-')));
const run = (project, args) => spawnSync('node', [BROWSE, args[0], '--project', project, ...args.slice(1)], { encoding: 'utf8' });
const id = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/[-:.TZ]/g, '').slice(0, 17) + 'abc';
const D = '.browse-feedback';

// A project with notes: [{ago ms, handled?}] -> note lines (+ done line), traces and shots on disk. Returns ids.
function seed(project, notes, extra = {}) {
  const d = path.join(project, D); fs.mkdirSync(path.join(d, 'traces'), { recursive: true }); fs.mkdirSync(path.join(d, 'shots'), { recursive: true });
  const ids = [], lines = [];
  notes.forEach((n, i) => {
    const nid = id(n.ago).slice(0, 17) + String(i).padStart(3, 'a'); ids.push(nid);
    lines.push({ id: nid, status: 'new', ts: new Date(Date.now() - n.ago).toISOString(), note: 'n' + i });
    if (n.handled) lines.push({ id: nid, status: 'done', ts: new Date().toISOString(), msg: 'ok' });
    fs.writeFileSync(path.join(d, 'traces', nid + '.md'), 'x'); fs.mkdirSync(path.join(d, 'traces', nid)); fs.writeFileSync(path.join(d, 'traces', nid, 'state.json'), '{}');
    fs.writeFileSync(path.join(d, 'shots', nid + '.png'), 'x');
  });
  fs.writeFileSync(path.join(d, 'inbox.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (extra.questions) fs.writeFileSync(path.join(d, 'questions.jsonl'), extra.questions(ids).map((l) => JSON.stringify(l)).join('\n') + '\n');
  return ids;
}
const has = (project, nid) => fs.existsSync(path.join(project, D, 'traces', nid + '.md'));
const inboxIds = (project) => fs.readFileSync(path.join(project, D, 'inbox.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const MIN = 60000;

test('prune: retention removes old handled notes with their artifacts, keeps fresh ones', () => {
  const p = tmp(); const [old, fresh] = seed(p, [{ ago: 90 * MIN, handled: true }, { ago: 5 * MIN, handled: true }]);
  const r = run(p, ['prune', '--older-than', '1h']); assert.equal(r.status, 0, r.stderr);
  assert.ok(!has(p, old)); assert.ok(!fs.existsSync(path.join(p, D, 'traces', old))); assert.ok(!fs.existsSync(path.join(p, D, 'shots', old + '.png')));
  assert.ok(has(p, fresh));
  assert.deepEqual(new Set(inboxIds(p).map((e) => e.id)), new Set([fresh]));
});

test('prune: an unhandled note and a note with an open question survive retention', () => {
  const p = tmp(); const [unhandled, asked, gone] = seed(p, [{ ago: 90 * MIN }, { ago: 90 * MIN, handled: true }, { ago: 90 * MIN, handled: true }],
    { questions: (ids) => [{ id: 'q1', kind: 'question', ref: ids[1], text: '?', ts: new Date().toISOString() }] });
  run(p, ['prune', '--older-than', '1h']);
  assert.ok(has(p, unhandled)); assert.ok(has(p, asked)); assert.ok(!has(p, gone));
});

test('prune: hard cap removes even unhandled notes after 24x retention', () => {
  const p = tmp(); const [ancient, young] = seed(p, [{ ago: 25 * 60 * MIN }, { ago: 23 * 60 * MIN }]);
  run(p, ['prune', '--older-than', '1h']);
  assert.ok(!has(p, ancient)); assert.ok(has(p, young));
});

test('prune: --dry-run changes nothing and says what it would do', () => {
  const p = tmp(); const [old] = seed(p, [{ ago: 90 * MIN, handled: true }]);
  const before = fs.readFileSync(path.join(p, D, 'inbox.jsonl'), 'utf8');
  const r = run(p, ['prune', '--older-than', '1h', '--dry-run']);
  assert.match(r.stdout, /would remove/); assert.ok(has(p, old)); assert.equal(fs.readFileSync(path.join(p, D, 'inbox.jsonl'), 'utf8'), before);
});

test('prune: refuses a symlink and never touches its target', () => {
  const p = tmp(), outside = tmp(); fs.writeFileSync(path.join(outside, 'precious'), 'keep');
  const [old] = seed(p, [{ ago: 90 * MIN, handled: true }]);
  fs.rmSync(path.join(p, D, 'traces', old), { recursive: true }); fs.symlinkSync(outside, path.join(p, D, 'traces', old));
  const r = run(p, ['prune', '--older-than', '1h']);
  assert.match(r.stdout, /refused .*symlink/); assert.equal(fs.readFileSync(path.join(outside, 'precious'), 'utf8'), 'keep');
});

test('prune: rewrite is atomic (no temp or lock left) and concurrent done appends all survive', async () => {
  const p = tmp(); const d = path.join(p, D);
  seed(p, Array.from({ length: 40 }, () => ({ ago: 90 * MIN, handled: true })));
  const go = (args) => new Promise((res) => spawn('node', [BROWSE, ...args, '--project', p], { stdio: 'ignore' }).on('exit', res));
  const jobs = [go(['prune', '--older-than', '1h'])];
  for (let i = 0; i < 25; i++) jobs.push(go(['done', `y${i}`, 'm']));
  jobs.push(go(['prune', '--older-than', '1h']));
  await Promise.all(jobs);
  const got = new Set(inboxIds(p).filter((e) => e.status === 'done').map((e) => e.id));
  for (let i = 0; i < 25; i++) assert.ok(got.has(`y${i}`), `done y${i} lost`);
  assert.equal(fs.readdirSync(d).filter((f) => f.endsWith('.tmp') || f === '.lock').length, 0);
});

test('duration parsing: seconds, m, h, d, off; garbage is an error', () => {
  const p = tmp(); const [n] = seed(p, [{ ago: 90 * 1000, handled: true }]);   // 90 s old
  const kept = (d) => run(p, ['prune', '--older-than', d, '--dry-run']).stdout.includes('would remove traces');
  assert.equal(kept('120'), false); assert.equal(kept('60'), true); assert.equal(kept('2m'), false); assert.equal(kept('1m'), true);
  assert.equal(kept('1h'), false); assert.equal(kept('0.5m'), true); assert.equal(kept('1d'), false);
  assert.match(run(p, ['prune', '--older-than', 'off']).stdout, /retention is off/);
  const bad = run(p, ['prune', '--older-than', '2x']); assert.notEqual(bad.status, 0); assert.match(bad.stderr, /bad duration "2x"/);
  assert.ok(has(p, n));
});

test('config layering: flag > local.json > .browse-feedback.json > default', () => {
  const p = tmp(); fs.mkdirSync(path.join(p, D));
  fs.writeFileSync(path.join(p, '.browse-feedback.json'), JSON.stringify({ radius: 11, bufferSeconds: 7, epsilon: 0.5 }));
  fs.writeFileSync(path.join(p, D, 'local.json'), JSON.stringify({ radius: 22, bufferSeconds: 9 }));
  const c = JSON.parse(run(p, ['config', '--radius', '33']).stdout);
  assert.equal(c.radius, 33); assert.equal(c.bufferSeconds, 9); assert.equal(c.epsilon, 0.5); assert.equal(c.sampleMs, 100);
});

test('config layering: --dir moves local.json with it', () => {
  const p = tmp(); fs.mkdirSync(path.join(p, 'alt'));
  fs.writeFileSync(path.join(p, 'alt', 'local.json'), JSON.stringify({ radius: 22 }));
  assert.equal(JSON.parse(run(p, ['config', '--dir', 'alt']).stdout).radius, 22);
});

test('unknown flags are warned about on stderr with the known list; known ones are silent', () => {
  const p = tmp();
  const r = run(p, ['config', '--bufferSecs', '3', '--radius', '5']);
  assert.match(r.stderr, /unknown flag ignored: --buffer-secs/); assert.match(r.stderr, /--buffer-seconds/); assert.equal(JSON.parse(r.stdout).radius, 5);
  assert.equal(run(p, ['config', '--radius', '5']).stderr, '');
});

test('start: a file:// URL fails at once with one stderr line, before any Chrome or server work', () => {
  const p = tmp(), t0 = Date.now();
  const r = spawnSync('node', [BROWSE, 'start', '--project', p, '--url', 'file:///tmp/page.html', '--port', '9229'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 2); assert.ok(Date.now() - t0 < 5000, 'took ' + (Date.now() - t0) + 'ms');
  assert.match(r.stderr, /^unsupported URL protocol file: — serve the folder over http/); assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.existsSync(path.join(p, D, 'state.json')), false);
});

// ---------------------------------------------------------------- browser tests (overlay in a real page)
const chromePath = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((c) => c && fs.existsSync(c));
async function withPage(html, init, fn) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(`window.__bfCfg=${JSON.stringify({ bufferSeconds: 5, sampleMs: 50, binding: '__none' })};`);
    await page.addInitScript(fs.readFileSync(OVERLAY, 'utf8'));   // before the app's own scripts, as in browse start
    await page.addInitScript(init || '');
    await page.route('http://bf.test/', (r) => r.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://bf.test/'); await fn(page);
  } finally { await browser.close(); }
}
const SECRETS = `<form><input id=pw type=password value=attr-secret><input id=cc autocomplete="cc-number"><input id=otp autocomplete="one-time-code"><input id=cur autocomplete="current-password">
  <input id=plain value=visible-text><textarea id=ta autocomplete="cc-csc">ta-secret</textarea></form>`;

test('redaction: secret values stay out of DOM keyframe, digest, mutation log and aria', { skip: !chromePath && 'no Chrome' }, async () => {
  await withPage(SECRETS, '', async (page) => {
    await page.evaluate(() => { document.querySelector('#pw').value = 'typed-pw'; document.querySelector('#cc').value = '4111111111111111'; document.querySelector('#otp').value = '123456'; document.querySelector('#cur').value = 'cur-secret'; document.querySelector('#plain').value = 'plain-typed'; });
    await page.evaluate(() => { document.querySelector('#pw').setAttribute('value', 'mutated-secret'); document.querySelector('#ta').firstChild.data = 'mutated-ta'; });
    await page.waitForTimeout(100);
    const snap = await page.evaluate(() => window.__bf.snapshot());
    const all = JSON.stringify(snap.dom) + snap.html + snap.digest.join('\n');
    for (const s of ['attr-secret', 'typed-pw', '4111111111111111', '123456', 'cur-secret', 'ta-secret', 'mutated-secret', 'mutated-ta']) assert.ok(!all.includes(s), `${s} leaked`);
    assert.ok(snap.digest.join('\n').includes('plain-typed'), 'non-secret values stay visible');
    assert.ok(snap.html.includes('visible-text'));
    const aria = await page.evaluate((t) => window.__bf.redactAria(t), await page.locator('body').ariaSnapshot());
    assert.ok(/\*\*\*/.test(aria));
    for (const s of ['typed-pw', '4111111111111111', '123456', 'cur-secret']) assert.ok(!aria.includes(s), `${s} leaked in aria`);
    assert.ok(aria.includes('plain-typed'));
  });
});

test('note dialog: app capture-phase key handlers do not see typing, Enter still sends', { skip: !chromePath && 'no Chrome' }, async () => {
  const appHandlers = `window.__seen = []; for (const t of ['keydown','keyup','keypress','input']) { window.addEventListener(t, (e) => window.__seen.push(t + ':' + (e.key || '')), true); document.addEventListener(t, (e) => window.__seen.push('doc-' + t), true); }`;
  await withPage('<body><p>app</p></body>', appHandlers, async (page) => {
    await page.mouse.move(50, 50);
    await page.keyboard.press('Alt+Shift+KeyF');
    await page.waitForSelector('[data-bf-dialog] textarea');
    await page.evaluate(() => { window.__seen.length = 0; });
    await page.keyboard.type('hello 12');
    assert.equal(await page.inputValue('[data-bf-dialog] textarea'), 'hello 12');
    assert.deepEqual(await page.evaluate(() => window.__seen), [], 'app saw dialog keystrokes');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-bf-dialog]', { state: 'detached' });
    await page.keyboard.press('x');
    assert.ok((await page.evaluate(() => window.__seen)).some((s) => s.startsWith('keydown:x')), 'app gets keys again after the dialog closes');
  });
});

test('regression: a note taken right after start (frames on) leaves the page at full size and the shots full size', { skip: !chromePath && 'no Chrome' }, async () => {
  // Overlapping Page.captureScreenshot calls with a clip scale (lo + hi frames, hotkey screenshot) used to leave the emulated device
  // metrics at the frame width (~480 px): page shrunk, screenshot and crop broken.
  const { chromium } = await import('playwright-core');
  const http = await import('node:http');
  const srv = http.createServer((_, r) => { r.setHeader('content-type', 'text/html'); r.end('<body style="margin:0"><canvas id=c width=1200 height=900 style="width:100vw;height:100vh"></canvas><script>const x=document.getElementById("c").getContext("2d");(function f(){x.fillStyle="hsl("+(Date.now()/9%360)+",70%,50%)";x.fillRect(0,0,1200,900);requestAnimationFrame(f)})()</script></body>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = 19000 + Math.floor(Math.random() * 900), project = tmp(), chrome = process.env.CHROME || chromePath;
  const child = spawn('node', [BROWSE, 'start', '--project', project, '--url', `http://127.0.0.1:${srv.address().port}/`, '--port', String(port), '--frame-ms', '100', '--hires-ms', '200'], { env: { ...process.env, CHROME: chrome, XDG_CACHE_HOME: project }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  let browser;
  try {
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 200));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    let page; for (let i = 0; i < 100 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith('http://127.0.0.1')); await new Promise((r) => setTimeout(r, 100)); }
    await page.waitForFunction(() => window.__bf, null, { timeout: 30000 });
    const full = await page.evaluate(() => innerWidth);
    assert.ok(full > 600, 'test window too small');
    await page.mouse.move(200, 200);
    for (let n = 0; n < 4; n++) {   // note after note, as fast as possible
      await page.keyboard.press('Alt+Shift+KeyF'); await page.waitForSelector('[data-bf-dialog] textarea');
      await page.keyboard.type('n' + n); await page.keyboard.press('Enter'); await page.waitForSelector('[data-bf-dialog]', { state: 'detached' });
      assert.equal(await page.evaluate(() => innerWidth), full, 'page layout shrank after note ' + n);
    }
    const inbox = path.join(project, D, 'inbox.jsonl'), read = () => (fs.existsSync(inbox) ? fs.readFileSync(inbox, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((n) => n.screenshot) : []);
    for (let i = 0; i < 50 && read().length < 4; i++) await new Promise((r) => setTimeout(r, 200));
    const notes = read();
    assert.ok(notes.length >= 1);
    for (const nt of notes) {
      const w = fs.readFileSync(path.join(project, nt.screenshot)).readUInt32BE(16), cw = fs.readFileSync(path.join(project, nt.crop)).readUInt32BE(16);
      assert.ok(w >= full, `screenshot ${w}px < page ${full}px`); assert.ok(cw >= 300, 'crop width ' + cw);
    }
  } finally {
    await browser?.close().catch(() => {}); child.kill('SIGTERM');
    spawnSync('node', [BROWSE, 'stop', '--project', project, '--port', String(port), '--chrome']); srv.close();
  }
});
