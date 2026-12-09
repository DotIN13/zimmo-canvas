# The editor

`crates/zimmo-engine/edit` (crate `engine-edit`) is what a press, a drag, a key and a command do to
a canvas, in browse mode and in edit mode (spec 3.2, 3.9, 6, C.1, C.2). It is pure logic: it is
handed an input and a view of the canvas, and answers what it wants done. It draws nothing, owns
no document and no camera, keeps no clock, and knows nothing of the page, of wasm or of Loro.

This file says how it behaves and what the engine's face and the shell must do with what it
answers. The contract itself is `crates/zimmo-engine/edit/src/lib.rs`.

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
- **The wheel.** The face hands every wheel step to the editor first. One the editor passes on
  (`taken: false`: a card that was gone into has the pointer) is the card's. Any other the face
  pans and zooms itself, with the rules' limits and feel (`rules/devices.json`, "camera"), and the
  camera the editor answered for it is set aside.

## Modes

**Browse** is how a canvas opens. It reads like a page: nothing moves when pressed, nothing is
selected, and the overlay is empty.

- A press on a link follows it on release, if the pointer stayed put: a chip, an arrow, a `link`
  item, linked words in a text, or an item whose link is hidden (`show: "none"`), where the item
  itself is the only way to follow it. The answer is `Follow(href)`.
- A press on a portal (a card item whose url names a canvas) answers `Open("#canvas/<name>")`.
- A press on a card or an app is passed on (`taken: false`): its own page takes the pointer. A
  double press that reaches the editor answers `Open(url)`: the person is asking for the card or
  app itself, in a window.
- Any other press is passed on, so the shell can make the text under the pointer real for
  selecting and copying.
- The wheel pans and a pinch zooms about the pointer. A drag with the space bar held, or with the
  middle button, pans. The keys 0, 1 and 2 zoom. E turns edit mode on.
- A finger's drag pans, as a page scrolls under a finger, and its tap follows.

**Edit** is turned on by the E key or by `set_mode`, and off by Escape or `set_mode`. Items are
objects to select and change, with the tools below. Leaving edit mode takes back the gesture in
hand, clears the selection and puts the select tool back.

## The gesture machine

One gesture is in hand at a time. A press begins it, the same pointer's moves carry it, and that
pointer's release ends it. Other pointers and other buttons change nothing while it lasts, and a
key does not interrupt it (Escape cancels it).

| Gesture | Begins with | While it lasts | Ends |
|---|---|---|---|
| `follow` | Browse: a press on a link or a portal | A move of three pixels drops it | The release answers `Follow` or `Open` |
| `press` | Select tool: a press on an item | A move of three pixels (eight for a finger) makes it a `move` | The release narrows the selection to the item pressed, if several were selected |
| `move` | A `press` that travelled | Streams `x` and `y`; snaps; shows where a drop would go | Commits; a drop into a frame, a row or a column is placed |
| `marquee` | Select tool: a press on empty canvas, or on the ground of the frame gone into | Selects what the box touches | The selection settles |
| `resize` | A press on one of the eight handles | Streams position and size; snaps the moving edges | Commits |
| `turn` | A press on the handle above the box | Streams `rotation`, `x` and `y` | Commits |
| `draw` | A press with frame, text, note, rectangle, ellipse, arrow or card | Shows a draft in the overlay; nothing is made yet | Makes the item with one insert, selects it, goes back to select |
| `link` | A press on an item with the link tool, or on a selected item's link handle | Shows the link and the item it would reach | Adds the link, or answers `LinkTarget` |
| `pan` | The hand tool, the space bar, the middle button, or a finger that travelled | Answers the camera that keeps the pressed point under the pointer | Nothing to commit |
| `pinch` | A second finger | Answers the camera that keeps the point between the fingers between them, at the zoom their spread gives | When either finger lifts |
| `finger` | A finger down that is not on the selection or a handle | Waits: a move makes it a `pan`, a hold makes it a `press` or a `marquee` | A release in place is a tap: it selects, or in browse mode follows |

Escape steps out of one thing at a time: the gesture in hand, then the card that has the pointer,
then the text being typed in, then the tool (back to select), then the frame or group gone into
(it is selected in place of its child), then the selection, and last edit mode itself.

## Selecting

- A press selects the item under it. Shift adds it, or takes it out when it is already selected.
- A press takes the **top-level item**. A **double press goes in**: into a frame or a group
  (presses then take its children), into a text or a note to type, into a card or an app so its
  own buttons work. Command or Control picks the deepest item straight away.
- The frame or group presses pick inside is always the one the first selected item is in, so with
  a child selected its siblings are one press away, and a press outside comes back out.
- A part of a copy of a component (`ref`) stands for the copy: the copy is one item.
- A press on empty canvas clears the selection and starts a **marquee**. With Shift it adds to what
  was selected. A marquee takes what it touches among the items a press could take, except that a
  frame with things in it has to lie wholly inside.
- A press on the arrow or the chip of a link selects the item that carries the link.
- The secondary button selects the item under it, unless it is already selected, and passes the
  press on, so the shell's menu is about that item.
- Hovering outlines the item a press would take.

The box round the selection is the item's own box, turned as the item is, or the upright box
round several. It has eight handles to resize by, one handle 24 pixels above its top edge to turn
by, and for a single item one handle 20 pixels right of its right edge to draw a link from. The
handles are hidden while something is dragged, while a text is typed in and while a card has the
pointer. A finger reaches twice as far for a handle as a pointer does.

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
- An item its parent places (a child of a row or a column) does not move until the release: a
  faint box follows the pointer and a line shows the place it would take. Dropped, it takes that
  place, or leaves the row for wherever it was dropped.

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
| arrow | A | From one item to another: a link shown as an arrow (spec 7.3). Otherwise a pen `path` with a head | An arrow 100 long |
| link | L | A link from the item pressed to the item released on, with `show: "arrow"` | `LinkTarget`, as for a release on empty canvas |
| card | K | A `card` item of that box, with no `url` | One 360 by 240 |

- Shift keeps a box square and a line to the eight directions of the compass. Option draws a box
  out from its middle.
- What is drawn over a frame becomes that frame's child.
- The item is made on release with one insert, selected, and the tool goes back to select.
- A text or a note is typed in at once: the outcome carries `EditText`, and the insert is not
  committed until `set_text` gives the words back, so the item and its words are one change. A
  text given back with no words is removed again.
- The card tool makes the place for a card. Which card it shows is the shell's question: it asks
  the person and sets `url` with the `set` command. A card the shell already knows goes on the
  canvas with the `insert` command.

## Links

- The link tool, and the link handle of a selected item, drag a link out of an item. Released on
  another item, the link is added to the source's `links` as `{ href, show: "arrow" }`, where
  `href` is `#item/<canvas>/<id>`. A link the item already has, however it is written, is not
  added twice.
- Released anywhere else, nothing is added and the editor answers `LinkTarget { item, x, y }` with
  the canvas point. The shell asks for a target with the launcher and runs
  `link { item, href, label?, show? }`.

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
- A double tap goes in, as a double press does. The drawing tools and the link tool draw under a
  finger as under a pointer.

## Keys

A key the editor has no use for is passed on (`taken: false`). While a card has the pointer, or a
text is typed in, every key but Escape is passed on.

| Key | In browse mode | In edit mode |
|---|---|---|
| E | Edit mode on | |
| Escape | | Steps out of one thing (above); last, edit mode off |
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
| `link` | `href`, `item?`, `label?`, `show?` | Adds a link to the item, or to the first selected | `{ added }` |
| `unlink` | `href`, `item?` | Takes the item's links to `href` away | `{ removed }` |
| `zoom-fit`, `zoom-selection`, `zoom-100`, `zoom-in`, `zoom-out` | | Answers `camera` | `{ x, y, zoom }` |
| `undo`, `redo` | | Answers `step` | |
| `enter` | | What the Enter key does | |
| `escape` | | What the Escape key does | |
| `open` | `item?` | Answers `Open(url)` for the card or app named, or selected | `{ url }` |

Paste goes into the frame gone into; or into the one frame selected, unless that frame is itself
what was copied; or into the frame the one selected item is in; or to the top level. Zoom to fit leaves 64 pixels round what it shows and never
comes closer than 2. The zoom is kept between 0.02 and 64.

## Events: what the shell does with each

| Event | When | What the shell does |
|---|---|---|
| `Selection(ids)` | The selection settled: after a press, at the end of a marquee, after a command | Shows the inspector, the size, a link's details for what is selected. It never needs to ask in between |
| `Follow(href)` | Browse: a link was pressed | Follows the URL: flies to an item, opens a canvas, a card, an app, a file |
| `Open(url)` | A portal was pressed, a card or app was double pressed in browse mode, or the `open` command ran | Opens the canvas, or the card or app in a window |
| `EditText { id, rect, style, text }` | A text is to be typed in | Lays a text field over `rect` (canvas units, so it moves with the camera) with `style` and `text`, focuses it, and calls `setText(id, words)` when it is done |
| `Cursor(name)` | The cursor a press here calls for changed | Sets the canvas's CSS cursor |
| `Mode(mode)` | The mode changed, by key or by call | Shows or hides the tools |
| `Tool(tool)` | The tool changed, by key, by call, or back to select after drawing | Marks the tool in hand |
| `LinkTarget { item, x, y }` | A link was drawn from `item` and released on no item | Opens the launcher at that canvas point to choose a target, then runs `link` |
| `Entered(Some(id))` | The person went into `id`: a card or app whose own buttons now work, or a frame or group whose children presses now take | For a card or app: lets its page take pointer events, and treats it as holding the keyboard. For a frame or group: nothing it must do |
| `Entered(None)` | They came back out. Leaving a card or app is always told as `None`, even when the person is still inside a frame, which is then named again | Takes the pointer back from the card |

While a card or app is entered, the editor passes on every press, move and wheel over its box and
every key but Escape. A press anywhere else on the canvas, or Escape, ends it.

The cursors it names: `default`, `pointer` (browse, over something to follow), `grab` (the hand,
the space bar, over the turn handle), `grabbing` (panning and turning), `move`, `crosshair`
(drawing and linking), `text`, and the four resize cursors `ns-resize`, `ew-resize`, `nwse-resize`,
`nesw-resize`.

## The overlay

`Editor::overlay` answers `engine_paint::overlay::Overlay`: geometry in canvas units, each piece
with the kind the painter knows it by, and handle sizes in screen pixels. The colours are the
look's (`engine_paint::look::Look`), light or dark as the scene is.

| What | Sent as |
|---|---|
| Hover | box `hover` |
| One selected item | box `selection` |
| Several selected items | a box `selection-thin` each, and a box `selection-box` round them all |
| A turned item's outline | four lines of the outline's kind (`selection`, `hover`), so it turns with the item |
| The selection's size | label `size`, "470 × 310", at the middle of the selection's foot: the painter draws it on a small accent tag a little under that point. A turned item says its own width and height |
| Resize handles | eight dots `handle`, 8 pixels; the ones in the middle of an edge are left out when the edge is under 32 pixels on the screen |
| Turn handle, link handle | dot `handle-round`, dot `side` |
| The frame or group gone into | box `kin` |
| Marquee | box `marquee`: a faint wash of the accent with a thin line round it |
| Snap guides | lines `guide` |
| The frame a drop would go into | box `slot-frame` |
| The place a drop would take in a row or column | line `insert` |
| An item waiting for the release to move | box `kin` at where it would be |
| An item being drawn | box `draft` or `draft-ellipse`; a line `draft` for an arrow and for a text's width |
| A link being dragged | line `draft` from the source's middle; box `join` on the item it would reach |

Browse mode has no overlay.

## The files

```
lib.rs          the contract, the editor's state, and the one door every outcome leaves through
gesture.rs      the gesture machine: what begins, moves, ends and cancels a gesture
browse.rs       browse mode's presses: follow, open, pass on
select.rs       the selection, a press with the select tool, the marquee, the box and its handles
pick.rs         what is under a point, in a box, and ready to take a drop
drag.rs         moving, copies on Option, drops into frames, rows and columns
snap.rs         snapping and guides
resize.rs       the eight handles
turn.rs         the turn handle
draw.rs         the tools that make things
link.rs         drawing a link, and the edits that add and remove one
text.rs         typing through the shell's field
touch.rs        fingers: which are down, and the pinch
camera.rs       the two maps between screen and canvas, the wheel, the pan, the zooms
keys.rs         what each key does
commands.rs     every command by name
arrange.rs      delete, nudge, group, ungroup, order, align, distribute
clipboard.rs    duplicate, copy, cut, paste, insert
overlay.rs      what to paint over the canvas
uncommitted.rs  what a gesture has changed and not closed, and how to take it back
items.rs        finding an item in the scene and in the document
geometry.rs     points, steps and boxes
desk.rs         for the tests: the part the engine's face plays, with a real history
```

Each has its tests beside it (`x_tests.rs`). The tests drive the editor as the face does, apply
every edit to a real `CanvasHistory` and to the drawing document, and compare the two after each
one. Run them with `cargo test -p engine-edit`.

## Not done

- Parts of a copy of a component cannot be selected or changed: the copy is one item. pen's
  `descendants` overrides are not written by the editor.
- There is no lock. pen has no field for one.
- A link is not a thing the selection can hold: a press on its arrow or chip selects the item
  that carries it, and the link's label, target and removal go through `link`, `unlink` and `set`.
- A frame's name is drawn above it by the engine's face (in edit mode, and always on Home), but
  it is not a thing a press can take hold of the frame by.
