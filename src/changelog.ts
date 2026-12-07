// "What's new": after the app updates itself, a small button pops up beside the pet; clicking it opens
// the changelog (also from the tray any time). Notes ship with the app: data/changelog.json, newest first.
// The last version the player has seen lives in the save (seenVersion), so the button shows once per update.
import changelogJson from "@data/changelog.json";
import { fmt, theme } from "./config";
import { draggable, injectDragStyles } from "./drag";
import { floorY, leftX, rightX } from "./screen";

interface Entry { version: string; date: string; notes: string[] }
const ENTRIES: Entry[] = changelogJson.entries;
const TC = theme.text.changelog as Record<string, string>;
const WIDTH_PX = 300, MAX_H_PX = 420;

export interface ChangelogHost {
  seen: () => string; // last version whose notes the player was offered ("" = before this feature)
  markSeen: (version: string) => void; // saves
  focusWindow: () => Promise<void>;
  opened: () => void; // closes the other panels: one at a time
}

let host: ChangelogHost | null = null;
let version = "";
let fresh: string[] = []; // versions new since the last time (highlighted, and why the button shows)
let button: HTMLElement | null = null;
let panel: HTMLElement | null = null;
let anchor = { x: 0, y: 0 };

/** -1 / 0 / 1, comparing dotted numeric versions ("0.3.9" < "0.3.10"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** Versions with notes the player hasn't been offered yet, up to the running one. */
export function unseenVersions(entries: Entry[], seen: string, current: string): string[] {
  return entries
    .filter((e) => compareVersions(e.version, current) <= 0)
    .filter((e) => (seen ? compareVersions(e.version, seen) > 0 : e.version === current)) // older saves: just this version
    .map((e) => e.version);
}

/**
 * Call once at launch. A brand-new pet starts caught up (no button); otherwise, if there are notes
 * the player hasn't seen, returns the new version (the pet announces it) and the button pops up.
 */
export function startChangelog(h: ChangelogHost, appVersion: string, newPet: boolean): string | null {
  host = h;
  version = appVersion;
  injectStyles();
  injectDragStyles();
  if (h.seen() === appVersion) return null;
  fresh = newPet ? [] : unseenVersions(ENTRIES, h.seen(), appVersion);
  if (!fresh.length) {
    h.markSeen(appVersion);
    return null;
  }
  showButton();
  return appVersion;
}

// ---- the button ------------------------------------------------------------------------------
function showButton() {
  const b = document.createElement("div");
  b.className = "whatsnew";
  b.setAttribute("role", "button");
  b.textContent = TC.button;
  const x = document.createElement("button");
  x.className = "dismiss";
  x.setAttribute("aria-label", TC.dismiss);
  x.title = TC.dismiss;
  x.addEventListener("click", (e) => {
    e.stopPropagation();
    hideButton(true);
  });
  b.append(x);
  b.addEventListener("mousedown", (e) => e.stopPropagation()); // never grabs the pet underneath
  b.addEventListener("click", () => openChangelog());
  b.style.visibility = "hidden"; // placed on the next frame
  document.body.appendChild(b);
  button = b;
}

function hideButton(markSeen: boolean) {
  if (markSeen) host?.markSeen(version);
  const b = button;
  if (!b) return;
  button = null;
  b.style.pointerEvents = "none";
  b.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.8 }], { duration: 160, fill: "both" }).finished.then(() => b.remove());
}

/**
 * Every frame: the pet's position. The button sits beside the pet (out of the way of the speech
 * bubble and the stats above its head) and hides while the pet is away or carried.
 */
export function stepChangelog(x: number, midY: number, halfWidth: number, headY: number, visible: boolean) {
  anchor = { x, y: headY };
  const b = button;
  if (!b) return;
  b.style.visibility = visible && !panel ? "visible" : "hidden";
  const w = b.offsetWidth, h = b.offsetHeight, gap = 6;
  let left = x + halfWidth + gap;
  if (left + w > rightX() - 4) left = x - halfWidth - gap - w; // no room on the right: the left side
  b.style.left = `${Math.max(leftX() + 4, left)}px`;
  b.style.top = `${Math.min(midY - h / 2, floorY() - h - 4)}px`;
}

// ---- the window -------------------------------------------------------------------------------
const el = (tag: string, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function formatDate(iso: string) {
  const d = new Date(`${iso}T12:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric" });
}

export function openChangelog() {
  if (!host) return;
  if (panel) return void panel.focus({ preventScroll: true });
  host.opened();
  const showing = fresh;
  hideButton(true);
  fresh = [];

  const p = el("div", "changelog");
  p.tabIndex = -1;
  const close = el("button", "x");
  close.setAttribute("aria-label", "close");
  close.title = "esc";
  close.addEventListener("click", closeChangelog);
  const head = el("header");
  head.append(el("h1", "", TC.masthead), el("div", "sub", fmt(TC.current, { version })));
  const list = el("div", "list");
  for (const e of ENTRIES.filter((e) => compareVersions(e.version, version) <= 0)) {
    const sec = el("section");
    if (showing.includes(e.version)) sec.classList.add("new");
    const h = el("h2");
    h.append(el("span", "v", `v${e.version}`), el("span", "date", formatDate(e.date)));
    if (showing.includes(e.version)) h.append(el("span", "badge", TC.new));
    const ul = el("ul");
    for (const n of e.notes) ul.append(el("li", "", n));
    sec.append(h, ul);
    list.append(sec);
  }
  if (!list.childElementCount) list.append(el("p", "empty", TC.empty));
  p.append(close, head, list);
  p.addEventListener("mousedown", (e) => e.stopPropagation());
  p.addEventListener("keydown", (e) => e.key === "Escape" && closeChangelog());
  document.body.appendChild(p);
  draggable(p);
  panel = p;

  // above the pet's head, kept on screen
  const w = p.offsetWidth, h = p.offsetHeight, m = 8;
  p.style.left = `${Math.min(Math.max(anchor.x - w / 2, leftX() + m), rightX() - w - m)}px`;
  p.style.top = `${Math.max(m, Math.min(anchor.y - h, floorY() - h - m))}px`;
  p.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
  host.focusWindow().finally(() => p.focus({ preventScroll: true }));
}

export function closeChangelog() {
  const p = panel;
  if (!p) return;
  panel = null;
  p.style.pointerEvents = "none";
  p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: "both" }).finished.then(() => p.remove());
}

export const changelogOpen = () => panel !== null;

/** Is the window point over the button or the window (so the overlay should take the mouse)? */
export function overChangelog(x: number, y: number) {
  for (const e of [button, panel]) {
    if (!e || e.style.visibility === "hidden") continue;
    const r = e.getBoundingClientRect();
    const m = 6; // the dismiss badge hangs off the corner
    if (x >= r.left - m && x <= r.right + m && y >= r.top - m && y <= r.bottom + m) return true;
  }
  return false;
}

// ---- styles (plain for now) -------------------------------------------------------------------
function injectStyles() {
  const st = document.createElement("style");
  st.textContent = `
  .whatsnew {
    position:fixed; left:0; top:0; z-index:6; pointer-events:auto; cursor:pointer; user-select:none; direction:rtl;
    display:inline-flex; align-items:center; height:24px; padding:0 10px; border-radius:999px; white-space:nowrap;
    font:700 12px -apple-system, sans-serif; color:#1c1a16; background:#fff;
    box-shadow:0 1px 0 rgba(0,0,0,.08), 0 4px 12px -2px rgba(0,0,0,.35);
    animation:whatsnew-in .35s ease-out, whatsnew-nudge 3s ease-in-out .5s infinite;
  }
  .whatsnew:hover { background:#f2f2f2; }
  .whatsnew .dismiss {
    all:unset; position:absolute; top:-6px; left:-6px; width:16px; height:16px; border-radius:50%; cursor:pointer;
    background:#fff; box-shadow:0 1px 3px rgba(0,0,0,.35); opacity:0; transition:opacity .12s;
  }
  .whatsnew:hover .dismiss { opacity:1; }
  .whatsnew .dismiss::before, .whatsnew .dismiss::after {
    content:""; position:absolute; left:50%; top:50%; width:8px; height:1.5px; background:#1c1a16;
  }
  .whatsnew .dismiss::before { transform:translate(-50%, -50%) rotate(45deg); }
  .whatsnew .dismiss::after { transform:translate(-50%, -50%) rotate(-45deg); }
  @keyframes whatsnew-in { from { opacity:0; scale:.6; } to { opacity:1; scale:1; } }
  @keyframes whatsnew-nudge { 0%, 80%, 100% { translate:0 0; } 85% { translate:0 -3px; } 90% { translate:0 0; } 95% { translate:0 -1.5px; } }

  .changelog {
    position:fixed; left:0; top:0; z-index:6; box-sizing:border-box; width:${WIDTH_PX}px; max-height:min(${MAX_H_PX}px, calc(100vh - 16px));
    display:flex; flex-direction:column; direction:rtl; pointer-events:auto; outline:none; cursor:default;
    color:#1c1a16; background:#fff; border-radius:10px; font:13px/1.45 -apple-system, sans-serif;
    box-shadow:0 1px 0 rgba(0,0,0,.08), 0 12px 28px -8px rgba(0,0,0,.5), 0 2px 6px rgba(0,0,0,.18);
  }
  .changelog header { flex:none; padding:12px 14px 8px; border-bottom:1px solid #eee; }
  .changelog h1 { margin:0; font-size:17px; font-weight:800; }
  .changelog .sub { color:#777; font-size:11px; margin-top:1px; direction:ltr; text-align:right; }
  .changelog .list { flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:4px 14px 12px; }
  .changelog section { padding:8px 0; border-bottom:1px solid #f2f2f2; }
  .changelog section:last-child { border-bottom:0; }
  .changelog h2 { display:flex; align-items:baseline; gap:8px; margin:0 0 3px; font-size:13px; font-weight:800; }
  .changelog h2 .v { direction:ltr; }
  .changelog h2 .date { color:#888; font-weight:400; font-size:11px; }
  .changelog h2 .badge { margin-inline-start:auto; padding:1px 7px; border-radius:999px; font-size:10px; background:#1c1a16; color:#fff; }
  .changelog ul { margin:0; padding-inline-start:18px; }
  .changelog li { margin:2px 0; }
  .changelog section:not(.new) { color:#555; }
  .changelog .empty { color:#888; }
  .changelog button.x {
    all:unset; position:absolute; top:-7px; left:-7px; width:20px; height:20px; border-radius:50%; cursor:pointer;
    background:#fff; box-shadow:0 1px 4px rgba(0,0,0,.35);
  }
  .changelog button.x::before, .changelog button.x::after {
    content:""; position:absolute; left:50%; top:50%; width:9px; height:1.6px; background:#1c1a16;
  }
  .changelog button.x::before { transform:translate(-50%, -50%) rotate(45deg); }
  .changelog button.x::after { transform:translate(-50%, -50%) rotate(-45deg); }
  `;
  document.head.appendChild(st);
}
