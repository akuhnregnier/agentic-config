// Injected into every page. App-agnostic. Hotkey Alt+Shift+F toggles feedback mode.
(() => {
  if (window.__bf) return;
  const SEND = () => window.__bfSend;
  let on = false, items = [], collapsed = false, panel, root, banner, box, ring, toast, rest = null, hover = null, down = null;
  const css = 'position:fixed;z-index:2147483647;font:13px system-ui,sans-serif;';
  const mk = (tag, style, parent) => { const e = document.createElement(tag); e.style.cssText = style; (parent || root).appendChild(e); return e; };
  const ensure = () => {
    if (root && root.isConnected) return;
    root = document.createElement('div'); root.setAttribute('data-bf-root', '');
    root.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    banner = mk('div', css + 'bottom:8px;left:50%;transform:translateX(-50%);background:#b00020;color:#fff;padding:4px 12px;border-radius:12px;display:none;', root);
    banner.textContent = 'FEEDBACK MODE: Alt+Shift+F notes the pointer position; or click, drag. Esc exits.';
    ring = mk('div', css + 'width:22px;height:22px;margin:-11px 0 0 -11px;border:2px solid #b00020;border-radius:50%;display:none;');
    toast = mk('div', css + 'bottom:12px;right:12px;max-width:360px;background:#222;color:#fff;padding:8px 12px;border-radius:8px;display:none;');
    panel = mk('div', css + 'top:0;left:50%;transform:translateX(-50%);width:min(560px,90vw);background:#fffbe6;color:#111;border:2px solid #d4a200;border-top:0;border-radius:0 0 8px 8px;padding:6px 8px;pointer-events:auto;display:none;max-height:40vh;overflow:auto;', root);
    panel.setAttribute('data-bf-panel', '');
    (document.documentElement).appendChild(root);
    render();
  };
  const dismissed = () => JSON.parse(sessionStorage.getItem('bf-dismissed') || '[]');
  const render = () => {
    if (!panel) return;
    const vis = items.filter((i) => !dismissed().includes(i.id));
    panel.style.display = vis.length ? 'block' : 'none';
    panel.textContent = '';
    const head = mk('div', 'display:flex;justify-content:space-between;font-weight:600;', panel);
    head.append(`Claude: ${vis.length} open`);
    const tg = mk('button', 'font:inherit;cursor:pointer;', head); tg.textContent = collapsed ? 'expand' : 'collapse';
    tg.setAttribute('data-bf', 'collapse'); tg.onclick = () => { collapsed = !collapsed; render(); };
    if (collapsed) return;
    for (const i of vis) {
      const d = mk('div', 'margin-top:6px;padding-top:4px;border-top:1px solid #e6d98c;', panel);
      d.setAttribute('data-bf-item', i.id);
      if (i.excerpt) mk('div', 'font-size:11px;color:#666;', d).textContent = 're: ' + i.excerpt;
      mk('div', 'white-space:pre-wrap;', d).textContent = (i.kind === 'question' ? 'Q: ' : '') + i.text;
      const x = mk('button', 'font:inherit;cursor:pointer;float:right;', d); x.textContent = 'dismiss'; x.setAttribute('data-bf', 'dismiss');
      x.onclick = () => { sessionStorage.setItem('bf-dismissed', JSON.stringify([...dismissed(), i.id])); render(); };
      if (i.kind === 'question') {
        const inp = mk('input', 'width:75%;font:inherit;box-sizing:border-box;', d); inp.placeholder = 'answer, Enter sends'; inp.setAttribute('data-bf', 'answer');
        inp.addEventListener('keydown', (k) => { k.stopPropagation(); if (k.key === 'Enter' && inp.value.trim()) {
          SEND()({ answer: inp.value.trim(), question: i.id, ref: i.ref, url: location.href });
          sessionStorage.setItem('bf-dismissed', JSON.stringify([...dismissed(), i.id])); render(); } }, true);
        for (const t of ['keyup', 'keypress']) inp.addEventListener(t, (k) => k.stopPropagation(), true);
      }
    }
  };
  const say = (m) => { ensure(); toast.textContent = m; toast.style.display = 'block'; clearTimeout(say.t); say.t = setTimeout(() => toast.style.display = 'none', 8000); };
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
    if (!el || root.contains(el)) return null;
    const r = el.getBoundingClientRect();
    const cv = el.closest('canvas');
    let canvas = null;
    if (cv) { const cr = cv.getBoundingClientRect(), sx = cv.width / cr.width, sy = cv.height / cr.height;
      canvas = { selector: selector(cv), cssX: +(x - cr.left).toFixed(2), cssY: +(y - cr.top).toFixed(2), x: +((x - cr.left) * sx).toFixed(2), y: +((y - cr.top) * sy).toFixed(2),
        scaleX: +sx.toFixed(4), scaleY: +sy.toFixed(4), cssW: Math.round(cr.width), cssH: Math.round(cr.height), bitmapW: cv.width, bitmapH: cv.height }; }
    return { canvas, page: { x: Math.round(x + scrollX), y: Math.round(y + scrollY) },  selector: selector(el), tag: el.tagName.toLowerCase(), testid: el.getAttribute('data-testid') || el.closest('[data-testid]')?.getAttribute('data-testid') || null,
      role: el.getAttribute('role'), text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };
  };
  const ask = (ev) => {
    ensure();
    if (box) box.remove();
    box = mk('div', css + 'background:#fff;color:#111;border:2px solid #b00020;border-radius:8px;padding:6px;pointer-events:auto;width:300px;'
      + `left:${Math.min(ev.x + 14, innerWidth - 320)}px;top:${Math.min(ev.y + 14, innerHeight - 120)}px;`);
    const ta = mk('textarea', 'width:100%;height:60px;box-sizing:border-box;font:13px system-ui;', box);
    mk('div', 'font-size:11px;color:#555;', box).textContent = `${ev.type} at ${ev.x},${ev.y}. Enter sends, Shift+Enter newline, Esc cancels.`;
    ta.focus();
    ta.addEventListener('keydown', async (k) => {
      k.stopPropagation();
      if (k.key === 'Escape') { box.remove(); box = null; }
      else if (k.key === 'Enter' && !k.shiftKey) {
        k.preventDefault();
        const note = ta.value.trim(); if (!note) return;
        box.remove(); box = null;
        await SEND()({ note, ...ev, before: undefined, stateBefore: ev.before ? await ev.before : undefined, info2: ev.x2 != null ? info(ev.x2, ev.y2) : undefined, url: location.href, info: info(ev.x, ev.y), viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio } });
      }
    }, true);
  };
  const setOn = (v) => { ensure(); on = v; banner.style.display = v ? 'block' : 'none'; if (!v) { ring.style.display = 'none'; if (box) { box.remove(); box = null; } } };
  const inBox = (e) => (box && box.contains(e.target)) || (panel && panel.contains(e.target));
  const swallow = (e) => { if (on && !inBox(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
  let last = null;
  addEventListener('pointermove', (e) => { last = { x: Math.round(e.clientX), y: Math.round(e.clientY) }; }, { capture: true, passive: true });
  addEventListener('pointerdown', (e) => { if (on && !inBox(e)) down = { x: e.clientX, y: e.clientY, t: performance.now(), before: SEND()({ getState: true }) }; }, true);
  addEventListener('pointerup', (e) => {
    if (!on || !down || inBox(e)) return;
    const d = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const ev = d > 6 ? { type: 'drag', x: down.x, y: down.y, x2: e.clientX, y2: e.clientY, before: down.before } : { type: 'click', x: e.clientX, y: e.clientY };
    down = null; ask(ev);
  }, true);
  addEventListener('pointermove', (e) => {
    if (!on || down || box) return;
    hover = null; ring.style.display = 'none'; clearTimeout(rest);
    rest = setTimeout(() => { hover = { type: 'hover', x: e.clientX, y: e.clientY }; ring.style.cssText += `;display:block;left:${e.clientX}px;top:${e.clientY}px`; }, 700);
  }, true);
  addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && (e.code === 'KeyF')) {
      e.preventDefault();
      if (box) return;
      if (!on) setOn(true);
      if (last) ask({ type: 'point', x: last.x, y: last.y });   // pointer frozen at the moment of the keypress, no click needed
      return; }
    if (!on || inBox(e)) return;
    if (e.key === 'Escape') setOn(false);
    else if (e.key === 'Enter' && hover) { e.preventDefault(); e.stopImmediatePropagation(); const h = hover; hover = null; ring.style.display = 'none'; ask(h); }
  }, true);
  // registered last: swallow uses stopImmediatePropagation and must not starve the handlers above
  for (const t of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'pointerdown', 'pointerup', 'touchstart'])
    addEventListener(t, swallow, true);
  window.__bf = {
    say, toggle: setOn, info: (x, y) => { ensure(); return info(x, y); },
    setItems(l) { items = l; ensure(); render(); },
    // hide overlay chrome, draw a pointer marker for screenshots
    mark(pts) { ensure(); toast.style.display = 'none'; banner.style.display = 'none'; ring.style.display = 'none'; if (box) box.style.display = 'none';
      (pts || []).forEach(([x, y], i) => {
        const m = (s) => mk('div', css + s).setAttribute('data-bf-mark', i);
        m(`left:${x - 14}px;top:${y - 14}px;width:22px;height:22px;border:3px solid #f0f;border-radius:50%;`);
        m(`left:${x - 20}px;top:${y - 1}px;width:40px;height:2px;background:#f0f;`);
        m(`left:${x - 1}px;top:${y - 20}px;width:2px;height:40px;background:#f0f;`);
      }); },
    unmark() { root.querySelectorAll('[data-bf-mark]').forEach((e) => e.remove()); banner.style.display = on ? 'block' : 'none'; if (box) box.style.display = 'block'; },
  };
  const boot = () => { ensure(); SEND()?.({ sync: true }); };
  if (document.documentElement) boot(); else addEventListener('DOMContentLoaded', boot);
})();
