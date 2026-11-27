// Radial (pie) menu: hold right-click on the pet, move onto a slot, release to pick it.
// Slot actions are generic IDs from balance.json (menu.items); look and labels come from the theme.
import { balance, fmt, theme } from "./config";
import { drawToken, newToken, Vec } from "./toss";

const MB = balance.menu;

export interface PieMenu {
  center: Vec;
  cursor: Vec;
  t: number; // 0..1 open amount
  closing: boolean;
}

export function openMenu(center: Vec): PieMenu {
  return { center: { ...center }, cursor: { ...center }, t: 0, closing: false };
}

/** Advance the open/close animation. Returns false once fully closed. */
export function stepMenu(m: PieMenu, dt: number): boolean {
  m.t = m.closing ? Math.max(0, m.t - dt / MB.closeSec) : Math.min(1, m.t + dt / MB.openSec);
  return !(m.closing && m.t <= 0);
}

const slotAngle = (i: number) => (i / MB.slots) * Math.PI * 2 - Math.PI / 2; // slot 0 at the top, clockwise

export function slotPos(m: PieMenu, i: number): Vec {
  const a = slotAngle(i);
  return { x: m.center.x + Math.cos(a) * MB.radiusPx, y: m.center.y + Math.sin(a) * MB.radiusPx };
}

/** Slot under the cursor (by direction from the center), or null inside the dead zone. */
export function hoveredSlot(m: PieMenu): number | null {
  const dx = m.cursor.x - m.center.x, dy = m.cursor.y - m.center.y;
  if (Math.hypot(dx, dy) < MB.deadZonePx) return null;
  const step = (Math.PI * 2) / MB.slots;
  const a = Math.atan2(dy, dx) + Math.PI / 2; // 0 = up
  return ((Math.round(a / step) % MB.slots) + MB.slots) % MB.slots;
}

/** Action ID in a slot ("" = empty). */
export const slotAction = (i: number | null): string => (i === null ? "" : (MB.items[i] ?? ""));

export function drawMenu(ctx: CanvasRenderingContext2D, m: PieMenu) {
  const M = theme.menu;
  const sel = m.closing ? null : hoveredSlot(m);
  for (let i = 0; i < MB.slots; i++) {
    // staggered pop-out while opening; all shrink together while closing
    const local = m.closing ? m.t : clamp01(m.t * 1.5 - i * 0.07);
    const k = easeOutBack(local);
    if (k <= 0.01) continue;
    const p = slotPos(m, i);
    const pos = { x: m.center.x + (p.x - m.center.x) * k, y: m.center.y + (p.y - m.center.y) * k };
    const action = slotAction(i);
    const active = sel === i;
    const r = MB.slotRadiusPx * k * (active ? 1.15 : 1);
    ctx.save();
    ctx.globalAlpha = clamp01(local * 1.5);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? M.slotFillActive : M.slotFill;
    ctx.fill();
    ctx.lineWidth = active ? 2 : 1.5;
    ctx.strokeStyle = action ? M.ring : M.emptyRing;
    if (!action) ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (action === "toss") {
      const icon = newToken(pos);
      icon.appear = 1;
      drawToken(ctx, icon, (r / MB.slotRadiusPx) * 0.95);
    } else if (action === "board") drawPaperIcon(ctx, pos.x, pos.y, r / MB.slotRadiusPx);
    ctx.restore();
  }
  if (sel !== null && slotAction(sel) && m.t >= 1) drawLabel(ctx, m, slotLabel(slotAction(sel)));
}

function slotLabel(action: string): string {
  const T = theme.text;
  if (action === "toss") return fmt(T.tossAction, { token: T.tokenName });
  if (action === "board") return T.board.menuAction;
  return action;
}

/** Tiny folded newspaper: masthead bar, headline bar, column lines. */
function drawPaperIcon(ctx: CanvasRenderingContext2D, x: number, y: number, k: number) {
  const B = theme.board;
  const w = 24 * k, h = 28 * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.12);
  ctx.translate(-w / 2, -h / 2);
  ctx.fillStyle = B.paper;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = B.ink;
  ctx.fillRect(3 * k, 3 * k, w - 6 * k, 4.5 * k); // masthead
  ctx.fillRect(3 * k, 8.5 * k, w - 6 * k, 0.8 * k);
  ctx.fillStyle = B.accent;
  ctx.fillRect(5 * k, 11 * k, w - 10 * k, 3 * k); // headline
  ctx.fillStyle = B.muted;
  for (let i = 0; i < 4; i++) {
    const ly = (16.5 + i * 2.6) * k;
    ctx.fillRect(3 * k, ly, (w - 7 * k) / 2, 0.9 * k);
    ctx.fillRect(w / 2 + 0.5 * k, ly, (w - 7 * k) / 2, 0.9 * k);
  }
  ctx.restore();
}

function drawLabel(ctx: CanvasRenderingContext2D, m: PieMenu, text: string) {
  const M = theme.menu;
  ctx.save();
  ctx.font = "bold 12px -apple-system, sans-serif";
  ctx.direction = /[\u0590-\u05FF]/.test(text) ? "rtl" : "ltr";
  const w = ctx.measureText(text).width + 16;
  const x = m.center.x - w / 2;
  const y = m.center.y + MB.radiusPx + MB.slotRadiusPx + 10;
  ctx.beginPath();
  ctx.roundRect(x, y, w, 22, 11);
  ctx.fillStyle = M.labelBg;
  ctx.fill();
  ctx.fillStyle = M.labelText;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, m.center.x, y + 11.5);
  ctx.restore();
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const easeOutBack = (t: number) => (t <= 0 ? 0 : 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2));
