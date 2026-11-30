// Auto-update: checks GitHub Releases (endpoint in tauri.conf.json), downloads a newer signed build
// in the background, and restarts into it at a quiet moment (after the game is saved).
// The tray's "Check for Updates" runs the same check on demand and restarts right away.
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { balance } from "./config";

const U = balance.updates;
let ready: Update | null = null;
let inflight: Promise<boolean> | null = null; // resolves false if the check failed
let found: ((version: string) => void) | null = null;

function poll(): Promise<boolean> {
  if (ready || import.meta.env.DEV) return Promise.resolve(true); // dev builds never update themselves
  inflight ??= (async () => {
    try {
      const release = await fetch("https://api.github.com/repos/IBLabs/agentalach-desktop-pet/releases/latest", {
        signal: AbortSignal.timeout(15_000),
      });
      if (!release.ok) throw new Error(`Upstream release lookup failed (${release.status})`);
      const { tag_name: tag } = await release.json();
      if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Invalid upstream version");
      const update = await check({ timeout: 15_000 });
      if (update && tag !== `v${update.version}`) {
        await update.close();
        return true; // The corresponding Windows build is still being prepared.
      }
      if (update) {
        found?.(update.version);
        await update.download();
        ready = update;
      }
      return true;
    } catch (e) {
      console.warn("update check failed", e); // offline etc.: try again next time
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export type CheckResult = { status: "dev" | "none" | "failed" } | { status: "installing"; version: string };

/**
 * Check now (from the tray). `onFound` fires as soon as a newer version is known, before the
 * download. If one is ready, installs it and restarts shortly after returning (game saved first).
 */
export async function checkNow(save: () => Promise<void>, onFound: (version: string) => void): Promise<CheckResult> {
  if (import.meta.env.DEV) return { status: "dev" };
  found = onFound;
  const ok = await poll().finally(() => (found = null));
  if (!ok) return { status: "failed" };
  if (!ready) return { status: "none" };
  const u = ready;
  ready = null;
  setTimeout(() => install(u, save), 1500); // let the pet say it first
  return { status: "installing", version: u.version };
}

async function install(u: Update, save: () => Promise<void>) {
  try {
    await save();
    await u.install();
    await relaunch();
  } catch (e) {
    console.warn("update install failed", e);
  }
}

/** busy(): true while the user is interacting (dragging, tossing, menu…) — restart waits for idle. */
export function startUpdates(busy: () => boolean, save: () => Promise<void>) {
  setTimeout(poll, U.firstCheckSec * 1000);
  setInterval(poll, U.checkEveryMin * 60_000);
  setInterval(async () => {
    if (!ready || busy()) return;
    const u = ready;
    ready = null;
    await install(u, save);
  }, 5000);
}
