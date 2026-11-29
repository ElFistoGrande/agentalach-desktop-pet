// Pie-menu shortcuts: the "shortcut:N" slots in balance.menu.items launch an app or a website, lock the
// screen, or take an area screenshot straight to the clipboard. An empty slot opens a little picker;
// ⌥-click a set one to change it. The work itself is done by the Rust side (run_shortcut).
import { leftX, rightX } from "./screen";
import { invoke } from "@tauri-apps/api/core";
import { balance, theme } from "./config";
import { draggable, injectDragStyles } from "./drag";
import { hotkeyField, hotkeySuffix } from "./hotkeys";

export type Shortcut =
  | { kind: "app"; name: string; path: string }
  | { kind: "url"; url: string }
  | { kind: "lock" }
  | { kind: "screenshot" };

/** What the shortcuts need from the game: the saved slots and a few hooks. */
export interface ShortcutHost {
  list: (Shortcut | null)[];
  save: () => void;
  focusWindow: () => Promise<void>;
  /** Running one failed (the pet says so). */
  failed: () => void;
}

interface App { name: string; path: string }

const TX = theme.text.shortcuts as Record<string, string>;

let host: ShortcutHost | null = null;
let panel: HTMLElement | null = null;
let editing = 0;
let anchor = { x: 0, y: 0 };
let apps: App[] | null = null; // installed apps, listed once per run
const icons = new Map<string, HTMLImageElement>(); // app path → icon
const iconLoads = new Map<string, Promise<void>>(); // app path → its icon fetch (done or not)

// ---- slots ---------------------------------------------------------------------------------------
/** Shortcut index of a pie-menu action ("shortcut:1" → 1), or null for other actions. */
export function shortcutSlot(action: string): number | null {
  const m = /^shortcut:(\d+)$/.exec(action);
  return m ? Number(m[1]) : null;
}

export const shortcutAt = (i: number): Shortcut | null => host?.list[i] ?? null;

function nameOf(s: Shortcut): string {
  if (s.kind === "app") return s.name;
  if (s.kind === "url") return hostOf(s.url);
  return s.kind === "lock" ? TX.lock : TX.screenshot;
}

/** Pie-menu label for a shortcut slot. */
export function shortcutLabel(i: number): string {
  const s = shortcutAt(i);
  return s ? TX.editHint.replace("{name}", nameOf(s) + hotkeySuffix(`shortcut:${i}`)) : TX.add;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** "example.com" / "https://x.y/z" → a full http(s) URL, or null if it isn't one. */
function normalizeUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.href;
  } catch {
    return null;
  }
}

// ---- running -------------------------------------------------------------------------------------
/** Pie menu picked shortcut slot i: run it, or (empty slot, or ⌥ held) open the picker for it. */
export function pickShortcut(i: number, edit: boolean) {
  const s = shortcutAt(i);
  if (!s || edit) return openPicker(i);
  // wait for the pie menu to finish closing, so it isn't in the screenshot
  const delay = s.kind === "screenshot" ? balance.menu.closeSec * 1000 + 80 : 0;
  setTimeout(() => {
    const target = s.kind === "app" ? s.path : s.kind === "url" ? s.url : null;
    invoke("run_shortcut", { kind: s.kind, target }).catch((e) => {
      console.error("shortcut failed", e);
      host?.failed();
    });
  }, delay);
}

// ---- icons ---------------------------------------------------------------------------------------
/** Fetch Finder icons for these app paths (one batch call for the ones not cached or on the way).
 * Resolves once every one of them has arrived (or failed), including ones an earlier call asked for. */
function loadIcons(paths: string[]): Promise<void> {
  const want = paths.filter((p) => !iconLoads.has(p));
  if (want.length) {
    const batch = invoke<string[]>("app_icons", { paths: want }).then(
      (pngs) =>
        want.forEach((p, k) => {
          if (!pngs[k]) return;
          const img = new Image();
          img.src = `data:image/png;base64,${pngs[k]}`;
          icons.set(p, img);
        }),
      (e) => {
        console.error("app icons failed", e);
        for (const p of want) iconLoads.delete(p); // try again next time
      },
    );
    for (const p of want) iconLoads.set(p, batch);
  }
  return Promise.all(paths.map((p) => iconLoads.get(p))).then(() => {});
}

/** Draw shortcut slot i's icon in the pie menu, centered at (x, y); k = slot scale. */
export function drawShortcutIcon(ctx: CanvasRenderingContext2D, i: number, x: number, y: number, k: number) {
  const s = shortcutAt(i);
  const fg = theme.menu.ring, bg = theme.menu.slotFillActive;
  if (!s) return drawPlus(ctx, x, y, k, theme.menu.emptyRing);
  if (s.kind === "lock") return drawLockGlyph(ctx, x, y, k, fg, bg);
  if (s.kind === "screenshot") return drawShotGlyph(ctx, x, y, k, fg);
  if (s.kind === "url") return drawGlobeGlyph(ctx, x, y, k, fg);
  const img = icons.get(s.path);
  if (img?.complete && img.naturalWidth) {
    const w = 34 * k; // macOS icons carry their own margin
    ctx.drawImage(img, x - w / 2, y - w / 2, w, w);
  } else {
    ctx.fillStyle = fg;
    ctx.font = `700 ${Math.round(16 * k)}px -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(s.name.slice(0, 1).toUpperCase(), x, y + 1 * k);
  }
}

function drawPlus(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * k;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - 6 * k, y);
  ctx.lineTo(x + 6 * k, y);
  ctx.moveTo(x, y - 6 * k);
  ctx.lineTo(x, y + 6 * k);
  ctx.stroke();
  ctx.restore();
}

/** Padlock: shackle over a body with a keyhole (drawn in `hole`, the color behind it). */
function drawLockGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, color: string, hole: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.4 * k;
  ctx.beginPath();
  ctx.arc(0, -3 * k, 5 * k, Math.PI, 0);
  ctx.lineTo(5 * k, 1 * k);
  ctx.moveTo(-5 * k, 1 * k);
  ctx.lineTo(-5 * k, -3 * k);
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(-8.5 * k, 0, 17 * k, 12 * k, 2.5 * k);
  ctx.fill();
  ctx.fillStyle = hole;
  ctx.beginPath();
  ctx.arc(0, 5 * k, 1.9 * k, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(-0.9 * k, 5 * k, 1.8 * k, 4 * k);
  ctx.restore();
}

/** Area screenshot: a dashed selection box with a crosshair at its corner. */
function drawShotGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, color: string) {
  ctx.save();
  ctx.translate(x - 2 * k, y - 2 * k);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8 * k;
  ctx.setLineDash([3.2 * k, 2.4 * k]);
  ctx.strokeRect(-9 * k, -7 * k, 18 * k, 14 * k);
  ctx.setLineDash([]);
  const cx = 9 * k, cy = 7 * k;
  ctx.lineWidth = 2 * k;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 5 * k, cy);
  ctx.lineTo(cx + 5 * k, cy);
  ctx.moveTo(cx, cy - 5 * k);
  ctx.lineTo(cx, cy + 5 * k);
  ctx.stroke();
  ctx.restore();
}

/** Globe: outline, a meridian, the equator and two parallels. */
function drawGlobeGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, color: string) {
  const r = 10 * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.7 * k;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.moveTo(0, -r);
  ctx.ellipse(0, 0, r * 0.45, r, 0, -Math.PI / 2, Math.PI * 1.5);
  ctx.moveTo(-r, 0);
  ctx.lineTo(r, 0);
  for (const py of [-0.55, 0.55]) {
    const half = Math.sqrt(1 - py * py) * r;
    ctx.moveTo(-half, py * r);
    ctx.lineTo(half, py * r);
  }
  ctx.stroke();
  ctx.restore();
}

// ---- the picker panel ----------------------------------------------------------------------------
function injectStyles() {
  const B = theme.board;
  const st = document.createElement("style");
  st.textContent = `
  .shortcuts {
    --paper:${B.paper}; --edge:${B.paperEdge}; --ink:${B.ink}; --muted:${B.muted}; --accent:${B.accent};
    position:fixed; left:0; top:0; box-sizing:border-box; display:flex; flex-direction:column; gap:10px;
    width:300px; padding:14px 14px 0; direction:ltr; color:var(--ink); background:var(--paper);
    font:12px -apple-system, sans-serif; border-radius:12px; z-index:6; pointer-events:auto; cursor:default; outline:none;
    box-shadow: 0 1px 0 rgba(0,0,0,.08), 0 14px 30px -8px rgba(0,0,0,.5), 0 2px 6px rgba(0,0,0,.18);
    will-change:transform;
  }
  .shortcuts .title { font-weight:800; font-size:17px; line-height:1.1; }
  .shortcuts .sub { color:var(--muted); font-size:11px; margin-top:2px; }
  .shortcuts h4 { margin:0 0 5px; font-size:10px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); }
  .shortcuts .row { display:flex; gap:6px; }
  .shortcuts .app:hover, .shortcuts .app.first { background:rgba(255,255,255,.85); border-color:var(--ink); }
  .shortcuts .app.on { border-color:var(--accent); }
  .shortcuts input {
    all:unset; box-sizing:border-box; flex:1; min-width:0; height:28px; padding:0 9px; border-radius:8px;
    background:#fff; border:1px solid var(--edge); font-size:12px; cursor:text;
  }
  .shortcuts input.search { display:block; width:100%; }
  .shortcuts hr.sep { border:0; height:1px; margin:2px -14px; background:var(--edge); }
  .shortcuts input:focus { border-color:var(--ink); }
  .shortcuts input::placeholder { color:var(--muted); opacity:.7; }
  .shortcuts .btn {
    all:unset; cursor:pointer; box-sizing:border-box; height:28px; padding:0 12px; border-radius:8px;
    font-weight:700; font-size:11.5px; background:var(--ink); color:var(--paper);
  }
  .shortcuts .btn:hover { filter:brightness(1.25); }
  .shortcuts .btn.ghost { background:none; color:var(--accent); border:1px solid currentColor; }
  .shortcuts .err { color:var(--accent); font-size:10.5px; margin-top:4px; min-height:0; }
  .shortcuts .err:empty { display:none; }
  .shortcuts .list {
    height:200px; overflow-y:auto; overscroll-behavior:contain; margin:6px -14px 0; padding:2px 11px 10px;
    border-radius:0 0 12px 12px; /* edge to edge, down to the panel's bottom; the insets scroll with the rows */
    scrollbar-width:thin; scrollbar-color:rgba(28,26,22,.3) transparent;
  }
  .shortcuts .list::-webkit-scrollbar { width:4px; }
  .shortcuts .list::-webkit-scrollbar-thumb { background:rgba(28,26,22,.3); border-radius:4px; }
  .shortcuts .app {
    display:flex; align-items:center; gap:8px; box-sizing:border-box; height:30px; padding:0 1px; border-radius:7px; cursor:pointer;
    border:2px solid transparent; /* colored on hover / when picked; always there so rows don't shift */
    white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
  }
  .shortcuts .app img, .shortcuts .app i { flex:none; width:22px; height:22px; }
  .shortcuts .app i { border-radius:6px; background:rgba(28,26,22,.08); }
  .shortcuts .app span { overflow:hidden; text-overflow:ellipsis; }
  .shortcuts .note { color:var(--muted); padding:8px 3px; }
  .shortcuts .list h4.sect { margin:8px 3px 3px; }
  .shortcuts .list h4.sect:first-child { margin-top:2px; }
  .shortcuts .app canvas { flex:none; width:22px; height:22px; }
  .shortcuts.keys { width:260px; padding-bottom:14px; }
  .shortcuts .hint { color:var(--muted); font-size:10.5px; margin-top:4px; }
  .shortcuts footer { display:flex; justify-content:flex-end; padding-bottom:12px; }
  .shortcuts footer:empty { display:none; }
  .shortcuts button.x {
    all:unset; cursor:pointer; box-sizing:border-box; position:absolute; top:10px; right:10px;
    width:20px; height:20px; border-radius:50%; color:var(--ink); transition:background .12s;
  }
  .shortcuts button.x:hover { background:rgba(28,26,22,.1); }
  .shortcuts button.x::before, .shortcuts button.x::after {
    content:""; position:absolute; left:50%; top:50%; width:9px; height:1.6px; border-radius:1px; background:currentColor;
  }
  .shortcuts button.x::before { transform:translate(-50%, -50%) rotate(45deg); }
  .shortcuts button.x::after { transform:translate(-50%, -50%) rotate(-45deg); }
  `;
  document.head.appendChild(st);
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function glyphCanvas(draw: (ctx: CanvasRenderingContext2D) => void) {
  const c = el("canvas");
  const dpr = window.devicePixelRatio || 1;
  c.width = c.height = 24 * dpr;
  const ctx = c.getContext("2d")!;
  ctx.scale(dpr, dpr);
  draw(ctx);
  return c;
}

function choose(s: Shortcut | null) {
  if (!host) return;
  host.list[editing] = s;
  host.save();
  if (s?.kind === "app") loadIcons([s.path]);
  closePicker();
}

function place(p: HTMLElement) {
  const w = p.offsetWidth, h = p.offsetHeight, m = 8;
  p.style.left = `${Math.min(Math.max(anchor.x - w / 2, leftX() + m), rightX() - w - m)}px`;
  p.style.top = `${Math.max(m, anchor.y - h)}px`;
}

export function openPicker(i: number) {
  if (!host) return;
  closePicker(true);
  editing = i;
  const current = host.list[i] ?? null;
  const B = theme.board;
  const p = el("div", "shortcuts");
  p.tabIndex = -1;

  const head = el("div");
  head.append(el("div", "title", TX.title), el("div", "sub", TX.subtitle));

  // website
  const web = el("div");
  const urlRow = el("div", "row");
  const url = el("input");
  url.placeholder = TX.urlPlaceholder;
  url.spellcheck = false;
  if (current?.kind === "url") url.value = current.url;
  const add = el("button", "btn", TX.addUrl);
  const err = el("div", "err");
  const submitUrl = () => {
    const u = normalizeUrl(url.value);
    if (u) return choose({ kind: "url", url: u });
    err.textContent = TX.badUrl;
    url.focus();
  };
  add.addEventListener("click", submitUrl);
  url.addEventListener("keydown", (e) => e.key === "Enter" && submitUrl());
  url.addEventListener("input", () => (err.textContent = ""));
  urlRow.append(url, add);
  web.append(el("h4", "", TX.website), urlRow, err);

  // one list: the Mac shortcuts first, then the installed apps; the search filters both
  const search = el("input", "search");
  search.placeholder = TX.search;
  search.spellcheck = false;
  const list = el("div", "list");
  interface Row { name: string; el: HTMLElement; pick: Shortcut }
  const row = (pick: Shortcut, name: string, icon: HTMLElement, on: boolean): Row => {
    const r = el("div", "app");
    if (on) r.classList.add("on");
    r.append(icon, el("span", "", name));
    r.addEventListener("click", () => choose(pick));
    return { name, el: r, pick };
  };
  const sysRows: Row[] = [
    row({ kind: "lock" }, TX.lock, glyphCanvas((c) => drawLockGlyph(c, 12, 11, 0.85, B.ink, B.paper)), current?.kind === "lock"),
    row({ kind: "screenshot" }, TX.screenshot, glyphCanvas((c) => drawShotGlyph(c, 13, 13, 0.85, B.ink)), current?.kind === "screenshot"),
  ];
  const sysHead = el("h4", "sect", TX.system);
  const appsHead = el("h4", "sect", TX.apps);
  const appsNote = el("div", "note", TX.loading);
  let appRows: Row[] = [];
  const visible = (r: Row) => r.el.style.display !== "none";
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    let first = true;
    for (const r of [...sysRows, ...appRows]) {
      const show = !q || r.name.toLowerCase().includes(q);
      r.el.style.display = show ? "" : "none";
      r.el.classList.toggle("first", show && first && !!q);
      if (show) first = false;
    }
    sysHead.style.display = sysRows.some(visible) ? "" : "none";
    const anyApp = appRows.some(visible);
    appsHead.style.display = anyApp || !apps || !q ? "" : "none";
    appsNote.textContent = !apps ? TX.loading : first ? TX.noApps : "";
    appsNote.style.display = appsNote.textContent ? "" : "none";
  };
  const fill = () => {
    if (panel !== p) return;
    appRows = (apps ?? []).map((app) => {
      const img = icons.get(app.path);
      const on = current?.kind === "app" && current.path === app.path;
      return row({ kind: "app", name: app.name, path: app.path }, app.name, img ? (img.cloneNode() as HTMLElement) : el("i"), on);
    });
    list.replaceChildren(sysHead, ...sysRows.map((r) => r.el), appsHead, ...appRows.map((r) => r.el), appsNote);
    filter();
    if (!apps) return;
    loadIcons(apps.map((a) => a.path)).then(() => {
      if (panel !== p) return;
      for (const r of appRows) {
        const img = r.pick.kind === "app" ? icons.get(r.pick.path) : undefined;
        if (img && r.el.firstElementChild?.tagName === "I") r.el.firstElementChild.replaceWith(img.cloneNode());
      }
    });
  };
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const hit = [...sysRows, ...appRows].find(visible);
    if (hit) choose(hit.pick);
  });
  const pickBox = el("div");
  pickBox.append(search, list);

  const keys = keySection(`shortcut:${i}`);

  const foot = el("footer");
  if (current) {
    const rm = el("button", "btn ghost", TX.remove);
    rm.addEventListener("click", () => choose(null));
    foot.append(rm);
  }

  p.append(closeButton(), head, el("hr", "sep"), keys, el("hr", "sep"), web, el("hr", "sep"), pickBox, foot);
  mount(p);
  // after `panel = p`: fill() skips a panel that's no longer the open one
  fill();
  if (!apps) {
    invoke<App[]>("list_apps")
      .then((a) => ((apps = a), fill()))
      .catch((e) => console.error("list apps failed", e));
  }
  popIn(p);
  host.focusWindow().finally(() => search.focus({ preventScroll: true }));
}

/** "Keyboard shortcut" heading, the recorder, and room for its error. */
function keySection(action: string) {
  const box = el("div");
  const f = hotkeyField(action);
  box.append(el("h4", "", TX.keyboard), f.el, f.err);
  return box;
}

function closeButton() {
  const close = el("button", "x");
  close.setAttribute("aria-label", TX.dismiss);
  close.title = "esc";
  close.addEventListener("click", () => closePicker());
  return close;
}

function mount(p: HTMLElement) {
  p.addEventListener("mousedown", (e) => e.stopPropagation()); // never reaches the pet underneath
  p.addEventListener("keydown", (e) => e.key === "Escape" && closePicker());
  document.body.appendChild(p);
  draggable(p);
  panel = p;
}

function popIn(p: HTMLElement) {
  place(p);
  p.style.transformOrigin = "50% 100%";
  p.animate(
    [
      { transform: "scale(.85)", opacity: 0 },
      { transform: "scale(1.03)", opacity: 1, offset: 0.6 },
      { transform: "scale(1)", opacity: 1 },
    ],
    { duration: 320, easing: "ease-out", fill: "both" },
  );
}

/** ⌥-click on a built-in pie-menu item (toss, shop, …): a small panel to set its keyboard shortcut. */
export function openKeyPanel(action: string, title: string) {
  if (!host) return;
  closePicker(true);
  const p = el("div", "shortcuts keys");
  p.tabIndex = -1;
  const head = el("div");
  head.append(el("div", "title", title), el("div", "sub", TX.keySubtitle));
  const keys = keySection(action);
  keys.append(el("div", "hint", TX.keyHint));
  p.append(closeButton(), head, el("hr", "sep"), keys);
  mount(p);
  popIn(p);
  host.focusWindow().finally(() => (keys.querySelector(".rec") as HTMLElement | null)?.focus({ preventScroll: true }));
}

export function closePicker(instant = false) {
  const p = panel;
  if (!p) return;
  panel = null;
  if (instant) return p.remove();
  p.style.pointerEvents = "none";
  p.animate([{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.9)", opacity: 0 }], {
    duration: 160,
    easing: "cubic-bezier(.4,0,1,1)",
    fill: "both",
  }).finished.then(() => p.remove());
}

export function startShortcuts(h: ShortcutHost) {
  host = h;
  injectStyles();
  injectDragStyles();
  // icons for the slots already set, so the pie menu shows them the first time it opens
  loadIcons(h.list.flatMap((s) => (s?.kind === "app" ? [s.path] : [])));
}

/** Called every frame with the point just above the pet's head (where the picker opens). */
export function stepShortcuts(x: number, headY: number) {
  anchor = { x, y: headY };
}

/** Is the window point over the picker (so the overlay should take the mouse)? */
export function overPicker(x: number, y: number) {
  if (!panel) return false;
  const r = panel.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

export const pickerOpen = () => panel !== null;
