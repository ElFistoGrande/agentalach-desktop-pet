// Pure game logic. Time advances analytically, so 1s ticks and 8h offline gaps use the same math.
import { balance, NEED_IDS, randomName, StateId } from "./config";
import type { Shortcut } from "./shortcuts";

export interface GameState {
  saveVersion: number;
  name: string; // picked at random when the pet is born
  needs: Record<string, number>; // 0..1
  currency: number;
  lastSeen: number; // epoch ms
  lastClickAt: number; // epoch ms
  place: { x: number; y: number } | null; // where the user dropped the pet (CSS px), null = default
  snoozeUntil: number; // epoch ms; while in the future the pet is away (snoozing), 0 = awake
  board: BoardState;
  shop: { owned: string[]; equipped: Record<string, string> }; // bought item ids; slot id → worn item id
  shortcuts: (Shortcut | null)[]; // the pie menu's "shortcut:N" slots (launch an app/site, lock, screenshot)
  hotkeys: Record<string, string>; // pie-menu action id → global keyboard shortcut ("Super+Shift+KeyK")
  seenVersion: string; // last app version whose "what's new" the player was offered ("" = saved before that existed)
}

/** Message board: last post id fetched, remembered byline, this pet's id on the board (who voted /
 * who wrote it; never shown), posts it upvoted, and its own posts → the vote count it last told you. */
export interface BoardState {
  seen: number;
  name: string;
  id: string;
  voted: number[];
  mine: Record<string, number>;
}

/** 32 random hex characters. */
export function newPetId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newGame(now: number): GameState {
  return {
    saveVersion: balance.save.version,
    name: randomName(),
    needs: Object.fromEntries(NEED_IDS.map((id) => [id, balance.needs.start])),
    currency: balance.currency.start,
    lastSeen: now,
    lastClickAt: 0,
    place: null,
    snoozeUntil: 0,
    board: { seen: 0, name: "", id: newPetId(), voted: [], mine: {} },
    shop: { owned: [], equipped: {} },
    shortcuts: [],
    hotkeys: {},
    seenVersion: "",
  };
}

const drainPerSec = 1 / (balance.needs.drainHours * 3600);

/** ∫₀ᵗ max(0, n0 − r·s) ds */
function needIntegral(n0: number, r: number, t: number): number {
  const tEmpty = n0 / r;
  return t <= tEmpty ? n0 * t - (r * t * t) / 2 : (n0 * n0) / (2 * r);
}

export function multiplier(s: GameState): number {
  return 1 + averageNeed(s) * balance.currency.careBonus;
}

export function averageNeed(s: GameState): number {
  return NEED_IDS.reduce((sum, id) => sum + s.needs[id], 0) / NEED_IDS.length;
}

/**
 * Advance the game by dtSec. Income rate is baseRate × (1 + avgNeed(t) × careBonus);
 * needs drain linearly, so the integral is closed-form. Returns currency earned.
 */
export function advance(s: GameState, dtSec: number): number {
  if (dtSec <= 0) return 0;
  let avgIntegral = 0;
  for (const id of NEED_IDS) {
    avgIntegral += needIntegral(s.needs[id], drainPerSec, dtSec) / NEED_IDS.length;
    s.needs[id] = Math.max(0, s.needs[id] - drainPerSec * dtSec);
  }
  const perSec = balance.currency.baseRatePerMin / 60;
  const earned = perSec * (dtSec + balance.currency.careBonus * avgIntegral);
  s.currency += earned;
  return earned;
}

export function refill(s: GameState): boolean {
  if (s.currency < balance.refill.cost) return false;
  s.currency -= balance.refill.cost;
  for (const id of NEED_IDS) s.needs[id] = 1;
  return true;
}

/** The pet caught a tossed token (and ate it): each need goes up by its `toss.catchBoost`, and the
 * player earns `toss.catchCoins` × the combo multiplier. Returns the coins paid. */
export function feedToken(s: GameState, comboMultiplier = 1): number {
  const coins = balance.toss.catchCoins * comboMultiplier;
  s.currency += coins;
  const boost = balance.toss.catchBoost as Record<string, number>;
  for (const id of NEED_IDS) s.needs[id] = Math.min(1, s.needs[id] + (boost[id] ?? 0));
  return coins;
}

/** Coin multiplier for the `streak`-th catch in a row: ×1, ×2, ×3 … up to `toss.combo.maxMultiplier`. */
export function comboMultiplier(streak: number): number {
  return Math.max(1, Math.min(balance.toss.combo.maxMultiplier, streak));
}

/** Returns false while on cooldown. */
export function pet(s: GameState, now: number): boolean {
  if (now - s.lastClickAt < balance.click.cooldownSec * 1000) return false;
  s.lastClickAt = now;
  const id = balance.click.needId;
  s.needs[id] = Math.min(1, s.needs[id] + balance.click.boost);
  return true;
}

/** Choose the next behavior state from need thresholds plus randomness. */
export function chooseState(s: GameState): StateId {
  const b = balance.behavior;
  const lowest = NEED_IDS.reduce((a, id) => (s.needs[id] < s.needs[a] ? id : a));
  if (s.needs[lowest] < b.lowThreshold && Math.random() < b.lowNeedChance) {
    return (b.lowNeedState as Record<string, StateId>)[lowest] ?? "sulk";
  }
  const weights = Object.entries(b.contentWeights) as [StateId, number][];
  let roll = Math.random() * weights.reduce((t, [, w]) => t + w, 0);
  for (const [state, w] of weights) if ((roll -= w) < 0) return state;
  return "idle";
}
