// Free-floating panels (shop, הפשקביל composer and full edition) can be dragged around the screen.
// Grab anywhere except controls and scrolling content, so clicking, typing and scrolling still work.

import { balance, theme } from "./config";
import { floorY, leftX, rightX } from "./screen";

const SKIP = "button, input, textarea, a, [role=button], .grid, .list";
let active = false;

// ---- pick-up "pop": the same damped spring as the pet's (behavior.spring), on the CSS `scale` property
// (separate from `transform`, which holds each panel's tilt and pop-in animation) ----
const SP = balance.behavior.spring;
const PD = balance.panelDrag;
const springs = new WeakMap<HTMLElement, { value: number; velocity: number; target: number; running: boolean }>();

function kick(panel: HTMLElement, target: number, velocity: number) {
  let s = springs.get(panel);
  if (!s) springs.set(panel, (s = { value: 1, velocity: 0, target: 1, running: false }));
  s.target = target;
  s.velocity += velocity;
  if (s.running) return;
  s.running = true;
  let last = performance.now();
  const step = (t: number) => {
    // fixed small slices, like the pet, so a slow frame doesn't blow up the spring
    for (let left = Math.min((t - last) / 1000, 0.1); left > 0; left -= 1 / 120) {
      const dt = Math.min(left, 1 / 120);
      s.velocity += (-SP.stiffness * (s.value - s.target) - SP.damping * s.velocity) * dt;
      s.value += s.velocity * dt;
    }
    last = t;
    const moving = Math.abs(s.value - s.target) > 1e-4 || Math.abs(s.velocity) > 1e-3;
    if (!moving) (s.value = s.target), (s.velocity = 0);
    panel.style.scale = !moving && s.target === 1 ? "" : String(s.value);
    if (moving && panel.isConnected) requestAnimationFrame(step);
    else s.running = false;
  };
  requestAnimationFrame(step);
}

/** Is a panel being dragged right now (so the overlay keeps the mouse even if the cursor outruns it)? */
export const panelDragging = () => active;

/** Make a fixed-position panel (placed via style.left/top) draggable; `moved` runs after each drag. */
export function draggable(panel: HTMLElement, moved?: () => void) {
  panel.classList.add("draggable");
  panel.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target as Element).closest(SKIP)) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const ox = parseFloat(panel.style.left) || 0, oy = parseFloat(panel.style.top) || 0;
    const w = panel.offsetWidth, h = panel.offsetHeight;
    active = true;
    panel.classList.add("dragging");
    kick(panel, PD.liftScale, PD.liftKick);
    const move = (ev: MouseEvent) => {
      panel.style.left = `${Math.min(Math.max(ox + ev.clientX - sx, leftX()), rightX() - w)}px`;
      panel.style.top = `${Math.min(Math.max(oy + ev.clientY - sy, 0), floorY() - h)}px`;
    };
    const up = () => {
      active = false;
      panel.classList.remove("dragging");
      kick(panel, 1, -PD.landKick);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      moved?.();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
}

/** The screen or Dock changed: pull panels back inside the area the Dock leaves free. */
export function keepPanelsOnScreen() {
  for (const panel of document.querySelectorAll<HTMLElement>(".draggable")) {
    const x = parseFloat(panel.style.left) || 0, y = parseFloat(panel.style.top) || 0;
    panel.style.left = `${Math.max(leftX(), Math.min(x, rightX() - panel.offsetWidth))}px`;
    panel.style.top = `${Math.max(0, Math.min(y, floorY() - panel.offsetHeight))}px`;
  }
}

/** Cursor styles shared by every draggable panel. */
export function injectDragStyles() {
  if (document.getElementById("drag-styles")) return;
  const line = theme.pet.hoverOutline ?? { color: "#ffffff", width: 2.5 };
  const st = document.createElement("style");
  st.id = "drag-styles";
  st.textContent = `
  .draggable { cursor:grab !important; }
  .draggable :is(.grid, .list) { cursor:default; }
  .draggable :is(textarea, input) { cursor:text; }
  .draggable.dragging, .draggable.dragging * { cursor:grabbing !important; }
  /* while dragged: the same border the pet gets when you hover it (follows rounded corners) */
  .draggable.dragging { outline:${line.width}px solid ${line.color}; outline-offset:0; }
  `;
  document.head.appendChild(st);
}
