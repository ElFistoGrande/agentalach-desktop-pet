// Save file = JSON in the app data dir (written by the Rust side).
import { invoke } from "@tauri-apps/api/core";
import { balance } from "./config";
import { GameState, newGame } from "./sim";

const CURRENT_VERSION = balance.save.version;

/** migrations[n] upgrades a save from version n to n + 1. */
const migrations: Record<number, (s: any) => any> = {
  1: (s) => ({ ...s, place: null, saveVersion: 2 }), // v2: user-placed pet position
  2: (s) => ({ ...s, snoozeUntil: 0, saveVersion: 3 }), // v3: snooze
  3: (s) => ({ ...s, board: { seen: 0, name: "" }, saveVersion: 4 }), // v4: message board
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

export async function loadGame(now: number): Promise<{ state: GameState; fresh: boolean }> {
  try {
    const json = await invoke<string | null>("load_save");
    if (json) {
      const loaded = migrate(JSON.parse(json));
      // Fill in any needs added to balance.json since this save was written.
      const base = newGame(now);
      return { state: { ...base, ...loaded, needs: { ...base.needs, ...loaded.needs } }, fresh: false };
    }
  } catch (e) {
    console.error("load failed, starting fresh", e);
  }
  return { state: newGame(now), fresh: true };
}

export async function saveGame(s: GameState, now: number): Promise<void> {
  s.lastSeen = now;
  await invoke("write_save", { json: JSON.stringify(s) });
}
