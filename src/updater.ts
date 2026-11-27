// Auto-update: checks GitHub Releases (endpoint in tauri.conf.json), downloads a newer signed build
// in the background, and restarts into it at a quiet moment (after the game is saved).
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { balance } from "./config";

const U = balance.updates;
let ready: Update | null = null;
let checking = false;

async function poll() {
  if (ready || checking || import.meta.env.DEV) return; // dev builds never update themselves
  checking = true;
  try {
    const update = await check();
    if (update) {
      await update.download();
      ready = update;
    }
  } catch (e) {
    console.warn("update check failed", e); // offline etc.: try again next time
  } finally {
    checking = false;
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
    try {
      await save();
      await u.install();
      await relaunch();
    } catch (e) {
      console.warn("update install failed", e);
    }
  }, 5000);
}
