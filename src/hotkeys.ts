// Keyboard shortcuts for pie-menu items: any slot's action can get a system-wide hotkey (works while
// another app is in front). Set in the slot's ⌥-click panel; saved as action id → accelerator.
import { register, unregister, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { balance, theme } from "./config";

export interface HotkeyHost {
  map: Record<string, string>;
  save: () => void;
  /** A hotkey was pressed: run this pie-menu action. */
  run: (action: string) => void;
}

const TX = theme.text.hotkeys as Record<string, string>;

let host: HotkeyHost | null = null;
const live = new Map<string, string>(); // action → accelerator registered with the OS right now
let pausing: Promise<void> | null = null; // while recording, ours are off, so pressing one records it

// ---- accelerators ---------------------------------------------------------------------------------
const MODS = ["Control", "Alt", "Shift", "Super"] as const;
const MOD_GLYPH: Record<string, string> = navigator.userAgent.includes("Windows NT")
  ? { Control: "Ctrl+", Alt: "Alt+", Shift: "Shift+", Super: "Win+" }
  : { Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "⌘" };
const KEY_GLYPH: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'",
  Comma: ",", Period: ".", Slash: "/", Backquote: "`", Space: "Space", Enter: "↩", Tab: "⇥", Backspace: "⌫",
  Delete: "⌦", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Home: "↖", End: "↘",
  PageUp: "⇞", PageDown: "⇟",
};
/** KeyboardEvent.code values the OS side (global-hotkey) understands. */
const KEY_OK = /^(Key[A-Z]|Digit\d|F([1-9]|1[0-2])|Numpad\d|Arrow(Up|Down|Left|Right))$/;
const isKey = (code: string) => KEY_OK.test(code) || code in KEY_GLYPH;

/** "Super+Shift+KeyK" → "⇧⌘K" (macOS order: ⌃⌥⇧⌘). */
export function hotkeyText(accel: string): string {
  const parts = accel.split("+");
  const key = parts.pop()!;
  const mods = MODS.filter((m) => parts.includes(m)).map((m) => MOD_GLYPH[m]).join("");
  const k = KEY_GLYPH[key] ?? key.replace(/^(Key|Digit)/, "").replace(/^Numpad/, "Num ");
  return mods + k;
}

/** A keydown → accelerator, or null if it isn't a usable shortcut (needs ⌘, ⌃ or ⌥, except F-keys). */
function fromEvent(e: KeyboardEvent): string | null {
  if (!isKey(e.code)) return null;
  const fkey = /^F\d+$/.test(e.code);
  if (!fkey && !e.metaKey && !e.ctrlKey && !e.altKey) return null;
  const on = { Control: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey, Super: e.metaKey };
  return [...MODS.filter((m) => on[m]), e.code].join("+");
}

export const hotkeyOf = (action: string): string | null => host?.map[action] ?? null;

/** " · ⇧⌘K" to put after a slot's label, or "" when it has no hotkey. */
export const hotkeySuffix = (action: string) => {
  const a = hotkeyOf(action);
  return a ? `  ·  ${hotkeyText(a)}` : "";
};

// ---- registering with the OS -----------------------------------------------------------------------
async function arm(action: string, accel: string): Promise<boolean> {
  try {
    await register(accel, (e) => {
      if (e.state === "Pressed") host?.run(action);
    });
    live.set(action, accel);
    return true;
  } catch (err) {
    console.error("hotkey register failed", accel, err);
    return false;
  }
}

async function disarm(action: string) {
  const accel = live.get(action);
  if (!accel) return;
  live.delete(action);
  await unregister(accel).catch((err) => console.error("hotkey unregister failed", accel, err));
}

/**
 * Give `action` this hotkey (null clears it). A combo another slot had moves here.
 * Resolves false if the OS refused it (another app owns it); the old one then stays.
 */
export async function setHotkey(action: string, accel: string | null): Promise<boolean> {
  if (!host) return false;
  const old = host.map[action] ?? null;
  if (accel === old) return true;
  const other = accel ? Object.keys(host.map).find((a) => a !== action && host!.map[a] === accel) : undefined;
  await disarm(action);
  if (other) await disarm(other);
  if (accel && !(await arm(action, accel))) {
    if (old) await arm(action, old);
    if (other) await arm(other, accel);
    return false;
  }
  if (other) delete host.map[other];
  if (accel) host.map[action] = accel;
  else delete host.map[action];
  host.save();
  return true;
}

/** Register every saved hotkey (for actions still in the menu). */
async function armAll() {
  if (!host) return;
  const actions = new Set(balance.menu.items);
  await Promise.all(Object.entries(host.map).map(([action, accel]) => (actions.has(action) ? arm(action, accel) : null)));
}

export function startHotkeys(h: HotkeyHost) {
  host = h;
  // a reloaded page finds the last page's still registered (with handlers that went with it)
  unregisterAll().catch(() => {}).finally(armAll);
}

/** Recording: take ours off the OS so their combos reach the field. */
function pause() {
  pausing ??= Promise.all([...live.keys()].map(disarm)).then(() => {});
}

async function resume() {
  if (!pausing) return;
  await pausing;
  pausing = null;
  await armAll();
}

// ---- the recorder field ------------------------------------------------------------------------------
let stylesIn = false;
function injectStyles() {
  if (stylesIn) return;
  stylesIn = true;
  const st = document.createElement("style");
  st.textContent = `
  .hotkey { display:flex; gap:6px; align-items:center; }
  .hotkey .rec {
    all:unset; box-sizing:border-box; flex:1; min-width:0; height:28px; padding:0 9px; border-radius:8px;
    display:flex; align-items:center; background:#fff; border:1px solid var(--edge);
    font-size:12px; cursor:pointer; color:var(--muted);
  }
  .hotkey .rec.set { color:var(--ink); font-weight:700; letter-spacing:.08em; font-size:13px; }
  .hotkey .rec.on { border-color:var(--accent); color:var(--accent); font-weight:600; letter-spacing:0; font-size:12px; }
  .hotkey .rec:focus-visible { border-color:var(--ink); }
  `;
  document.head.appendChild(st);
}

/**
 * A field that shows `action`'s hotkey; click it and type a combo to set it, ⌫ to clear, esc to cancel.
 * Lives inside a panel that defines --ink/--muted/--edge/--accent (the shortcut panel does).
 */
export function hotkeyField(action: string): { el: HTMLElement; err: HTMLElement } {
  injectStyles();
  const box = document.createElement("div");
  box.className = "hotkey";
  const rec = document.createElement("button");
  rec.className = "rec";
  const clear = document.createElement("button");
  clear.className = "btn ghost";
  clear.textContent = TX.clear;
  const err = document.createElement("div");
  err.className = "err";
  let recording = false;

  const show = () => {
    const a = hotkeyOf(action);
    rec.classList.toggle("on", recording);
    rec.classList.toggle("set", !recording && !!a);
    rec.textContent = recording ? TX.recording : a ? hotkeyText(a) : TX.none;
    clear.style.display = a && !recording ? "" : "none";
  };
  // Keys are caught on the whole window while recording: WebKit doesn't focus a clicked <button>,
  // so a listener on the field itself would never hear them.
  const onKey = async (e: KeyboardEvent) => {
    if (!rec.isConnected) return void stop(); // the panel closed mid-recording
    e.preventDefault();
    e.stopPropagation(); // esc cancels recording, not the whole panel
    if (["Shift", "Control", "Alt", "Meta"].includes(e.key) || e.repeat) return;
    if (e.key === "Escape") return void stop();
    if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      await stop();
      return void (await setHotkey(action, null), show());
    }
    const accel = fromEvent(e);
    if (!accel) {
      err.textContent = TX.needModifier;
      return;
    }
    await stop();
    if (!(await setHotkey(action, accel))) err.textContent = TX.taken.replace("{keys}", hotkeyText(accel));
    show();
  };
  const onBlur = () => void stop();
  const onDown = (e: MouseEvent) => e.target !== rec && void stop(); // clicked elsewhere (or closed the panel)
  const stop = async () => {
    if (!recording) return;
    recording = false;
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("mousedown", onDown, true);
    if (rec.isConnected) show();
    await resume();
  };
  rec.addEventListener("click", () => {
    err.textContent = "";
    if (recording) return void stop();
    recording = true;
    pause();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("mousedown", onDown, true);
    rec.focus({ preventScroll: true });
    show();
  });
  clear.addEventListener("click", async () => {
    err.textContent = "";
    await setHotkey(action, null);
    show();
  });
  box.append(rec, clear);
  show();
  return { el: box, err };
}
