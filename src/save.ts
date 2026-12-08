// Save file = JSON in the app data dir, written and signed by the Rust side (HMAC, see lib.rs).
import { invoke } from "@tauri-apps/api/core";
import { balance, randomName } from "./config";
import { GameState, newGame, newPetId } from "./sim";

const CURRENT_VERSION = balance.save.version;

/** migrations[n] upgrades a save from version n to n + 1. */
const migrations: Record<number, (s: any) => any> = {
  1: (s) => ({ ...s, place: null, saveVersion: 2 }), // v2: user-placed pet position
  2: (s) => ({ ...s, snoozeUntil: 0, saveVersion: 3 }), // v3: snooze
  3: (s) => ({ ...s, board: { seen: 0, name: "" }, saveVersion: 4 }), // v4: message board
  4: (s) => ({ ...s, shop: { owned: [], equipped: {} }, saveVersion: 5 }), // v5: shop (bought + worn items)
  5: (s) => ({ ...s, name: randomName(), saveVersion: 6 }), // v6: every pet has its own name
  6: (s) => ({ ...s, shortcuts: [], saveVersion: 7 }), // v7: pie-menu shortcuts
  7: (s) => ({ ...s, hotkeys: {}, saveVersion: 8 }), // v8: keyboard shortcuts for pie-menu items
  8: (s) => ({ ...s, board: { ...s.board, id: newPetId(), voted: [], mine: {} }, saveVersion: 9 }), // v9: upvotes
  9: (s) => ({ ...s, seenVersion: "", saveVersion: 10 }), // v10: changelog ("" = show this version's notes once)
};

function migrate(raw: any): GameState {
  let s = raw;
  while ((s.saveVersion ?? 0) < CURRENT_VERSION) {
    const step = migrations[s.saveVersion ?? 0];
    if (!step) throw new Error(`no migration from v${s.saveVersion}`);
    s = step(s);
  }
  return s as GameState;
}

/** Saves from before signing (v1–v4) are accepted unsigned once; anything newer must be signed. */
const FIRST_SIGNED_VERSION = 5;

/**
 * Load the save. A save that was edited by hand (bad signature, or unsigned but too new to predate
 * signing) keeps only harmless state (position, board) and starts its progression over: `tampered`.
 */
export async function loadGame(now: number): Promise<{ state: GameState; fresh: boolean; tampered: boolean }> {
  const base = newGame(now);
  try {
    const { status, json } = await invoke<{ status: string; json: string | null }>("load_save");
    const raw = json ? JSON.parse(json) : null;
    let tampered = status === "tampered" || (status === "unsigned" && (raw?.saveVersion ?? 0) >= FIRST_SIGNED_VERSION);
    if (raw && !tampered) {
      const loaded = migrate(raw);
      if (status === "unsigned") loaded.currency = Math.min(loaded.currency, balance.save.legacyMaxCoins); // can't vouch for it
      // Fill in any needs added to balance.json since this save was written.
      return { state: { ...base, ...loaded, needs: { ...base.needs, ...loaded.needs } }, fresh: false, tampered: false };
    }
    if (tampered) {
      let keep: Partial<GameState> = {};
      try {
        const s = raw && migrate(raw);
        if (s) keep = { place: s.place ?? null, board: s.board ?? base.board, name: s.name || base.name, shortcuts: s.shortcuts ?? [], hotkeys: s.hotkeys ?? {}, seenVersion: s.seenVersion ?? "" };
      } catch { /* unreadable: nothing to keep */ }
      return { state: { ...base, ...keep }, fresh: !raw, tampered: true };
    }
  } catch (e) {
    console.error("load failed, starting fresh", e);
  }
  return { state: base, fresh: true, tampered: false };
}

export async function saveGame(s: GameState, now: number): Promise<void> {
  s.lastSeen = now;
  await invoke("write_save", { json: JSON.stringify(s) });
}
