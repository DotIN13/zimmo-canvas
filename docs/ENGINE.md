# The engine: the drawing half and its face in the page

The engine (spec 6) owns a canvas's document, lays it out, shapes its text, draws it, and tells
the page where its cards and apps go. This file covers the drawing crates, the face in the page
(`crates/zimmo-engine/web`, `src/stage`) and the face in the core (`shot`). The editor
(`crates/zimmo-engine/edit`) has its own file, `docs/EDITOR.md`.

## The crates

```
crates/zimmo-engine/
  doc      the canvas's document as the drawing reads it: items by id, each with its parent and a
           fractional place among its siblings; every edit a Change; a place by index (edits.rs)
  scene    what is where: pen's layout (flex and absolute), instances expanded, every item's box,
           a spatial index, picking; hosts (hosts.rs); links as arrows and chips, and which href a
           point is on (links.rs); the arrow router (arrows.rs)
  text     words set with parley in the font files given, measured, and cut into a glyph texture at
           the exact pixel size; lines, and the boxes of marked words
  paint    the draw list, the painter that writes it (painter.rs, with hosts.rs and links.rs), the
           editor's overlay (overlay.rs), the engine's colours (look.rs), the tile grid (tiles.rs)
  render   what every backend shares: batching, the paint and clip table, the one shader
  gpu      the draw list run on wgpu: WebGPU or WebGL 2 in a browser, Metal for the tests
  web      the face in the page (spec C.1): Canvas (the page's half) and TilePainter (the worker's),
           as plain Rust, with thin wasm bindings over both
  shot     the face in the core (spec C.3): a picture of a canvas or of one item, as PNG or WebP
  edit     the editor (another builder's): input in, an Outcome out
```

A lower crate never knows a higher one: `doc` ← `scene` ← `text` ← `paint` ← `render` ← `gpu`,
with `web` and `shot` on top. Only `web` knows the history (`zimmo-history`) and the editor.

## What pen is here

The document is pen.dev 2.26 with the spec's two additions (section 7, B.1).

- **Hosts.** A `card` item (`url: "#card/<name>"`, or a path under `cards/`) and pen's `browser`
  item whose url names an app (`#app/<name>`, `apps/<name>/`) are hosts: laid out, picked, and
  drawn as their frame, with the picture `setPicture` gave inside it or, until there is one, their
  paper and a title made from the url. The frame is the item's own `cornerRadius` (12 when unset),
  `stroke`, `strokeWidth` (the canvas's one-pixel line outside the edge when there is no stroke)
  and `effect`. A `card` whose url is `#canvas/<name>` is a portal, which holds no picture (below).
- **Links.** `links: [{ href, label?, show? }]` on any item. An href that is an item's id on this
  canvas, or `#item/<this canvas>/<id>`, is an arrow from the nearest side of one item to the
  nearest side of the other, routed again at every layout so it follows both, with its label on the
  middle of its line. Any other href is a chip straddling the item's top edge, in from its right
  corner. `show: "chip"` makes a chip of a link to an item; `show: "none"` draws nothing.
- **The `link` item**: a chip standing on its own, as big as its words.
- **Linked words**: `[words](href)` in a text's content is its words, in the accent and
  underlined. Everything else in a text is kept as written.
- **Broken links**: an href named in `setBroken`, and an `#item/<this canvas>/<id>` whose item is
  gone, is drawn dashed and red, as a chip, an arrow, a `link` item or words.
- `Scene::href_at(x, y, slop, measure)` answers which href a canvas point is on (a chip, an arrow's
  line or label, a `link` item, linked words), which is how the editor follows links.

## How a frame is made

The page has two canvases (`EngineParts`): `drawing`, under the cards, and `overlays`, over them.
`Engine.frame(now)` is called once per animation frame with `requestAnimationFrame`'s time.

1. What is moving moves: a thrown pan coasts, a glide to a search's match goes on, and a zoom is
   said to be at rest 150 ms after it last changed (`rules/devices.json`, "camera").
2. The worker is told where the page looks, if that changed.
3. If nothing changed since the last frame, nothing is drawn (`drew: false`).
4. The host table is placed (below).
5. The drawing canvas: the canvas's ground; the tiles, laid on whole device pixels; each host's
   picture in its box, and each portal's boxes (below); and whatever a drag has lifted, painted
   now, with the arrows joined to it.
6. The overlays canvas: the places a search found, what the editor asks for (`Editor::overlay`),
   and the agents at work (`setPresence`). Outlines are square: one pixel on hover, one and a half
   when selected, small square handles, no rounded corners, glow or shadow.
7. `moving` is true while the camera is still moving, or tiles or a put-down item are still to
   come: the shell keeps asking for frames. When a tile arrives while the shell is at rest, the
   engine asks for one frame of its own.
8. `whole` is true when every tile the view needs is held at the scale the engine wants there
   (the exact scale at rest, the power of two under the zoom while it moves) and so is laid down:
   nothing the view shows waits on the worker. Tiles of another level stretched to stand in do
   not count. It is false from the engine's start until the first tiles have come, and again
   after a jump or a zoom until those tiles have. A canvas with nothing on it is whole at once.

The least and the greatest zoom are the rules' (`rules/devices.json`, "camera": 0.02 and 8).
`setZoomRange(min, max)` gives one engine another range, null for the rule: the wheel, a pinch of
the trackpad or of two fingers, the zoom commands and `setCamera` are all held to it, and the
camera is brought within it at once.

Text is crisp at any zoom because glyphs are cut at the exact pixel size they land at. While a
zoom moves, tiles are painted at the power of two under the zoom and stretched; at rest they are
painted at the exact scale, and the new level is shown in one frame once it covers the window.

## The tile worker

One wasm module runs twice: `Engine` on the page and `TilePainter` in a worker
(`src/stage/tiles.worker.ts`), which holds the same document and paints it as 512-pixel
tiles on its own device, the same API as the page's. The page compiles the wasm once and hands the
compiled module to the worker.

- The page's engine writes **notes** for the worker (`Engine.takeNotes`, carried by `engine.ts`):
  the whole document (first, on a theme change, or when asked), each batch of changes with its
  number, the camera, what a drag has lifted, the muted text and the broken hrefs, and the tiles
  the page let go of. A note out of turn makes the worker ask for the whole document.
- The worker paints the window's own tiles first, the middle first, then half a tile round it,
  then the whole canvas small (the overview a zoom out shows first). A change paints again only
  the tiles it reaches. Each tile is handed to the page as an `ImageBitmap`, which the page copies
  into a texture.
- What a drag lifts is left out of the tiles and drawn live by the page. When it is put down, the
  page goes on drawing it until the worker says its tiles are painted with it again.
- The worker fetches and decodes the pictures image fills name (`addresses.ts` says from where),
  so no image is decoded on the page's thread, and gives the page its own copy.
- `Engine.picture(url, width, height)` is painted by the worker as tiles and joined on a 2D
  canvas: `#canvas/<this canvas>` on its ground, `#item/<this canvas>/<id>` on nothing.

WebGPU is used where the browser has an adapter, else WebGL 2 (`backend.ts`). The two builds are
separate files so a browser with WebGPU never downloads the GL half. One WebGPU device draws both
of the page's canvases; under WebGL 2 the overlays have a device of their own.

## How hosts are decided

`hosts()` is a `Float32Array` view on wasm memory, 12 numbers a host, in paint order:
`[id, state, a, b, c, d, tx, ty, width, height, zIndex, _]`. `matrix(a, b, c, d, tx, ty)` places an
element `width` by `height` CSS pixels (the item's size in canvas units) with its top-left at the
origin; the zoom and the item's turn are in the matrix. `hostInfo()` says which item, kind and url
each id stands for, and a `hostsChanged` event says to read it again. A host keeps its number
while its item lives.

The engine decides the state each frame (`web/src/hosts.rs`):

| State | When |
|---|---|
| 0 far | not mounted: away from the view, a card drawn too small to read, or put out by the limits; a portal, always |
| 1 near | mounted, off the screen |
| 2 shown | mounted, on the screen |
| 3 active | selected, or entered; wherever it is |

A host is mounted when its box comes within half a screen of the view on any side, and stays mounted
until it is more than one screen away. At most 40 cards and 6 apps are mounted: past that, the
ones seen on screen longest ago go first, and an active one never does. A card is mounted when it
is drawn at 0.4 of its own size or more and let go under 0.3, unless the person went into it or
the page said it has no picture. An app is not started under 0.4 either, unless it is selected or has
no picture, and one that runs is never let go for its size. The six figures are read from `rules/devices.json`, under
"hosts". The engine draws the
picture of every host that has one, whatever its state, under the page's own element, so a host
the shell has not woken yet is never an empty box.

## Portals (spec 3.16, 7.6, B.3, C.7)

A `card` item whose url is `#canvas/<name>` is a portal: a tile on Home. It is drawn as its frame
with that canvas's own ground (the scheme's desk colour, `Look::desk`) above a foot 36 units tall,
which holds its title and, at the right and quieter, what else the page said of it
(`setCaption(url, { title, detail })`: the shell writes "Changed 2 hours ago", the engine only
draws it). Without a caption the title is made from the url. A portal under 90 units tall has no
foot. `hostInfo()` says kind `"portal"`; a portal is never mounted, so its state is always 0. A
portal shows no picture: `setPicture` for a `#canvas/` url keeps nothing.

On the ground are the canvas's items as coloured boxes, from the outline the page gives
(`setOutline("#canvas/<name>", { window, boxes })`, null to take it away; `paint/src/outline.rs`).
The window is laid whole, as large as fits, in the middle of the tile's box without its foot:

```
area   = the tile's width by its height less its foot (36, or 0 under 90 tall)
scale  = the lesser of area width / window width and area height / window height
corner = ((area width - window width × scale) / 2, (area height - window height × scale) / 2)
a box  = corner + (x, y) / 65535 × the window's size × scale, sized the same way
```

`portalPlace(url)` answers that corner in the canvas's own units, and the scale, from the same
function the painter lays the boxes by (`outline::place`), so the page can work out the camera on
one canvas that shows the same pixels as a camera on the other. Boxes are drawn in the order
given, cut to the area, in OKLCH turned to sRGB (`outline::oklch_to_srgb`), by the engine's scheme:

| Box | Light | Dark |
|---|---|---|
| with a hue | 0.77 0.12 hue | 0.62 0.12 hue |
| with none | 0.90 0.012 260 | 0.36 0.012 260 |
| a card's or an app's stripe | 0.66 0.15 hue (0.82 0.014 260) | 0.50 0.15 hue (0.44 0.014 260) |
| a grey mark | 0.60 0.02 260 | 0.62 0.02 260 |

A card and an app are their box with a stripe along its top (14% of the box's height, at most
0.7% of the window's width, none on a box under 1.4% of it tall). A text is a grey bar 56% of its
box's height at 55%. A line is grey at 50%: its box filled when thinner than 6 of the tile's units
either way (never under 1.2 screen pixels thick), else its outline 1.2 screen pixels wide. A frame
is a wash of its hue at 25% (none without a hue) and a grey edge at 30%. A note, an image and a
shape are the plain box. Corners are 8% of a box's width, at most 0.5% of the window's width.

The boxes are drawn by the page's half in every frame, over the tiles and at the camera's own
scale (as a host's picture is), so they stay sharp through a zoom into the tile; the tile under
them holds the frame, the ground and the foot. The scheme's colours need no second `setOutline`.

Going in and out is the shell's to decide, from the cameras and `portalPlace`: the engine says
nothing of it. The other canvas is not drawn live inside the tile.

## Icons

`icon` and `icon_font` items whose library is `lucide` (or `feather`) are drawn from
`src/stage/icons/lucide.json`: every lucide icon as SVG path data in a 24 by 24 box, and
lucide's older names for some (`home` is `house`). The file is made by
`node src/stage/icons/vendor.mjs <path to a lucide package>` and kept in the repository
with lucide's notice (`LUCIDE-LICENSE`, ISC). It is not in the wasm and not fetched until a canvas
has an icon: the engine asks for an icon by its key (`library|name|weight`), the worker looks it up
(`icons.ts`) and hands its paths to both halves. An icon is drawn as lines 2 wide with round ends,
in the item's fill (the canvas's ink without one). A name the file lacks, and any other library,
draws nothing. `shot` takes the same paths from its caller (`Ask::icon`).

## Fonts beyond Latin

The engine starts with Inter and JetBrains Mono. It reads the words it draws (`web/src/scripts.rs`)
and says which scripts it has no font file for: `"chinese"`, `"emoji"`. `engine.ts` fetches the
file for each from `public/fonts` (Noto Sans SC 400, 2.5 MB; Noto Color Emoji, 10.7 MB), hands it
to both halves, and everything is laid out and drawn again with it. Emoji are drawn in colour:
the file is the CBDT build, whose pictures go into the glyph texture as they are. Bold Chinese is
the 400 file thickened. Other scripts (Japanese kana, Korean, Arabic and the rest) have no file.

## Text on demand (spec C.6)

`textAt(x, y)` is the text item under a screen point, when its words are at least 6 px on screen.
`textLines(item)` gives its lines from the engine's own layout, with a CSS font and the CSS matrix
that takes them from the item's own space to canvas units (the camera is not in it).
`textBetween`, `textRange` and `find` do the rest. Offsets and lengths count UTF-16 units of the
item's words as drawn (a linked `[words](href)` is its words), as the browser counts in the
elements made from the lines. In browse mode the engine says `textReady` when the pointer comes
to rest on a text item and `textGone` when it leaves. `find` draws its matches on the overlays
canvas; `showMatch(i)` marks one and glides the camera to it when it is not well inside the view.
The engine draws no text selection.

The page's side is `src/stage/text.ts`: `createText(layer, engine)` answers one object the
stage calls (`pointerAt`, `pointerLeft`, `cameraMoved`, `copy`, `clear`, `destroy`). It keeps one
element in the layer that moves by the camera's one transform, and in it, for the item the
pointer has rested on for 60 ms, one see-through element a line, stretched to the engine's width.
A press on a line and a drag makes the items the drag sweeps, in reading order. Copy (its own
listener, and `copy()`) takes the words from the document, a line break between items and none
where a line wrapped. Lines go 2 s after the pointer leaves unless something in them is selected;
at most 400 are made; text under 6 px on screen is not made and is let go when a zoom makes it so.
The figures are the rules' (`rules/devices.json`, "text").

## Commands

`command(name, args)` passes an editor command through and answers its answer as JSON text; it
throws when there is no such command or it could not be done. `docs/EDITOR.md` lists them.

## What the engine carries out for the editor

`docs/EDITOR.md` is the editor's side of this. The face (`web/src/canvas.rs`, with what each frame draws in `web/src/canvas/drawing.rs`) does the following.

- **Every input goes to `Editor::input`**, the wheel too. A wheel step the editor passes on is a
  card's that was gone into, and `Engine.input` answers false. Any other wheel step the engine pans
  or zooms itself, about the pointer, with the rules' feel.
- **The `Outcome`, in this order.** `edits` go into the drawing document at once and are kept
  (`web/src/mirror.rs`); `commit` hands them to the history as one change by the caller `setCaller`
  gave, at the clock's time; `abandon` drops them, so a cancelled gesture leaves nothing in the
  history and nothing is sent to the core; `step` undoes or redoes one of the person's own changes;
  `camera` moves the camera within the limits; `events` are queued for `events()`; `lifted`, read
  from every outcome, says what is drawn live.
- **A drag is one value a field.** While edits are uncommitted only the last value set for each
  field is kept, so a drag of sixty steps a second reaches the history, and the core, as one
  change of one value. An update from the core in the middle of a drag is taken; the document is
  read again from the history when the drag is closed.
- **The long press.** A finger down and still for the rules' `press.longPress` (480 ms), within
  `press.slop.touch` (10 px), with no second finger, is sent as `Input::Hold` (`web/src/press.rs`).
  The clock is looked at in `frame`, and `moving` is true while a finger rests.
- **The session word.** Each engine gives the editor a word of its own (`i` and six letters or
  digits at random), which the ids of the items made there start with.
- **The space bar.** `engine.ts` sends the space key up when the window loses focus while it is
  held.

## What is drawn over the cards

The page's cards and apps lie over the drawing canvas, so what must show above one is drawn on
the overlays canvas instead (`paint/src/links.rs`, `LinkLayer`): the chips of items that are hosts,
and the heads of arrows that end on a host. The tiles leave those out. Also on the overlays:

- the editor's overlay (`paint/src/overlay.rs`): boxes, lines (a turned item's outline is four
  lines of kind `selection` or `hover`), dots, the `marquee` box with its faint wash, and labels
  (`size`: the selection's width and height on a small accent tag under it);
- each top-level frame's name, small and in the muted colour above its top-left corner, the same
  size on the screen at any zoom: always on the canvas named `home`, where the frames are the
  groups (B.3), and elsewhere in edit mode;
- agents at work, and the places a search found.

## What was removed from the carried code

The drawing crates came from Decks. What Decks had and the spec does not was taken out:

- arrows as `path` items with `decks.arrow` metadata (the router is kept, with a plain interface,
  and links are routed through it), and an arrow's label from its metadata;
- markdown cards: `decks.markdown-card`, `decks.card`, `decks.markdown` notes and texts, the
  markdown reader and its card layout, wide tables that scroll, task boxes, pictures inside cards;
- formulas (the MathJax hook and their outlines);
- `decks.media` frames and their paper; `decks.imported` files and variables from other files;
- the placeholder frame marked with its writer's name and colour;
- the live ink under a pen, items drawn at an offset while dragged, and holes in the drawing for
  pages under it (cards are over the drawing here);
- the server's edits said as "after this sibling", replaced by places by index;
- the picture server on standard input (`shot`'s program); `shot` is a library now.

Notes, prompts and contexts are pen's own items and are kept, drawn as pen draws them.

## Not done

- A portal's canvas is not drawn live inside its tile (spec C.7): the engine draws its outline as
  boxes and answers where its window lies, and the shell lays the canvas's own stage over Home.
- Icons of libraries other than lucide (Material Symbols, Phosphor) are not drawn.
- Scripts other than Latin, Chinese and emoji have no font file.
- `shot` draws a card or an app as its frame and title, not its page.

## Building and testing

```
npm run wasm                          both builds, into src/stage/pkg and pkg-gl
node tools/build-engine.mjs pkg       one of them
cargo test -p engine-doc              one crate's tests; also engine-scene, engine-text,
                                      engine-paint, engine-render, engine-gpu, engine-shot, engine-web
npx tsc --noEmit                      the page's TypeScript
npx vitest run src/stage       its tests (text.ts, icons.ts, addresses.ts)
```

- wasm-bindgen's CLI must be 0.2.129, the version `web/Cargo.toml` pins.
- `engine-gpu` and `engine-shot` draw on this Mac's Metal and read back. The fixtures
  (`paint/src/fixtures.rs`) are held to the pictures in `gpu/goldens/`, on a device with full limits
  and on one held to WebGL 2's; `ENGINE_UPDATE_GOLDENS=1` draws them anew, and `ENGINE_SHOTS=<folder>`
  keeps every picture the tests draw. Look at a golden before keeping a new one.
- The tests set words in the files under `public/fonts`, the same ones the page draws with.
- The face's logic is tested natively: `web/src/canvas_tests.rs` runs the page's half against a
  second `CanvasHistory` standing in for the core, and against the worker's half taking its notes.
