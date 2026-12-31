/* Proxmark3 GUI front-end */
"use strict";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const state = {
  connected: false,
  mode: "offline",
  busy: false,
  lastSeq: 0,
  history: [],
  histIdx: -1,
  captures: {}, // cmd_seq -> {cmdSeq, lines:[], targetId, fill, onDone}
  clientFound: false,
  fobs: [],
  fobSeq: 0,
  hfCards: [],
  hfSeq: 0,
};
let pollTimer = null;
let pollActive = false;
let pollQueued = false;
let lastConnState;          // for connection-change toasts
let consoleFilterQ = "";    // active console filter text

/* ------------------------------------------------------------------ *
 *  Boot
 * ------------------------------------------------------------------ */
window.addEventListener("DOMContentLoaded", () => {
  applyTheme(localStorage.getItem("pm3.theme") === "light" ? "light" : "dark");
  wireNav();
  wireConsole();
  wireConnect();
  wireActions();
  wireLfForm();
  wireWriteForms();
  wireSettings();
  wireLaunchers();
  wireCopy();
  wireHfCopy();
  $("#themeBtn").addEventListener("click", toggleTheme);
  loadPorts();
  syncStatus(); // resume if the server already has a live session (e.g. after refresh)
  updateStats();
});

/* ------------------------------------------------------------------ *
 *  Theme
 * ------------------------------------------------------------------ */
function applyTheme(t) {
  const light = t === "light";
  document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
  const btn = $("#themeBtn");
  if (btn) btn.innerHTML = light ? "&#9788;" : "&#9790;"; // sun in light, moon in dark
  localStorage.setItem("pm3.theme", light ? "light" : "dark");
}
function toggleTheme() {
  applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light");
}

/* ------------------------------------------------------------------ *
 *  Toasts + dashboard stats
 * ------------------------------------------------------------------ */
function toast(msg, type = "", ms = 3800) {
  const box = $("#toasts");
  if (!box) return;
  const el = document.createElement("div");
  el.className = "toast" + (type ? " " + type : "");
  const icon = { ok: "&#10004;", err: "&#10008;", warn: "&#9888;" }[type] || "&#8505;";
  el.innerHTML = `<span class="ti">${icon}</span><span>${esc(msg)}</span>`;
  box.appendChild(el);
  while (box.children.length > 4) box.removeChild(box.firstChild);
  const kill = () => { el.classList.add("out"); setTimeout(() => el.remove(), 260); };
  const timer = setTimeout(kill, ms);
  el.addEventListener("click", () => { clearTimeout(timer); kill(); });
}
function updateStats() {
  const set = (id, v) => { const e = $(id); if (e) e.textContent = v; };
  set("#statFobs", state.fobs.length);
  set("#statCards", state.hfCards.length);
  set("#statMode", state.connected ? state.mode : "offline");
}

async function syncStatus() {
  try {
    const st = await (await fetch("/api/status")).json();
    applyStatus(st);
    if (st.connected) {
      state.lastSeq = 0; // replay buffered session output into the console
      wakePoll();
    }
  } catch (e) {}
}

/* ------------------------------------------------------------------ *
 *  Navigation between panels
 * ------------------------------------------------------------------ */
function goPanel(name) {
  $$(".nav-item").forEach((x) => x.classList.remove("active"));
  $$(".panel").forEach((x) => x.classList.remove("active"));
  const nav = document.querySelector(`.nav-item[data-panel="${name}"]`);
  const panel = document.getElementById("panel-" + name);
  if (nav) nav.classList.add("active");
  if (panel) panel.classList.add("active");
  window.scrollTo(0, 0);
}
function wireNav() {
  $$(".nav-item").forEach((b) => b.addEventListener("click", () => goPanel(b.dataset.panel)));
  // in-page "Go to X" buttons (e.g. from the Guide)
  document.addEventListener("click", (e) => {
    const g = e.target.closest("[data-goto]");
    if (g) goPanel(g.dataset.goto);
  });
}

/* ------------------------------------------------------------------ *
 *  Ports & connection
 * ------------------------------------------------------------------ */
async function loadPorts(force) {
  let data;
  try {
    data = await (await fetch("/api/ports" + (force ? "?force=1" : ""))).json();
  } catch (e) {
    return;
  }
  state.clientFound = data.client_found;
  state.isWindows = data.is_windows;

  // Chameleon Ultra companion-app launch button
  state.chameleonAvailable = data.chameleon_available;
  const cbtn = $("#launchChameleon");
  if (cbtn) {
    cbtn.disabled = !data.chameleon_available;
    cbtn.title = data.chameleon_available
      ? "Open: " + data.chameleon_path
      : "Chameleon Ultra GUI not found (add a chameleon/ folder with chameleonultragui.exe)";
  }
  // surface what the server auto-detected inside the settings popover
  $("#cfgClientDetected").textContent = data.client_path
    ? "✓ " + shortenPath(data.client_path)
    : "(not auto-found)";
  $("#cfgDumpDetected").textContent = data.dump_dir ? "✓ " + shortenPath(data.dump_dir) : "";
  $("#cfgRuntimeDetected").textContent = data.runtime_dir
    ? "✓ " + shortenPath(data.runtime_dir)
    : (data.is_windows ? "(not auto-found)" : "");
  $("#cfgClientDetected").classList.toggle("miss", !data.client_path);
  $("#cfgRuntimeDetected").classList.toggle("miss", !data.runtime_dir);

  // populate the discovered-clients dropdown
  const csel = $("#cfgClientSelect");
  const chosen = $("#cfgClientPath").value;
  csel.innerHTML = "";
  const optAuto = document.createElement("option");
  optAuto.value = "";
  optAuto.textContent = data.client_path ? "Auto: " + shortenPath(data.client_path) : "Auto-detect";
  csel.appendChild(optAuto);
  (data.clients || []).forEach((c) => {
    const o = document.createElement("option");
    o.value = c;
    o.textContent = shortenPath(c);
    if (c === chosen) o.selected = true;
    csel.appendChild(o);
  });

  const sel = $("#portSel");
  sel.innerHTML = "";

  (data.ports || []).forEach((p) => {
    const o = document.createElement("option");
    o.value = p.device;
    o.textContent = `${p.device} — ${p.description}` + (p.is_pm3 ? "  ★" : "");
    if (p.is_pm3) o.dataset.pm3 = "1";
    sel.appendChild(o);
  });

  const demo = document.createElement("option");
  demo.value = "__demo__";
  demo.textContent = "Demo device (no hardware)";
  sel.appendChild(demo);

  // Prefer a real PM3 port; otherwise demo.
  const pm3opt = sel.querySelector('option[data-pm3="1"]');
  sel.value = pm3opt ? pm3opt.value : "__demo__";

  const note = $("#clientNote");
  if (data.client_found) {
    note.innerHTML = "client&nbsp;✓<br><span style='color:var(--green)'>ready for live use</span>";
  } else {
    note.innerHTML =
      "client not found<br>running in <b style='color:var(--yellow)'>demo</b> mode<br>" +
      "<span style='opacity:.7'>compile client/ to go live</span>";
  }
}

function wireConnect() {
  $("#refreshPorts").addEventListener("click", () => loadPorts(true));
  $("#connectBtn").addEventListener("click", () => {
    state.connected ? disconnect() : connect();
  });
}

function wireLaunchers() {
  const btn = $("#launchChameleon");
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="ni">&#129422;</span> Opening…';
    try {
      const r = await postJSON("/api/launch/chameleon", {});
      if (r.error) throw new Error(r.error);
      appendConsole(
        "[+] Chameleon Ultra GUI " + (r.result === "already running" ? "is already open" : "launched"),
        "sys"
      );
    } catch (e) {
      appendConsole("[!] Could not open Chameleon GUI: " + e.message, "sys");
    } finally {
      setTimeout(() => {
        btn.innerHTML = orig;
        btn.disabled = !state.chameleonAvailable;
      }, 900);
    }
  });
}

function wireSettings() {
  const panel = $("#settingsPanel");
  const btn = $("#settingsBtn");
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    panel.classList.toggle("hidden");
  });
  $("#cfgClose").addEventListener("click", () => panel.classList.add("hidden"));
  $("#cfgClientSelect").addEventListener("change", (e) => {
    $("#cfgClientPath").value = e.target.value;
  });
  $("#cfgSave").addEventListener("click", () => {
    localStorage.setItem("pm3.clientPath", $("#cfgClientPath").value.trim());
    localStorage.setItem("pm3.runtimeDir", $("#cfgRuntimeDir").value.trim());
    localStorage.setItem("pm3.dumpDir", $("#cfgDumpDir").value.trim());
    panel.classList.add("hidden");
    appendConsole("[=] Client settings saved", "sys");
  });
  // dismiss on outside click
  document.addEventListener("click", (e) => {
    if (!panel.classList.contains("hidden") && !panel.contains(e.target) && e.target !== btn) {
      panel.classList.add("hidden");
    }
  });
  // restore saved values
  $("#cfgClientPath").value = localStorage.getItem("pm3.clientPath") || "";
  $("#cfgRuntimeDir").value = localStorage.getItem("pm3.runtimeDir") || "";
  $("#cfgDumpDir").value = localStorage.getItem("pm3.dumpDir") || "";
}

async function connect() {
  const port = $("#portSel").value;
  const clientPath = ($("#cfgClientPath").value || "").trim();
  const runtimeDir = ($("#cfgRuntimeDir").value || "").trim();
  const dumpDir = ($("#cfgDumpDir").value || "").trim();
  const hasClient = state.clientFound || clientPath.length > 0;
  const demo = port === "__demo__" || !hasClient;
  document.body.classList.add("connecting");
  $("#statusText").textContent = "Connecting…";
  try {
    const r = await postJSON("/api/connect", {
      port,
      demo,
      client_path: clientPath || undefined,
      runtime_dir: runtimeDir || undefined,
      dump_dir: dumpDir || undefined,
    });
    if (r.error) throw new Error(r.error);
    applyStatus(r.status);
    wakePoll();
    // greet: pull version into dashboard
    setTimeout(() => runCmd("hw version", { capture: "dashResult" }), 350);
  } catch (e) {
    appendConsole("[!] connect failed: " + e.message, "sys");
    if (/dll|runtime/i.test(e.message)) appendConsole("[?] Tip: open ⚙ Settings and set the Runtime folder.", "sys");
  } finally {
    document.body.classList.remove("connecting");
    if (!state.connected) $("#statusText").textContent = "Disconnected";
  }
}

async function disconnect() {
  try {
    const r = await postJSON("/api/disconnect", {});
    applyStatus(r.status);
  } catch (e) {}
}

function applyStatus(st) {
  if (!st) return;
  state.connected = !!st.connected;
  state.mode = st.mode || "offline";
  document.body.classList.toggle("connected", state.connected);
  document.body.classList.toggle("disconnected", !state.connected);

  $("#statusText").textContent = state.connected
    ? `Connected · ${st.port || ""}`
    : "Disconnected";
  $("#connectBtn").textContent = state.connected ? "Disconnect" : "Connect";
  $("#connectBtn").classList.toggle("btn-primary", !state.connected);
  $("#portSel").disabled = state.connected;

  const badge = $("#modeBadge");
  if (state.connected && state.mode !== "offline") {
    badge.className = "badge " + state.mode;
    badge.textContent = state.mode === "live" ? "LIVE" : "DEMO";
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }

  const dis = !state.connected;
  $("#cmdInput").disabled = dis;
  $("#runBtn").disabled = dis;
  if (st.busy !== undefined) {
    state.busy = !!st.busy;
    $("#busyDot").classList.toggle("hidden", !st.busy);
  }
  updateStats();
  if (typeof lastConnState === "boolean" && lastConnState !== state.connected)
    toast(state.connected ? `Connected · ${st.port || state.mode}` : "Disconnected",
          state.connected ? "ok" : "warn");
  lastConnState = state.connected;
}

/* ------------------------------------------------------------------ *
 *  Output stream — adaptive polling.
 *  While something is happening we hold the request open (live, snappy);
 *  when idle we return at once and poll slowly so the page can settle.
 * ------------------------------------------------------------------ */
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(doPoll, delay);
}
function wakePoll() {
  if (pollActive) pollQueued = true; // a poll is in flight; it returns on the new event
  else schedulePoll(0);
}
async function doPoll() {
  if (pollActive) {
    pollQueued = true; // never run two polls concurrently (would double events)
    return;
  }
  pollActive = true;
  // Long-poll: the server holds the request open and returns the instant an
  // event is added (or after `wait` seconds). An idle session makes ~1 request
  // per window instead of short-polling every second, yet stays instantly
  // responsive because dispatching a command wakes the held request at once.
  const wait = state.connected ? 25 : 0;
  try {
    const res = await fetch(`/api/output?since=${state.lastSeq}&wait=${wait}`);
    const data = await res.json();
    (data.events || []).forEach(handleEvent);
    if (typeof data.last === "number") state.lastSeq = data.last;
    if (data.status) applyStatus(data.status);
  } catch (e) {
    pollActive = false;
    if (state.connected) schedulePoll(1500); // server momentarily unavailable
    return;
  }
  pollActive = false;
  pollQueued = false;
  if (!state.connected) {
    clearTimeout(pollTimer); // idle on disconnect so the page can settle
    pollTimer = null;
  } else {
    schedulePoll(0); // re-open the long-poll immediately
  }
}

function handleEvent(ev) {
  if (ev.kind === "output") {
    appendConsole(ev.text, ev.stream || "");
    const cap = state.captures[ev.cmd_seq]; // device lines carry their cmd_seq
    if (cap) cap.lines.push(ev.text);
  } else if (ev.kind === "done") {
    const cap = state.captures[ev.cmd_seq];
    if (cap) {
      delete state.captures[ev.cmd_seq];
      finishCapture(cap);
    }
  } else if (ev.kind === "status") {
    applyStatus(ev);
  }
}

/* ------------------------------------------------------------------ *
 *  Console rendering
 * ------------------------------------------------------------------ */
function wireConsole() {
  $("#clearConsole").addEventListener("click", () => ($("#consoleBody").innerHTML = ""));
  $("#copyConsole").addEventListener("click", copyConsole);
  $("#downloadConsole").addEventListener("click", downloadConsole);
  $("#consoleFilter").addEventListener("input", (e) => {
    consoleFilterQ = e.target.value.toLowerCase();
    filterConsole();
  });

  const form = $("#cmdForm");
  const input = $("#cmdInput");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const cmd = input.value.trim();
    if (!cmd) return;
    state.history.push(cmd);
    state.histIdx = state.history.length;
    input.value = "";
    runCmd(cmd);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp") {
      if (state.histIdx > 0) input.value = state.history[--state.histIdx] || "";
      e.preventDefault();
    } else if (e.key === "ArrowDown") {
      if (state.histIdx < state.history.length - 1)
        input.value = state.history[++state.histIdx] || "";
      else {
        state.histIdx = state.history.length;
        input.value = "";
      }
      e.preventDefault();
    }
  });
}

function copyConsole() {
  const text = $("#consoleBody").innerText;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(
      () => toast("Console copied to clipboard", "ok"),
      () => toast("Copy failed", "err")
    );
  } else {
    toast("Clipboard not available", "err");
  }
}
function downloadConsole() {
  const blob = new Blob([$("#consoleBody").innerText], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "pm3-console.txt";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  toast("Console saved to pm3-console.txt", "ok");
}
function filterConsole() {
  $$("#consoleBody .ln").forEach((ln) =>
    ln.classList.toggle("filtered", consoleFilterQ && !ln.textContent.toLowerCase().includes(consoleFilterQ))
  );
}

/* Inline-edit a slot's name or note (click the label / note line) */
function editSlotField(el, item, field, saveFn, renderFn) {
  if (!item) return;
  const input = document.createElement("input");
  input.className = "slot-edit";
  input.value = item[field] || "";
  input.placeholder = field === "note" ? "note…" : "name…";
  el.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save) {
      item[field] = input.value.trim();
      saveFn();
    }
    renderFn();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

function lineLevel(text) {
  const t = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (t.startsWith("pm3 -->") || t.startsWith("pm3 »")) return "cmd";
  const m = t.match(/^\s*\[([+=!\-?#])\]/);
  if (m)
    return { "+": "ok", "=": "info", "!": "warn", "-": "err", "?": "hint", "#": "debug" }[m[1]];
  return "";
}

const ANSI_MAP = {
  30: "a-k", 31: "a-r", 32: "a-g", 33: "a-y", 34: "a-b", 35: "a-m", 36: "a-c", 37: "a-w",
  90: "a-k", 91: "a-r", 92: "a-g", 93: "a-y", 94: "a-b", 95: "a-m", 96: "a-c", 97: "a-w",
};
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function ansiToHtml(s) {
  let out = "",
    fg = "",
    bold = false,
    i = 0;
  const re = /\x1b\[([0-9;]*)m/g;
  let m;
  const flush = (txt) => {
    if (!txt) return "";
    const cls = [fg, bold ? "a-bold" : ""].filter(Boolean).join(" ");
    return cls ? `<span class="${cls}">${esc(txt)}</span>` : esc(txt);
  };
  while ((m = re.exec(s))) {
    out += flush(s.slice(i, m.index));
    i = re.lastIndex;
    const codes = m[1] === "" ? [0] : m[1].split(";").map(Number);
    codes.forEach((c) => {
      if (c === 0) {
        fg = "";
        bold = false;
      } else if (c === 1) bold = true;
      else if (c === 22) bold = false;
      else if (ANSI_MAP[c]) fg = ANSI_MAP[c];
      else if (c === 39) fg = "";
    });
  }
  out += flush(s.slice(i));
  return out;
}

function appendConsole(text, stream) {
  const body = $("#consoleBody");
  const div = document.createElement("div");
  let level = stream && stream !== "cmd" ? "sys" : "";
  if (stream === "cmd") level = "cmd";
  if (!level) level = lineLevel(text);
  div.className = "ln" + (level ? " ln-" + level : "");
  div.innerHTML = ansiToHtml(text) || "&nbsp;";
  if (consoleFilterQ && !text.toLowerCase().includes(consoleFilterQ)) div.classList.add("filtered");
  body.appendChild(div);

  // trim very long buffers
  while (body.childNodes.length > 4000) body.removeChild(body.firstChild);

  if ($("#autoscroll").checked) body.scrollTop = body.scrollHeight;
}

/* ------------------------------------------------------------------ *
 *  Command dispatch + capture
 * ------------------------------------------------------------------ */
async function runCmd(cmd, opts = {}) {
  if (!state.connected) {
    appendConsole("[!] Not connected. Click Connect first.", "sys");
    return;
  }
  try {
    const r = await postJSON("/api/command", { cmd });
    if (r.error) throw new Error(r.error);
    if ((opts.capture || opts.onDone) && r.cmd_seq != null) {
      // Keyed by cmd_seq so concurrent/guided flows never clobber each other's
      // pending capture (which previously left a flow hung on a lost onDone).
      state.captures[r.cmd_seq] = {
        cmdSeq: r.cmd_seq,
        lines: [],
        targetId: opts.capture,
        fill: opts.fill,
        onDone: opts.onDone,
      };
    }
    if (r.status) applyStatus(r.status);
    wakePoll();
  } catch (e) {
    appendConsole("[!] " + e.message, "sys");
  }
}

function wireActions() {
  $$(".cmd-btn").forEach((b) =>
    b.addEventListener("click", () => {
      runCmd(b.dataset.cmd, { capture: b.dataset.capture, fill: b.dataset.fill });
    })
  );
}

/* ------------------------------------------------------------------ *
 *  Result extraction (guided-workflow flavour)
 * ------------------------------------------------------------------ */
function finishCapture(cap) {
  const clean = cap.lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  if (cap.targetId) renderFacts(cap, clean);
  if (cap.onDone) {
    try {
      cap.onDone(clean);
    } catch (e) {
      appendConsole("[!] verify error: " + e.message, "sys");
    }
  }
}

function renderFacts(cap, clean) {
  const target = document.getElementById(cap.targetId);
  if (!target) return;
  const found = extractFacts(clean);

  if (cap.fill === "em") {
    const id = factValue(found, "EM410x ID");
    if (id) $("#emId").value = id.replace(/\s/g, "");
  }
  if (cap.fill === "hid") {
    const fc = factValue(found, "Facility");
    const cn = factValue(found, "Card #");
    if (fc) $("#hidFc").value = fc;
    if (cn) $("#hidCn").value = cn;
    if (fc || cn) $("#lfType").value = "hid", toggleLfFields();
  }

  target.classList.remove("hidden");
  if (!found.length) {
    target.innerHTML = `<h4>Result</h4><div class="result-empty">Done — see console output below.</div>`;
    return;
  }
  const chips = found
    .map(
      (f) =>
        `<div class="chip${f.ok ? " ok" : ""}"><span class="k">${esc(f.k)}</span><span class="v">${esc(
          f.v
        )}</span></div>`
    )
    .join("");
  target.innerHTML = `<h4>Result</h4><div class="chips">${chips}</div>`;
}

function factValue(facts, key) {
  const f = facts.find((x) => x.k === key);
  return f ? f.v : null;
}

function extractFacts(lines) {
  const facts = [];
  const add = (k, v, ok) => {
    if (v && !facts.some((f) => f.k === k)) facts.push({ k, v: v.trim(), ok: !!ok });
  };
  for (const ln of lines) {
    let m;
    if ((m = ln.match(/EM\s*410x\s*ID\s*([0-9A-Fa-f]{8,})/))) add("EM410x ID", m[1], true);
    if ((m = ln.match(/\bUID:\s*([0-9A-Fa-f ]{6,})/))) add("UID", m[1], true);
    if ((m = ln.match(/\bATQA:\s*([0-9A-Fa-f ]{2,})/))) add("ATQA", m[1]);
    if ((m = ln.match(/\bSAK:\s*([0-9A-Fa-f]{2}(?:\s*\[\d\])?)/))) add("SAK", m[1]);
    if ((m = ln.match(/\bCSN:\s*([0-9A-Fa-f ]{8,})/))) add("CSN", m[1], true);
    if ((m = ln.match(/FC:\s*(\d+)\s+CN:\s*(\d+)/))) {
      add("Facility", m[1]);
      add("Card #", m[2]);
    }
    if ((m = ln.match(/Chip type[.\s]*([A-Za-z0-9x/ ]+)/))) add("Chip", m[1]);
    if ((m = ln.match(/Possible types?:\s*(.+)/))) add("Type", m[1]);
    if (/Valid .*tag found/i.test(ln)) {
      const t = ln.replace(/^\s*\[\+\]\s*/, "").replace(/\.*$/, "");
      add("Status", t, true);
    }
    if (/LF antenna:.*125/.test(ln) && (m = ln.match(/([\d.]+)\s*V/))) add("LF antenna", m[1] + " V");
    if (/HF antenna:.*13\.56/.test(ln) && (m = ln.match(/([\d.]+)\s*V/))) add("HF antenna", m[1] + " V");
    if ((m = ln.match(/Saved .* to .*file\s+(\S+)/))) add("Saved", m[1], true);
    if ((m = ln.match(/found\s+(\d+\s*\/\s*\d+)\s+keys/))) add("Keys", m[1], true);
    if ((m = ln.match(/\bClient\.{2,}\s*(.+)/))) add("Client", m[1]);
    if ((m = ln.match(/\bTarget\.{2,}\s*(.+)/))) add("Target", m[1]);
    if ((m = ln.match(/\bMCU\.{2,}\s*(.+)/))) add("MCU", m[1]);
    // real `hw version` output (device)
    if ((m = ln.match(/\bOS\.{2,}\s*(\S+)/))) add("Firmware", m[1]);
    if ((m = ln.match(/uC:\s*([A-Za-z0-9]+(?:\s*Rev\s*\w)?)/))) add("MCU", m[1]);
    if ((m = ln.match(/Embedded flash memory\s*([0-9KMG]+)\s*bytes\s*\(\s*(\d+%)/)))
      add("Flash", m[1] + " (" + m[2] + " used)", true);
    if (/\bDone!/.test(ln) || /\bcomplete\b/i.test(ln)) add("Status", "Done", true);
  }
  return facts;
}

/* ------------------------------------------------------------------ *
 *  LF clone form
 * ------------------------------------------------------------------ */
function wireLfForm() {
  $("#lfType").addEventListener("change", toggleLfFields);
  $("#lfWriteBtn").addEventListener("click", () => {
    const type = $("#lfType").value;
    let spec;
    if (type === "em") {
      const id = $("#emId").value.trim();
      if (!/^[0-9A-Fa-f]{10}$/.test(id)) {
        appendConsole("[!] EM ID must be 10 hex characters", "sys");
        return;
      }
      const ID = id.toUpperCase();
      spec = { writeCmd: `lf em 410x clone --id ${ID}`, readCmd: "lf em 410x reader",
               expect: ID, kind: "hex", targetId: "lfResult", label: `EM410x ID ${ID}` };
    } else {
      const fc = $("#hidFc").value.trim(),
        cn = $("#hidCn").value.trim();
      if (!fc || !cn) {
        appendConsole("[!] HID needs Facility and Card #", "sys");
        return;
      }
      spec = { writeCmd: `lf hid clone -w H10301 --fc ${fc} --cn ${cn}`, readCmd: "lf hid read",
               expect: `FC ${fc} CN ${cn}`, kind: "hidfccn", targetId: "lfResult", label: `HID FC ${fc} CN ${cn}` };
    }
    writeVerify(spec);
  });
  toggleLfFields();
}
function toggleLfFields() {
  const t = $("#lfType").value;
  $("#emFields").classList.toggle("hidden", t !== "em");
  $("#hidFields").classList.toggle("hidden", t !== "hid");
}

/* ------------------------------------------------------------------ *
 *  Write forms (LF raw T5577 + HF MIFARE / magic / Ultralight)
 * ------------------------------------------------------------------ */
const hexN = (s, n) => new RegExp(`^[0-9A-Fa-f]{${n}}$`).test((s || "").trim());
const isInt = (s) => /^\d+$/.test((s || "").trim());
function warn(msg) {
  appendConsole("[!] " + msg, "sys");
  return false;
}

function wireWriteForms() {
  // ---- LF: raw T5577 block write ----------------------------------- //
  $("#t5WriteBtn").addEventListener("click", () => {
    const blk = $("#t5Block").value;
    const data = $("#t5Data").value.trim();
    const pwd = $("#t5Pwd").value.trim();
    if (!hexN(data, 8)) return warn("T5577 data must be 8 hex chars (4 bytes)");
    if (pwd && !hexN(pwd, 8)) return warn("T5577 password must be 8 hex chars");
    if (blk === "0" && !confirm("Block 0 sets the T5577 config/modulation. A wrong value can make the tag unreadable.\n\nWrite block 0?")) return;
    let cmd = `lf t55xx write -b ${blk} -d ${data.toUpperCase()}`;
    if (pwd) cmd += ` -p ${pwd.toUpperCase()}`;
    if ($("#t5Verify").checked) cmd += " --verify";
    const readCmd = `lf t55xx read -b ${blk}` + (pwd ? ` -p ${pwd.toUpperCase()}` : "");
    writeVerify({ writeCmd: cmd, readCmd, expect: data.toUpperCase(), kind: "hex",
                  targetId: "lfResult", label: `T5577 block ${blk}` });
  });

  // ---- HF: MIFARE Classic block write ------------------------------ //
  $("#mfWriteBtn").addEventListener("click", () => {
    const blk = $("#mfwBlk").value.trim();
    const key = $("#mfwKey").value.trim();
    const data = $("#mfwData").value.trim();
    if (!isInt(blk)) return warn("Block must be a number");
    if (!hexN(key, 12)) return warn("Key must be 12 hex chars (6 bytes)");
    if (!hexN(data, 32)) return warn("Data must be 32 hex chars (16 bytes)");
    if (blk === "0" && !confirm("Block 0 is the manufacturer block (UID/BCC/SAK/ATQA). Bad data can brick a Magic Gen2 card.\n\nWrite block 0?")) return;
    const kt = $("#mfwKeyType").value === "b" ? "-b" : "-a";
    let cmd = `hf mf wrbl --blk ${blk} ${kt} -k ${key.toUpperCase()} -d ${data.toUpperCase()}`;
    if ($("#mfwForce").checked) cmd += " --force";
    const readCmd = `hf mf rdbl --blk ${blk} ${kt} -k ${key.toUpperCase()}`;
    writeVerify({ writeCmd: cmd, readCmd, expect: data.toUpperCase(), kind: "hex",
                  targetId: "hfwResult", label: `MIFARE block ${blk}` });
  });

  // ---- HF: magic Gen1a set UID ------------------------------------- //
  $("#magUidBtn").addEventListener("click", () => {
    const uid = $("#magUid").value.trim();
    const atqa = $("#magAtqa").value.trim();
    const sak = $("#magSak").value.trim();
    if (!hexN(uid, 8) && !hexN(uid, 14)) return warn("UID must be 8 or 14 hex chars (4 or 7 bytes)");
    if (atqa && !hexN(atqa, 4)) return warn("ATQA must be 4 hex chars");
    if (sak && !hexN(sak, 2)) return warn("SAK must be 2 hex chars");
    if (!confirm(`Set magic-card UID to ${uid.toUpperCase()}? (magic Gen1a cards only)`)) return;
    let cmd = `hf mf csetuid -u ${uid.toUpperCase()}`;
    if (atqa) cmd += ` -a ${atqa.toUpperCase()}`;
    if (sak) cmd += ` -s ${sak.toUpperCase()}`;
    writeVerify({ writeCmd: cmd, readCmd: "hf 14a info", expect: uid.toUpperCase(), kind: "hex",
                  targetId: "hfwResult", label: `UID ${uid.toUpperCase()}` });
  });

  // ---- HF: Ultralight / NTAG write page ---------------------------- //
  $("#muWriteBtn").addEventListener("click", () => {
    const page = $("#muPage").value.trim();
    const data = $("#muData").value.trim();
    const key = $("#muKey").value.trim();
    if (!isInt(page)) return warn("Page must be a number");
    if (!hexN(data, 8)) return warn("Data must be 8 hex chars (4 bytes)");
    if (key && !hexN(key, 8) && !hexN(key, 32)) return warn("Key must be 8 or 32 hex chars");
    if (parseInt(page, 10) <= 3 && !confirm(`Pages 0-2 are UID/lock bytes; page 3 is OTP (one-time, irreversible).\n\nWrite page ${page}?`)) return;
    let cmd = `hf mfu wrbl -b ${page} -d ${data.toUpperCase()}`;
    if (key) cmd += ` -k ${key.toUpperCase()}`;
    const readCmd = `hf mfu rdbl -b ${page}` + (key ? ` -k ${key.toUpperCase()}` : "");
    writeVerify({ writeCmd: cmd, readCmd, expect: data.toUpperCase(), kind: "hex",
                  targetId: "hfwResult", label: `Ultralight page ${page}` });
  });
}

/* ------------------------------------------------------------------ *
 *  Write → read-back → compare verification
 * ------------------------------------------------------------------ */
const READ_FAIL = /no (tag|card|answer|known)|couldn'?t read|can'?t read|cannot read|auth\w*\s*(failed|error)|read error|tag removed|timeout|0\s*\/\s*\d+\s*blocks|operation failed|failed to/i;

function normHex(s) {
  return (s || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function writeVerify(spec) {
  runCmd(spec.writeCmd, {
    capture: spec.targetId,
    onDone: () => {
      appendConsole("[=] Verifying — reading the tag back to compare…", "sys");
      runCmd(spec.readCmd, {
        onDone: (readLines) => {
          const v = compareReadback(readLines, spec);
          renderVerify(spec.targetEl || spec.targetId, { label: spec.label, expect: spec.expect, ...v });
        },
      });
    },
  });
}

function compareReadback(lines, spec) {
  const text = lines.join("\n");
  const kind = spec.kind;

  if (kind === "card") {
    // registry-driven: re-parse the read-back with the type's field regexes
    const got = parseFields(text, spec.verifyType);
    const keys = templateKeys(spec.verifyType.clone);
    const missing = keys.some((k) => got[k] == null || got[k] === "");
    const gotLabel = fobSummary(spec.verifyType, got) || "(couldn't read the tag)";
    if (!missing && keys.every((k) => String(got[k]) === String(spec.verifyFields[k])))
      return { status: "ok", got: gotLabel };
    if (missing || READ_FAIL.test(text)) return { status: "unverified", got: gotLabel };
    return { status: "mismatch", got: gotLabel };
  }
  if (kind === "hidfccn") {
    const m = text.match(/FC:?\s*(\d+)[^]*?CN:?\s*(\d+)/i);
    if (!m) return { status: READ_FAIL.test(text) ? "unverified" : "mismatch", got: "(not read)" };
    const got = `FC ${m[1]} CN ${m[2]}`;
    return { status: got === spec.expect ? "ok" : "mismatch", got };
  }
  // hex-based: did the value we wrote show up when reading back?
  const want = normHex(spec.expect);
  if (want && normHex(text).includes(want)) return { status: "ok", got: spec.expect };
  const got = extractReadValue(lines, kind);
  if (!got || READ_FAIL.test(text)) return { status: "unverified", got: got || "(couldn't read the tag)" };
  return { status: "mismatch", got };
}

function extractReadValue(lines) {
  const text = lines.join("\n");
  let m;
  if ((m = text.match(/EM\s*410x\s*ID\s*([0-9A-Fa-f]+)/i))) return m[1].toUpperCase();
  if ((m = text.match(/\bUID:\s*([0-9A-Fa-f ]{6,})/i))) return m[1].trim().toUpperCase();
  if ((m = text.match(/\|\s*([0-9A-Fa-f][0-9A-Fa-f ]{6,46}[0-9A-Fa-f])\s*\|/))) return m[1].replace(/\s+/g, " ").toUpperCase();
  if ((m = text.match(/\b\d{1,2}\s*\|\s*([0-9A-Fa-f]{8})\b/))) return m[1].toUpperCase();
  return null;
}

function renderVerify(target, v) {
  const el = typeof target === "string" ? document.getElementById(target) : target;
  if (!el) return;
  el.classList.remove("hidden");
  const map = {
    ok: { cls: "vr-ok", icon: "&#10004;", head: "Write verified" },
    mismatch: { cls: "vr-bad", icon: "&#10008;", head: "Verify FAILED — mismatch" },
    unverified: { cls: "vr-warn", icon: "&#9888;", head: "Couldn't read back to verify" },
  };
  const m = map[v.status] || map.unverified;
  appendConsole(
    (v.status === "ok" ? "[+] " : v.status === "mismatch" ? "[!] " : "[?] ") + m.head + " — " + v.label,
    "sys"
  );
  el.innerHTML =
    `<h4>Verify — ${esc(v.label)}</h4>` +
    `<div class="verify ${m.cls}"><span class="vr-icon">${m.icon}</span>` +
    `<div class="vr-body"><div class="vr-head">${m.head}</div>` +
    `<div class="vr-cmp"><span class="vr-k">wrote</span><code>${esc(v.expect)}</code></div>` +
    `<div class="vr-cmp"><span class="vr-k">read back</span><code>${esc(v.got)}</code></div>` +
    `</div></div>`;
  el.scrollIntoView({ block: "nearest" });
  toast(m.head + (v.label ? " — " + v.label : ""), v.status === "ok" ? "ok" : v.status === "mismatch" ? "err" : "warn");
  state._fobWriting = false; state._hfWriting = false; refreshSteps();
}

/* ------------------------------------------------------------------ *
 *  Copy Fob — registry-driven read → save slot → write → verify
 * ------------------------------------------------------------------ */
const REG = window.CARD_REGISTRY || [];
const regById = (id) => REG.find((r) => r.id === id);

function stripAnsi(s) {
  return (s || "").replace(/\x1b\[[0-9;]*m/g, "");
}
function templateKeys(tpl) {
  return (tpl.match(/\{(\w+)\}/g) || []).map((s) => s.slice(1, -1));
}
function normField(field, val) {
  if (val == null) return null;
  if (field.conv === "hex2dec") {
    const n = parseInt(val.replace(/[^0-9A-Fa-f]/g, ""), 16);
    return isNaN(n) ? null : String(n);
  }
  if (field.kind === "hex") return val.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
  if (field.kind === "dec") {
    const n = parseInt(val.replace(/[^\d]/g, ""), 10);
    return isNaN(n) ? null : String(n);
  }
  return val.trim();
}
function parseFields(text, spec) {
  const clean = stripAnsi(text);
  const out = {};
  for (const f of spec.fields) {
    const m = clean.match(f.re);
    out[f.k] = m ? normField(f, m[1]) : null;
  }
  return out;
}
function detectType(text) {
  const clean = stripAnsi(text);
  let best = null;
  for (const spec of REG) {
    if (!spec.sig.test(clean)) continue;
    const fields = parseFields(clean, spec);
    const keys = templateKeys(spec.clone);
    const got = keys.filter((k) => fields[k] != null && fields[k] !== "").length;
    const score = got * 2 + 1;
    if (!best || score > best.score) best = { spec, fields, score, complete: got === keys.length };
  }
  return best;
}
function buildClone(spec, fields, extra) {
  let cmd = spec.clone
    .replace(/\s*--?[A-Za-z0-9]+\s+\{(\w+)\}/g, (m, k) =>
      fields[k] == null || fields[k] === "" ? "" : m.replace(`{${k}}`, fields[k]))
    .replace(/\{(\w+)\}/g, (_, k) => (fields[k] != null ? fields[k] : ""));
  if (extra) cmd += " " + extra;
  return cmd.replace(/\s+/g, " ").trim();
}
function fobSummary(spec, fields) {
  const parts = [];
  for (const f of spec.fields) {
    const v = fields[f.k];
    if (v != null && v !== "") parts.push(`${f.k.toUpperCase()} ${v}`);
  }
  return parts.join(" · ");
}

function loadFobs() {
  try {
    const d = JSON.parse(localStorage.getItem("pm3.fobs") || "{}");
    state.fobs = Array.isArray(d.fobs) ? d.fobs : [];
    state.fobSeq = d.seq || state.fobs.length;
  } catch (e) {
    state.fobs = [];
    state.fobSeq = 0;
  }
}
function saveFobs() {
  localStorage.setItem("pm3.fobs", JSON.stringify({ fobs: state.fobs, seq: state.fobSeq }));
}

function wireCopy() {
  loadFobs();
  renderFobs();
  $("#readFobBtn").addEventListener("click", captureRead);
  $("#wipeT5Btn").addEventListener("click", wipeT5577);
  $("#clearFobsBtn").addEventListener("click", () => {
    if (state.fobs.length && !confirm("Forget all saved fobs?")) return;
    state.fobs = [];
    state.fobSeq = 0;
    saveFobs();
    renderFobs();
  });
  $("#fobList").addEventListener("click", (e) => {
    const card = e.target.closest(".fob");
    if (!card) return;
    const slot = +card.dataset.slot;
    if (e.target.closest(".fob-del")) {
      state.fobs = state.fobs.filter((f) => f.slot !== slot);
      saveFobs();
      renderFobs();
    } else if (e.target.closest(".fob-write")) {
      writeFob(state.fobs.find((f) => f.slot === slot), card);
    } else if (e.target.classList.contains("fob-slot")) {
      editSlotField(e.target, state.fobs.find((f) => f.slot === slot), "name", saveFobs, renderFobs);
    } else if (e.target.classList.contains("fob-note")) {
      editSlotField(e.target, state.fobs.find((f) => f.slot === slot), "note", saveFobs, renderFobs);
    }
  });
  // library export / import (buttons appear in both the Copy Fob and HF Copy bars)
  $$(".export-lib").forEach((b) => b.addEventListener("click", exportLibrary));
  $$(".import-lib").forEach((b) => b.addEventListener("click", () => $("#libFile").click()));
  $("#libFile").addEventListener("change", (e) => {
    if (e.target.files[0]) importLibrary(e.target.files[0]);
    e.target.value = "";
  });
}

function captureRead() {
  state._fobWriting = false;
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  if (!REG.length) return appendConsole("[!] Card registry not loaded.", "sys");
  appendConsole("[=] Reading fob (lf search)…", "sys");
  runCmd("lf search", {
    onDone: (lines) => {
      const text = lines.join("\n");
      const hit = detectType(text);
      if (!hit) return appendConsole("[!] Couldn't identify the tag. Try `lf search` in the console.", "sys");
      if (hit.complete) return addFob(hit.spec, hit.fields, text);
      appendConsole(`[=] ${hit.spec.name} detected — reading details…`, "sys");
      runCmd(hit.spec.readCmd, {
        onDone: (l2) => addFob(hit.spec, { ...hit.fields, ...parseFields(l2.join("\n"), hit.spec) }, l2.join("\n")),
      });
    },
  });
}

function addFob(spec, fields, rawText) {
  const keys = templateKeys(spec.clone);
  if (keys.some((k) => fields[k] == null || fields[k] === "")) {
    appendConsole(`[!] ${spec.name} read, but couldn't extract all clone fields — not saved.`, "sys");
    return;
  }
  state.fobSeq += 1;
  state.fobs.push({
    slot: state.fobSeq,
    label: "FOB" + state.fobSeq,
    typeId: spec.id,
    typeName: spec.name,
    fields,
    extra: spec.extra ? spec.extra(stripAnsi(rawText)) : "",
  });
  saveFobs();
  renderFobs();
  appendConsole(`[+] Saved FOB${state.fobSeq}: ${spec.name} — ${fobSummary(spec, fields)}`, "sys");
}

function setFlowStep(id, cur) {
  const el = document.getElementById(id);
  if (!el) return;
  el.querySelectorAll(".s-step").forEach((s) => {
    const n = +s.dataset.step;
    s.classList.toggle("is-current", n === cur);
    s.classList.toggle("is-done", n < cur);
  });
}
function refreshSteps() {
  setFlowStep("fobSteps", state._fobWriting ? 3 : state.fobs.length ? 2 : 1);
  setFlowStep("hfSteps", state._hfWriting ? 3 : state.hfCards.length ? 2 : 1);
}

function renderFobs() {
  const list = $("#fobList");
  if (!list) return;
  $("#fobEmpty").classList.toggle("hidden", state.fobs.length > 0);
  refreshSteps();
  list.innerHTML = state.fobs
    .map((fob) => {
      const spec = regById(fob.typeId) || { fields: [], clone: "" };
      const chips = spec.fields
        .filter((f) => fob.fields[f.k] != null && fob.fields[f.k] !== "")
        .map((f) => `<div class="chip"><span class="k">${esc(f.k)}</span><span class="v">${esc(fob.fields[f.k])}</span></div>`)
        .join("");
      const cmd = buildClone(spec, fob.fields, fob.extra);
      return (
        `<div class="fob" data-slot="${fob.slot}">` +
        `<div class="fob-head"><span class="fob-slot" title="click to rename">${esc(fob.name || fob.label)}</span>` +
        `<span class="fob-type">${esc(fob.typeName)}</span>` +
        `<button class="fob-del" title="Forget">&#10005;</button></div>` +
        `<div class="fob-note${fob.note ? "" : " empty"}" title="click to edit note">${esc(fob.note || "")}</div>` +
        `<div class="fob-fields">${chips}</div>` +
        `<div class="fob-cmd">${esc(cmd)}</div>` +
        `<div class="fob-foot"><button class="btn btn-primary fob-write">&#9998; Write to blank</button>` +
        `<span class="fob-verify"></span></div></div>`
      );
    })
    .join("");
}

function writeFob(fob, card) {
  if (!fob) return;
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  const spec = regById(fob.typeId);
  if (!spec) return;
  const cmd = buildClone(spec, fob.fields, fob.extra);
  if (!confirm(`Write ${fob.label} (${spec.name}) to the blank T5577 on the antenna?\n\n${cmd}`)) return;
  state._fobWriting = true; refreshSteps();
  writeVerify({
    writeCmd: cmd,
    readCmd: spec.readCmd,
    kind: "card",
    verifyType: spec,
    verifyFields: fob.fields,
    expect: fobSummary(spec, fob.fields),
    label: `${fob.label} → ${spec.name}`,
    targetEl: card.querySelector(".fob-verify"),
  });
}

/* ------------------------------------------------------------------ *
 *  HF Copy — dump → save slot → restore to magic card → verify
 * ------------------------------------------------------------------ */
const HFREG = window.HF_REGISTRY || [];
const hfById = (id) => HFREG.find((r) => r.id === id);

/* Dump files are referred to by BARE NAME, never an absolute path: the client
 * resolves them against its save path (which we pin on connect), and a bare
 * name keeps saved slots + exported libraries portable between machines. */
const dumpName = (b) => String(b || "").replace(/^.*[\\/]/, "");

function grab(text, re) {
  if (!re) return null;
  const m = stripAnsi(text).match(re);
  return m ? (m[1] || m[2] || "").trim().replace(/\s+/g, " ") : null;
}

function loadHf() {
  try {
    const d = JSON.parse(localStorage.getItem("pm3.hfcards") || "{}");
    state.hfCards = Array.isArray(d.cards) ? d.cards : [];
    state.hfSeq = d.seq || state.hfCards.length;
  } catch (e) {
    state.hfCards = [];
    state.hfSeq = 0;
  }
}
function saveHf() {
  localStorage.setItem("pm3.hfcards", JSON.stringify({ cards: state.hfCards, seq: state.hfSeq }));
}

function wireHfCopy() {
  loadHf();
  initWipeOptions();
  renderHf();
  $("#readHfBtn").addEventListener("click", hfReadDump);
  $("#wipeHfBtn").addEventListener("click", wipeHf);
  $("#clearHfBtn").addEventListener("click", () => {
    if (state.hfCards.length && !confirm("Forget all dumped cards? (the dump files on disk are kept)")) return;
    state.hfCards = [];
    state.hfSeq = 0;
    saveHf();
    renderHf();
  });
  $("#hfList").addEventListener("click", (e) => {
    const card = e.target.closest(".fob");
    if (!card) return;
    const slot = +card.dataset.slot;
    const item = state.hfCards.find((c) => c.slot === slot);
    if (e.target.closest(".fob-del")) {
      state.hfCards = state.hfCards.filter((c) => c.slot !== slot);
      saveHf();
      renderHf();
    } else if (e.target.closest(".fob-write")) {
      writeHf(item, card);
    } else if (e.target.closest(".fob-detect")) {
      detectMagic(item);
    } else if (e.target.closest(".fob-deepverify")) {
      deepVerify(item, card);
    } else if (e.target.classList.contains("fob-slot")) {
      editSlotField(e.target, item, "name", saveHf, renderHf);
    } else if (e.target.classList.contains("fob-note")) {
      editSlotField(e.target, item, "note", saveHf, renderHf);
    }
  });
  $("#rescueBtn").addEventListener("click", rescueMagic);
  $("#hfList").addEventListener("change", (e) => {
    if (e.target.classList.contains("magic-sel")) {
      const item = state.hfCards.find((c) => c.slot === +e.target.closest(".fob").dataset.slot);
      if (item) { item.magic = e.target.value; saveHf(); }
    }
  });
}

function mfExtraKeys() {
  const v = ($("#mfKeys") ? $("#mfKeys").value : "").trim();
  if (!v) return "";
  return " " + v.split(/\s+/).map((t) => (/^[0-9A-Fa-f]{12}$/.test(t) ? `-k ${t.toUpperCase()}` : `-f ${t}`)).join(" ");
}

function hfReadDump() {
  state._hfWriting = false;
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  if (!HFREG.length) return appendConsole("[!] HF registry not loaded.", "sys");
  appendConsole("[=] Reading HF card (hf search)…", "sys");
  runCmd("hf search", {
    onDone: (lines) => {
      const spec = HFREG.find((s) => s.sig.test(stripAnsi(lines.join("\n"))));
      if (!spec) return appendConsole("[!] No HF card identified. Try `hf search` in the console.", "sys");
      appendConsole(`[=] ${spec.name} detected — reading info…`, "sys");
      runCmd(spec.identify, {
        onDone: (il) => {
          const itext = il.join("\n");
          const uid = grab(itext, spec.uidRe) || "";
          const size = spec.sizeRe ? grab(itext, spec.sizeRe) || "1K" : "";
          const dumpCmd =
            spec.id === "mfc" ? "hf mf autopwn" + (/4K/i.test(size) ? " --4k" : " --1k") + mfExtraKeys() : spec.dump;
          appendConsole(
            `[=] ${spec.name} ${spec.csn ? "CSN" : "UID"} ${uid || "?"} — ` +
              (spec.id === "mfc" ? "recovering keys + dumping (can take a while)…" : "dumping…"),
            "sys"
          );
          runCmd(dumpCmd, {
            onDone: async (dl) => {
              const dtext = dl.join("\n");
              const file = grab(dtext, /to (?:binary|json) file [`']?([^`'\s]+)[`']?/i);
              const base = file
                ? dumpName(file.replace(/\.(bin|json|eml)$/i, ""))
                : uid
                ? `${spec.prefix}${uid.replace(/\s/g, "")}-dump`
                : null;
              // In LIVE mode only save a slot if the dump file actually exists —
              // otherwise a failed read (no keys / read-protected) would save a
              // slot pointing at a missing file and fail later on "write".
              // (Demo writes no real file, so don't gate the demo on it.)
              if (!base || (state.mode === "live" && !(await dumpBytes(base))))
                return appendConsole(
                  `[!] ${spec.name} produced no dump file (keys not found / read-protected?). Not saved.`,
                  "sys"
                );
              addHfCard(spec, { uid, size, dumpbase: base });
            },
          });
        },
      });
    },
  });
}

function addHfCard(spec, info) {
  state.hfSeq += 1;
  state.hfCards.push({
    slot: state.hfSeq,
    label: "CARD" + state.hfSeq,
    id: spec.id,
    typeName: spec.name + (info.size ? " " + info.size : ""),
    uid: info.uid,
    size: info.size,
    csn: !!spec.csn,
    dumpbase: info.dumpbase,
    // default write mode: magic gen for MFC, else the profile marked def
    magic: spec.id === "mfc"
      ? "gen1a"
      : (((window.WRITE_PROFILES || {})[spec.id] || []).find((p) => p.def) || {}).id || "",
  });
  saveHf();
  renderHf();
  appendConsole(`[+] Saved CARD${state.hfSeq}: ${spec.name} — ${spec.csn ? "CSN" : "UID"} ${info.uid} (${info.dumpbase})`, "sys");
}

function renderHf() {
  const list = $("#hfList");
  if (!list) return;
  $("#hfEmpty").classList.toggle("hidden", state.hfCards.length > 0);
  refreshSteps();
  list.innerHTML = state.hfCards
    .map((c) => {
      const idlbl = c.csn ? "CSN" : "UID";
      const mfcOpts = ["gen1a:Gen1a (cload)", "gen2:Gen2/CUID (restore)", "gen3:Gen3 (restore+gen3uid)", "gen4:Gen4 GTU (gload)", "gdm:Gen4 GDM / USCUID (guided 7-byte)"];
      const profOpts = ((window.WRITE_PROFILES || {})[c.id] || []).map((p) => `${p.id}:${p.name}`);
      const opts = c.id === "mfc" ? mfcOpts : profOpts;
      const magicSel = opts.length
        ? `<select class="magic-sel" title="how to write the target card">` +
          opts
            .map((o) => {
              const i = o.indexOf(":");
              const v = o.slice(0, i);
              const sel = c.magic === v || (!c.magic && o === opts[0]);
              return `<option value="${v}"${sel ? " selected" : ""}>${esc(o.slice(i + 1))}</option>`;
            })
            .join("") +
          `</select>`
        : "";
      return (
        `<div class="fob" data-slot="${c.slot}">` +
        `<div class="fob-head"><span class="fob-slot" title="click to rename">${esc(c.name || c.label)}</span>` +
        `<span class="fob-type">${esc(c.typeName)}</span>` +
        `<button class="fob-del" title="Forget">&#10005;</button></div>` +
        `<div class="fob-note${c.note ? "" : " empty"}" title="click to edit note">${esc(c.note || "")}</div>` +
        `<div class="fob-fields"><div class="chip"><span class="k">${idlbl}</span><span class="v">${esc(c.uid || "?")}</span></div>` +
        `<div class="chip"><span class="k">dump</span><span class="v">${esc(c.dumpbase)}</span></div></div>` +
        `<div class="fob-foot">${magicSel}` +
        (c.id === "mfc" ? `<button class="btn fob-detect" title="Auto-detect the target's magic type">&#128269; Detect</button>` : "") +
        `<button class="btn btn-primary fob-write">&#9998; Write to magic</button>` +
        (c.id === "mfc" ? `<button class="btn fob-deepverify" title="Read the target back and compare every block to the original">&#10003;&#10003; Deep verify</button>` : "") +
        `<span class="fob-verify"></span></div></div>`
      );
    })
    .join("");
}

function runSeq(cmds, done) {
  const next = (i) => {
    if (i >= cmds.length) return done();
    runCmd(cmds[i], { onDone: () => next(i + 1) });
  };
  next(0);
}

/* ------------------------------------------------------------------ *
 *  Gen4 GDM / USCUID clone — thin client over the tested server op.
 *  These cards serve their 7-byte UID from a HIDDEN backdoor block, not
 *  normal block 0, so cload/restore alone can't set it. ALL the checks,
 *  parsing, safety gating and the verified write order (enable knock →
 *  verify it took → cload → UID script LAST → verify) now live server-side
 *  in pm3ops.clone_gdm_uscuid, unit-tested against real transcripts. Here we
 *  just run the read-only checks (dry run), confirm the plan, then execute.
 *  Progress streams to the console from the server as it runs.
 * ------------------------------------------------------------------ */
async function uscuidClone(card, cardEl) {
  if (state.uscuidBusy) return appendConsole("[!] A GDM clone is already running.", "sys");
  state.uscuidBusy = true;
  const setV = (v) => renderVerify(cardEl.querySelector(".fob-verify"), v);
  const params = { dump_base: dumpName(card.dumpbase), target_uid: card.uid };
  try {
    // Phase 1 — read-only pre-flight checks (writes nothing)
    appendConsole("[=] GDM / USCUID: running pre-flight checks…", "sys");
    const dry = await postJSON("/api/op", { op: "clone-gdm-uscuid", params: { ...params, execute: false } });
    if (dry.error && !dry.result) return appendConsole("[!] " + dry.error, "sys");
    if (dry.aborted || !dry.ok) {
      const why = (dry.error || "unknown").replace(/\.\s*$/, "");
      return appendConsole("[!] Pre-flight failed — " + why + ". Nothing was written.", "sys");
    }

    const R = dry.result || {};
    (dry.warnings || []).forEach((w) => appendConsole("[?] " + w, "sys"));
    const plan = (R.plan || []).map((p, i) => `${i + 1}. ${p}`).join("\n");
    if (!confirm(
      "Gen4 GDM / USCUID clone — all pre-flight checks passed.\n\n" +
      `Target UID : ${R.target_uid}\n` +
      `Config     : ${R.config}  (via ${R.config_via})\n` +
      `Dump       : ${card.dumpbase}  (${R.dump_bytes} bytes → ${R.cload_flag})\n\n` +
      "Plan:\n" + plan + "\n\n" +
      "The UID script runs LAST; cload never runs after it. Proceed?"
    )) return appendConsole("[=] Cancelled — nothing was written.", "sys");

    // Phase 2 — execute (server runs the verified-safe write sequence)
    const ex = await postJSON("/api/op", { op: "clone-gdm-uscuid", params: { ...params, execute: true } });
    if (ex.error && !ex.result) return appendConsole("[!] " + ex.error, "sys");
    const X = ex.result || {};
    (ex.warnings || []).forEach((w) => appendConsole("[?] " + w, "sys"));
    setV({
      label: `${card.label} → ${card.typeName}`,
      expect: `UID ${card.uid}`,
      got: `UID ${X.verified_uid || "(none)"}`,
      status: ex.ok ? "ok" : ex.aborted ? "unverified" : "mismatch",
    });
  } catch (e) {
    appendConsole("[!] clone error: " + e.message, "sys");
  } finally {
    state.uscuidBusy = false;
  }
}

async function dumpBytes(base) {
  try {
    const r = await (await fetch("/api/filesize?name=" + encodeURIComponent(base))).json();
    return r.bytes || 0;
  } catch (e) {
    return 0;
  }
}

async function writeHf(c, cardEl) {
  if (!c) return;
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  // Gen4 GDM / USCUID needs the guided, safety-checked flow (hidden backdoor UID).
  if (c.id === "mfc" && c.magic === "gdm") { state._hfWriting = true; refreshSteps(); return uscuidClone(c, cardEl); }
  const spec = hfById(c.id);
  let cmds;
  if (c.id === "mfc") {
    // pick the size flag from the ACTUAL dump size (1152 = 1K+ / 18-sector, etc.)
    const bytes = await dumpBytes(c.dumpbase);
    const flag =
      { 320: "--mini", 1024: "--1k", 1152: "--1k+", 2048: "--2k", 4096: "--4k" }[bytes] ||
      (/4K/i.test(c.size || "") ? "--4k" : "--1k");
    const gflag = flag; // gload / cload support --1k+
    const rflag = flag.replace("+", ""); // restore has no --1k+
    const dn = dumpName(c.dumpbase);          // stale absolute paths still work
    const kf = dn.replace("-dump", "-key");
    const uid = (c.uid || "").replace(/\s/g, "");
    const restore = `hf mf restore ${rflag} -f ${dn} -k ${kf} --force`;
    cmds =
      c.magic === "gen4" ? [`hf mf gload ${gflag} -f ${dn}`]
      : c.magic === "gen3" ? [restore, `hf mf gen3uid --uid ${uid}`]
      : c.magic === "gen2" ? [restore]
      : [`hf mf cload ${gflag} -f ${dn}`]; // gen1a  (gdm handled by uscuidClone above)
  } else {
    // UL/NTAG + iCLASS: use the selected write profile (magic flags etc.)
    const profs = (window.WRITE_PROFILES || {})[c.id] || [];
    const prof = profs.find((p) => p.id === c.magic) || profs.find((p) => p.def);
    cmds = [(prof ? prof.cmd : spec.write).replace("{dump}", dumpName(c.dumpbase))];
  }
  if (!confirm(`Write ${c.label} (${c.typeName}) to the MAGIC / writable card on the antenna?\n\n${cmds.join("\n")}\n\nA normal blank won't work — the target must be a magic / writable card.`))
    return;
  state._hfWriting = true; refreshSteps();
  runSeq(cmds, () => {
    appendConsole("[=] Verifying — reading the target card back…", "sys");
    runCmd(spec.identify, {
        onDone: (vl) => {
          const vtext = vl.join("\n");
          const got = grab(vtext, spec.uidRe) || "";
          const want = c.uid || "";
          const idlbl = c.csn ? "CSN" : "UID";
          const status =
            want && normHex(got) === normHex(want)
              ? "ok"
              : !got || READ_FAIL.test(vtext)
              ? "unverified"
              : "mismatch";
          renderVerify(cardEl.querySelector(".fob-verify"), {
            label: `${c.label} → ${c.typeName}`,
            expect: `${idlbl} ${want}`,
            got: `${idlbl} ${got || "(none)"}`,
            status,
          });
          appendConsole(
            (status === "ok" ? "[+] Write verified" : status === "mismatch" ? "[!] Verify FAILED" : "[?] Couldn't verify") +
              " — " + c.label,
            "sys"
          );
        },
      });
  });
}

/* Auto-detect the target's magic type and set the slot's dropdown -------- */
async function detectMagic(item) {
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  appendConsole("[=] Detecting the target card's magic type…", "sys");
  try {
    const res = await postJSON("/api/op", { op: "probe-magic", params: {} });
    const R = res.result || {};
    if (res.aborted || !res.ok) return appendConsole("[!] " + (res.error || "no card detected"), "sys");
    if (!R.magic_gen) {
      (res.warnings || []).forEach((w) => appendConsole("[?] " + w, "sys"));
      return appendConsole(`[?] ${R.magic || "No magic capability"} — UID ${R.uid || "?"}. This may be a normal (non-writable) card.`, "sys");
    }
    item.magic = R.magic_gen;
    saveHf();
    renderHf();
    appendConsole(`[+] Detected ${R.magic} → set target type to "${R.magic_gen}".`, "sys");
  } catch (e) {
    appendConsole("[!] Detect failed: " + e.message, "sys");
  }
}

/* Deep verify: read the target back and compare every block to the original */
async function deepVerify(item, cardEl) {
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  if (item.id !== "mfc") return appendConsole("[!] Deep verify is for MIFARE Classic targets.", "sys");
  appendConsole("[=] Deep verify — reading the target back to compare every block…", "sys");
  try {
    const res = await postJSON("/api/op", { op: "deep-verify", params: { dump_base: dumpName(item.dumpbase) } });
    const R = res.result || {};
    const vEl = cardEl && cardEl.querySelector(".fob-verify");
    if (vEl)
      renderVerify(vEl, {
        label: `${item.label} — deep verify`,
        expect: `${R.blocks || "?"} blocks == original`,
        got: res.ok ? "all blocks match" : R.readable ? `${(R.diff_blocks || []).length} block(s) differ` : "couldn't read the target back",
        status: res.ok ? "ok" : R.readable ? "mismatch" : "unverified",
      });
    appendConsole(
      res.ok ? `[+] Deep verify passed — all ${R.blocks} blocks match the original.` : "[!] " + (res.error || "deep verify failed"),
      "sys"
    );
  } catch (e) {
    appendConsole("[!] Deep verify failed: " + e.message, "sys");
  }
}

/* Rescue: diagnose a stuck magic card (read-only; the op streams its findings) */
async function rescueMagic() {
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  if (!confirm("Run the Rescue diagnostic on the card on the antenna?\n\nThis only READS every backdoor channel — it never writes — and reports which respond."))
    return;
  try {
    const res = await postJSON("/api/op", { op: "rescue-magic", params: {} });
    if (res.error && !res.result) appendConsole("[!] " + res.error, "sys");
  } catch (e) {
    appendConsole("[!] Rescue failed: " + e.message, "sys");
  }
}

/* Fob/card library export + import (merges on import; no data loss) --------- */
function safeParse(s) {
  try {
    return JSON.parse(s || "{}");
  } catch (e) {
    return {};
  }
}
function exportLibrary() {
  const data = {
    app: "pm3gui",
    version: 1,
    fobs: safeParse(localStorage.getItem("pm3.fobs")),
    hfcards: safeParse(localStorage.getItem("pm3.hfcards")),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "pm3gui-library.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  appendConsole("[+] Library exported to pm3gui-library.json (your Downloads folder).", "sys");
}
function importLibrary(file) {
  const rd = new FileReader();
  rd.onload = () => {
    let d;
    try {
      d = JSON.parse(rd.result);
    } catch (e) {
      return appendConsole("[!] Import failed — not a valid library file.", "sys");
    }
    let n = 0;
    if (d.fobs && Array.isArray(d.fobs.fobs)) {
      d.fobs.fobs.forEach((f) => {
        state.fobSeq += 1;
        state.fobs.push({ ...f, slot: state.fobSeq, label: "FOB" + state.fobSeq });
        n++;
      });
      saveFobs();
      renderFobs();
    }
    if (d.hfcards && Array.isArray(d.hfcards.cards)) {
      d.hfcards.cards.forEach((c) => {
        state.hfSeq += 1;
        state.hfCards.push({ ...c, slot: state.hfSeq, label: "CARD" + state.hfSeq });
        n++;
      });
      saveHf();
      renderHf();
    }
    appendConsole(`[+] Imported ${n} saved item(s) from ${file.name}.`, "sys");
  };
  rd.readAsText(file);
}

/* wipe a blank ------------------------------------------------------ */
function wipeT5577() {
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  if (!confirm("Wipe the T5577 on the antenna back to a blank default tag?")) return;
  runCmd("lf t55xx wipe");
}
const WIPEREG = window.WIPE_REGISTRY || [];

/* Fill the wipe dropdown from the registry (every HF type we can blank) */
function initWipeOptions() {
  const sel = $("#wipeGen");
  if (!sel || !WIPEREG.length) return;
  sel.innerHTML = WIPEREG.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join("");
  const setTitle = () => {
    const w = WIPEREG.find((x) => x.id === sel.value);
    sel.title = w ? w.note : "card type to wipe";
  };
  sel.addEventListener("change", setTitle);
  setTitle();
}

function wipeHf() {
  if (!state.connected) return appendConsole("[!] Connect first.", "sys");
  const spec = WIPEREG.find((w) => w.id === $("#wipeGen").value);
  if (!spec) return appendConsole("[!] Pick a card type to wipe.", "sys");

  if (spec.needsBlank) {
    return appendConsole(
      `[!] ${spec.name}: ${spec.note} Dump a blank card first, then use Write to magic.`,
      "sys"
    );
  }
  let cmd = spec.cmd;
  if (spec.keyOpt) {
    const k = (prompt(`${spec.name}\n\nAuthentication key (hex) — leave blank if the card is unprotected:`, "") || "").trim();
    if (/^[0-9A-Fa-f]+$/.test(k)) cmd += ` ${spec.keyOpt} ${k.toUpperCase()}`;
  }
  if (!confirm(`WIPE the card on the antenna?\n\n${spec.name}\n${spec.note}\n\n${cmd}\n\nThis erases the card's data — it cannot be undone.`))
    return;
  appendConsole(`[=] Wiping — ${spec.name}…`, "sys");
  runCmd(cmd, {
    onDone: (lines) => {
      const t = stripAnsi(lines.join("\n"));
      const ok = /Done|wipe(d)?\b|success/i.test(t) && !READ_FAIL.test(t);
      appendConsole(ok ? "[+] Wipe complete." : "[!] Wipe may have failed — check the output above.", "sys");
      toast(ok ? "Card wiped" : "Wipe may have failed", ok ? "ok" : "err");
    },
  });
}

/* ------------------------------------------------------------------ *
 *  utils
 * ------------------------------------------------------------------ */
async function postJSON(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function shortenPath(p) {
  if (!p) return "";
  return p.length > 38 ? "…" + p.slice(-37) : p;
}
