# Audit of the shell against the spec and the mockups

2026-12-08. The shell's screens (`src/canvas/**`, `src/canvas/shell.css`, `src/look/kit.css`) held
against `docs/SPEC.md` sections 2, 3.1 to 3.6, 3.9, 3.11, 3.14, 3.15, 3.16 and 4, with C.2, C.4 and
C.5, and against the mockups of those screens. The six built-in apps are audited in
`docs/AUDIT-APPS.md`.

How it was looked at: a core of its own on a deck of its own (the example canvas, four more
canvases in two Home groups, links between items and between canvases, a broken link, a server
app, four agents on the echo runtime, one of them asking), this Mac's Chrome through Playwright at
1280 by 800, 1024 by 768 with a finger and 390 by 800 with a finger, light and dark. Every picture
named here is in `/tmp/zc-audit-shell-shots/`: `before-…` as the shell was, `after-…` as it is
now, `motion-…` an animation shot part way with the page slowed to a tenth.

Counts: 47 findings. 37 are fixed. 5 are fixed as far as the shell alone can go and wait on the
core for the rest (15, 18, 24, 28, 31). 4 need the core or the engine before the shell can do
anything (27, 29, 45, 46). 1 is left as it is (47), and one of the fixed is fixed in part (30).
Section 5 lists the 13 things asked of the core and the engine, and section 1 is the polish the
person asked for first.

Checks: `npx tsc --noEmit` clean, `npx vitest run` 283 passing (3 of them new,
`src/canvas/talk/made.test.ts`), `node --test suite/` 52 passing (33 of them in
`suite/screens.test.mjs`, 19 added here, one for each behaviour added).

## 1. Polish asked for first

The person: "especially animations, button sizes and styling, composer styling and animations,
hover effects, alignments, fonts on the keystroke hints, icons, colors and icons for apps, avoid
using the robot icon".

### 1.1 Animations

Everything that opens, closes, folds or switches now moves, in the tokens' three lengths (120, 180
and 260 ms) and one easing, by transform and opacity only. What leaves gets a moment to leave
(`core/motion.ts`, `lingering`), what changes place glides from where it was (`glideFrom`,
`glidingList`). With less motion asked for, the tokens zero the lengths, the scripts skip their
waits, and a rule at the foot of `shell.css` stops what loops; measured that way, the composer and
the launcher leave in under 10 ms and the tools within 80.

| What | Before | Now | Picture |
|---|---|---|---|
| The composer opening and folding | The panel popped in; folding removed it at once | The panel grows out of the folded pill from its foot, its contents fade in a moment later, the thread rises above it; folding plays it back into the pill | `motion-composer-opening.png`, `motion-composer-folding.png` |
| The launcher | Popped in; vanished at once | The veil fades, the panel grows from its top; both play back on the way out | `motion-launcher-opening.png`, `motion-launcher-leaving.png` |
| Menus (the person's, an item's, a window's, Home's sort) | Popped in; vanished | Grow from the corner they hang from; fade and shrink out | |
| A window opening and closing | Scaled in; scaled out | The same, in the tokens' lengths | `motion-window-opening.png` |
| A window minimizing and coming back | Vanished; its chip appeared. Coming back was a new window | It shrinks into its place in the row; coming back it grows out of the chip that was pressed | `motion-window-minimizing.png`, `motion-window-restoring.png` |
| A window filling the screen, or let go at an edge | Jumped | Glides from its old box to its new one | `motion-window-filling.png` |
| A sheet on a phone | None (there were no sheets) | Rises from the bottom edge; follows the finger down and closes past 90 px | `after-3-15-phone-progress.png` |
| Bubbles arriving, going idle, waking | An idle bubble was swapped for a working one: a jump | A bubble is two layers in one place, the face alone and the pill; the pill fades into the face, and the bubbles under it glide up | `motion-bubble-waking.png` |
| The tools row in edit mode | Rose in; vanished | Drops into the top row (rises, where it sits at the bottom); leaves the way it came | `motion-edit-mode-arriving.png` |
| The mode switch | The dark pill jumped from Browse to Edit | Two equal halves and a thumb that slides between them, changing colour as it goes | `motion-edit-mode-arriving.png` |
| Desktop switches | Fade and grow from the tile | Kept; from Home the camera now flies to the tile first (finding 30) | |
| Notices | Appeared; vanished after a while | Drop in under the top row, fade up and out, and a press dismisses one | |
| The find bar, the note of who changed a canvas, the snap preview | Popped | Each arrives and leaves by the same two moves | |

### 1.2 Button sizes and states

One scale, in the kit: a control is 32 px under a mouse and 40 under a finger (`--z-control`), a bar
that holds controls is 8 px taller (`--z-bar`), a button with words is 36, a small one 30, a chip
26. Before, each part of the top row took its height from its own padding (38 to 40 px) and icon
buttons were 28, 30 and 32 by turns; now every part of the top row, the tools, the zoom, the item's bar, the find bar
and the agents' controls are one bar, 40 px tall, with 32 px controls inside (a check measures
it). Everything pressable has the same four answers: a wash on hover, a small squeeze when pressed,
the accent ring when the keyboard reaches it, half strength when it cannot be pressed (added where
missing: icon buttons and text buttons disabled, chips and menu lines pressed, the danger button's
hover, the send button's hover). After a press with the pointer on a tool, the mode or the zoom, the
keys go back to the canvas, so the space bar pans instead of pressing the button again and no ring
is left on a control that was only clicked.
Pictures: `before-3-1-frame-light.png` and `after-3-1-frame-light.png`;
`before-3-2-edit-card-selected.png` and `after-3-2-edit-card-selected.png`.

### 1.3 The composer

Mockup 3-5 is the reference. Folded: one pill, 44 px, the agent's face, "Ask Ada about this
canvas" in the faint colour, and the key. Open: who it talks to as a chip with the face, each
subject as a chip that can be left out, a small plus to add another, the field with no ring of its
own (the panel's edge darkens instead), then one row of tools: files, pictures, `@`, and at the
right the stop (a round outline with a red square, only while the agent works) and the send button
(round, the accent, darker on hover, squeezed when pressed, faint when there is nothing to send).
The thread has a head (face, name, "on Launch plan", a control that folds it away), the person's
words in an accent bubble, the agent's beside its face, tool calls as one line each with the first
line of what came back and a chevron that turns when the line is opened, what the turn made as
chips, and a question as a soft accent block with its answers (the first one the primary).
Pictures: `before-3-5-composer-conversation.png` and `after-3-5-composer-conversation.png`;
`before-3-5-composer-open-empty.png` and `after-3-5-composer-open-empty.png`.

### 1.4 Alignments

Rows are flex rows with one centre line; the icon sizes are 16 in a control, 14 beside small words,
12 in a chip. The top row's parts share one height and one top (a check measures it, and that no
part runs into its neighbour). In a window's top row the lights, the icon, the title, the chips and
the controls sit on one line with even gaps; the bubbles' names and lines are right aligned to the
face; the launcher's rows are one height with the icon tile, the two lines and the key hint centred.

### 1.5 Keystroke hints

They looked wrong because the interface font's file has no ⌘, ⇧, ⌥, ↵ or arrows: the browser
borrowed them from another face at another size and weight. `core/Kbd.tsx` sets the letters in the
interface font (500, 11 px, tabular digits, centred in a 20 px box) and draws the symbols as icons
sized to the letters. The kit's `kbd` rule was changed the same way, so the apps' hints are centred
too. The composer's hint is ⌘J, as the mockup has it ("/" still opens it).
Pictures: `before-3-4-launcher-typed.png` and `after-3-4-launcher-typed.png` (the foot of the
panel); `after-3-2-item-menu.png` (a menu's right column).

### 1.6 Icons, and no robot

The robot is gone: an agent is its own face everywhere (the launcher's rows, the composer, the
thread, Home), and the kind "agents" is the people icon. Icons have one stroke and one size per
place. The active tool is the mockup's soft accent, not a solid one. The person's control is their
initial on a dark round face, as the mockups draw it.
Pictures: `before-3-4-launcher-empty.png` and `after-3-4-launcher-recent.png`.

### 1.7 Apps have an icon and a colour

`core/AppIcon.tsx`: an app is shown by the icon it names on a rounded tile of its colour, from
`app.list`, in the launcher, a window's top row, the minimized row, the composer's subject chip and
Home's shelf. The table holds the 43 lucide icons an app may name (the whole set is not carried);
any other name gets the plain app icon, and an app with no colour a neutral tile. Cards and
canvases keep quiet neutral icons.
Pictures: `before-3-3-windows.png` and `after-3-3-windows.png`; `after-3-4-launcher-recent.png`.

## 2. Findings, worst first

State is one of: **fixed**, **left** (with why), **needs** (the core or the engine, with what; the
number is the row of section 5).

| # | Finding | State | Before | After |
|---|---|---|---|---|
| 1 | A window opened over the tools row, and under 1,500 px the tools took a second row with the item's bar a third: three rows of chrome over the canvas at 1280 | **fixed**: the tools are in the top row, as the mockup; rectangle and ellipse share one place (3.2 lists "shape"); in edit mode under 1,360 px the search folds to its icon; under 1,018 px (1,180 with a finger) the tools sit over the composer. The core's first place for a window (72 px down) is clear of the row | `before-3-2-edit-window-over-tools.png` | `after-3-2-edit-window-over-tools.png` |
| 2 | The bar over a selected card sat top centre, far from the card | **fixed**: it sits just above the item's corner and follows it every frame | `before-3-2-edit-card-selected.png` | `after-3-2-edit-card-selected.png` |
| 3 | Selecting an item with a link showed nothing of the link (3.9: label, both ends, follow, change target, remove) | **fixed**: each link is a chip in the item's bar; a press opens its details: both ends by name, the label to type over, arrow, chip or hidden, follow, change target, remove. Each edit is one change through the editor, so undo takes it back | `before-3-9-links-edit.png` | `after-3-9-links-item-selected.png`, `after-3-9-links-details.png` |
| 4 | A broken link was drawn as a sound one unless its target was a card placed on the canvas, and nothing on the canvas could repair it | **fixed**: the stage asks about every link's target outside the canvas and tells the engine, which draws it dashed and red; the item's bar says "Old pricing sheet is missing", and "Point it elsewhere" opens the target chooser with the label kept | `before-3-9-links-browse.png` | `after-3-9-links-browse.png`, `after-3-9-links-broken-details.png`, `after-3-9-links-point-elsewhere.png` |
| 5 | Choosing a link's target was the plain launcher: no label, no arrow, chip or hidden, no exposed values, and a dimmed screen over the link being drawn | **fixed**: a smaller panel at the side with no veil, a label field and the three ways of showing; values that cards and apps among the results expose are listed as targets | `before-3-4-launcher-typed.png` | `after-3-9-links-choose-target.png`, `after-3-9-links-target-values.png` |
| 6 | The composer sat under every window: the desktop kept a stacking order of its own after its way in had played | **fixed**: the way in fills nothing once played, so the composer is over the windows as mockup 3-11 has it | | `after-3-15-phone-progress.png` (the composer over the sheet's foot) |
| 7 | The composer's subject did not follow (3.11): pressing the canvas never took it back from a window, and a window opened in front was not the subject until pressed | **fixed** | | `after-3-3-windows.png` ("Ask Ada about this window") |
| 8 | On a phone the inspector and the progress panel filled the screen (3.15: sheets from the bottom) | **fixed**: both rise as sheets two thirds of the screen high, with a grabber; pulled down they close; the composer stays at the foot | `before-3-15-phone-progress.png` | `after-3-15-phone-progress.png` |
| 9 | On a phone the top row was crowded, the agents' count lay over the canvas under it, and the zoom lay over the tools | **fixed**: the name, the count of agents and one pill (edit, search) share the row; the tools are over the composer; the zoom is the level alone, above them | `before-3-15-phone-edit.png` | `after-3-15-phone-edit.png` |
| 10 | With a finger nothing could be done to a selected item but move it: the menu needs a secondary press | **fixed**: on touch the item's bar carries Ask, Link and Copy beside State and Open, as mockup 3-15; agents are tucked by default on a tablet too | `before-3-15-tablet-edit.png` | `after-3-15-tablet-edit.png` |
| 11 | In browse mode a card on the canvas had no way into its inspector or its window (3.2: "in both modes") | **fixed**: while the pointer rests on a card or an app, two controls show above its corner | | `after-3-2-browse-card-controls.png` |
| 12 | A question could be answered in the thread only (3.5: "on the agent's bubble, answerable from either") | **fixed**: an asking bubble carries the question and its answers | `before-3-6-bubble-asking.png` | `after-3-6-bubble-asking.png` |
| 13 | Bubbles could not be dragged or pinned (3.6) | **fixed**: the stack drags anywhere and stays (kept in the workspace); the pin keeps every agent's name showing; a double press on the controls puts the stack back | `before-3-6-agents.png` | `after-3-6-agents.png`, `after-3-6-agents-pinned.png` |
| 14 | A bubble's press opened Progress at the windows' usual place, not beside the bubble (3.6) | **fixed**: it opens to the bubble's left, or to its right when there is no room | `before-3-6-bubble-pressed.png` | `after-3-6-bubble-pressed.png` |
| 15 | The thread showed no "links to what it made" (3.5) | **needs 6**, fixed as far as the page can: a turn's chips are read from its events (the files the runtime wrote, what its making calls answered; `talk/made.ts`, with tests), and the newest turn also carries the story's list | `before-3-5-composer-conversation.png` | `after-3-5-composer-conversation.png` |
| 16 | In the thread an old question stayed answerable beside the new one; the thread opened at its oldest line; a tool line showed nothing of what came back | **fixed**: only the newest open question takes an answer, older ones say "Not answered" or what was answered; it opens at the newest line; a tool line carries the first line of its result | `before-3-5-composer-conversation.png` | `after-3-5-composer-conversation.png` |
| 17 | The composer could leave a subject out but not add one, and `@` worked only as the first letter, by opening the launcher | **fixed**: a plus adds any canvas, card, app or item (sent with the message); `@` and the start of a name lists agents in place, arrows and Enter choose, and the name leaves the field | `before-3-5-composer-open-empty.png` | `after-3-5-composer-open-empty.png` |
| 18 | The launcher listed by name when empty (3.4: "recent ones first") | **needs 3**, fixed as far as the page can: what was opened lately leads, kept in this browser | `before-3-4-launcher-empty.png` | `after-3-4-launcher-recent.png` |
| 19 | The launcher had no "open in a window" hint, and the command key with Enter did what Enter does | **fixed**: the hint shows for a card, an app or an item; on an item that places a card or app it opens that card's window | | `after-3-4-launcher-window-hint.png` |
| 20 | The launcher said only a result's kind ("Canvas"), not where it lives; seven groups for a short list | **fixed**: "Canvas in Launch, open now", "Card on one canvas", "Item on Launch plan", "App, its server is running", "Agent, pricing and launch pages"; the mockup's four groups, with Recent, Values and Files when there are any | `before-3-4-launcher-typed.png` | `after-3-4-launcher-typed.png` |
| 21 | Choosing an agent for the composer, or a card to place, listed everything and scolded a wrong choice | **fixed**: the launcher takes the kinds to list | | |
| 22 | Home: no count per group, no word of when work last happened there | **fixed**: after each group's name, "3 canvases, changed 12 min ago" | `before-3-16-home-light.png` | `after-3-16-home-light.png` |
| 23 | Home: no faces of agents at work over a group or on a tile | **fixed**: the faces of agents with a mark on a canvas show by its group's name and on its tile. The example's echo agents change nothing, so for the picture the page was handed the core's `agent.presence` event as the core sends it | `before-3-16-home-light.png` | `after-3-16-home-agents-at-work.png` |
| 24 | Home: no links drawn between tiles | **needs 4**, fixed for links that point at a canvas itself: a curve from tile to tile with the count on it. Links into a canvas's items are not counted: no call lists them | `before-3-16-home-light.png` | `after-3-16-home-light.png` |
| 25 | Home: no sort and no pin | **fixed**: a control by each group's line sorts by recent or by name, pinned canvases first; the tile under the pointer shows a pin (kept as the tile's `metadata.pinned` in Home's document) | | `after-3-16-home-light.png` |
| 26 | Home: a new canvas was not made by double pressing empty space | **fixed**: a double press makes one in the group under the pointer; each group also ends in a dashed "New canvas" place, as the mockup | | `after-3-16-home-light.png` |
| 27 | Home: a new canvas "by drawing" (3.16) | **needs 9** | | |
| 28 | Home's shelf was empty (3.16: cards and apps on no canvas) | **needs 5**, fixed from the page: the shelf lists the cards placed nowhere and the person's own apps, each opening its window | `before-3-16-home-light.png` | `after-3-16-home-light.png` |
| 29 | Home opens small and bare: groups are 1,400 by 520 whatever they hold, three to a row, "New" and "Shelf" first, drawn with no region behind them; the mockup's regions hug their tiles | **needs 5 and 10**; left as it is in the shell | `before-3-16-home-light.png` | `after-3-16-home-light.png` |
| 30 | Open anything did not fly Home's camera to a canvas's tile before going in (3.16 "Finding") | **fixed** from Home: the camera flies to the tile, then the tile grows into the desktop. **Left** from another canvas: it would mean showing Home in between two desktops, a second engine started for a third of a second | | |
| 31 | A canvas changed from elsewhere showed no word of who changed it (3.2) | **needs 1**, fixed as far as the page can: a note beside the canvas's name for four seconds ("Ada changed this", "Changed by a file edit", "Changed on another screen"). Another screen of the same person is told apart from this one by counting this page's own changes, since the event does not say the page | | `after-3-3-window-gone-and-3-2-changed-elsewhere.png` |
| 32 | A window could not be moved to another desktop (3.3) | **fixed**: the pin in its top row opens "Show on every desktop" and "Move to another desktop" | | |
| 33 | A minimized window was taken off the page, so its app loaded again when it came back | **fixed**: it stays, hidden and asleep | | |
| 34 | A window said nothing when its app's server was starting or had failed, when its page did not load, or when its card or app was gone (3.3, C.4) | **fixed**: each is said over the body with the one thing to do (restart, load again, close); it waits a third of a second, so a thing that is only late never flashes it | | `after-3-3-window-gone-and-3-2-changed-elsewhere.png` |
| 35 | Minimized windows lay under the composer in the middle of the bottom edge, and the zoom at the right; the mockups have zoom left and the row right | **fixed** | `before-3-3-windows.png` | `after-3-3-windows.png` |
| 36 | A canvas could not be renamed from the page | **fixed**: "Rename this canvas" in the person's menu types over the name in the top row | | `after-3-1-person-menu.png` |
| 37 | First run did not look like its mockup: a progress line and an icon in place of the welcome, the three named steps and the choice | **fixed** | `before-3-14-first-run-1.png` | `after-3-14-first-run-1.png`, `after-3-14-first-run-2.png`, `after-3-14-first-run-3.png` |
| 38 | The empty canvas's hint sat in the middle, where the first thing is drawn | **fixed**: low on the screen with its icon, as the mockup. Its words stay "Press E to draw or write", which is what works | | `after-3-14-empty-canvas.png` |
| 39 | The folded composer with no agent opened a composer that could send nothing | **fixed**: it opens New agent | | |
| 40 | The person's menu had no New agent (3.6: "from the launcher or the person's menu") | **fixed** | | `after-3-1-person-menu.png` |
| 41 | The snap preview covered the window being dragged | **fixed**: it lies under that window and over the others | `before-3-11-snap-preview.png` | `after-3-11-snap-preview.png` |
| 42 | Menus and panels over drawings were hard to read: the glass was 82 in 100 solid and the mockups draw it 94 | **fixed** in the shell; a link's details are plain paper | | `after-3-2-item-menu.png` |
| 43 | A notice could not be dismissed | **fixed**: a press on its cross | | |
| 44 | The find bar offered Previous and Next with nothing found, and said "None drawn" when cards held matches | **fixed** | | |
| 45 | The count of links coming in is on the item's bar only when the item is selected (3.2 lists it with what is on the item) | **needs 8**; left | | `after-3-9-links-in.png` |
| 46 | "Items dragged in" to the composer (3.5) | **needs 11**; left. What is selected is already a subject, and the plus adds any item | | |
| 47 | The person's menu has no "sign out" (3.1) | **left**: the core signs nobody in (`docs/DECISIONS.md`), so there is nothing to sign out of | | |

## 3. Each screen against the spec

"Met" was already so; "fixed n" names the finding above.

### 3.1 The frame around every desktop

| The spec asks for | State |
|---|---|
| The canvas's name, which opens Home; an agent's colour while it changes the canvas | Met. The dot now breathes; fixed 36 adds renaming |
| Windows of this desktop, over everything else | Met; fixed 6 (the composer alone stays over them, as mockup 3-11) |
| Browse or edit, and the control that switches it | Met; the thumb slides (1.1) |
| Open anything and its key | Met; the hint is drawn right (1.5) |
| Light and dark, the person's menu (accounts, settings, sign out) | Met but for sign out (left 47) |
| Floating agents | Met |
| The composer, folded or open | Met |

Against mockup 3-1: the same row and the same corners now (zoom bottom left, composer bottom
centre, agents down the right edge). It differs in the canvas's own content only.

### 3.2 The desktop

| The spec asks for | State |
|---|---|
| The canvas edge to edge, panned and zoomed freely | Met (the engine) |
| Browse by default: cards work at once, links follow | Met |
| Edit on the control or E, Escape off; the tools; the current tool clear | Met; fixed 1 (one row, shape as one tool) |
| Hover and selection as thin square lines | Met (the engine) |
| The selection: outline, handles, size; for a link its ends and label | Fixed 3 |
| Agents' edits in their colour with cursor and name | Met (the engine, from `setPresence`) |
| On a card or app: its inspector and its window, in both modes | Fixed 2 (edit) and 11 (browse) |
| On an item with links: chips, and a count of links in | Chips met (the engine); the count needs 8 (left 45) |
| Zoom: the level, fit, selection, the way back | Met; fixed 35 (its corner) |
| Find on its key | Met; fixed 44 |
| States: empty, loading, changed by someone else with who | Fixed 38; loading met (it now waits a third of a second before showing); fixed as far as it goes 31 |

Against mockup 3-2: the tools, the bar over the card and the size tag are where the mockup has
them. The bar is 24 px higher than drawn, to clear the editor's turn handle.

### 3.3 Windows

| The spec asks for | State |
|---|---|
| A title bar with the app's name and icon; close, minimize, fill; drag, resize; a press brings it forward | Met; the icon is new (1.7) |
| A card opens at its own size with its canvas one press away | Met |
| Each desktop keeps its windows; move to another desktop, or show on every one | Fixed 32 |
| Minimized windows in a row at the bottom edge; the cycle key; a double press fills | Met; fixed 33, 35 |
| Agents' windows never take the person's focus | Met (the core) |
| Restart, reload, a server's state | Met |
| States: failed to load, still starting | Fixed 34 |

Against mockup 3-3: the same top row. One more control than drawn (the pin for desktops).

### 3.4 Open anything

| The spec asks for | State |
|---|---|
| One field over canvases, cards, apps, agents, items, files and commands | Met |
| Grouped by kind, each with where it lives; recent ones first when empty | Fixed 20; needs 3 (fixed in the browser, 18) |
| Enter opens it | Met; fixed 19 |
| Also chooses a link's target and the composer's agent | Met; fixed 5, 21 |

### 3.5 Composer and conversation

| The spec asks for | State |
|---|---|
| Folded: one control with the agent's face | Met; restyled (1.3) |
| Open: who (in place or `@name`), what about (each removable), the field, attachments, send and stop | Fixed 17; "items dragged in" needs 11 (left 46) |
| The thread: messages, tool calls as lines with what they changed, links to what was made; scrolls back; folds away | Fixed 16; needs 6 (fixed as far as it goes, 15) |
| Asks in the thread and on the bubble | Fixed 12 |

Against mockup 3-5: the thread's head, the two panels and the row of tools match. The stop button
is one more control than drawn.

### 3.6 Floating agents

| The spec asks for | State |
|---|---|
| A bubble per agent at work: face, name, ring, one line | Met |
| Idle shrinks to its face; stopped or failed says so | Met; a failed line is red, as the mockup |
| Drag, pin, tuck all away; a count when tucked | Fixed 13 |
| A press opens its progress beside it | Fixed 14 |
| A new agent from the launcher or the person's menu | Fixed 40 |

### 3.9 Links

| The spec asks for | State |
|---|---|
| Drawing a link with the tool or a handle; release anywhere to choose a target | Met (the editor) |
| Choosing a target across everything, with a label and how it shows | Fixed 5 |
| A link's details on selecting it | Fixed 3. Details are per item, not per link pressed: needs 7 |
| Links in, each followable | Met (the count's button in the item's bar, the list under it) |
| Broken links marked, with the last name and a way to point elsewhere | Fixed 4 |

### 3.11 Arranging windows

| The spec asks for | State |
|---|---|
| A window dragged to an edge fills that half or quarter; places are kept | Met; it glides there now; fixed 41 |
| The composer's subject follows the window last pressed, or the canvas | Fixed 7 |

### 3.14 First run and empty states

| The spec asks for | State |
|---|---|
| A deck, an agent account, a first canvas: one screen each, skippable | Met; fixed 37 |
| Each screen's empty state says what goes there and the one action | Fixed 38, 39; Home with no canvas says so with its button, as before |

Against mockup 3-14: the first step shows the deck's folder rather than "open a folder" or "make
a new deck": the core is started on a deck and has no call to open another.

### 3.15 Phone and tablet

| The spec asks for | State |
|---|---|
| Desktops as a switcher | Met (Home) |
| One window at a time filling the screen | Met |
| Tools in reach of the thumb | Fixed 9, 1 |
| The composer at the bottom | Met |
| Agents tucked to a count | Met on a phone; fixed 10 for a tablet |
| The inspector and the progress panel as sheets | Fixed 8 |

Against mockup 3-15: on the tablet the mockup draws the tools in the top row at 1,024 px with
mouse sized controls. With controls a finger can hit (40 px) they do not fit beside the rest of
the row at that width, so they sit at the bottom, where 3.15 asks for them; from 1,180 px they are
in the top row.

### 3.16 Home

| The spec asks for | State |
|---|---|
| Far out: groups as labelled regions with a count and where work happened; agents' faces | Fixed 22, 23; the regions' look needs 10 (left 29) |
| Middle: a tile with title, picture, when and by whom, the agents in it, links between tiles | Met for title, picture and words (the engine); fixed 23; needs 4 (fixed in part, 24) |
| Close: the tile shows its canvas live and goes in with no cut | Not built in the engine (`docs/DECISIONS.md`); the tile grows into the desktop |
| Arranging: drag tiles and groups; new canvas by drawing or double pressing; sort; pin | Drag met (edit mode); fixed 25, 26; drawing needs 9 (27) |
| Finding: open anything flies to the tile | Fixed 30 from Home |
| The shelf | Needs 5; fixed from the page 28 |
| States: first run, a canvas being changed, a picture still being made | The first two met; a tile with no picture yet shows its title alone |

Against mockup 3-16: Home has no mode switch in the mockup; it is kept, since dragging tiles and
groups is done in edit mode.

### 4, C.2, C.4, C.5

| The spec asks for | State |
|---|---|
| A canvas is a desktop; apps and cards as windows; each desktop keeps its own | Met |
| A link to this canvas flies, to a card or app opens or raises its window, to another canvas switches | Met |
| The desktop in front, cameras and windows restored on reload | Met; the agents' pin and place are kept too (asks 12) |
| C.2: hosts placed by the engine's table; cards take the pointer in browse mode | Met (the stage and the hosts) |
| C.4: a window on something gone stays, marked, until closed | Fixed 34 |
| C.5: one already open comes forward; a first size from the manifest, then its last place | Met (the core) |

## 4. Left as it is

- **47** No sign out: nobody is signed in.
- **30, in part** The flight to a tile happens only when Home is the desktop in front.
- **29** How Home is laid out and how its groups are drawn is the core's and the engine's.
- Three choices that differ from a mockup on purpose: the item's bar clears the turn handle, the
  tablet's tools sit at the bottom at 1,024 px, Home keeps its mode switch.
- In dark the example canvas's title is dark on dark: the example's own hard coded colours
  (`tools/demo-deck.mjs`), not the shell's.

## 5. What the shell needs from the core and the engine

Nothing is needed from the bridge.

| # | From | What, exactly | For |
|---|---|---|---|
| 1 | core | `canvas.changed` carries the page the change came from, as `workspace.changed` does (`"page": 7`, null when it was no page's). `Caller.page` is skipped when written | 31: telling this screen's changes from another's without counting |
| 2 | core | `link.resolve` answers an item's laid out box. A frame sized by its layout answers `"height": 0` (the note of the example: `{ x: 112, y: 200, width: 200, height: 0 }`) | A panel placed under the item instead of over it |
| 3 | core | `search.find` with no query answers what was opened lately first, as the api reference (`plugin/skills/api`) says ("recent things when empty"); it answers by name. That needs the workspace to keep the order of visits (`desktop.show`, `window.open`). Also `kinds: ["state"]`: the values cards and apps expose, as results | 18, 5: recents that follow the person across screens; values without asking each card |
| 4 | core | `link.incoming { url: "#canvas/x" }` with a way to include links to that canvas's items (`deep: true`), or one call that answers the count of links between every two canvases | 24 |
| 5 | core | Home's first layout (B.3): a group as big as its tiles and packed after the others, "New" and "Shelf" last, not 1,400 by 520 three to a row; and the shelf's own tiles kept by the core as B.3 says ("kept by the core"), not left empty | 28, 29 |
| 6 | core | What a turn made, said by the core: `made: [{ url, title }]` on the event that closes the turn | 15 |
| 7 | engine | The `selection` event says which link was pressed when the press was on an arrow or a chip (`{ selection: ["note"], link: "#item/…" }`). `docs/EDITOR.md` lists "a link is not a thing the selection can hold" as not done | 3: opening that one link's details at once |
| 8 | engine | A box for any item by id in screen pixels each frame it moves (`boxOf(id)`, or the selection's box in `FrameOut`). `hosts()` gives it for cards and apps only; for others the shell asks the core once per change, so the bar lags while an item is dragged. With it the shell can also put the count of links in on the item | 2, 45 |
| 9 | engine | On the canvas named `home`, a drag on empty space in browse mode answers an event `{ newCanvas: { box, group } }` | 27 |
| 10 | engine | Home's groups drawn as regions: a filled, rounded frame with its name inside its top edge (mockup 3-16), and a second line of words for a frame the page can set (`setCaption("#item/home/<group>", { detail })`), so the shell need not measure the name to write after it | 22, 29 |
| 11 | engine | An event when a drag of selected items leaves the canvas's element (`{ draggedOut: { ids, x, y } }`) | 46 |
| 12 | spec and core | C.4 names `agents.tucked` only. The shell now also keeps `agents.pinned` and `agents.place { right, top }` there (the core's merge takes them), and a pinned tile as `metadata: { type: "zimmo.tile", pinned: true }` in Home's document. Both want a line in the spec; E.4's `question` could carry `choices`, so a bubble need not read the conversation for them | 13, 25, 12 |
| 13 | engine | `zoom-fit` taking the insets the shell's chrome covers (`{ top, right, bottom, left }`): the 64 px it leaves clears the top row, but not the tools where they sit at the bottom, nor the agents down the right edge | Content clear of the chrome after a fit |

## 6. What was added to the checks

`suite/screens.test.mjs`, each against the real core and the built page: the top row as one line
and a window clear of it; the sliding thumb; keystroke hints; a card's controls in browse mode; the
item's bar above the card; a link's details, edited and removed; a broken link pointed elsewhere; a
target chosen with a label and a way of showing; the launcher's recent things, pictures per kind
and the window key; a window's icon, its life while minimized and "every desktop"; the composer's
subjects, `@name`, the thread's head, what was made and folding; a question answered from a bubble;
bubbles pinned, dragged and pressed; a change from elsewhere said; renaming; Home's counts and the
double press; Home's links, sort and pin; the flight to a tile; the phone's row, tools and sheet;
first run. `src/canvas/talk/made.test.ts` checks what a turn's events show it made.
