// Injected into every page. App-agnostic. Always-on recorder (page memory only) + note dialog on a hotkey + agent banner.
// The app always receives pointer events; nothing leaves the page until a note is sent. Config arrives as window.__bfCfg.
(() => {
  if (window.__bf) return;
  const C = Object.assign({ dock: 'top', bufferSeconds: 5, sampleMs: 100, hotkey: 'alt+shift+F', recordKeys: false, binding: '', recordDom: true, domKeyframe: true, stateExpr: null }, window.__bfCfg || {});
  // RPC to the CDP client over a CDP binding named per project (Playwright's exposeBinding shares one global name between all clients on a page, so a second project's CDP client would steal replies)
  const pend = new Map(); let seq = 0;
  window.__bfReply = (id, r) => { const f = pend.get(id); pend.delete(id); if (f) f(r); };
  window.__bfSend = (args) => new Promise((res) => { const b = window[C.binding]; if (!b) return res(undefined); const id = ++seq; pend.set(id, res); b(JSON.stringify({ id, args })); });
  const DOCKS = ['top', 'right', 'bottom', 'left'];
  const prefs = { dock: DOCKS.includes(C.dock) ? C.dock : 'top', collapsed: !!C.bannerCollapsed, size: C.bannerSize === 'max' ? 'max' : 'normal' };
  let items = [], root, banner, toast, dlg, dlgKey = null, busy = false, last = null;
  const KEY = String(C.hotkey).split('+').map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase()).join('+');   // 'alt+shift+F' -> 'Alt+Shift+F'
  // The note dialog owns the keyboard while it is open: this window-capture listener is registered first (init script), so it runs before any
  // app capture handler on window/document; the event then goes no further and the dialog logic runs from here.
  for (const t of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input']) addEventListener(t, (e) => {
    if (!dlg || !dlg.contains(e.target)) return;
    e.stopImmediatePropagation();
    if (t === 'keydown' && dlgKey) dlgKey(e);
  }, true);
  // Secrets: values of these fields never reach a trace (DOM keyframe, digest, mutation log, aria tree)
  const SECRET = 'input[type=password i],[autocomplete*="password" i],[autocomplete*="cc-" i],[autocomplete*="one-time-code" i]';
  const isSecret = (el) => !!(el && el.matches && el.matches(SECRET));
  const hide = (el, v) => (isSecret(el) && v != null ? '***' : v);
  const redactAria = (text) => {   // aria snapshot text: mask the live value of secret fields on their textbox-like lines
    const vals = [...document.querySelectorAll(SECRET)].map((e) => e.value).filter((v) => typeof v === 'string' && v !== '');
    if (!vals.length) return text;
    return String(text).split('\n').map((l) => (/^\s*-\s*(textbox|searchbox|combobox|spinbutton)\b/.test(l) ? vals.reduce((a, v) => a.split(v).join('***'), l) : l)).join('\n');
  };
  const css = 'position:fixed;z-index:2147483647;font:13px system-ui,sans-serif;';
  const mk = (tag, style, parent) => { const e = document.createElement(tag); e.style.cssText = style; (parent || root).appendChild(e); return e; };

  // ---------------------------------------------------------------- recorder
  const win = () => C.bufferSeconds * 1000;
  const base = Math.max(10, +C.sampleMs || 100), cap = Math.max(1000, base);
  const rec = { interval: base, samples: [], trail: [], events: [], keys: [], dom: [], cost: 0, n: 0, backoffs: 0, error: null };
  const prune = (now) => {
    const cut = now - win();
    while (rec.samples.length > 1 && rec.samples[1].t < cut) rec.samples.shift();   // samples[0] = last state at or before the window start (the keyframe)
    for (const k of ['trail', 'events', 'keys', 'dom']) { const a = rec[k]; let i = 0; while (i < a.length && a[i].t < cut) i++; if (i) a.splice(0, i); }
  };
  const take = async () => {
    if (!C.stateExpr) return;
    const t0 = performance.now(); let s;
    try {
      let v = (0, eval)(C.stateExpr); if (v && typeof v.then === 'function') v = await v;
      s = JSON.stringify(v); if (s === undefined) s = 'null';
    } catch (e) { rec.error = String(e && e.message || e); s = JSON.stringify({ error: rec.error }); }
    const cost = performance.now() - t0, now = Date.now();
    rec.cost = rec.n ? rec.cost * 0.8 + cost * 0.2 : cost; rec.n++;
    // back-off: never let recording cost the app more than ~20% of one interval; recover when it is cheap again
    if (cost > rec.interval * 0.2 && rec.interval < cap) { rec.interval = Math.min(cap, rec.interval * 2); rec.backoffs++; }
    else if (cost < rec.interval * 0.05 && rec.interval > base) rec.interval = Math.max(base, rec.interval / 2);
    const l = rec.samples[rec.samples.length - 1];
    if (!l || l.s !== s) rec.samples.push({ t: now, s });
    prune(now);
  };
  const loop = async () => { await take(); setTimeout(loop, rec.interval); };
  const snapshot = async () => {
    await take(); const now = Date.now(); prune(now);
    return { now, window: C.bufferSeconds, interval: rec.interval, base, avgCostMs: +rec.cost.toFixed(2), backoffs: rec.backoffs, error: rec.error,
      samples: rec.samples.slice(), trail: rec.trail.slice(), events: rec.events.slice(), keys: rec.keys.slice(), dom: C.recordDom ? rec.dom.slice() : undefined, digest: C.domKeyframe ? digest() : undefined, html: C.domKeyframe ? html() : undefined };
  };
  let lastTrail = 0, down = null;
  const typing = (t) => t && (t.closest ? t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]') : null);
  addEventListener('pointermove', (e) => {
    last = { x: Math.round(e.clientX), y: Math.round(e.clientY) };
    const now = Date.now(); if (now - lastTrail < 50) return;
    const p = rec.trail[rec.trail.length - 1];
    if (p && Math.hypot(p.x - last.x, p.y - last.y) < 3) return;
    lastTrail = now; rec.trail.push({ t: now, x: last.x, y: last.y });
    if (down && !down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) down.drag = true;
  }, { capture: true, passive: true });
  addEventListener('pointerdown', (e) => {
    if (root && root.contains(e.target)) return;
    down = { x: Math.round(e.clientX), y: Math.round(e.clientY), t: Date.now(), drag: false };
    rec.events.push({ t: down.t, type: 'down', x: down.x, y: down.y, button: e.button });
  }, { capture: true, passive: true });
  addEventListener('pointerup', (e) => {
    if (!down) return;
    const now = Date.now(), x = Math.round(e.clientX), y = Math.round(e.clientY);
    rec.events.push(down.drag ? { t: now, type: 'drag', x: down.x, y: down.y, x2: x, y2: y, t0: down.t } : { t: now, type: 'up', x, y });
    down = null;
  }, { capture: true, passive: true });
  if (C.recordKeys) addEventListener('keydown', (e) => {
    if (e.repeat || typing(e.target) || (root && root.contains(e.target))) return;
    const m = ['ctrl', 'alt', 'meta'].filter((k) => e[k + 'Key']);
    rec.keys.push({ t: Date.now(), key: [...m, e.key].join('+') });
  }, { capture: true, passive: true });

  // ---------------------------------------------------------------- dom helpers
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);
  const selector = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 5; e = e.parentElement) {
      const t = e.getAttribute('data-testid');
      if (t) { parts.unshift(`[data-testid="${t}"]`); break; }
      if (e.id) { parts.unshift('#' + esc(e.id)); break; }
      let p = e.tagName.toLowerCase();
      const sib = e.parentElement && [...e.parentElement.children].filter((c) => c.tagName === e.tagName);
      if (sib && sib.length > 1) p += `:nth-of-type(${sib.indexOf(e) + 1})`;
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const info = (x, y) => {
    const el = document.elementFromPoint(x, y);
    if (!el || (root && root.contains(el))) return null;
    const r = el.getBoundingClientRect();
    const cv = el.closest('canvas');
    let canvas = null;
    if (cv) { const cr = cv.getBoundingClientRect(), sx = cv.width / cr.width, sy = cv.height / cr.height;
      canvas = { selector: selector(cv), cssX: +(x - cr.left).toFixed(2), cssY: +(y - cr.top).toFixed(2), x: +((x - cr.left) * sx).toFixed(2), y: +((y - cr.top) * sy).toFixed(2),
        scaleX: +sx.toFixed(4), scaleY: +sy.toFixed(4), cssW: Math.round(cr.width), cssH: Math.round(cr.height), bitmapW: cv.width, bitmapH: cv.height }; }
    return { canvas, page: { x: Math.round(x + scrollX), y: Math.round(y + scrollY) }, selector: selector(el), tag: el.tagName.toLowerCase(), testid: el.getAttribute('data-testid') || el.closest('[data-testid]')?.getAttribute('data-testid') || null,
      role: el.getAttribute('role'), text: isSecret(el) ? '' : (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };
  };

  // ---------------------------------------------------------------- DOM change log + keyframe digest
  const clip = (v, n = 80) => (v == null ? v : String(v).length > n ? String(v).slice(0, n - 3) + '...' : String(v));
  const describe = (n) => n.nodeType === 1 ? `<${n.tagName.toLowerCase()}${n.id ? '#' + n.id : ''}${n.getAttribute('data-testid') ? ' [data-testid=' + n.getAttribute('data-testid') + ']' : ''}>` : `"${clip((n.textContent || '').trim(), 40)}"`;
  const BURST = 20;   // more mutations than this in one observer callback are recorded as counts per selector
  if (C.recordDom && window.MutationObserver) new MutationObserver((muts) => {
    const now = Date.now(), selc = new Map(), sel = (el) => { let s = selc.get(el); if (s === undefined) selc.set(el, s = selector(el)); return s; };
    const live = muts.filter((m) => { const t = m.target.nodeType === 1 ? m.target : m.target.parentElement; return t && !(root && (root === t || root.contains(t))); });
    if (live.length > BURST) {
      const counts = new Map();
      for (const m of live) { const el = m.target.nodeType === 1 ? m.target : m.target.parentElement, k = sel(el); counts.set(k, (counts.get(k) || 0) + 1); }
      for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10)) rec.dom.push({ t: now, sel: k, kind: 'burst', n });
    } else for (const m of live) {
      const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const vh = m.type === 'attributes' && m.attributeName !== 'value' ? (v) => v : (v) => hide(el, v);   // a secret's value attribute and text are masked
      if (m.type === 'attributes') rec.dom.push({ t: now, sel: sel(el), kind: 'attr ' + m.attributeName, old: vh(clip(m.oldValue)), now: vh(clip(el.getAttribute(m.attributeName))) });
      else if (m.type === 'characterData') rec.dom.push({ t: now, sel: sel(el), kind: 'text', old: vh(clip(m.oldValue)), now: vh(clip(m.target.textContent)) });
      else if (m.addedNodes.length === 1 && m.removedNodes.length === 1 && m.addedNodes[0].nodeType === 3 && m.removedNodes[0].nodeType === 3)
        rec.dom.push({ t: now, sel: sel(el), kind: 'text', old: hide(el, clip(m.removedNodes[0].textContent)), now: hide(el, clip(m.addedNodes[0].textContent)) });
      else {
        for (const n of m.addedNodes) if (!(root && root.contains(n))) rec.dom.push({ t: now, sel: sel(el), kind: 'add', now: hide(el, describe(n)) });
        for (const n of m.removedNodes) rec.dom.push({ t: now, sel: sel(el), kind: 'remove', old: hide(el, describe(n)) });
      }
    }
    if (rec.dom.length > 3000) rec.dom.splice(0, rec.dom.length - 3000);
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
  const html = () => { const c = document.documentElement.cloneNode(true); c.querySelector('[data-bf-root]')?.remove();
    for (const e of c.querySelectorAll(SECRET)) { if (e.hasAttribute('value')) e.setAttribute('value', '***'); if (e.tagName === 'TEXTAREA' && e.textContent) e.textContent = '***'; e.querySelectorAll('option[selected]').forEach((o) => o.removeAttribute('selected')); }
    const h = c.outerHTML; return h.length > 1048576 ? h.slice(0, 1048576) + '\n<!-- truncated at 1 MiB -->' : h; };
  // contact sheet: frames [{label, b64}] -> one jpeg (base64) with the label burned into each cell
  const sheet = async (frames, cols, cw) => {
    const bms = await Promise.all(frames.map((f) => { const bin = atob(f.b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return createImageBitmap(new Blob([u], { type: 'image/jpeg' })); }));
    const ch = Math.round(cw * bms[0].height / bms[0].width), rows = Math.ceil(bms.length / cols), cv = document.createElement('canvas');
    cv.width = cols * cw; cv.height = rows * ch;
    const g = cv.getContext('2d'); g.fillStyle = '#222'; g.fillRect(0, 0, cv.width, cv.height); g.font = 'bold 14px system-ui,sans-serif'; g.textBaseline = 'top';
    bms.forEach((b, i) => { const x = (i % cols) * cw, y = Math.floor(i / cols) * ch; g.drawImage(b, x + 1, y + 1, cw - 2, ch - 2);
      const w = g.measureText(frames[i].label).width + 8; g.fillStyle = '#000c'; g.fillRect(x + 1, y + 1, w, 19); g.fillStyle = '#fff'; g.fillText(frames[i].label, x + 5, y + 3); });
    return cv.toDataURL('image/jpeg', 0.7).split(',')[1];
  };
  // compact digest of what is on screen: visible elements that carry a testid, a role, text of their own, or are controls
  const digest = () => {
    const out = [], MAX = 200, vw = innerWidth, vh = innerHeight; let more = 0;
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      if (root && root.contains(el)) continue;
      const own = isSecret(el) ? '' : [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean).join(' ');
      const tid = el.getAttribute('data-testid'), role = el.getAttribute('role'), tag = el.tagName.toLowerCase();
      if (!(tid || role || own || /^(a|button|input|select|textarea|summary|canvas|img|h[1-6])$/.test(tag))) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.right < 0 || r.bottom < 0 || r.left > vw || r.top > vh || getComputedStyle(el).visibility === 'hidden') continue;
      if (out.length >= MAX) { more++; continue; }
      const val = 'value' in el && el.value !== '' && /^(input|select|textarea)$/.test(tag) ? ` value=${isSecret(el) ? '"***"' : JSON.stringify(clip(el.value, 40))}` : '';
      out.push(`${tid ? `[data-testid=${tid}]` : tag + (el.id ? '#' + el.id : '')}${tid ? ' ' + tag : ''}${role ? ' role=' + role : ''}${own ? ' ' + JSON.stringify(clip(own, 60)) : ''}${val} @${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    if (more) out.push(`... ${more} more visible elements`);
    return out;
  };

  // ---------------------------------------------------------------- banner (agent output only)
  const save = () => window.__bfSend({ pref: { dock: prefs.dock, bannerCollapsed: prefs.collapsed, bannerSize: prefs.size } });
  const ensure = () => {
    if (root && root.isConnected) return;
    root = document.createElement('div'); root.setAttribute('data-bf-root', '');
    root.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    banner = mk('div', css + 'display:none;background:#fffbe6;color:#111;border:2px solid #d4a200;box-sizing:border-box;pointer-events:auto;overflow:auto;', root);
    banner.setAttribute('data-bf-banner', '');
    toast = mk('div', css + 'bottom:12px;right:12px;max-width:360px;background:#222;color:#fff;padding:8px 12px;border-radius:8px;display:none;');
    document.documentElement.appendChild(root);
    render();
  };
  const render = () => {
    if (!banner) return;
    const vis = items.filter((i) => !i.dismissed);
    const horiz = prefs.dock === 'top' || prefs.dock === 'bottom', col = prefs.collapsed, big = prefs.size === 'max';
    const side = { top: 'top:0;left:0;right:0;', bottom: 'bottom:0;left:0;right:0;', left: 'top:0;bottom:0;left:0;', right: 'top:0;bottom:0;right:0;' }[prefs.dock];
    const dim = horiz ? (col ? 'height:auto;' : big ? 'height:60vh;' : 'max-height:28vh;') : (col ? 'width:auto;' : big ? 'width:min(60vw,560px);' : 'width:300px;');
    banner.style.cssText = css + side + dim + 'background:#fffbe6;color:#111;border:2px solid #d4a200;box-sizing:border-box;pointer-events:auto;overflow:auto;padding:3px 8px;display:block';
    banner.setAttribute('data-dock', prefs.dock); banner.setAttribute('data-collapsed', String(col)); banner.setAttribute('data-size', prefs.size);
    banner.textContent = '';
    const head = mk('div', 'display:flex;gap:6px;align-items:center;' + (!horiz && col ? 'flex-direction:column;' : ''), banner);
    const badge = mk('span', 'background:#d4a200;color:#fff;border-radius:10px;padding:0 7px;font-weight:600;', head); badge.textContent = String(vis.length); badge.setAttribute('data-bf-count', '');
    if (!(col && !horiz)) mk('span', 'font-weight:600;flex:1;', head).textContent = 'Claude';
    if (col) mk('span', 'font-size:11px;color:#555;', head).textContent = KEY + ': note';
    const btn = (label, key, title, fn) => { const b = mk('button', 'font:inherit;cursor:pointer;padding:0 6px;', head); b.textContent = label; b.title = title; b.setAttribute('data-bf', key); b.onclick = fn; return b; };
    btn(col ? '+' : '–', 'collapse', col ? 'expand' : 'collapse to a strip', () => { prefs.collapsed = !prefs.collapsed; save(); render(); });
    if (!col) btn(big ? 'small' : 'big', 'max', 'maximise or restore', () => { prefs.size = big ? 'normal' : 'max'; save(); render(); });
    if (!(col && !horiz)) btn('dock: ' + prefs.dock, 'dock', 'move to the next screen edge', () => { prefs.dock = DOCKS[(DOCKS.indexOf(prefs.dock) + 1) % 4]; save(); render(); });
    if (col) return;
    mk('div', 'font-size:11px;color:#555;margin-top:2px;', banner).textContent = 'Point at something, then press ' + KEY + ' to leave a note.';
    for (const i of vis) {
      const d = mk('div', 'margin-top:6px;padding-top:4px;border-top:1px solid #e6d98c;', banner);
      d.setAttribute('data-bf-item', i.id); d.setAttribute('data-kind', i.kind);
      if (i.excerpt) mk('div', 'font-size:11px;color:#666;', d).textContent = 're: ' + i.excerpt;
      const x = mk('button', 'font:inherit;cursor:pointer;float:right;margin-left:6px;', d); x.textContent = 'dismiss'; x.setAttribute('data-bf', 'dismiss');
      x.onclick = () => { i.dismissed = true; window.__bfSend({ dismiss: i.id }); render(); };
      mk('div', 'white-space:pre-wrap;', d).textContent = (i.kind === 'question' ? 'Q: ' : '') + i.text;
    }
  };
  const say = (m) => { ensure(); toast.textContent = m; toast.style.display = 'block'; clearTimeout(say.t); say.t = setTimeout(() => toast.style.display = 'none', 6000); };

  // ---------------------------------------------------------------- note dialog
  const openDialog = (id, p) => {
    ensure(); if (dlg) dlg.remove();
    dlg = mk('div', css + 'background:#fff;color:#111;border:2px solid #b00020;border-radius:8px;padding:6px;pointer-events:auto;width:300px;box-sizing:border-box;'
      + `left:${Math.max(4, Math.min(p.x + 14, innerWidth - 310))}px;top:${Math.max(4, Math.min(p.y + 14, innerHeight - 120))}px;`);
    dlg.setAttribute('data-bf-dialog', '');
    const ta = mk('textarea', 'width:100%;height:60px;box-sizing:border-box;font:13px system-ui;', dlg);
    mk('div', 'font-size:11px;color:#555;', dlg).textContent = 'Enter sends, Shift+Enter newline, Esc cancels.';
    ta.focus();
    const close = () => { dlg.remove(); dlg = null; dlgKey = null; };
    dlgKey = async (k) => {
      if (k.key === 'Escape') { close(); window.__bfSend({ cancel: id }); }
      else if (k.key === 'Enter' && !k.shiftKey) {
        k.preventDefault();
        const note = ta.value.trim(); if (!note) return;
        close(); await window.__bfSend({ note, id });
      }
    };
  };
  const parseHotkey = (s) => { const p = String(s).toLowerCase().split('+').map((x) => x.trim()), key = p.pop(), has = (...n) => n.some((x) => p.includes(x));
    return { alt: has('alt', 'option'), shift: has('shift'), ctrl: has('ctrl', 'control'), meta: has('meta', 'cmd', 'command'), key }; };
  const H = parseHotkey(C.hotkey);
  const hotkeyHit = (e) => {
    if (e.altKey !== H.alt || e.shiftKey !== H.shift || e.ctrlKey !== H.ctrl || e.metaKey !== H.meta) return false;
    const code = /^[a-z]$/.test(H.key) ? 'key' + H.key : /^\d$/.test(H.key) ? 'digit' + H.key : H.key;   // by code: Alt rewrites e.key on macOS
    return e.code.toLowerCase() === code || e.key.toLowerCase() === H.key;
  };
  // Freeze the pointer, snapshot the buffer and screenshot FIRST (CDP client), only then show the dialog.
  const note = async () => {
    if (dlg || busy) return;
    if (!last) { say('move the pointer over the page first'); return; }
    busy = true;
    try {
      ensure();
      const p = { ...last }, snap = await snapshot();
      const d = [...snap.events].reverse().find((e) => e.type === 'drag' && snap.now - e.t < 3000);   // a drag that just ended: note it as a drag
      const ev = d ? { type: 'drag', x: d.x, y: d.y, x2: d.x2, y2: d.y2 } : { type: 'point', x: p.x, y: p.y };
      const id = await window.__bfSend({ shoot: { ...ev, pointer: p, url: location.href, viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
        info: info(ev.x, ev.y), info2: ev.x2 != null ? info(ev.x2, ev.y2) : undefined, snap } });
      if (id === null) say('capture failed (see the browse start output); try again');
      else openDialog(id, p);
    } finally { busy = false; }
  };
  addEventListener('keydown', (e) => {
    if (e.repeat || !hotkeyHit(e)) return;
    e.preventDefault(); note();
  }, true);

  window.__bf = {
    say, info: (x, y) => { ensure(); return info(x, y); }, snapshot, sheet, redactAria,
    setItems(l) { const gone = new Set(items.filter((i) => i.dismissed).map((i) => i.id)); items = l.map((i) => ({ ...i, dismissed: i.dismissed || gone.has(i.id) })); ensure(); render(); },
    // hide all overlay chrome, draw pointer markers for screenshots
    mark(pts) { ensure(); root.style.visibility = 'hidden';
      (pts || []).forEach(([x, y], i) => {
        const m = (s) => { const e = mk('div', css + 'visibility:visible;' + s); e.setAttribute('data-bf-mark', i); };
        m(`left:${x - 14}px;top:${y - 14}px;width:22px;height:22px;border:3px solid #f0f;border-radius:50%;`);
        m(`left:${x - 20}px;top:${y - 1}px;width:40px;height:2px;background:#f0f;`);
        m(`left:${x - 1}px;top:${y - 20}px;width:2px;height:40px;background:#f0f;`);
      }); },
    unmark() { root.querySelectorAll('[data-bf-mark]').forEach((e) => e.remove()); root.style.visibility = ''; },
  };
  const boot = async () => {
    ensure();
    const r = await window.__bfSend({ sync: true });
    if (r && r.prefs) { if (DOCKS.includes(r.prefs.dock)) prefs.dock = r.prefs.dock; prefs.collapsed = !!r.prefs.bannerCollapsed; prefs.size = r.prefs.bannerSize === 'max' ? 'max' : 'normal'; render(); }
    loop();
  };
  if (document.documentElement) boot(); else addEventListener('DOMContentLoaded', boot);
})();
