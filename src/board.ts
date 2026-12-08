// Message board ("הפשקביל"): every pet polls a shared board; anyone can post a headline from the
// pie menu. New posts spin in as a miniature newspaper front page floating above the pet.
// Headlines can be upvoted (▲, once per pet, not your own); the pet tells you when yours get votes.
// Server: /server (Cloudflare Worker + D1). Look + words: theme.board / theme.text.board; numbers: balance.board.
import { floorY, leftX, rightX } from "./screen";
import { balance, fmt, theme } from "./config";
import { draggable, injectDragStyles } from "./drag";
import type { BoardState } from "./sim";

const BB = balance.board;
const TB = theme.text.board as Record<string, string>;
const ENDPOINT = ((import.meta.env.VITE_BOARD_URL as string | undefined) || BB.endpoint).replace(/\/+$/, "");

export interface Post { id: number; text: string; name: string; at: number; votes?: number }

/** What the board needs from the game: the saved board state, a way to persist it, and the wallet. */
export interface BoardHost {
  state: BoardState;
  save: () => void;
  /** Can the pet talk right now (not snoozing / between portals)? Vote news waits until it can. */
  canTalk: () => boolean;
  /** Your headlines got votes: the pet says so. */
  notify: (line: string) => void;
  /** Current currency balance (posting costs `board.postCost`). */
  coins: () => number;
  /** Deduct currency (only called once a post is accepted). */
  spend: (amount: number) => void;
  focusWindow: () => Promise<void>;
}

let host: BoardHost;
const queue: Post[] = [];
let showing: { el: HTMLElement; post: Post; left: number } | null = null;
let composer: HTMLElement | null = null;
let feed: HTMLElement | null = null;
/** Papers dragged off the pet: they stay where they were dropped until closed, and the next headline can come up. */
const detached = new Set<HTMLElement>();
let nextShowAt = 0;
let anchor = { x: 0, y: 0, visible: false };
/** The composer and the full edition open above the pet, then stay where they opened (they don't follow it). */
const pins = new WeakMap<HTMLElement, { x: number; y: number }>();
const anchorNow = () => anchor;
function pin(e: HTMLElement) {
  pins.set(e, { x: anchor.x, y: anchor.y });
  e.classList.add("pinned");
  // dragged somewhere else: that's its new spot (bottom-center, so a growing composer grows upward from there)
  draggable(e, () => pins.set(e, { x: e.offsetLeft + e.offsetWidth / 2, y: e.offsetTop + e.offsetHeight }));
}

/** Tiny × in the top-left corner. */
export function closeButton(onClick: () => void) {
  const b = el("button", "x");
  b.setAttribute("aria-label", "close");
  b.title = "esc";
  b.addEventListener("click", onClick);
  return b;
}

// ---- styles -------------------------------------------------------------------------------
function injectStyles() {
  const C = theme.board;
  const st = document.createElement("style");
  st.textContent = `
  .paper {
    --paper:${C.paper}; --edge:${C.paperEdge}; --ink:${C.ink}; --muted:${C.muted}; --accent:${C.accent};
    position:fixed; left:0; top:0; width:${BB.widthPx}px; box-sizing:border-box; direction:rtl;
    padding:9px 11px 10px; color:var(--ink); font-family:${C.fontBody};
    background:
      radial-gradient(120% 80% at 20% 0%, rgba(255,255,255,.55), transparent 60%),
      radial-gradient(90% 70% at 100% 100%, var(--edge), transparent 70%),
      var(--paper);
    box-shadow: 0 1px 0 rgba(0,0,0,.08), 0 10px 24px -6px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.18);
    border-radius:2px; transform-origin:50% 100%; z-index:5; pointer-events:auto; cursor:default;
    will-change:transform;
  }
  .paper::after { /* fold crease */
    content:""; position:absolute; left:0; right:0; top:50%; height:1px;
    background:linear-gradient(90deg, transparent, rgba(0,0,0,.07) 15%, rgba(0,0,0,.07) 85%, transparent);
    pointer-events:none;
  }
  .paper .meta { display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:8.5px; line-height:1; color:var(--muted); white-space:nowrap; }
  .paper .meta span { display:block; line-height:1; }
  .paper .masthead {
    font-family:${C.fontMasthead}; font-weight:700; font-size:34px; line-height:1; text-align:center;
    letter-spacing:-.5px; line-height:.86; margin:1px 0 -6px; position:relative;
  }
  .paper .rule { border-top:2.5px solid var(--ink); border-bottom:.8px solid var(--ink); height:2px; margin:2px 0 7px; }
  .paper .thin { border-top:.8px solid var(--ink); margin:3px 0; }
  .paper .stamp {
    position:absolute; top:-2px; left:0; transform:rotate(-12deg); font-family:${C.fontBody}; font-weight:700;
    font-size:9px; letter-spacing:1px; color:var(--accent); border:1.5px solid var(--accent); padding:1px 4px; border-radius:2px;
    background:rgba(255,255,255,.25);
  }
  .paper .headline {
    font-family:${C.fontMasthead}; font-weight:700; font-size:21px; line-height:1.12; text-align:center;
    overflow-wrap:anywhere; margin:2px 0 6px;
  }
  .paper .headline.long { font-size:16px; }
  .paper .byline { display:flex; justify-content:space-between; font-size:9px; color:var(--muted); margin-bottom:6px; }
  .paper .byline { align-items:center; }
  .paper .byline b { color:var(--ink); font-weight:700; }
  /* upvote: a red-outlined button that fills in once you've voted */
  .paper button.vote {
    color:var(--accent); background:rgba(255,255,255,.35); border:2px solid var(--accent);
    transition:background .12s, color .12s, border-color .12s;
  }
  .paper button.vote .arrow { font-size:1.15em; line-height:1; }
  .paper button.vote:hover { background:var(--accent); color:var(--paper); }
  .paper button.vote.on { background:var(--accent); color:var(--paper); cursor:default; }
  .paper button.vote.own, .paper button.vote.own:hover {
    color:var(--muted); background:none; border-color:rgba(28,26,22,.25); cursor:default;
  }
  /* in the full edition: a column beside each headline, ▲ over the count */
  .paper button.vote.col {
    flex-direction:column; justify-content:center; gap:1px; width:34px; height:42px; padding:0; border-radius:8px;
    font:800 12px/1 -apple-system, sans-serif;
  }
  .paper button.vote.col .arrow { font-size:14px; }
  /* on the paper that pops up: a pill next to "close" */
  .paper button.vote.pill { padding-inline:9px 10px; gap:5px; direction:rtl; }
  .paper button.vote.pill b { font-weight:800; direction:ltr; }
  .paper.feed article.votable { display:grid; grid-template-columns:1fr auto; column-gap:10px; align-items:center; }
  .paper.feed article.votable > .stamp, .paper.feed article.votable > .headline, .paper.feed article.votable > .byline { grid-column:1; }
  .paper.feed article.votable > button.vote { grid-column:2; grid-row:1 / span 3; }
  .paper .actions.end { gap:6px; }
  .paper .cols { display:grid; grid-template-columns: 1fr 1fr 1fr; gap:7px; height:34px; }
  .paper .cols i {
    display:block; background:repeating-linear-gradient(to bottom, rgba(28,26,22,.32) 0 1.6px, transparent 1.6px 4.6px);
  }
  .paper .cols i.photo {
    background:
      repeating-linear-gradient(45deg, rgba(28,26,22,.22) 0 1px, transparent 1px 3px),
      rgba(28,26,22,.06);
    border:.8px solid rgba(28,26,22,.45);
  }
  /* composer */
  .paper textarea, .paper input {
    all:unset; display:block; width:100%; box-sizing:border-box; direction:rtl; user-select:text; -webkit-user-select:text;
    cursor:text; caret-color:var(--accent);
  }
  .paper textarea {
    font-family:${C.fontMasthead}; font-weight:700; font-size:20px; line-height:1.15; text-align:center;
    min-height:48px; resize:none; overflow:hidden; margin:2px 0 6px; white-space:pre-wrap;
    border-bottom:1px dashed rgba(28,26,22,.35);
  }
  .paper input { font-size:10px; padding:2px 0; border-bottom:1px dashed rgba(28,26,22,.25); }
  .paper textarea::placeholder, .paper input::placeholder { color:rgba(28,26,22,.35); }
  .paper .actions { display:flex; align-items:center; gap:6px; margin-top:8px; }
  .paper button {
    all:unset; cursor:pointer; box-sizing:border-box; display:inline-flex; align-items:center; gap:6px;
    height:22px; padding-inline:10px 3px; border-radius:999px;
    font:700 11px -apple-system, sans-serif; line-height:1;
    transition:background .12s, color .12s;
  }
  .paper button kbd {
    box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center;
    height:16px; min-width:16px; padding:0 5px; border-radius:999px;
    font:600 9px -apple-system, sans-serif; line-height:1; direction:ltr; background:rgba(255,255,255,.18);
  }
  .paper button.send { background:var(--ink); color:var(--paper); }
  .paper button.send:hover { background:var(--accent); }
  .paper button.send.poor { opacity:.45; }
  .paper button.send.poor:hover { background:var(--ink); }
  .paper button.cancel { color:var(--muted); border:1px solid rgba(28,26,22,.25); }
  .paper button.cancel:hover { color:var(--ink); border-color:rgba(28,26,22,.5); }
  .paper button.cancel kbd { background:rgba(28,26,22,.08); }
  .paper button.x { /* round badge on the top-left corner */
    all:unset; cursor:pointer; box-sizing:border-box; position:absolute; top:-7px; left:-7px; z-index:2;
    width:18px; height:18px; border-radius:50%; display:flex; align-items:center; justify-content:center;
    font:600 13px/1 -apple-system, sans-serif; color:var(--ink); background:var(--paper);
    box-shadow:0 1px 3px rgba(0,0,0,.35); transition:background .12s;
  }
  .paper button.x:hover { background:#fff; }
  /* the × is two bars (a text glyph sits low in its line box) */
  .paper button.x::before, .paper button.x::after {
    content:""; position:absolute; left:50%; top:50%; width:8px; height:1.6px; border-radius:1px; background:currentColor;
  }
  .paper button.x::before { transform:translate(-50%, -50%) rotate(45deg); }
  .paper button.x::after { transform:translate(-50%, -50%) rotate(-45deg); }
  .paper .actions.end { justify-content:flex-end; margin-top:7px; }
  .paper button.dismiss { padding-inline:10px; color:var(--muted); border:1px solid rgba(28,26,22,.25);
    /* fills from the end as the auto-dismiss timer runs down (--left: 1 → 0) */
    background:linear-gradient(to left, transparent calc(var(--left, 1) * 100%), rgba(28,26,22,.08) 0); }
  .paper button.reply { padding-inline:10px; background:var(--ink); color:var(--paper); }
  .paper button.reply:hover { background:var(--accent); }
  .paper button.reply:disabled { background:none; color:var(--muted); border:1px dashed rgba(28,26,22,.25); opacity:.4; cursor:default; }
  .paper button.dismiss:hover { color:var(--ink); border-color:rgba(28,26,22,.5); }
  .paper .status { font-size:9px; color:var(--accent); min-height:11px; margin-top:4px; }
  .paper .count { margin-inline-start:auto; font-size:8.5px; color:var(--muted); }
  /* the whole paper: a phone-shaped, scrolling edition, newest first */
  .paper.feed { display:flex; flex-direction:column; padding:12px 14px 10px; outline:none; }
  .paper.feed::after { display:none; }
  .paper.feed .masthead { font-size:40px; }
  .paper.feed .list {
    flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain; margin:0 -14px; padding:0 14px;
    scrollbar-width:thin; scrollbar-color:rgba(28,26,22,.3) transparent;
    -webkit-mask-image:linear-gradient(to bottom, transparent, #000 10px, #000 calc(100% - 16px), transparent);
    mask-image:linear-gradient(to bottom, transparent, #000 10px, #000 calc(100% - 16px), transparent);
  }
  .paper.feed .list::-webkit-scrollbar { width:4px; }
  .paper.feed .list::-webkit-scrollbar-thumb { background:rgba(28,26,22,.3); border-radius:4px; }
  .paper.feed article { position:relative; padding:10px 0 9px; border-bottom:.8px solid rgba(28,26,22,.35); }
  .paper.feed article:first-child { padding-top:8px; }
  .paper.feed article:first-child .headline { font-size:24px; }
  .paper.feed article:first-child .headline.long { font-size:18px; }
  .paper.feed article .headline { font-size:18px; margin:0 0 5px; }
  .paper.feed article .headline.long { font-size:15px; }
  .paper.feed article .byline { margin:0; }
  .paper.feed article .stamp { position:static; display:table; margin:0 auto 6px; transform:rotate(-4deg); }
  .paper.feed .note { text-align:center; font-size:10px; color:var(--muted); padding:14px 0; }
  .paper.feed .note.err { color:var(--accent); }
  .paper.feed .actions { margin-top:8px; justify-content:space-between; }
  .paper.feed button.send { padding-inline:12px; }
  `;
  document.head.appendChild(st);
}

// ---- building the front page --------------------------------------------------------------
const el = (tag: string, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text; // always textContent: post text is untrusted
  return e;
};

/** Hebrew numerals with geresh/gershayim: 17 → "י״ז", 5787 → "תשפ״ז" (thousands dropped, as on a newspaper). */
function gematria(n: number): string {
  n %= 1000;
  const parts: [number, string][] = [[400, "ת"], [300, "ש"], [200, "ר"], [100, "ק"], [90, "צ"], [80, "פ"], [70, "ע"], [60, "ס"],
    [50, "נ"], [40, "מ"], [30, "ל"], [20, "כ"], [10, "י"], [9, "ט"], [8, "ח"], [7, "ז"], [6, "ו"], [5, "ה"], [4, "ד"], [3, "ג"], [2, "ב"], [1, "א"]];
  let out = "";
  for (const [v, ch] of parts) {
    while (n >= v) {
      if (n === 15 || n === 16) return out + (n === 15 ? "טו" : "טז"); // never spell the Name: ט״ו, ט״ז
      out += ch;
      n -= v;
    }
  }
  return out.length === 1 ? `${out}׳` : `${out.slice(0, -1)}״${out.slice(-1)}`;
}

function dateLine(at: number) {
  const d = new Date(at);
  const greg = new Intl.DateTimeFormat("he", { weekday: "long", day: "numeric", month: "long" }).format(d);
  const heb = new Intl.DateTimeFormat("he-u-ca-hebrew", { day: "numeric", month: "long", year: "numeric" }).formatToParts(d);
  const part = (t: string) => heb.find((p) => p.type === t)?.value ?? "";
  const day = gematria(Number(part("day")));
  return `${greg} · ${day} ב${part("month")} ${gematria(Number(part("year")))}`;
}

const price = () => fmt(TB.price, { cost: BB.postCost, currency: speechCurrency });
const speechCurrency = (theme.text.speechCurrency as string | undefined) ?? theme.currency.name;
const canAfford = () => host.coins() >= BB.postCost;

function frontPage(issue: string, at: number, breaking: boolean) {
  const paper = el("div", "paper");
  const meta = el("div", "meta");
  meta.append(el("span", "", issue), el("span", "", dateLine(at)), el("span", "", price()));
  const mast = el("div", "masthead", TB.masthead);
  if (breaking) mast.append(el("span", "stamp", TB.breaking));
  paper.append(meta, el("div", "thin"), mast, el("div", "rule"));
  return paper;
}

function filler() {
  const cols = el("div", "cols");
  cols.append(el("i"), el("i", "photo"), el("i"));
  return cols;
}

function buildPost(p: Post): HTMLElement {
  const breaking = Date.now() - p.at < BB.breakingMin * 60_000;
  const paper = frontPage(fmt(TB.issue, { n: p.id }), p.at, breaking);
  const head = el("div", "headline", p.text);
  if ([...p.text].length > 60) head.classList.add("long");
  const by = byline(p, false);
  const close = el("button", "dismiss", TB.dismiss);
  close.addEventListener("click", () => dismiss(paper));
  const write = el("button", "reply", TB.writeReply) as HTMLButtonElement;
  write.disabled = String(p.id) in host.state.mine; // your own headline: you just wrote one
  write.addEventListener("click", () => {
    if (showing?.el === paper) hidePost(); // the composer opens right where this paper hangs
    compose();
  });
  const actions = el("div", "actions end");
  actions.append(voteButton(p, "pill"), write, close);
  paper.append(closeButton(() => dismiss(paper)), head, el("div", "thin"), by, filler(), actions);
  return paper;
}

// ---- placement: bottom-center of the paper sits just above the pet's head ---------------------
function place(paper: HTMLElement) {
  const anchor = pins.get(paper) ?? anchorNow();
  const w = paper.offsetWidth, h = paper.offsetHeight, m = 8;
  const x = Math.min(Math.max(anchor.x - w / 2, leftX() + m), rightX() - w - m);
  const y = Math.max(m, anchor.y - h);
  paper.style.left = `${x}px`;
  paper.style.top = `${y}px`;
  // grow out of the pet even when clamped against a screen edge
  paper.style.transformOrigin = `${Math.min(Math.max(anchor.x - x, 0), w)}px 100%`;
}

// Mildly springy on the way in: fade + scale up with a small overshoot. Leaving is a plain fade + shrink.
// Papers hang slightly askew; the full edition (meant for reading) only barely.
const tilt = (e: HTMLElement) => (e === feed || e.classList.contains("feed") ? -0.5 : -1.5);
const popIn = (r: number): Keyframe[] => [
  { transform: `scale(.82) rotate(${r}deg)`, opacity: 0 },
  { transform: `scale(1.035) rotate(${r}deg)`, opacity: 1, offset: 0.6 },
  { transform: `scale(.99) rotate(${r}deg)`, offset: 0.82 },
  { transform: `scale(1) rotate(${r}deg)`, opacity: 1 },
];
const popOut = (r: number): Keyframe[] => [
  { transform: `scale(1) rotate(${r}deg)`, opacity: 1 },
  { transform: `scale(.9) rotate(${r}deg)`, opacity: 0 },
];
const enter = (e: HTMLElement) => e.animate(popIn(tilt(e)), { duration: 420, easing: "ease-out", fill: "both" });
const leave = (e: HTMLElement) => {
  e.style.pointerEvents = "none";
  e.animate(popOut(tilt(e)), { duration: 180, easing: "cubic-bezier(.4,0,1,1)", fill: "both" }).finished.then(() => e.remove());
};

function show(p: Post) {
  const paper = buildPost(p);
  paper.style.visibility = anchor.visible ? "visible" : "hidden";
  paper.addEventListener("mousedown", (e) => e.stopPropagation()); // never reaches the pet underneath
  document.body.appendChild(paper);
  place(paper);
  enter(paper);
  showing = { el: paper, post: p, left: BB.showSec };
  let from = { x: 0, y: 0 };
  paper.addEventListener("mousedown", () => (from = { x: paper.offsetLeft, y: paper.offsetTop }));
  draggable(paper, () => {
    if (showing?.el !== paper || (paper.offsetLeft === from.x && paper.offsetTop === from.y)) return;
    showing = null;
    nextShowAt = performance.now() + BB.gapSec * 1000;
    detached.add(paper);
    paper.classList.add("pinned");
    paper.style.visibility = "visible";
    paper.style.setProperty("--left", "1"); // no countdown: it stays until closed
  });
}

function dismiss(paper: HTMLElement) {
  if (showing?.el === paper) return hidePost();
  detached.delete(paper);
  leave(paper);
}

function hidePost() {
  if (!showing) return;
  const paper = showing.el;
  showing = null;
  nextShowAt = performance.now() + BB.gapSec * 1000;
  leave(paper);
}

// ---- composer: the same front page, with the headline still blank --------------------------
export function compose() {
  if (composer) return;
  closeFeed();
  const paper = frontPage(TB.draftIssue, Date.now(), false);
  const text = el("textarea") as HTMLTextAreaElement;
  text.placeholder = TB.placeholder;
  text.maxLength = BB.maxText;
  text.rows = 2;
  const name = el("input") as HTMLInputElement;
  name.placeholder = TB.namePlaceholder;
  name.maxLength = BB.maxName;
  name.value = host.state.name;
  const count = el("span", "count");
  const status = el("div", "status");
  const button = (cls: string, label: string, key: string) => {
    const b = el("button", cls, label);
    b.append(el("kbd", "", key));
    return b;
  };
  const send = button("send", TB.send, "⏎");
  const actions = el("div", "actions");
  actions.append(send, count);
  paper.append(closeButton(closeComposer), text, name, actions, status);
  pin(paper);
  document.body.appendChild(paper);
  composer = paper;

  const refresh = () => {
    send.classList.toggle("poor", !canAfford());
    count.textContent = `${[...text.value].length}/${BB.maxText}`;
    text.style.height = "auto";
    text.style.height = `${text.scrollHeight}px`;
    place(paper);
  };
  let busy = false;
  const submit = async () => {
    if (busy || !text.value.trim()) return text.focus();
    if (!ENDPOINT) return void (status.textContent = TB.offline);
    if (!canAfford()) {
      refresh();
      return void (status.textContent = fmt(TB.tooPoor, { cost: BB.postCost, currency: speechCurrency, have: Math.floor(host.coins()) }));
    }
    busy = true;
    status.textContent = TB.sending;
    host.state.name = name.value.trim();
    host.save();
    try {
      const res = await fetch(`${ENDPOINT}/posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.value, name: host.state.name, author: host.state.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 429) status.textContent = fmt(TB.slowDown, { sec: body.retryAfter ?? 60 });
      else if (!res.ok || !body.post) status.textContent = TB.failed;
      else {
        host.spend(BB.postCost); // charged only once the post is in print
        closeComposer();
        const post = body.post as Post;
        host.state.mine[post.id] = 0; // yours: the pet will tell you when it gets votes
        queue.length = 0; // your own headline goes to press first
        queue.push(post);
        host.state.seen = Math.max(host.state.seen, post.id);
        host.save();
        hidePost();
        nextShowAt = 0;
      }
    } catch {
      status.textContent = TB.failed;
    } finally {
      busy = false;
    }
  };
  send.addEventListener("click", submit);
  paper.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeComposer();
    else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  text.addEventListener("input", () => {
    text.value = text.value.replace(/\n/g, " "); // one-line headline (pastes too)
    refresh();
  });
  refresh();
  enter(paper);
  host.focusWindow().finally(() => text.focus());
}

export function closeComposer() {
  const paper = composer;
  if (!paper) return;
  composer = null;
  leave(paper);
}

// ---- the whole paper: every post on the board, newest first, in a phone-shaped scrolling page ----
function byline(p: Post, withDate: boolean) {
  const by = el("div", "byline");
  const who = el("span", "", "");
  const [pre, post] = TB.byline.split("{name}");
  who.append(pre ?? "", el("b", "", p.name || TB.anonymous), post ?? "");
  const d = new Date(p.at);
  const today = d.toDateString() === new Date().toDateString();
  const when = withDate && !today
    ? d.toLocaleString("he", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleTimeString("he", { hour: "2-digit", minute: "2-digit" });
  by.append(who, el("span", "", when));
  return by;
}

/**
 * ▲ and the count: a column beside a headline in the full edition, or a pill ("▲ vote 3") on the paper
 * that pops up. Click to upvote (once; not your own headline): counts at once, undone if the press says no.
 */
function voteButton(p: Post, shape: "col" | "pill"): HTMLElement {
  const b = el("button", `vote ${shape}`) as HTMLButtonElement;
  const own = String(p.id) in host.state.mine;
  const voted = () => host.state.voted.includes(p.id);
  const paint = () => {
    const n = String(p.votes ?? 0);
    const label = shape === "pill" && !own ? (voted() ? TB.votedShort : TB.upvoteShort) : "";
    b.replaceChildren(el("span", "arrow", "▲"), ...(label ? [el("span", "", label)] : []), el("b", "", n));
    b.classList.toggle("on", voted());
    b.classList.toggle("own", own);
    b.title = own ? TB.ownPost : voted() ? TB.voted : TB.upvote;
  };
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (own || voted() || !ENDPOINT) return;
    const undo = () => {
      host.state.voted = host.state.voted.filter((id) => id !== p.id);
      p.votes = Math.max(0, (p.votes ?? 1) - 1);
      paint();
      host.save();
    };
    host.state.voted.push(p.id);
    host.state.voted.splice(0, Math.max(0, host.state.voted.length - BB.maxVoted));
    p.votes = (p.votes ?? 0) + 1;
    paint();
    b.animate([{ transform: "scale(1)" }, { transform: "scale(1.3)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
    host.save();
    try {
      const res = await fetch(`${ENDPOINT}/posts/${p.id}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voter: host.state.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.votes !== "number") return undo();
      p.votes = body.votes;
      paint();
    } catch {
      undo();
    }
  });
  paint();
  return b;
}

export function openFeed() {
  if (feed) return;
  closeComposer();
  hidePost();
  queue.length = 0; // reading the whole paper covers whatever was waiting to pop up

  const w = BB.feedWidthPx;
  const h = Math.min(Math.round(w * BB.feedAspect), floorY() - 16);
  const paper = frontPage(TB.feedIssue, Date.now(), false);
  paper.classList.add("feed");
  paper.style.width = `${w}px`;
  paper.style.height = `${h}px`;
  paper.tabIndex = -1;
  const list = el("div", "list");
  const note = el("div", "note", TB.loading);
  list.append(note);
  const write = el("button", "send", TB.write);
  write.addEventListener("click", () => compose());
  const actions = el("div", "actions");
  actions.append(write);
  paper.append(closeButton(closeFeed), list, actions);
  pin(paper);
  paper.addEventListener("mousedown", (e) => e.stopPropagation());
  paper.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeFeed();
  });
  document.body.appendChild(paper);
  feed = paper;
  place(paper);
  enter(paper);
  host.focusWindow().finally(() => paper.focus({ preventScroll: true }));

  // pages of `feedPage`, newest first; scrolling near the bottom fetches the next older page
  const have = new Set<number>();
  let oldest = 0, loading = false, done = false;
  const add = (p: Post, first: boolean) => {
    const item = el("article");
    const head = el("div", "headline", p.text);
    if ([...p.text].length > 60) head.classList.add("long");
    item.className = "votable";
    if (first && Date.now() - p.at < BB.breakingMin * 60_000) item.append(el("span", "stamp", TB.breaking));
    item.append(head, byline(p, true), voteButton(p, "col"));
    list.insertBefore(item, note);
  };
  const load = async () => {
    if (loading || done || feed !== paper) return;
    if (!ENDPOINT) return void ((note.textContent = TB.offline), note.classList.add("err"));
    loading = true;
    note.className = "note";
    note.textContent = TB.loading;
    try {
      const q = oldest ? `before=${oldest}` : "after=0";
      const res = await fetch(`${ENDPOINT}/posts?${q}&limit=${BB.feedPage}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const { posts } = (await res.json()) as { posts: Post[] };
      const fresh = posts.filter((p) => !have.has(p.id)).sort((a, b) => b.id - a.id);
      for (const p of fresh) {
        add(p, have.size === 0);
        have.add(p.id);
        host.state.seen = Math.max(host.state.seen, p.id);
      }
      if (fresh.length) host.save();
      oldest = Math.min(oldest || Infinity, ...fresh.map((p) => p.id));
      // a short page (or nothing new, e.g. a server without paging) means we reached the first issue
      if (posts.length < BB.feedPage || !fresh.length) done = true;
      note.textContent = done ? (have.size ? TB.feedEnd : TB.feedEmpty) : "";
    } catch {
      note.textContent = TB.failed;
      note.classList.add("err");
    } finally {
      loading = false;
    }
    if (!done && list.scrollHeight <= list.clientHeight + 40) load(); // page didn't fill the screen yet
  };
  list.addEventListener("scroll", () => {
    if (list.scrollTop + list.clientHeight > list.scrollHeight - 120) load();
  });
  load();
}

export function closeFeed() {
  const paper = feed;
  if (!paper) return;
  feed = null;
  leave(paper);
}

// ---- polling ----------------------------------------------------------------------------
async function poll() {
  if (!ENDPOINT) return;
  try {
    const first = host.state.seen === 0; // brand-new pet: just the latest front page
    const res = await fetch(`${ENDPOINT}/posts?after=${host.state.seen}&limit=${first ? 1 : BB.maxBacklog}`, { cache: "no-store" });
    if (!res.ok) return;
    const { posts } = (await res.json()) as { posts: Post[] };
    if (!posts.length) return;
    queue.push(...posts.filter((p) => p.id > host.state.seen));
    queue.splice(0, Math.max(0, queue.length - BB.maxBacklog)); // been away: only the latest few
    host.state.seen = Math.max(host.state.seen, ...posts.map((p) => p.id));
    host.save();
  } catch (e) {
    console.warn("board poll failed", e); // offline: try again next time
  }
  checkVotes();
}

/** Did your headlines get votes since the pet last told you? One line for all of them. */
async function checkVotes() {
  const mine = host.state.mine;
  if (!Object.keys(mine).length || !host.canTalk()) return; // snoozing: the news waits
  try {
    const res = await fetch(`${ENDPOINT}/mine?author=${host.state.id}`, { cache: "no-store" });
    if (!res.ok) return;
    const { posts } = (await res.json()) as { posts: { id: number; votes: number }[] };
    let gained = 0, total = 0, headlines = 0;
    // merge rather than replace: a headline posted while this was on its way isn't in the answer yet
    const next: Record<string, number> = { ...host.state.mine };
    for (const p of posts) {
      const before = next[p.id] ?? p.votes;
      if (p.votes > before) (gained += p.votes - before), (total = p.votes), headlines++;
      next[p.id] = p.votes;
    }
    if (!posts.length) return;
    // keep the latest 50 (the server answers about those)
    const keep = Object.keys(next).map(Number).sort((a, b) => b - a).slice(0, 50);
    host.state.mine = Object.fromEntries(keep.map((id) => [id, next[id]]));
    host.save();
    if (!gained) return;
    host.notify(
      headlines > 1 ? fmt(TB.votesMany, { n: gained }) : gained === 1 ? fmt(TB.voteOne, { total }) : fmt(TB.votesOne, { n: gained, total }),
    );
  } catch (e) {
    console.warn("vote check failed", e);
  }
}

export function startBoard(h: BoardHost) {
  host = h;
  injectStyles();
  injectDragStyles();
  setTimeout(poll, 3000);
  setInterval(poll, BB.pollSec * 1000);
}

/**
 * Called every frame with the point just above the pet's head. `visible` = false while the pet is
 * away (snoozing, between portals) or being carried: the paper hides and its timer pauses.
 */
export function stepBoard(dt: number, x: number, headY: number, visible: boolean) {
  anchor = { x, y: headY, visible };
  if (showing) {
    if (showing.el.classList.contains("dragging")) return; // being pulled off the pet: the drag moves it
    showing.el.style.visibility = visible ? "visible" : "hidden";
    place(showing.el);
    if (visible && !showing.el.matches(":hover")) showing.left -= dt; // hovering keeps it up
    showing.el.style.setProperty("--left", String(Math.max(0, showing.left / BB.showSec)));
    if (showing.left <= 0) hidePost();
  } else if (visible && !composer && !feed && queue.length && performance.now() >= nextShowAt) {
    show(queue.shift()!);
  }
}

/** Is the window point over a paper, the composer or the full edition (so the overlay should take the mouse)? */
export function overBoard(x: number, y: number) {
  for (const e of [composer, feed, showing?.el, ...detached]) {
    if (!e || e.style.visibility === "hidden") continue;
    const r = e.getBoundingClientRect();
    const m = 8; // the close badge hangs off the corner
    if (x >= r.left - m && x <= r.right + m && y >= r.top - m && y <= r.bottom + m) return true;
  }
  return false;
}

export const boardBusy = () => composer !== null || feed !== null;
export const boardActive = () => composer !== null || feed !== null || showing !== null || detached.size > 0;
