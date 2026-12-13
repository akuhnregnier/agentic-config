# browse-feedback reference

Lookup tables. Setting names are camelCase keys; each is also a `--kebab-case` flag.

**CDP client**: the Node process started by `browse start` (`scripts/browse.mjs`) that attaches to Chrome over the Chrome DevTools Protocol, talks to the in-page overlay, and writes notes and artifacts to disk. Everywhere else in these docs, "CDP client" means this process.

## Settings

Precedence, lowest to highest: built-in default < `<project>/.browse-feedback.json` (committed, shared) < `<dir>/local.json` (gitignored, per user, written by the page for `dock` and banner state) < flag. Put project preferences in `.browse-feedback.json`; the user never has to repeat them. Never edit the committed file for a personal runtime choice.

| setting | default | what it does and why it exists |
|---|---|---|
| `serve` | none | shell command that starts the dev server (child process, log `<dir>/server.log`, group-killed by `browse stop`). Exists so `browse start` is one command. |
| `url` | discovered | explicit URL, `host:port` or bare port. Use when the server takes a port flag you control. |
| `urlFromOutput` | none | regex with one capture group over the server's output (`port (\d+)`, `(http://\S+)`). Exists for servers that pick their own port. Unbuffered output only (`python -u`). |
| `readyPath`, `readyTimeout` | `/`, 60 s | path probed until it answers, and how long to wait. Exists because servers build before they serve. |
| `stateExpr` | none | JS expression for the app state the lens needs. Feeds the recorder, `state`, and the trace change log. Exists because canvas and in-memory state is invisible to DOM and pixels. |
| `hitTestExpr` | none | what is under a point plus near neighbours: [contract](#coordinate-spaces-and-hit-test-contract-hittestexpr-stateexpr). Exists because the app knows its own objects, a generic tool does not. |
| `radius` | 40 | hit-test radius, CSS px (`r`). |
| `dock` | `top` | banner edge: `top`, `right`, `bottom`, `left`. The banner button cycles it and persists the choice to `local.json`. Exists so the banner never sits on the part of the app being judged. |
| `hotkey` | `alt+shift+F` | note key: modifiers (`alt shift ctrl meta`) + key, matched by physical key code. Exists for apps that already use the default. |
| `bufferSeconds` | 5 | how far back every recorder looks. Longer = more memory and bigger traces. |
| `sampleMs` | 100 | state sampling interval in the page. Identical consecutive samples are skipped. **Back-off is always on**: when one sample costs more than 20% of the interval the interval doubles (cap `max(1000, sampleMs)`) and halves again when cheap. Not disabled by an explicit value, because the recorder must never slow the app; `sampleMs` is the floor. |
| `epsilon` | 0.01 | numeric changes at or below this (against the last reported value) are noise in the change log. Raise it for jittery animation. |
| `recordKeys` | false | log key names in the buffer (never from input, textarea, select, contenteditable). Off because keystrokes are private. |
| `recordDom` | true | MutationObserver log (text, attributes, add/remove; bursts over 20 mutations become counts per selector). Exists to see structure changes `stateExpr` does not hold. |
| `domKeyframe` | true | at the hotkey: compact digest of visible elements, full serialized DOM (`dom.html`, 1 MiB cap) and aria tree. **Secrets are redacted** in the digest, `dom.html`, `mutations.json` and `aria.yml`: values of `input[type=password]` and of elements whose `autocomplete` contains `password`, `cc-` or `one-time-code` become `***`. Not covered: a field that is neither (a "show password" toggle that switches `type` to `text` without such an `autocomplete`), and secrets in `stateExpr` output. |
| `recordConsole` | `error,warn` | console levels kept for the window (`all`, `off`, or a comma list); uncaught page errors are logged as `error` when `error` is among the levels. Exists because failures often show only there. |
| `frames` | true | low-res JPEG frames every `frameMs`, sealed at the hotkey into a contact sheet. Exists for the visual story of the window. |
| `frameMs`, `frameWidth`, `frameQuality` | 500, 480, 40 | frame interval (ms), width (CSS px), JPEG quality. Same back-off as `sampleMs`. Measured: ~50 ms per capture on a Retina window, ~10 KB per frame; 250 ms tripped the back-off, hence 500. |
| `hiresMs` | 2000 | full-size JPEG every N ms in the window (0 = off); ~90 KB each. Exists for text and fine detail. |
| `traceMaxKB` | 2048 | cap for `state.json`; over it, the oldest half of the samples is thinned repeatedly (first and last stay). |
| `retention` | `1h` | notes and artifacts older than this are deleted by the CDP client (seconds, `30m`, `1h`, `2d`, or `off`/0). Exists so disk cannot fill. Turn it off only to archive a session. Notes still `new` (no `done`/`wontfix`) and notes with an open question survive until 24x retention. Age = the note's own `ts`. |
| `logMaxBytes` | 5 MiB | `server.log` is trimmed to its newest half above this (checked with every prune, also with `retention` off; 0 = never). |
| `port`, `dir` | 9222, `.browse-feedback` | Chrome debug port (several projects share one Chrome, one tab each), state dir. |
| `reloadAfter` | none | shell command `browse reload` runs first (rebuild). |

Unknown flags are ignored with a warning on stderr that lists the known ones (a typo such as `--buffer-secs` does not change anything). `browse config` prints the effective settings after layering. Tests: `node --test scripts/test/` in the skill dir (node only; the browser tests skip without Chrome).

Where settable: every row in `.browse-feedback.json`, in `local.json` and as a flag; the page writes only `dock`, `bannerCollapsed` (true|false), `bannerSize` (`normal`|`max`) to `local.json` (the CDP client drops every other key, because page scripts can reach that channel). Overlay-side settings (`hotkey`, `bufferSeconds`, `sampleMs`, `recordKeys`, `recordDom`, `domKeyframe`, `stateExpr`) apply on the next page load.

## Channels: what each one shows

| channel | shows | blind to |
|---|---|---|
| `stateExpr` samples | app state, canvas contents' model, anything in JS memory | whatever the project does not expose |
| DOM log, digest, `dom.html`, `aria.yml` | structure, text, attributes, roles | canvas pixels, JS-only state |
| screenshots, frames, hires | what the user saw | causes |
| console | failures, warnings | silent bugs |
| pointer trail and events | what the user did | intent |

Limits: the change log is generic and does not know what matters; samples can miss changes faster than `sampleMs`; visual-only problems live only in the images; `stateExpr` is the project's lens, so expose what an agent needs there. When the summary is not enough, read the raw JSON in `traces/<id>/` (e.g. `jq '.samples[] | select(.dt > -1500)' state.json`).

## Inbox line

`id, status:"new", ts, note, event (point|drag), x, y (viewport CSS px), x2, y2 (drag end), url, viewport{w,h,dpr}, element{selector, testid, role, text, box, page{x,y}, canvas{selector, cssX, cssY, x, y (bitmap px), scaleX, scaleY}}, elementEnd, state, hit, hitEnd, openQuestions:[ids], console{errors,warnings}, screenshot, crop (300x300 CSS px around the pointer; for drags centred between the points), traceMd, trace (directory), contactSheet`.
`openQuestions` = banner questions from `browse ask` not yet dismissed when the note was sent. A note is only a message: if one is listed, it is probably the reply to it. Status line (`browse done`): `{id, status, msg}`; the watcher prints only `status:"new"` entries. Questions stay open until the user dismisses them in the banner.

## Trace files, per note

`traces/<id>.md` (read first) links everything below; `traces/<id>/`:

| file | holds | open when |
|---|---|---|
| `contact-sheet.jpg` | all low-res frames of the window in one image, time burned in | anything visual: motion, flicker, layout |
| `frames/NNN-t-<ms>.jpg` | the individual low-res frames (ms before the hotkey) | one moment on the sheet needs a closer look |
| `hires/NNN-t-<ms>.jpg` | full-size frames, one per `hiresMs` | text or fine detail |
| `state.json` | every distinct raw `stateExpr` sample (`dt` ms, full state) | exact values; the .md rounds and groups |
| `mutations.json` | raw DOM mutation log | the .md DOM section is merged or truncated |
| `dom.html` | serialized DOM at the hotkey | exact markup, classes, inline styles |
| `aria.yml` | accessibility tree at the hotkey | what a user or screen reader perceives |
| `console.json` | console and page errors in the window | confirm a failure |
| `pointer.json` | pointer trail, down/up/drag events, keys | exact gesture |

The .md change log lists the change between EVERY consecutive pair of samples (`t-2.3s path: old -> new`), so a multi-step drag is a sequence of positions. Arrays of objects are matched by an `id`, `key` or `name` field when every item has a unique one (path `nodes[id=n3].x`), else by index; failure mode: ids that repeat or change make items look removed and added, or the wrong item the same one. When many paths change in one sample they are grouped (`412 paths under nodes[*].x changed, max |delta| 3.1`); groups of 3 or fewer paths and numeric outliers (moved over 5x the group median) are listed individually so a lone change (selection, mode) is never hidden in a count.

All CDP captures (low-res frames, hires frames, the note's screenshot and crop) run strictly one at a time: a `Page.captureScreenshot` with a clip scale briefly overrides the device metrics, and two overlapping ones used to leave the page laid out at the frame width (~480 px) with broken shots. Regression test: `scripts/test/browse.test.mjs` ("a note taken right after start").

Disk per note (measured, 60 animated nodes): about 90 KB shots, 10 KB .md, 110 KB `state.json` (1000 changing fields: ~1 MB), ~100 KB frames and sheet, ~90 KB per hires frame (default window 2-3).

## Coordinate spaces and hit-test contract (hitTestExpr, stateExpr)

All verified on a scaled, offset, scrolled canvas page at DPR 2 (`browse hit X Y` reproduces any row).

### Inputs

| name | space and unit | notes |
|---|---|---|
| `x`, `y` | **viewport CSS px**: `MouseEvent.clientX/Y`, origin top-left of the visible viewport, scroll NOT included, not device px | rounded to integers; `drag`: `x,y` = pointer-down |
| `x2`, `y2` | same space, pointer-up of the drag | inbox only; the expression runs a second time with `x2,y2` as `x,y` and the result lands in `hitEnd` |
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
- **Timing**: at the hotkey press, before the dialog exists, in this order: `state`, `hit`, `hitEnd`, then the screenshots (overlay hidden, only the pointer marker drawn). `canvas` is measured at the same moment. The app keeps receiving every pointer event, so after a drag `hit`/`hitEnd` describe the app AFTER the drag; the state before it is in `traces/<id>/state.json`.
- **`hit` and `hitEnd`**: the hotkey is a `point` note (`hit` at the pointer). If a drag ended within 3 s before the hotkey it is a `drag` note: `x,y` = pointer-down, `x2,y2` = pointer-up, `hit` at the down point, `hitEnd` at the up point (both evaluated now).
- **`stateExpr`**: `(0, eval)(expr)` in the page's global scope: a plain expression, no `x,y,r,canvas`, no per-point input; globals via `window`; may return a Promise. The recorder runs it IN the page every `sampleMs` (a page CSP that forbids `eval` shows up as `recorderError` in the trace), the CDP client once more at the hotkey (`state`). `browse hit` runs it now. Keep it cheap and JSON-small: it runs ~10 times a second.
- **Return value**: anything JSON-serialisable lands verbatim in the inbox (`hit`, `hitEnd`, `state`) and, for `stateExpr`, in every recorder sample. It is JSON round-tripped: `undefined` makes the key absent, `NaN`/`Infinity` become `null`, `Map`/`Set` become `{}`, functions vanish, `Date` becomes an ISO string, a DOM node becomes `"ref:<Node>"`.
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

- The app always receives pointer events; nothing is swallowed. Nothing leaves the page until a note is sent, and the page has no text input except the note dialog that exists between the hotkey and Enter/Esc.
- While the note dialog is open it takes every key event before the app sees it (a window-capture listener registered ahead of the app's), so app hotkeys do not fire while typing. This holds for pages loaded after `browse start`; a document already open when the overlay is injected may still have earlier listeners (`browse reload` fixes that).
- A reload or close of the tab while the dialog is open discards that note and its captured screenshots.
- `inbox.jsonl` and `questions.jsonl` are written under a lock (`<dir>/.lock`), and prune rewrites them via temp file + rename inside it, so a `done` or `ask` issued during a prune is kept. A prune refusal (symlink, path outside `<dir>`) is printed once per distinct path by the periodic prune.
- A `serve` child that dies is reported on stderr of `browse start` and `browse watch` within a few seconds, also when `url` is set.
- Hotkey: pointer frozen, buffer snapshot, state, hit, screenshots, all before the dialog opens. Enter sends, Shift+Enter newline, Esc cancels (the captured files are deleted).
- Banner (agent output only): count badge, permanent "Point at something, then press <hotkey> to leave a note." hint (collapsed strip: "<hotkey>: note"), collapse to a strip, big/small, dock cycle; dismiss is per item. State persists in `local.json`.
- The CDP client talks to the page over a CDP binding named per project, so several projects share one Chrome without crossing replies.

## Example: sgui (illustration only; lives in the sgui repo, not here)

```json
{ "serve": "just serve", "urlFromOutput": "(http://\\S+:\\d+)", "stateExpr": "window.__sgui.snapshot()" }
```

`window.__sgui` exists only in a `--features test-hooks` build (`just build-e2e` into `target/e2e-dist`), so the project needs a recipe that serves that build (e.g. `serve-hooks`) before `serve` can point at it, and a `hitTestExpr` (nodes in the snapshot carry `sx, sy, r`, so `({x,y,r}) => window.__sgui.snapshot().nodes.filter(n => Math.hypot(n.sx-x, n.sy-y) < n.r + r)` works). Exact output pattern of `just serve` is unchecked.
- The binding is reachable by any script in the page (the overlay shares its JS world), so a hostile page script could forge notes or trigger captures; a secret binding name would not help. Use the viewer only on pages whose scripts you trust. At most 5 captures wait for their note text; older ones are discarded.
