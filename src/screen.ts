// The overlay covers the whole screen below the menu bar, Dock area included. The pet lives inside
// the Dock: its floor is the Dock's top edge (and its walls a side Dock's edge). Only a few things use
// the real window edges: the snooze portal rising from the bottom, and a pet carried over the Dock.
import { invoke } from "@tauri-apps/api/core";

const insets = { left: 0, right: 0, bottom: 0 };

/** Re-read how much of each edge the Dock takes (after a display or Dock change). */
export async function readInsets() {
  Object.assign(insets, await invoke<typeof insets>("dock_insets").catch(() => insets));
}

/** The pet's floor: the top of a bottom Dock, else the bottom edge. */
export const floorY = () => window.innerHeight - insets.bottom;
/** The pet's walls: inside a side Dock, else the screen edges. */
export const leftX = () => insets.left;
export const rightX = () => window.innerWidth - insets.right;
