# browse-feedback reference

## `.browse-feedback.json` (optional; every key also a `--kebab-case` flag, flags win)

| key | meaning |
|---|---|
| `serve` | shell command that starts the dev server (child process, log `.browse-feedback/server.log`, group-killed by `browse stop`) |
| `url` | explicit URL (or `host:port`, or a bare port); else discovered |
| `urlFromOutput` | regex with one capture group over the server's output: `port (\d+)`, `(http://\S+)`, `127.0.0.1:(\d+)` |
| `readyPath`, `readyTimeout` | path to probe (default `/`), seconds (default 60) |
| `stateExpr` | JS expression evaluated in the page for every note (and at pointer-down): app state. Contract below |
| `hitTestExpr` | JS over `x`,`y`,`r`,`canvas`, or a function taking `{x,y,r,canvas}`: return the thing under the point plus the nearest N within `r` with distances. Inputs, timing, errors: [Coordinate spaces and hit-test contract](#coordinate-spaces-and-hit-test-contract). Try it live: `browse hit X Y` |
| `radius` | hit-test radius in CSS px (default 40) |
| `reloadAfter` | shell command run by `browse reload` before reloading (rebuild) |
| `port`, `dir` | debug port (default 9222), state dir (default `.browse-feedback`) |

State lives in `<project>/.browse-feedback/` (`inbox.jsonl`, `questions.jsonl`, `shots/`, `server.log`, `state.json`); several projects share one Chrome, each with its own tab (`window.name = bf:<hash of project dir>`).

## Inbox lines

Note: `id, status:"new", ts, note, event (point|click|drag|hover|answer), x, y (viewport CSS px), x2, y2 (drag end), url, viewport{w,h,dpr}, element{selector, testid, role, text, box, page{x,y}, canvas{selector, cssX, cssY, x, y (bitmap px, scaled for dpr and CSS-vs-bitmap size), scaleX, scaleY}}, elementEnd, stateBefore (drag), state, hit, hitEnd, screenshot, crop (300x300 CSS px around the pointer; for drags centred between the points)`.
Answer: `event:"answer", question, ref (note id), note (the reply)`. Status line (`browse done`): `{id, status, msg}`. The watcher prints only `status:"new"` entries.

## Coordinate spaces and hit-test contract

All verified on a scaled, offset, scrolled canvas page at DPR 2 (`browse hit X Y` reproduces any row).

### Inputs

| name | space and unit | notes |
|---|---|---|
| `x`, `y` | **viewport CSS px**: `MouseEvent.clientX/Y`, origin top-left of the visible viewport, scroll NOT included, not device px | `point` (the hotkey) rounds to integers; `click`/`drag` pass the raw pointer value (fractional, e.g. `100.4000015`); `drag`: `x,y` = pointer-down |
| `x2`, `y2` | same space, drag pointer-up | inbox only; the expression runs a second time with `x2,y2` as `x,y` and the result lands in `hitEnd` |
| `r` | **CSS px**, plain number, the `radius` setting (default 40) | a distance in viewport/canvas CSS px, never bitmap px or world units; convert it yourself |
| `canvas` | object, or `null` | see below |
| `viewport` (inbox) | `{w,h,dpr}`: `innerWidth`, `innerHeight` (CSS px, includes scrollbars), `devicePixelRatio` | |
| `element.page` (inbox) | `{x,y}` = `x+scrollX`, `y+scrollY`, rounded | page coords; window scroll only, not nested scroll containers |
| `element.box` (inbox) | `{x,y,w,h}` viewport CSS px, rounded, `getBoundingClientRect` of the topmost element | |
| `screenshot`, `crop` (inbox) | device px: size = CSS size x `dpr`; crop = 300x300 CSS px (clamped to the viewport) | |

`canvas` is `info.canvas` of `document.elementFromPoint(x, y)` (the **topmost** element at the point, `closest('canvas')`), so it is `null` when: the point is outside the viewport; any non-canvas element is on top (a DOM overlay or panel over the canvas; `pointer-events:none` elements are skipped); no canvas there. It is computed per point, so `hitEnd` uses the canvas under `x2,y2`. Fields (all measured from `getBoundingClientRect()` of that canvas, i.e. its **border box**, after CSS transforms):

| field | meaning |
|---|---|
| `selector` | CSS selector of the canvas |
| `cssX`, `cssY` | point relative to the canvas CSS box: `x - rect.left`, `y - rect.top`; 2 decimals |
| `x`, `y` | point in the canvas **bitmap** px (the coordinates `ctx` draws in): `cssX * bitmapW / cssW`; 2 decimals; already includes DPR and any CSS-vs-bitmap size ratio |
| `scaleX`, `scaleY` | bitmap px per CSS px (`bitmapW/cssW`, 4 decimals): 2 for a DPR-2 canvas sized `cssW*2`, 1 for an unscaled one |
| `cssW`, `cssH` | rect size, CSS px, rounded |
| `bitmapW`, `bitmapH` | `canvas.width`, `canvas.height` |

Pitfall: a canvas with CSS `border` or `padding` has a border box larger than its drawing area, so `cssX/x` are offset by border+padding and `scale` is off (measured: 100x100 content + 10 border + 5 padding gave `scaleX` 1.54 instead of 2). Then recompute from `document.querySelector(canvas.selector)` yourself, or avoid borders on the canvas.

### Conversion cheat-sheet

```
viewport (x,y) -> canvas CSS px   cssX = x - rect.left            (canvas.cssX)
canvas CSS px  -> canvas bitmap   bx   = cssX * canvas.scaleX     (canvas.x)
bitmap         -> world           wx   = (bx - view.offsetX) / view.zoom      (your app's transform)
viewport       -> page            px   = x + scrollX              (element.page)
r (CSS px)     -> bitmap px       r * canvas.scaleX;  -> world: r * canvas.scaleX / view.zoom
bitmap dist    -> CSS px          d / canvas.scaleX
```

### Evaluation

- **Form**: expression form is wrapped as `new Function('x','y','r','canvas', 'return (' + EXPR + ')')`, so it must be ONE expression (no `const`/statements; use an IIFE). If the value is a function it is called once with `{x,y,r,canvas}`. Both forms may return a Promise (awaited) and run in the page's main world with full access to `window` globals; `x2,y2` are not variables.
- **Timing**: on note submit (Enter), in this order: `state`, `hit`, `hitEnd`, then the screenshot (the pointer marker is drawn only for the screenshot, so the app is as the user left it). `canvas` was measured at that same moment, so a user who typed a long note and meanwhile moved the view gets the new view with the old point. Feedback mode swallows pointer events, so a drag does not change the app.
- **`stateExpr`**: `(0, eval)(expr)` in the page's global scope: a plain expression, no `x,y,r,canvas`, no per-point input; globals via `window`. Runs at note submit (`state`) and, for a drag, at pointer-down (`stateBefore`; `state` equals it unless the app changed on its own). `browse hit` runs it now.
- **Return value**: anything JSON-serialisable lands verbatim in the inbox (`hit`, `hitEnd`, `state`). It is JSON round-tripped: `undefined` makes the key absent, `NaN`/`Infinity` become `null`, `Map`/`Set` become `{}`, functions vanish, `Date` becomes an ISO string, a DOM node becomes `"ref:<Node>"`.
- **Failure**: a throw, syntax error, circular structure or `BigInt` never loses the note: the field becomes `{"error": "<message and stack>"}`.

### Worked examples

Canvas app with a world transform (`window.view = {ox, oy, k}`: bitmap = world * k + o; `window.nodes = [{id,x,y}]` in world units). Returns the nearest 5 within `r`, distances in CSS px, plus the world position (a `.browse-feedback.json` value is the same text as one JSON string):

```js
({x, y, r, canvas}) => {
  if (!canvas) return null;                          // not over a canvas
  const v = window.view, s = canvas.scaleX;          // s = bitmap px per CSS px
  const near = window.nodes
    .map(n => ({ id: n.id, d: Math.hypot(n.x * v.k + v.ox - canvas.x, n.y * v.k + v.oy - canvas.y) / s }))
    .filter(n => n.d <= r).sort((a, b) => a.d - b.d).slice(0, 5)
    .map(n => ({ id: n.id, d: +n.d.toFixed(1) }));
  return { world: [(canvas.x - v.ox) / v.k, (canvas.y - v.oy) / v.k], near };
}
```

Measured (canvas CSS 400x300, bitmap 800x600, DPR 2): `browse hit 110 105` gave `{"world":[8,4],"near":[{"id":"b","d":2.8},{"id":"g","d":7.9},{"id":"a","d":11.2},...]}`.

DOM-only app (viewport CSS px straight into the DOM API; `canvas` unused). Expression form, elements stacked under the point, then buttons within `r`:

```js
({ under: document.elementsFromPoint(x, y).slice(0, 3).map(e => e.tagName + (e.id ? '#' + e.id : '')),
   near: [...document.querySelectorAll('button')].filter(b => { const q = b.getBoundingClientRect();
     return Math.hypot(Math.max(q.left - x, 0, x - q.right), Math.max(q.top - y, 0, y - q.bottom)) <= r; }).map(b => b.id || b.textContent) })
```

Function form, echoing the inputs (handy to see what you get): `({x, y, r, canvas}) => ({x, y, r, canvas})`; the expression form of the same is `({x, y, r, canvas})` with no arrow. Test any of them without a note: `browse hit 120 80 --hit '<expr>'`.

## Behaviour notes

- Feedback mode swallows pointer events so a click does not also act on the app; a drag therefore leaves `state` equal to `stateBefore`.
- Hotkey Alt+Shift+F; Esc closes the note box, then leaves the mode.

## Example: sgui (illustration only; lives in the sgui repo, not here)

```json
{ "serve": "just serve", "urlFromOutput": "(http://\\S+:\\d+)", "stateExpr": "window.__sgui.snapshot()" }
```

`window.__sgui` exists only in a `--features test-hooks` build (`just build-e2e` into `target/e2e-dist`), so the project needs a recipe that serves that build (e.g. `serve-hooks`) before `serve` can point at it, and a `hitTestExpr` (nodes in the snapshot carry `sx, sy, r`, so `({x,y,r}) => window.__sgui.snapshot().nodes.filter(n => Math.hypot(n.sx-x, n.sy-y) < n.r + r)` works). Exact output pattern of `just serve` is unchecked.
