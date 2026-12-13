# browse-feedback reference

## `.browse-feedback.json` (optional; every key also a `--kebab-case` flag, flags win)

| key | meaning |
|---|---|
| `serve` | shell command that starts the dev server (child process, log `.browse-feedback/server.log`, group-killed by `browse stop`) |
| `url` | explicit URL (or `host:port`, or a bare port); else discovered |
| `urlFromOutput` | regex with one capture group over the server's output: `port (\d+)`, `(http://\S+)`, `127.0.0.1:(\d+)` |
| `readyPath`, `readyTimeout` | path to probe (default `/`), seconds (default 60) |
| `stateExpr` | JS expression evaluated in the page for every note (and at drag start): app state |
| `hitTestExpr` | JS over `x`,`y`,`r`,`canvas` (viewport CSS px, radius px, canvas-bitmap coords `{x,y,...}` or null), or a function taking `{x,y,r,canvas}`. Return the thing under the point plus the nearest N within `r` with distances |
| `radius` | hit-test radius in CSS px (default 40) |
| `reloadAfter` | shell command run by `browse reload` before reloading (rebuild) |
| `port`, `dir` | debug port (default 9222), state dir (default `.browse-feedback`) |

State lives in `<project>/.browse-feedback/` (`inbox.jsonl`, `questions.jsonl`, `shots/`, `server.log`, `state.json`); several projects share one Chrome, each with its own tab (`window.name = bf:<hash of project dir>`).

## Inbox lines

Note: `id, status:"new", ts, note, event (point|click|drag|answer), x, y (viewport CSS px), x2, y2 (drag end), url, viewport{w,h,dpr}, element{selector, testid, role, text, box, page{x,y}, canvas{selector, cssX, cssY, x, y (bitmap px, scaled for dpr and CSS-vs-bitmap size), scaleX, scaleY}}, elementEnd, stateBefore (drag), state, hit, hitEnd, screenshot, crop (300x300 CSS px around the pointer; for drags centred between the points)`.
Answer: `event:"answer", question, ref (note id), note (the reply)`. Status line (`browse done`): `{id, status, msg}`. The watcher prints only `status:"new"` entries.

## Behaviour notes

- Feedback mode swallows pointer events so a click does not also act on the app; a drag therefore leaves `state` equal to `stateBefore`.
- Hotkey Alt+Shift+F; Esc closes the note box, then leaves the mode.

## Example: sgui (illustration only; lives in the sgui repo, not here)

```json
{ "serve": "just serve", "urlFromOutput": "(http://\\S+:\\d+)", "stateExpr": "window.__sgui.snapshot()" }
```

`window.__sgui` exists only in a `--features test-hooks` build (`just build-e2e` into `target/e2e-dist`), so the project needs a recipe that serves that build (e.g. `serve-hooks`) before `serve` can point at it, and a `hitTestExpr` (nodes in the snapshot carry `sx, sy, r`, so `({x,y,r}) => window.__sgui.snapshot().nodes.filter(n => Math.hypot(n.sx-x, n.sy-y) < n.r + r)` works). Exact output pattern of `just serve` is unchecked.
