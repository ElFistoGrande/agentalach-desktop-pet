# Agentalach for Windows

Agentalach is a desktop pet that lives above the Windows taskbar. Click to pet it, drag to move it, or right-click to open the action menu. The rest of the transparent overlay passes clicks through to the apps underneath.

## Install or update

[Download the latest Windows x64 ZIP](https://github.com/ElFistoGrande/agentalach-desktop-pet/releases/latest/download/Agentalach-Windows-x64.zip). Quit any running copy from its notification-area icon, extract the ZIP, and run the setup executable. Launch **Agentalach** from the Start menu. Your pet’s progress is stored in `%APPDATA%\dev.local.desktop-pet`.

Version 0.3.16 and later check the original IBLabs release feed, download the matching signed Windows installer when available, and save progress before restarting at an idle moment. Use **Check for Updates** in the notification-area menu to update immediately. Install this version manually once if upgrading from 0.3.14.

## Develop on Windows

Install Node.js 24, stable Rust with the MSVC toolchain, Microsoft C++ Build Tools with the **Desktop development with C++** workload, and the WebView2 Runtime. From the repository root, run:

```powershell
npm ci
npm run tauri dev
```

To build the installer, run `npm run tauri build`. The setup executable is written to `src-tauri/target/release/bundle/nsis/`.

## Playing

Drag it to
move it somewhere out of the way: it stays there (saved) and only wanders
`wanderRadiusPx` around that spot.
Let go while still moving and you throw it: it flies on, lands a bit lower than where you let go
(with a little squash and stretch), and skids to a stop. Thrown off the screen, it drops back in
through a portal. Tuning: `behavior.throw` in `data/balance.json`.
While you hold it, a portal opens nearby: drop it in (aim the shadow at the portal)
and it falls out of a second portal somewhere else on screen. Portal colors live in
the theme (`portal`), sizes and timings in `data/balance.json` (`portal`). Use the
tray menu to see stats, refill needs, give the pet a new random name (from `names` in the theme;
words: `renameAction` / `renamed`), or quit.

With more than one display connected, the tray menu gets a "Show on Screen" submenu: the pet lives on
one screen at a time (the main one by default; the choice is kept in `screen.txt` next to the save).
The pet uses the selected monitor’s work area to stand above the Windows taskbar.

## Folder layout

```
data/balance.json        all numbers: drain time, income rate, care bonus, costs, cooldowns, behavior weights
themes/<name>/theme.json all theme content: names, colors, animations, flavor text
src/
  config.ts   loads the theme + balance packs (generic types only)
  sim.ts      pure game logic: closed-form time advance, refill, petting, state choice
  save.ts     load/save + saveVersion migrations
  render.ts   draws the pet, HUD and speech bubble from theme animation frames
  main.ts     wiring: 1 Hz logic tick, low-fps render loop, hover click-through, tray, offline summary
src-tauri/src/lib.rs     overlay window, tray menu, save-file I/O (no game or theme knowledge)
```

The code only knows generic IDs: needs `need_a`/`need_b`/`need_c`, states
`idle walk sleep eat happy sulk`, and whatever animation IDs the theme defines.
Every visible word, color and animation comes from the theme.

### How it works

- **Needs** each drain linearly from 1 to 0 over `needs.drainHours`.
- **Income** = `baseRatePerMin × (1 + averageNeed × careBonus)`. Because needs drain
  linearly, `sim.advance(dt)` integrates this exactly. The same function handles a
  1-second tick, a laptop sleep, or a week offline.
- **Offline:** the save stores `lastSeen`. On launch the elapsed time goes through
  `advance()` once, and a "while you were away" bubble appears.
- **Behavior:** every few seconds the pet picks a state. If a need is below
  `lowThreshold`, the pet usually reacts to it using `lowNeedState` (e.g. low
  `need_b` → `sleep`). Otherwise it picks by `contentWeights`.
- **Click-through:** the window ignores the mouse until the cursor is over the
  pet (checked every 50 ms), then it accepts clicks.
- **Save:** `%APPDATA%\dev.local.desktop-pet\save.json`.
  Dev builds (`npm run tauri dev`) use `save-dev.json` in the same folder instead, so you can
  run the dev pet next to the installed one without them overwriting each other's save.
  The game autosaves and also saves on refill and quit. To change the save format,
  bump `save.version` in `balance.json` and add a step to `migrations` in `src/save.ts`.

## Token toss (minigame)

A token appears somewhere on screen (right-click the pet → first pie-menu slot, or tray menu → "Toss a token"). Press on it, pull back
like a slingshot (a dashed arc previews the throw) and let go. If the arc passes close to the pet,
or a bit above it, the pet times a leap to catch it mid-air, then flashes orange, smiles and eats it: each need rises by `toss.catchBoost` and the player earns `toss.catchCoins` (1), shown as a gold "+1" floating up (`particles.coin` in the theme). Three
tries per token. Look: `token` / `toss` in the theme; physics and tolerances: `toss` in `balance.json`.

Catches in a row build a combo: the Nth catch in a row pays `catchCoins` × N (capped at `toss.combo.maxMultiplier`, 5), with a
"×N combo!" popping up over the "+N". While a combo is live, the waiting token wears a "×N combo" badge showing what the next
catch pays, with a ring that drains over `toss.combo.windowSec` (30s; paused while a toss is in the air). A miss or running out
the clock ends it ("combo ✕"). Look: `toss.combo` and `particles.combo` / `particles.comboBreak` in the theme.

## Signed saves

The save file is `{"save": "<game JSON>", "sig": "<HMAC-SHA256>"}`, signed and checked by the Rust side
(`sign_save` / `check_save` in `lib.rs`). A save with a bad or missing signature counts as edited by hand:
the pet keeps its position and board state, starts its progression over and says `text.saveTampered`.
Unsigned saves from before signing (save versions 1–4) are accepted once, with coins capped at
`save.legacyMaxCoins`. The key comes from `PET_SAVE_KEY` at build time (64 hex chars; the CI secret
of the same name — local copy in `~/.tauri/pet-save-key`); without it builds use a public dev key.
Changing the key invalidates every existing save. It's stored in the binary as two XOR halves, which
only keeps it out of `strings`: anyone with a disassembler or debugger can still recover it, edit the
coins and re-sign. This stops casual edits, not determined cheaters.

## Pie menu

Hold right-click on the pet: 7 slots fan out around it. Move onto a slot and release to pick it;
releasing on an empty (dashed) slot does nothing. Or just right-click without moving: the menu stays open, click a slot to pick it, anywhere else or Esc to close. Slot actions are generic IDs in
`balance.json` (`menu.items`: `"toss"` in slot 1, `"board"` in slot 2, `"refill"` (feed & pamper, same as the tray item) in slot 3, `"feed"` (read the whole הפשקביל) in slot 4, `"shop"` in slot 5, `"shortcut:0"` / `"shortcut:1"` in slots 6–7); colors are `menu` in the theme.

### Shortcuts

Use the last two slots to lock Windows, capture a screen region, open a website, or launch an app from the Start menu. Select an empty slot to set it up. Alt-click an assigned slot to change or remove it. The native handlers live in `src-tauri/src/windows_shell.rs`.

### Keyboard shortcuts

Any pie-menu item can get a system-wide hotkey (works while another app is in front): Alt-click the slot.
For a shortcut slot the picker has a "Keyboard shortcut" box; for the pet's own items (toss, board, shop,
…) a small panel opens with just that box. Click it and press the combo (it needs Win, Ctrl or Alt, or an
F-key); Backspace or Clear removes it. A combo another slot had moves to this one; one another app owns is
refused. The menu label shows the combo. Pet actions are skipped while the pet is snoozing or between
portals; launch/lock/screenshot shortcuts always run. Saved as `hotkeys` (action id → accelerator, save
v8); registered with `tauri-plugin-global-shortcut` (`hotkeys.ts`). Words: `text.hotkeys`.

## Shop (המכולת)

The shopping-bag slot opens a little storefront above the pet: tabs per slot (colors, hats,
glasses, neck) and a grid of cards, each showing the pet wearing that item over what it already wears.
Hovering a card tries it on the real pet too. Click a priced card to buy it with coins (it's worn right
away); click an owned card to wear it; click a worn glasses/neck item to take it off. Skins and hats
always have one worn (the free "קלאסי" / "המגבעת" are the defaults). It opens above the pet and stays put (drag it anywhere by its header or edges); the × in its corner (or Esc) closes it.
Bought and worn items live in the save (`shop`).
The catalog is `shop.items` in the theme: each item has a `slot` (from `shop.slots`) and a `name`, plus
skin colors (`body`, `face`, `cheeks`; other animations keep their shading relative to idle) and/or
`parts` drawn on the pet (same primitives as `pet.parts`, plus `poly` and half-`ellipse` arcs via `a0`/`a1`).
`hides` removes theme parts by `group` (the default hat parts are `"group": "hat"`); parts in a
`faceLayer` slot move with the eyes. Prices (0 = free, owned from the start) and panel size: `shop` in
`balance.json`; words: `text.shop`. Debug builds have a "+100 coins" item in the tray's Dev menu.

## Message board (הפשקביל)

Anyone can post a one-line headline to a board that every pet reads. Hold right-click on the pet →
newspaper slot (slot 2) opens a blank front page above the pet: type the headline, optionally sign it
(the name is remembered), Enter to send. Posting costs `board.postCost` currency (shown as the
paper's price), charged only once the post is accepted; the send button dims when you can't afford it.
This is enforced by the pet, not the server. Every pet polls the board (`board.pollSec`) and spins each
new post in as a miniature front page of *הפשקביל* floating above the pet for `board.showSec`
(hover to keep it up; the "סגירה" button closes it early and fills up as its time runs out). Drag a paper
off the pet to detach it: it stays where you drop it (no timer, visible while the pet is away) until
you close it, and the next headline can pop up above the pet meanwhile. A pet that was away only shows the latest `board.maxBacklog`;
a brand-new pet shows just the current headline. Posts under `board.breakingMin` old get a "מבזק" stamp.
The stacked-papers slot opens the whole paper: a phone-shaped (`board.feedWidthPx` ×
`board.feedAspect`) scrolling edition with every post on the board, newest first, loading older
issues `board.feedPage` at a time as you scroll. The composer and the full edition open above the pet and stay put (they don't follow it; drag them anywhere by the masthead or edges; dragged panels get the pet's white border and pop up on the pet's spring, sized by `panelDrag` in `balance.json`); the × badge on the corner (or Esc) closes them.
Look: `board` in the theme; words: `text.board`; numbers and the server URL: `board` in `balance.json`.

**Upvotes.** Every headline has a ▲ with its count: a column beside it in the full edition, a "להצביע"
pill next to "סגירה" on the paper that pops up (with a "כתוב" button that opens the composer, disabled on your own headlines). One vote per pet, no taking it back, and not on your own
headlines (those show the count only). Each pet has a random id in its save (`board.id`, never shown);
it signs the pet's votes and its own headlines. On every poll the pet asks `/mine` for the vote counts of
its headlines and, if they went up, says so (one line for all of them; waits while it's snoozing). The
server allows `VOTES_PER_MIN` votes per IP per minute. Only headlines posted from v0.3.9 on are tied to
their author.

The board lives in `server/`, a Cloudflare Worker + D1 (SQLite):

```powershell
cd server
npm ci
npx wrangler login
npx wrangler d1 create hapashkevil-board   # paste the database_id into wrangler.toml
npm run db:remote                          # create the tables
npx wrangler secret put ADMIN_TOKEN        # for deleting posts
npm run deploy                             # prints https://hapashkevil-board.<you>.workers.dev
```

Put that URL in `board.endpoint` in `data/balance.json` and ship a release. The server trims posts to
120 characters (names 20), strips control/bidi-override characters, and allows one post per IP per
minute (`[vars]` in `wrangler.toml`). Take a post down with
`curl.exe -X DELETE <url>/posts/<id> -H "Authorization: Bearer <ADMIN_TOKEN>"`.

An existing database gets new columns/tables from `server/migrations/` (once each, before deploying
the worker that needs them): `npm run migrate:remote` adds upvotes (`0001_votes.sql`). Deploy the
worker before releasing a pet that uses it.

For local board testing, run `npm run db:local` and `npm run dev` from the `server` folder. In a second PowerShell window at the repository root, set `$env:VITE_BOARD_URL = 'http://localhost:8787'` and run `npm run tauri dev`. A git-ignored `server/.dev.vars` can override worker settings during development.

## Listening to music

While sound is playing, the pet now and then puts on headphones and bobs along with its eyes closed,
notes floating up (the `listen` state: animation `groove` in the theme, whose `parts` are the headphones;
notes are the `note` / `note2` particles). The pet checks Windows every `music.pollSec` whether anything is
playing on the default output device using the Windows audio output meter. That can't tell music from a
video or a call, so sound has to keep going for `music.minPlayingSec` first. Then, whenever the pet
picks its next behavior, it listens (whatever its needs, unless one is under `music.unlessNeedBelow`) with chance `music.chance` for `music.listenSec`, and not again
for `music.cooldownSec` after that. It stops when the sound stops. Numbers: `music` in `balance.json`.

## Snooze portal

While you drag the pet, a red portal opens in the bottom-right corner with three notches above it
(1h lowest, then 30m, 15m on top). Snap the pet to a notch and let go: it falls in and is
gone until the snooze ends, then drops back out of a portal above its old spot. The wake-up time
is saved, so it survives quitting. Durations and layout: `snooze` in `balance.json`; look and notch
labels: `snoozePortal` and `text.snoozeNotches` in the theme.

## Creating a new theme

1. Copy `themes/default` to `themes/<your-theme>`.
2. Edit `theme.json`:
   - `names`: `first` and `last` lists; every new pet is named a random "first last" (saved as `name`; older saves get one on upgrade). The stats panel widens to fit it.
   - `pet`: fallback name, size (px), accent `outline` color, `shadow`, and `headroom` (space above the body for hats).
     `grabAnchor` is the point the cursor holds when you carry the pet (same units as `parts`).
     `hoverOutline: { color, width }` draws a border around the pet while you hover it.
     - `body`: `shape` (`dome` | `ellipse`), `height` (relative to width), optional `stroke` color.
     - `face`: color, line width, `eyes`/`mouth`/`cheeks` positions and sizes.
     - `parts`: decorations drawn in list order, made of `ellipse`, `rect` and `ring` primitives.
       Use `repeat` + `step` to stack copies. Coordinates are in units of pet size:
       `x` from the center, `y` down from the top of the body (negative = above the head).
       The default theme draws its hat and side curls this way.
   - `currency`: display name, short suffix and color.
   - `needs`: a display name and bar color for each of `need_a`, `need_b` and `need_c`.
   - `states`: map each state (`idle`, `walk`, `sleep`, `eat`, `happy`, `sulk`) to an animation ID.
   - `animations`: for each ID, set `fps`, `body` color, `frames` and optionally `loop: false`
     (play once and hold the last frame, for one-shot reactions).
     Set `hang: true` for carried animations: the body then hangs from `grabAnchor`
     (stretch pulls the feet down and `tilt` swings around the anchor).
     Add `outline: { color, width }` to draw a border around the whole pet (used while lifted; white by default, `portal.outline` / `snoozePortal.outline` while it's over that portal's drop zone). Each frame can set
     `sx`/`sy` (squash and stretch), `dy` (hop), `tilt` (radians),
     `eyes` (`open` | `closed` | `happy` | `sad`), `mouth` (`smile` | `frown` | `open` | `flat`) and an optional `glyph` (text or emoji next to the pet).
   - `text`: flavor lines and templates. `{placeholders}` are filled in by the code.
     Keep the placeholder names.
3. Run with the theme:

   ```powershell
   $env:PET_THEME = 'your-theme'
   npm run tauri dev
   ```

   You can also replace the contents of `themes/default`. No code changes are needed.

To rebalance the game, edit `data/balance.json`.

## Releasing a new version

The **Upstream Windows release** workflow checks the latest stable release of [the original project](https://github.com/IBLabs/agentalach-desktop-pet/releases) every six hours and on manual dispatch. It integrates that tag with the Windows port, builds and installs the candidate on Windows, and publishes a version-bound signature, update manifest, setup executable, and installer ZIP. Upstream changes that conflict with Windows code require a porting commit before publication. The app verifies the signature with the public key embedded in the installed executable. Keep the existing Windows signing key when publishing future versions.

If the save format changes, add a migration in `src/save.ts`.

## Dev notes

- Setting `$env:PET_DEV_POPUP_MENU = '1'` before `npm run tauri dev` opens the tray menu automatically
  4 seconds after launch, so you can screenshot it without clicking.
- Dev menu → "Start Over on Next Launch" (a checkmark) arms a reset: nothing happens now, but the next
  launch moves `save-dev.json` aside to `save-dev-before-start-over-<time>.json` and starts as a very
  first launch (entry screen, new pet). Only the dev save; click again to disarm.
- To test offline progress, quit the app, subtract some time from `lastSeen` in
  the save file, and launch again.
