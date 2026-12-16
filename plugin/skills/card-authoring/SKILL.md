---
name: card-authoring
description: How to write a ZimmoCanvas card - a small live piece of HTML on a canvas (a chart, a form, a finding with detail behind tabs, a little tool) - from making it and placing it to state, styling, building it responsive, controls and behaving well among many cards. Read before you make or change a card.
---

# Writing a card

A card is a small piece of HTML that runs live on a canvas: a chart, a form, a finding with its
detail behind a tab, a little tool. It lives in its own folder and reaches the deck only through
the bridge. Read beside this:

- The **bridge** skill (`.zc/skills/bridge/SKILL.md`): the bridge a card is handed, every member, and card.json.
- The **api** skill (`.zc/skills/api/SKILL.md`): every call `bridge.call` can make.
- The **canvas-items** skill (`.zc/skills/canvas-items/SKILL.md`): the canvas items, for placing the card.

## Make it

1. `card_create { title, size? }` makes `cards/<name>/` with `card.json` and a first `index.html`.
   The title is the finding, said as a sentence. The answer names the folder.
2. Write `cards/<name>/index.html` with your own file tools. Split code into `card.js`, `card.css`,
   `data.json` beside it when it grows, and list every part in card.json's `files`.
3. Place it: `canvas_insert { canvas, item: { type: "card", url: "#card/<name>", x, y, width, height } }`.
   Read the canvas first (depth 1) to find empty room.
4. Look at it: `picture_get { url: "#card/<name>", width }` gives you the picture of the card as it
   draws, with `contents`, the size of what is in it, and a `note` when that does not fit. Fix what is
   cut off or crowded, and what the note says.

Look **before** you place it when you can: from then on the core knows how tall the card is, so
`canvas_insert` gives it that height whatever `height` you guessed, and its answer says it. Place
what goes under it by the height answered.

Every save of a part refreshes the card where it is placed, with its state kept: no reload, no
re-insert. A change to css only restyles it in place. If the new code fails to start, the person
sees the error over the last good drawing and can go back a version.

## What index.html holds

```html
<title>Seats sold passed last year's total in March</title>
<style>
  .doc { padding: 24px; font-size: 17px; }
  .big { font-size: 48px; font-weight: 650; color: var(--z-accent); }
  @container card (width < 360px) {
    .doc { padding: 14px; }
    .big { font-size: 32px; }
  }
</style>
<div class="doc">
  <h1>Seats sold passed last year's total in March</h1>
  <p class="big" id="seats">0</p>
  <button id="add">Add a seat</button>
</div>
<script type="module">
  export default function (zimmo) {
    const seats = zimmo.root.getElementById("seats");
    const show = () => (seats.textContent = String(zimmo.state.get("seats") ?? 0));
    show();
    zimmo.root.getElementById("add").addEventListener("click", () => zimmo.state.set("seats", (zimmo.state.get("seats") ?? 0) + 1), { signal: zimmo.signal });
    zimmo.on("state", show);
  }
</script>
```

- **`<title>`** is the card's title unless it exposes another.
- **Markup** sits in a shadow root. Find elements through `zimmo.root`, never `document`.
- **Scripts** are `<script type="module">` blocks whose default export takes the bridge. Plain
  scripts do not run. A module may return a function: it runs when the card is taken down.
- **Libraries** import by bare name: `import * as d3 from "d3"`, and likewise `three`,
  `three/addons/…`, `gsap`, `chart.js`. Your own files import by relative path.
- **Addresses** written in HTML and CSS (`src`, `href`, `url()`) are made whole against the card's
  folder, and `#asset/<project>/<path>` works there too. An address set from a script needs
  `zimmo.file("data.json")`.
- **JSX parts** (`.jsx`) are turned into JavaScript for you, against the kit's `h` and `Fragment`,
  which make real DOM elements: no framework needed.

## How it looks

- Your rules always win over the base styles, whatever their specificity (`.doc { padding: 0 }`
  is enough).
- Use the tokens so it reads in light and dark: `--z-ink`, `--z-muted`, `--z-faint`, `--z-paper`,
  `--z-raised`, `--z-line`, `--z-accent`, `--z-green`, `--z-amber`, `--z-red`, `--z-font`,
  `--z-mono`. Old Decks names (`--b-fg`, `--b-muted`, `--b-bg`, `--b-border`, `--b-accent`…) work too.
  The host carries `data-theme="light" | "dark"` for anything else.
- A card's accent (`--z-accent`, with `--z-accent-soft` and `--z-on-accent`) is yours to choose in
  card.json: `"accent": "#rrggbb"`, a colour that suits what the card is about (shades for light and
  dark are worked out from it), or `"accent": "app"` to follow the colour the person chose in Settings.
  Left out, it is the theme's own blue, with ink as the second colour. The person's colour is also
  in `zimmo.view.accent` ("#rrggbb" or null) for anything else.
- **The outer corners are the card item's.** On a canvas a card sits in a box that clips what is
  inside, rounded by its card item's `cornerRadius` (12 when it sets none), on a white or dark
  ground from the theme. Fill to the edges (`.doc { padding: 0 }`, a full-bleed `<svg>` with a
  plain `<rect>`) and never draw a rounded outer background of your own inside it, or two corners
  show. To change the corners, set the item's `cornerRadius` in `canvas_insert` or `canvas_update`
  (`0` for square, `28` for soft). When the card should also look rounded on its own, in a window
  or opened alone, round its outermost element by the same radius as its item, so the two match.
- Write sentence case, plain words, and say what every number is in.

## Built to be responsive

Every card must work at any size, not only the size in its card.json. The same card is placed
small on one canvas and large on another, resized by the person, opened in a window from 280 by
180 up to the whole screen, and shown on a phone, where a window fills the screen.

- **Size to the card, not the screen.** The card's content sits in a container named `card`
  (its width) inside one named `card-box` (its width and height). Adapt with
  `@container card (width < 600px) { … }`, never `@media`, which reads the browser window's size.
  `cqw`, `cqh` and `cqi` are the card's own units.
- **Flow, don't pin.** Lay out with flex and grid that wrap (`repeat(auto-fit, minmax(160px, 1fr))`),
  give widths in `%`, `fr` or `min()`, and never set a fixed pixel width on the whole card. A row of
  columns stacks into one column when narrow; tabs stay tabs, a side panel moves below.
- **Type and space scale.** `clamp(15px, 2.4cqi, 20px)` for body text and `clamp()` for padding
  keep it readable small and calm large. Nothing below 14 px at any size.
- **Measure the card's own size, never its size on screen.** The canvas zooms a whole card with
  one transform, so `getBoundingClientRect()` inside a card gives its size times the zoom, and a
  layout worked out from it shrinks or grows twice and stays wrong after the next zoom (a
  ResizeObserver does not fire on zoom). Read `zimmo.view.width` and `zimmo.view.height`, or an
  element's `clientWidth` and `clientHeight`, which do not change with zoom. A deck of slides
  drawn at 1280 by 720 fits the card with `scale(Math.min(zimmo.view.width / 1280, zimmo.view.height / 720))`,
  worked out again on `zimmo.on("view", …)`.
- **Charts and canvases** redraw at the size they are given: read `zimmo.view.width` and
  `zimmo.view.height` and redraw on `zimmo.on("view", (view, changed) => …)` when `width` or
  `height` is in `changed`. Draw at `devicePixelRatio` so it stays sharp when zoomed.
- **Touch.** Buttons and controls at least 40 px tall; nothing that only works on hover.
- **Check it** at two sizes. A card's picture is laid out at card.json's `size` (picture_get's
  `width` only scales the picture), so look at it as it is, then set `size` narrower (360 wide, say),
  take `picture_get` again, and set it back.

## Behave well on a canvas full of cards

- **State or not.** What the person chose or typed and would miss goes in `zimmo.state`: it is
  shared by every placement, kept in the card's history, and seen by agents. Everything passing
  (a hover, an open tab) stays in plain variables.
- **Listen for state** with `zimmo.on("state", …)`. A card that never listens is restarted when
  someone else changes its state, which is slower and loses what it held in variables.
- **Heavy things wait for `zimmo.view.active`** (the person selected or opened the card): a 3D
  scene, a video, a big dataset. Show a still and a hint at rest, start on `active`, stop when it
  ends (`zimmo.on("view", (view, changed) => …)`).
- **Animate with `zimmo.frame(draw)`**, which pauses while the card is out of sight, never with
  your own `requestAnimationFrame` loop. Pass `zimmo.signal` to every listener and fetch.
- **A card shows all of itself.** Its box is always as tall as its contents (`grow: true` in
  card.json, which `card_create` writes), and follows them as they change, so choose its
  `width` with care and take any height: the box corrects itself. Nothing in it should scroll: no
  `overflow: auto` and no `max-height` on a list or a table, no fixed height on the whole card.
  When it gets much taller than a screen (about 1,200), say less, use columns or tabs, or make
  two cards.
- **Scrolling is for what cannot be seen whole**: a transcript, a log, a long document, a table of
  hundreds of rows. Then set `"grow": false`, choose the height in `size`, and put what matters first.
- **A slide or anything with a set shape** fills its box (`height: 100cqh` on its outermost element):
  its box then keeps the size you give it.
- **It fits its width.** Contents wider than the card (a table with many columns, a fixed pixel
  width) are drawn smaller until they fit, which makes them hard to read: let them wrap or stack, or
  make the card wider.

## Let others use it

`zimmo.expose({ title?, computed?, controls? })` puts it in the Inspector and in agents' reach:
`computed` values are read with `exposure_read`, and `controls` can be pressed by the person or run
by an agent with `control_run`. Call `exposure.changed()` when a computed value moves. A control
runs in the page showing the card, so `control_run` needs the card open somewhere: on the canvas in
front of the person, or in a window (`window_open { url: "#card/<name>" }`).

```js
const exposure = zimmo.expose({
  computed: () => ({ total: zimmo.state.get("seats") ?? 0 }),
  controls: { reset: { label: "Start over", run: () => zimmo.state.set("seats", 0) } },
});
```

## Following what the person changes

No agent is told when the person changes a card's state, not even the one that made it. To hear it,
follow the state: `state.subscribe { url }` answers the version you start from, and each change the
person makes then comes to you as deltas (each changed key, before and after, never the whole
state), one message for what changed within three seconds; `state.unsubscribe { url }` stops it.
Add `full: true` to be answered the whole state too.

Or catch up when you choose: `state.read { url }` is the whole state now, `state.read { url, at }`
the whole state as it stood at a version or a time (milliseconds), and `state.read { url, since,
until? }` the deltas between two points, oldest first.
