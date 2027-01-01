# The editor

`crates/zimmo-engine/edit` (crate `engine-edit`) is what a press, a drag, a key and a command do to
a canvas, in browse mode and in edit mode (spec 3.2, 3.9, 6, C.1, C.2). It is pure logic: it is
handed an input and a view of the canvas, and answers what it wants done. It draws nothing, owns
no document and no camera, keeps no clock, and knows nothing of the page, of wasm or of Loro.

This file says how it behaves and what the engine's face and the shell must do with what it
answers. The contract itself is `crates/zimmo-engine/edit/src/lib.rs`. Editing on the canvas is
spec C.8; every number and every row of its two tables is in `rules/editing.json`, which
`tools/gen-rules.mjs` writes into `edit/src/gen/rules.rs`; the page reads the JSON itself.

Three rules hold the editor together:

- **One answer under the pointer.** `target.rs` works out once what the pointer is over (a handle
  of the selection, a card's tab, edge or inside, a frame's name, a region's edge, a chip, an
  arrow's line, the item it touches, or ground) and what a press, a drag and a double press there do.
  The hover outline, the cursor and the press all read that answer.
- **The rules are data.** No number of C.8 is written in the code: reach, travel, sizes, the
  rows. `target_tests.rs` is a test per row of both tables; `suite/editing.test.mjs` a check
  per row against the running program.
- **An arrow's line has one home.** An arrow is a pen `path` whose `metadata` says what it joins
  (spec 7.3, B.8). The scene routes every arrow at each layout (`scene/connectors.rs`), so it
  follows what it joins in the same frame; the editor only ever writes its metadata.

## In and out

```
Editor::input(view, input)            -> Outcome      a pointer, a wheel, a key, a long press
Editor::command(view, name, args)     -> (Outcome, answer)   every action by name
Editor::set_text(view, id, text)      -> Outcome      the text field gave its words back
Editor::document_changed(view)        -> Outcome      someone else's change, or an undo, landed
Editor::set_mode(mode) / set_tool(tool) -> Outcome
Editor::overlay(view)                 -> Overlay      what to paint over the canvas now
Editor::set_session(word)                             the word new item ids start with
```

A `View` is the document, the laid out scene, a text measure, the camera and the canvas element's
size, as they are when the input arrives. The editor reads all of it and writes none of it.

An `Outcome` is carried out by the engine's face in this order:

| Field | What the face does |
|---|---|
| `taken` | Answers it from `Engine.input`. False leaves the input to whatever is under the pointer (a card, the real text made on demand) or to the shell and the browser |
| `edits` | Applies them at once to the history and to the drawing document, in order. Each names an item by id and a place by index among siblings |
| `commit` | Closes everything applied since the last commit as one change in the history |
| `abandon` | Drops everything applied since the last commit from the history: the gesture was cancelled, and this outcome's `edits` have put the canvas back. Never together with `commit` |
| `step` | Takes back or brings again one of the person's own changes; the history owns undo. Then calls `document_changed` |
| `camera` | Moves the camera there |
| `events` | Hands them to the shell (below) |
| `lifted` | Draws these items live over the tiles until an outcome names none. Every outcome names them while a drag is in hand, taken or not |
| `redraw` | Draws the frame again: the overlay changed |

Rules the editor keeps:

- **A gesture is one change.** A drag streams its edits with `commit: false` so the canvas shows it
  as it goes, and the outcome that ends the gesture has `commit: true`. A gesture that changed
  nothing never commits.
- **A cancelled gesture leaves the canvas as it found it.** The editor remembers the value every
  field had before a gesture first touched it, and every item the gesture made. Escape, a
  cancelled pointer, a second finger, a change of tool or of mode answer the edits that put it
  all back, with `abandon: true`. The face keeps uncommitted edits out of the history until they
  are committed, so an abandoned gesture leaves no change there at all. A gesture that streamed
  nothing has nothing to abandon.
- **Edits are written against the document as it will be.** The face applies an outcome's edits
  before the next input, so the next view shows them. Numbers go out tidy: hundredths at most,
  and whole numbers as integers.
- **New ids** are the session word and a counter, and never one the document has. The face should
  give each session a word of its own with `set_session`, so two people drawing at once never make
  the same id. Without it the word is `item`.

What the editor needs from the face that the page does not send:

- **A long press.** The editor keeps no clock. When a finger has been down for about half a second
  with no release and no move of more than a few pixels, the face sends `Input::Hold { pointer }`.
- **The space bar let go.** If the window loses focus while space is held, the face should send the
  key up, or the pointer stays a hand.
- **The pointer inside a card.** Cards and apps take the pointer in both modes. The page sends
  `Input::HostPointer { x, y, down }` for a move or a press inside one; the editor lights the card
  and, on a press, selects it and gives it the keyboard, and answers `taken: false`.
- **A frame while a gesture is in hand.** The face sends `Input::Frame` with every frame while
  `gesture_active()`: within 32 px of the screen's edge a drag pans the canvas along, up to 18 px
  a frame.
- **An arrow's line in the file.** Before it commits, the face writes into each arrow the line the
  scene drew it with, where the document does not say it yet (`Scene::unbaked`): the change that
  ends a gesture carries it.
- **The wheel.** The face hands every wheel step to the editor first. One the editor passes on
  (`taken: false`: the active card has the pointer) is the card's. Any other the face
  pans and zooms itself, with the rules' limits and feel (`rules/devices.json`, "camera"), and the
  camera the editor answered for it is set aside.

## Modes

**Edit** is how a canvas opens: a whiteboard, with nothing to switch on first (3.2). Items are
objects to select and change, with the tools below. Home, the deck's index of canvases, opens in
browse mode.

**Browse** is turned on by the E key or by `set_mode`, and off by E or `set_mode`. It reads like a
page: nothing moves when pressed, nothing is selected, and the overlay is empty.

- A press on a link follows it on release, if the pointer stayed put: a chip, a `link` item,
  linked words in a text, or an item whose link is hidden (`show: "none"`). The answer is
  `Follow(href)`.
- A press on a portal (a card item whose url names a canvas) answers `Open("#canvas/<name>")`.
- A press on a card or an app is its own: the page gives it the pointer in both modes.
- Any other press is passed on, so the shell can make the text under the pointer real for
  selecting and copying.
- The wheel pans and a pinch zooms about the pointer. A drag with the space bar held, or with the
  middle button, pans. The keys 0, 1 and 2 zoom. E turns edit mode back on.
- A finger's drag pans, as a page scrolls under a finger, and its tap follows.

Leaving edit mode takes back the gesture in hand, clears the selection and puts the select tool
back. Escape never leaves edit mode: E and the control do (C.8).

## The gesture machine

One gesture is in hand at a time. A press begins it, the same pointer's moves carry it, and that
pointer's release ends it. Other pointers and other buttons change nothing while it lasts, and a
key does not interrupt it (Escape cancels it). Until the pointer has travelled 3 px (8 for a
finger) a press is a press; after that, a drag.

| Gesture | Begins with | While it lasts | Ends |
|---|---|---|---|
| `follow` | Browse: a press on a link or a portal | A move of three pixels drops it | The release answers `Follow` or `Open` |
| `press` | Select tool: a press on an item, a card's tab or edge, a region's name or edge, a chip, an arrow's line | Travel makes it a `move`, or a `bend` for the line of an arrow joined at both ends | The release narrows the selection to the item pressed, if several were selected |
| `move` | A `press` that travelled | Streams `x` and `y` (an arrow's free ends); snaps; shows where a drop would go | Commits; a drop into a frame, a row or a column is placed |
| `marquee` | Select tool: a press on ground (empty canvas, or a region's) | Selects what the box touches | The selection settles |
| `resize` | A corner handle, or an edge of the selection | Streams position and size; snaps the moving edges; the size shows | Commits |
| `turn` | Just outside a corner, 8 to 22 px from it | Streams `rotation`, `x` and `y` | Commits |
| `draw` | A press with frame, text, note, rectangle, ellipse or card; with the arrow tool, or a drag from a side dot, a new arrow | Shows a draft in the overlay; an arrow's draft marks the item its end would join | Makes the item with one insert, selects it, goes back to select |
| `end` | An arrow's end handle | Streams the end as a point; marks the item it would join and its four side middles | Joins as C.8 says, or leaves it a free point; commits |
| `bend` | An arrow's middle handle, or the line of an arrow joined at both ends | Streams the bend: a curve's middle follows the pointer, an elbow's turn slides | Commits |
| `link` | A press with the link tool | Shows the link and the item it would reach | Draws an arrow to that item, or answers `LinkTarget` |
| `pan` | The hand tool, the space bar, the middle button, or a finger that travelled | Answers the camera that keeps the pressed point under the pointer | Nothing to commit |
| `pinch` | A second finger | Answers the camera that keeps the point between the fingers between them | When either finger lifts |
| `finger` | A finger down that is not on the selection or a handle | Waits: a move makes it a `pan`, a hold makes it a `press` or a `marquee` | A release in place is a tap: it selects, or in browse mode follows |

A double press is two presses within 400 ms and 6 px, and is judged by what the first press was
on: the first press on an arrow's line selects it and may bring its middle handle up under the
pointer, and the second still types the label.

Escape steps out of one thing at a time: the gesture in hand, then the card that has the keyboard,
then the text being typed in, then the tool (back to select), then the selection. Nothing is gone
into, so there is no frame to step out of. Never edit mode itself.

## Selecting

The second table of C.8, row by row (`target.rs`):

| The pointer is over | Lights up | A press | A drag | A double press |
|---|---|---|---|---|
| an item, however deep | its outline | selects it | moves it | types in its words |
| a region's name, edge | its outline | selects it | moves it, and what is on it | renames it |
| a region's ground, or empty canvas | nothing | clears the selection | a marquee | a text starts there |
| an arrow's line | the line | selects it | moves free ends, or bends it | types its label |
| inside a card or app | outline and tab | selects it | moves it | makes it active, and no more |
| inside the active one | nothing more | the card's own | the card's own | the card's own |
| a card's tab | outline and tab | selects it | moves it | opens a window |
| a link chip | its outline | selects it | moves it | follows it |

- **By contact** (`pick.rs`): hover and press take the topmost item of the document drawn under
  the pointer, however deep it sits in groups and frames. A filled frame is taken by its bare
  fill; the gap between a group's children is nothing; a part of a copy of a component stands for
  the copy. A **region** is a frame with no fill and layout none: its ground is the canvas's own
  (a marquee starts there), and it is picked up by its name or its edge (6 px either side), even
  inside a filled frame.
- A press selects at pointer down. Shift adds an item or takes it out. No key changes what a
  press takes: Command or Control held through a drag turns snapping off. Nothing is
  gone into: a double press on an item types into its words (a text, a note, a frame or group
  holding only words) and otherwise is a press like the first.
- A marquee takes the top-level items it touches, an arrow when it crosses its line, and a region (or a frame
  with things in it) only when it lies wholly inside; what is on a region it does not take whole
  is taken on its own. Shift adds to what was selected.
- An arrow's line is pressed within 6 px of it.
- The secondary button selects the item under it, unless it is already selected, and passes the
  press on, so the shell's menu is about that item.
- **Cards and apps in edit mode are items until a double click makes one active.** A press inside one
  selects it and a drag moves it; a double press, let go in place (within 3 px), makes it active and
  does nothing more: `Entered(id)` tells the page, which gives it the pointer; its content takes
  the clicks after. The active card has the pointer and the keyboard until Escape or a
  press on the canvas; the page reports the pointer inside it (`Input::HostPointer`). A card is
  also picked up by its tab (its name, 24 px tall and 4 px above its top left corner, which can be
  pressed whether or not it shows), resized by its corners and sides, and does not turn. A
  secondary press on a card, active or not, selects it and opens the canvas's menu. Under any tool
  but select no card takes the pointer. In browse mode every card is live.

The first table, the selection's own handles, before anything under them (`handles.rs`), in this
order: **corner** handles (small squares, 8 px, one at each corner; reached within 8, or on a box
under 32 px a quarter of its side, 3 px at least) resize; a **side** of the selection (within 6,
a card's too) resizes that side; **just outside a corner** (8 to 22 px out) turns; a **side dot** (8
px, 14 px outside the middle of each side of one selected item that is not an arrow, and of the
item under the arrow tool) is one of four **link handles**, always all four, 20 px outside the
middle of each side: a drag from one draws an arrow out of that side, or, let go on nothing,
answers `LinkTarget` so the shell asks what to link to; an arrow's **end** handle moves that
end; its **middle** handle bends the line, and a double press on it straightens it. An elbow with
no turn to slide shows no middle handle. A finger reaches twice as far. The handles are painted
under the select tool only, and hidden while something is dragged or a text is typed in.

## Moving

- Items with a place of their own move in the document as the pointer goes. Their edges and centre
  **snap** to the edges and centres of their siblings and of the item they are in (at the top
  level, of whatever else is in view) when within six screen pixels, and a guide is shown along
  each line they then share. With nothing near, they land on whole numbers.
- **Shift** keeps the move to one axis. **Command or Control** turns snapping off.
- **Option** carries copies and leaves the originals; each copy sits just in front of its original.
- Dropped over another frame that is big enough to take them, the items become its children,
  staying where they were dropped and keeping the turn they show. Dragged out of their frame, they
  go to the top level. The frame that would take them is marked while they are over it.
- An item its parent places (a child of a row or a column) keeps its place in the document until the
  release, and is drawn under the pointer meanwhile, over everything else; a line shows the place it
  would take. Dropped, it takes that place, or leaves the row for wherever it was dropped, and glides
  there in 140 ms. Escape glides it back.

## Resizing and turning

- One item is resized along its own axes: a turned item keeps its turn, and the edge across from
  the handle holds still. Several items are resized as one box, each keeping its share of it.
- **Shift** keeps the shape. **Option** resizes from the middle. The moving edges snap as a moving
  item does; **Command or Control** turns that off. Nothing gets smaller than one unit.
- A text made narrower wraps (`textGrowth: "fixed-width"`), and resized by its top or bottom
  becomes a box (`"fixed-width-height"`). A group has no size of its own, so what is in it is
  scaled. A child of a row or a column is given a size and no place.
- Turning is about the middle of the box. pen turns an item about its own corner,
  counter-clockwise, so a turn changes `rotation`, `x` and `y` together. One item turns in whole
  degrees, and with Shift in steps of fifteen.

## The tools

| Tool | Key | What a drag does | What a press alone does |
|---|---|---|---|
| select | V | Moves, resizes, turns, or draws a marquee | Selects |
| hand | H | Pans | Nothing |
| frame | F | A frame of that box, named "Frame N", with `layout: "none"` | One 100 by 100 |
| text | T | A text that wraps at the width dragged | A text that grows with its words |
| note | N | A note 240 wide where the press was | The same |
| rectangle | R | A rectangle of that box | One 100 by 100 |
| ellipse | O | An ellipse in that box | One 100 by 100 |
| arrow | A | An arrow item, its ends joined as C.8 says or free; the item under the tool shows its side dots | An arrow 100 long |
| link | L | Released on another item, an arrow from the item pressed to it | `LinkTarget`, as for a release on empty canvas |
| card | K | A `card` item of that box, with no `url` | One 360 by 240 |

- Shift keeps a box square. Option draws a box
  out from its middle.
- What is drawn over a frame becomes that frame's child.
- The item is made on release with one insert, selected, and the tool goes back to select.
- A text or a note is typed in at once: the outcome carries `EditText`, and the insert is not
  committed until `set_text` gives the words back, so the item and its words are one change. A
  text given back with no words is removed again.
- The card tool makes the place for a card. Which card it shows is the shell's question: it asks
  the person and sets `url` with the `set` command. A card the shell already knows goes on the
  canvas with the `insert` command.

## Links and arrows

- **A link** is a chip: the link tool (or the launcher) adds `{ href, label?, show? }` to the
  item pressed, where `show` is `chip` or `none`. A link the item already has, however it is
  written, is not added twice. `show: "arrow"` is refused with the arrow item's shape.
- **An arrow** is an item (spec 7.3, B.8): `{ type: "path", metadata: { type: "arrow", start,
  end, route?, bend?, heads?, label? } }`. Drawn with the arrow tool, out of a side dot, or by
  the link tool dragged to another item, it is made with one insert.
- **An end dropped** within 12 px of an item's edge joins that side at the place along it,
  snapping to the side's middle within 10 px; deeper inside, the item with no side; anywhere else,
  or with Command held, a free point. A region is joined only by its edge; a turned item by its
  upright box. A joined end's handle is filled, a free one's a ring.
- **The middle** curves a straight arrow (`bend: [dx, dy]`) or slides an elbow's turn (`bend` 0
  to 1). Dragging the line moves the arrow as far as its ends allow; with both ends joined, it
  bends it.
- **Moved with a selection** an arrow's free ends go along and its joined ends stay with their
  items. An item removed leaves each arrow it joined a free end where it was. Copied with what
  it joins an arrow joins the copies; copied alone, its joined ends become points.
- **The arrow's bar** runs the `arrow` command: route, heads, dashed, flip, label.

## Typing

A text, a note, a prompt or a context is edited in a real text field the shell lays over it.

- A double press on one, Enter with one selected, or the text and note tools answer
  `EditText { id, rect, style, text }`. `rect` is the item's box in canvas units. `style` is CSS
  for the field: the `font` shorthand, `letter-spacing`, `text-align`, `color` when the item has a
  plain one, and a note's `padding`.
- While the field is open the keyboard is the field's: the editor passes every key on but Escape.
- The shell gives the words back with `Engine.setText`, when the field loses focus or the person
  is done. That is one change. Words given back unchanged are no change.

## Fingers

`Pointer.touch` is true for a finger or a pen.

- Two fingers pan and pinch at once, in both modes. The second finger takes back whatever the
  first was doing. When either lifts the pinch is over, and the finger left does nothing more.
- In browse mode a drag pans and a tap follows.
- In edit mode, with the select tool: a tap selects, or clears on empty canvas. A drag that starts
  on a handle resizes or turns. A drag that starts on the selection moves it. Any other drag pans.
- A long press (`Input::Hold`) selects the item under the finger, and the drag that follows moves
  it. On empty canvas the drag that follows is a marquee.
- A double tap types into words, as a double press does. The drawing tools and the link tool draw under a
  finger as under a pointer.

## Keys

A key the editor has no use for is passed on (`taken: false`). While a card has the keyboard (a
press inside it), or a text is typed in, every key but Escape is passed on.

| Key | In browse mode | In edit mode |
|---|---|---|
| E | Edit mode on | Browse mode on |
| Escape | | Steps out of one thing (above); never out of edit mode |
| Space, held | The pointer is a hand | The same |
| 0 | Zoom to fit | The same |
| 1 | Zoom to 100 percent | The same |
| 2 | Zoom to the selection | The same |
| Delete, Backspace | | Removes the selection |
| Arrows | | Nudge by 1; with Shift by 10 |
| Enter | | Goes into the selected item: types in a text, gives a card the pointer, selects everything in a frame or group |
| V H F T N R O A L K | | Select, hand, frame, text, note, rectangle, ellipse, arrow, link, card |
| ] and [ | | Forward and backward one step; with Option, to the front and to the back |
| Command A | | Selects everything a press could take |
| Command D | | Duplicates |
| Command G, Shift Command G | | Groups, ungroups |
| Command Z, Shift Command Z | | Answers `step`: undo, redo. Control Y is redo too |
| Command C, X, V | | Passed on (below) |

Control stands in for Command everywhere. The digits and the brackets are read by their place on
the keyboard, so Shift and Option do not hide them.

**Copy, cut and paste are the shell's.** The shell owns the clipboard. The editor passes the keys
on, the browser fires its own copy, cut and paste, and the shell runs the `copy` or `cut` command,
writes the answer to the clipboard, and on paste hands what it read to the `paste` command.

## Commands

`Editor::command(view, name, args)` runs one by name. `args` is a JSON object. An unknown name, or
a command that has nothing it can do, answers an error in plain words. A command that changes the
canvas is one change. While a gesture is in hand only the zooms, `copy` and `escape` run.

| Command | Takes | Does | Answers |
|---|---|---|---|
| `delete` | | Removes the selection | `{ removed }` |
| `duplicate` | | A copy beside each selected item, 20 right and down; the copies are selected. A component's copy is an instance of it | `{ ids }` |
| `group` | | Puts the selection, which must share a parent, into a new group in the place of the frontmost | `{ id }` |
| `ungroup` | | Frees what is in each selected group or frame, where it is | `{ ids }` |
| `bring-forward`, `send-backward` | | One step among the siblings | |
| `bring-to-front`, `send-to-back` | | All the way | |
| `align-left`, `align-center`, `align-right`, `align-top`, `align-middle`, `align-bottom` | | Several items to the box round them; one item to the item it is in | |
| `distribute-horizontal`, `distribute-vertical` | | Makes the gaps between three items or more the same | |
| `nudge` | `x?`, `y?` | Moves the selection by a step on the canvas | |
| `select-all` | | Selects everything a press could take | `{ ids }` |
| `select` | `ids` | Selects those items; presses then pick among their siblings | `{ ids }` |
| `copy` | | Nothing to the canvas | `{ canvas, parent, box: [x, y, width, height], items }` |
| `cut` | | `copy`, then `delete` | What `copy` answers |
| `paste` | `items`, and `box?`, `parent?`, `canvas?` as `copy` answered them, `x?`, `y?` | Inserts the items under new ids. With `x` and `y` (a canvas point) their middle lands there. Pasted where they were copied they step 20 aside. Otherwise the middle of the view, or the corner of the frame they go into | `{ ids }` |
| `insert` | `item`, `x?`, `y?`, `parent?`, `select?` | Inserts one item with what is in it. With `x` and `y` its middle lands there, in the frame under that point unless `parent` names one. It keeps its id when the canvas can take it | `{ id }` |
| `set` | `fields: { key: value or null }`, `ids?` | Sets fields on the selection, or on the items named. A null takes a field away | `{ changed }` |
| `link` | `href`, `item?`, `label?`, `show?` (`chip` or `none`) | Adds a link to the item, or to the first selected. With no `show`, an item of this canvas is joined by an arrow instead (what a side dot let go on nothing asks for). `show: "arrow"` is refused: an arrow is an item | `{ added }`, and `arrow` when one was made |
| `arrow` | `ids?`, and `route?`, `heads?`, `dashed?`, `flip?`, `label?` (a string, or `true` to type it) | The arrow's bar, on the arrows selected or named: one change | `{ changed }` |
| `unlink` | `href`, `item?` | Takes the item's links to `href` away | `{ removed }` |
| `zoom-fit`, `zoom-selection`, `zoom-100`, `zoom-in`, `zoom-out` | | Answers `camera` | `{ x, y, zoom }` |
| `undo`, `redo` | | Answers `step` | |
| `enter` | | What the Enter key does | |
| `escape` | | What the Escape key does | |
| `open` | `item?` | Answers `Open(url)` for the card or app named, or selected | `{ url }` |

Paste goes into the one frame selected, unless that frame is itself
what was copied; or into the frame the one selected item is in; or to the top level. Zoom to fit leaves 64 pixels round what it shows and never
comes closer than 2. The zoom is kept between 0.02 and 64.

## Events: what the shell does with each

| Event | When | What the shell does |
|---|---|---|
| `Selection(ids)` | The selection settled: after a press, at the end of a marquee, after a command | Shows the inspector, the size, a link's details for what is selected. It never needs to ask in between |
| `Follow(href)` | Browse: a link was pressed | Follows the URL: flies to an item, opens a canvas, a card, an app, a file |
| `Open(url)` | A portal was pressed, a card's tab or edge was double pressed, or the `open` command ran | Opens the canvas, or the card or app in a window |
| `EditText { id, rect, style, text }` | A text is to be typed in | Lays a text field over `rect` (canvas units, so it moves with the camera) with `style` and `text`, focuses it, and calls `setText(id, words)` when it is done |
| `Cursor(name)` | The cursor a press here calls for changed | Sets the canvas's CSS cursor |
| `Mode(mode)` | The mode changed, by key or by call | Shows or hides the tools |
| `Tool(tool)` | The tool changed, by key, by call, or back to select after drawing | Marks the tool in hand |
| `LinkTarget { item, x, y }` | A link was drawn from `item` and released on no item | Opens the launcher at that canvas point to choose a target, then runs `link` |
| `Entered(Some(id))` | A press inside a card or app gave it the keyboard, or the person went into a frame or group whose children presses now take | For a card or app: treats it as holding the keyboard. For a frame or group: nothing it must do |
| `Entered(None)` | They came back out. A card giving the keyboard back is always told as `None`, even when the person is still inside a frame, which is then named again | Gives the keyboard back to the canvas |

Cards and apps have the pointer in both modes; the page reports where it is inside one with
`Input::HostPointer`. While a card has the keyboard the editor passes on every key but Escape. A
press anywhere else on the canvas, or Escape, gives the keyboard back.

The cursors it names, each from the one answer: `default` (ground, and over an item, a card, a
chip, a name or a line), `pointer` (browse, over
something to follow), `auto` (inside a card: the card's own), `grab` (the hand, the space bar, the
line of an arrow joined at both ends), `grabbing` (panning, and dragging anything: an item, a
card, a bend), `move` (an arrow's middle handle), `turn` (just outside a corner; the page draws it, `stage/cursors.ts`),
`crosshair` (drawing, a side dot, an arrow's end), `text`, and the four resize cursors `ns-resize`,
`ew-resize`, `nwse-resize`, `nesw-resize`.

## The overlay

`Editor::overlay` answers `engine_paint::overlay::Overlay`: geometry in canvas units, each piece
with the kind the painter knows it by, and sizes in screen pixels. No glow, no shadow.

| What | Sent as |
|---|---|
| Hover: what a press would take, by its own shape (round on a round item, along an arrow's line) | path `hover`, 2 px at 60% of the accent |
| One selected item | box `selection` (1.5 px, square to its box); an arrow, path `selection-line` |
| Several | a box `selection-thin` (or path `selection-thin-line`) each, and a box `selection-box` round them all |
| A turned item's outline | four lines of the outline's kind |
| Corner handles | dots `handle`, 8 px squares, the ground's colour inside a 1 px accent line; `handle-on` filled under the pointer |
| Link handles | dots `dot`, 8 px squares, the accent at 55%; `dot-on`, the whole accent, 12 px, under the pointer |
| An arrow's ends and middle | dots `end` (a free end, the square) and `end-joined` (the square stood on its corner); `handle` for the middle |
| A region with no stroke, in edit mode | box `kin-child`, faint and dashed |
| An end in hand | path `join` round the item it would join, dots `anchor` at its four side middles (`anchor-on` the side it keeps to) |
| The size, only while resizing | label `size`, "470 × 310", under the middle of the selection's foot |
| A card's tab, while hovered or selected | label `tab`, or `tab-on` when selected |
| Marquee | box `marquee` |
| Snap guides, a drop's frame and place | lines `guide`, box `slot-frame`, line `insert` |
| A draft | box `draft` or `draft-ellipse`; line `draft` for an arrow and for a text's width |

Browse mode has no overlay.

## The files

```
lib.rs          the contract, the editor's state, and the one door every outcome leaves through
target.rs       what is under the pointer and what a press there would do: one answer
gesture.rs      the gesture machine: what begins, moves, ends and cancels a gesture
browse.rs       browse mode's presses: follow, open, pass on
select.rs       the selection: a press, Shift, a double press, the marquee, hover
handles.rs      the box round the selection: corners, edges, turn zones, side dots, an arrow's handles
pick.rs         which item a point means: what it touches, regions seen through
arrow.rs        an arrow in hand: drawn, an end moved and joined, the middle bent; the arrow's bar
hosts.rs        cards and apps: live, selected by a press inside
drag.rs         moving, copies on Option, drops, arrows' free ends, the screen's edge panning
snap.rs         snapping and guides
resize.rs       corners and edges
turn.rs         turning
draw.rs         the tools that make things
link.rs         the link tool, and the edits that add and remove a link
text.rs         typing through the shell's field: words, a frame's name, an arrow's label
touch.rs        fingers: which are down, and the pinch
camera.rs       the two maps between screen and canvas, the wheel, the pan, the zooms
keys.rs         what each key does
commands.rs     every command by name
arrange.rs      delete (which frees the ends of arrows), nudge, group, ungroup, order, align
clipboard.rs    duplicate, copy, cut, paste, insert (arrows rejoin their copies)
overlay.rs      what to paint over the canvas
uncommitted.rs  what a gesture has changed and not closed, and how to take it back
items.rs        finding an item in the scene and in the document; what a region is
geometry.rs     points, steps and boxes
gen/rules.rs    generated from rules/editing.json
desk.rs         for the tests: the part the engine's face plays, with a real history
```

Each has its tests beside it (`x_tests.rs`); `target_tests.rs` holds one test per row of C.8.
Run them with `cargo test -p engine-edit`.

## Not done

- Parts of a copy of a component cannot be selected or changed: the copy is one item. pen's
  `descendants` overrides are not written by the editor.
- There is no lock. pen has no field for one.
- Words are measured roughly in the core, so an arrow an agent joined to a text may be baked again,
  to the letter, by the next page that draws it.
- Each canvas keeps the mode it was left in, in the workspace (C.4); the page keeps it, the editor
  is told with `set_mode`.

