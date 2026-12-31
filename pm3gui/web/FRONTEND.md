# Frontend developer guide — Proxmark3 GUI

**You own the front end only: everything in `pm3gui/web/`.**
Do not edit the Python backend (`server.py`, `pm3_client.py`, `pm3ops.py`,
`pm3parse.py`, `ports.py`) or anything under `pm3client/` or `tests/`. The UI
talks to the backend **only** over the small HTTP API documented at the bottom
of this file, and that contract is stable — you can rely on it without reading
any Python.

---

## Files you edit

| File | What it is |
|------|------------|
| `index.html` | Structure: top bar, sidebar nav, the `<section class="panel">` screens, the console, the toast container. |
| `style.css`  | All styling. Design tokens (colors, radii, shadows) live in `:root` and the `:root[data-theme="light"]` block. Light/dark theming. |
| `app.js`     | Behavior: panel nav, polling, command dispatch, guided flows, rendering. |
| `cards.js`   | Pure **data** registries — LF card types, HF types, wipe options, write profiles. Add/adjust entries here; no DOM code. |

---

## Running it (no hardware, no backend editing)

1. From the repo root: `python pm3gui/server.py`
   (Python 3, standard library only — nothing to `pip install`.)
2. A browser opens at <http://127.0.0.1:8765>.
3. In the top bar pick **“Demo device (no hardware)”** → **Connect**.
   The backend then **simulates** realistic Proxmark3 output, so you can see and
   style every screen — Identify, Copy Fob, HF Copy, wipe, the guided flows,
   toasts, verify panels — with no Proxmark3 attached.
4. Edit any file in `web/`, then **hard-refresh** the page (Ctrl+F5).

You never need to restart or touch the Python to do design/layout work.

---

## Conventions `app.js` relies on (keep these intact)

- **Panels / navigation.** A screen is
  `<section id="panel-NAME" class="panel">…</section>`, and its sidebar entry is
  `<button class="nav-item" data-panel="NAME">`. `goPanel("NAME")` toggles the
  `.active` class on both. A link anywhere can jump to a panel with
  `data-goto="NAME"`.
- **Shortcut command buttons.**
  `<button class="cmd-btn" data-cmd="hw status" data-capture="someId">` runs that
  pm3 command and (if `data-capture` is set) renders parsed “facts” into
  `#someId`. `data-fill="em|hid"` also back-fills a form.
- **Element IDs are the HTML↔JS contract.** `app.js` binds to elements by `id`
  (and a few classes: `.cmd-btn`, `.nav-item`, `.fob`, `.magic-sel`,
  `.export-lib`, `.import-lib`). You can restyle and re-lay-out freely, but
  **don’t rename or remove an `id`/binding class** without updating `app.js`.
  To see every binding at a glance: `grep -oE '[#.][A-Za-z0-9_-]+' app.js | sort -u`
  (or search `app.js` for `$("#` and `$$(".`).
- **Theming.** Every color comes from a CSS variable. Add new colors as tokens
  in `:root` **and** the `[data-theme="light"]` block so both themes stay
  correct. The console is intentionally dark in both themes.
- **Load-bearing regions** (safe to restyle, don’t delete): `#consoleBody`,
  `#cmdForm`/`#cmdInput`/`#runBtn`, `#toasts`, `#fobList`, `#hfList`,
  the settings popover `#settingsPanel`.

---

## The HTTP API (what `app.js` already calls — reference only)

You normally don’t touch these; they’re here so you understand what the UI
expects. All JSON. Base URL is the same origin the page is served from.

### GET
- **`/api/status`** → `{connected, mode, port, busy, client_path, dump_dir}`
  (`mode` is `offline` | `live` | `demo`).
- **`/api/ports`** *(add `?force=1` to bypass the discovery cache; the ⟳ button
  does)* → `{ports:[{device, description, is_pm3}], client_found, client_path,
  clients:[…], runtime_dir, is_windows, dump_dir, chameleon_available,
  chameleon_path}`.
- **`/api/output?since=<seq>&wait=<secs>`** — long-poll for console/stream
  events. Returns `{events:[…], last, status}`. Event kinds:
  - `output` → `{seq, kind, text, stream?, cmd_seq?}`
  - `done`   → `{seq, kind, cmd_seq}`  (a command finished)
  - `status` → a `/api/status` snapshot
- **`/api/filesize?name=<dumpBase>`** → `{bytes}` (0 if missing). `dumpBase` is a
  bare dump name, e.g. `hf-mf-ABCD1234-dump`.

### POST (JSON body)
- **`/api/connect`** `{port, demo, client_path?, runtime_dir?, dump_dir?, baud?}`
  → `{ok, status}` or `{error}` (HTTP 409 if already connected or a runtime/DLL
  problem).
- **`/api/disconnect`** `{}` → `{ok, status}`.
- **`/api/command`** `{cmd}` → `{ok, cmd_seq, status}`. Output arrives
  asynchronously via `/api/output`, tagged with the same `cmd_seq`.
- **`/api/op`** `{op, params}` → a structured result envelope
  `{op, ok, aborted, error, warnings, result, steps}`. Ops: `identify`,
  `probe-magic`, `rescue-magic`, `clone-gdm-uscuid`, `deep-verify`.
- **`/api/launch/chameleon`** `{}` → `{ok, result, path}` or `{error}`.

---

## Out of scope for the frontend role

- Any `.py` file, the bundled `pm3client/` client, and `tests/`.
- The device command strings themselves (they live in `cards.js` data +
  `app.js`); changing *which* pm3 commands run is backend-adjacent — flag it
  rather than editing device behavior as part of a design pass.
