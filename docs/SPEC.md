# ZimmoCanvas: the spec

Version 0.40, 2026-12-12. The program is built and runs from a repository of its own, github.com/DotIN13/zimmo-canvas; section 13 says, design by design, what is built and what is not. This document is the design; change it when a decision changes, and log the decision at the end (section 16).

## 1. What it is

ZimmoCanvas is a canvas-centric workspace for one person and their agents, laid out like the desktops of a Mac. Each canvas is a desktop: it fills the screen as the background, and apps open on it as windows you can drag, resize and stack. Switching canvases is switching desktops, each with its own windows. Whatever window is in front, or the canvas when none is, is what you and your agents talk about. There is no sidebar: the screen is the canvas, with a few floating controls.

What it is for:

- **Thinking on canvases.** Drawings, designs, diagrams and HTML cards together on one infinite surface, drawn by a Rust engine compiled to wasm.
- **Talking to agents over what you see.** Pick any agent, ask about the window in front, or the canvas and your selection on it; the agent sees the same thing.
- **Watching agents work without reading transcripts.** Agents float over the workspace; one narrator agent on Haiku turns every agent's work into short progress stories you can open with a click.

## 2. Principles

1. **One page.** The whole app is one web page. Canvases and cards are drawn in it; only apps run in iframes.
2. **No sandbox.** Everything is written by the person or their agents. Cards run in the page with full access; apps run in same-origin iframes with full access. Safety comes from history: every change is attributed and can be undone (sections 3.12 and 12).
3. **A canvas is a desktop.** One canvas fills the screen as the background; apps open on it as windows, as on a Mac, and each canvas keeps its own windows. Cards and apps can also sit on a canvas itself.
4. **Minimal chrome.** No sidebar, no permanent panels. Controls float, appear when needed, and get out of the way.
5. **One engine.** One set of Rust crates owns the document, layout, text, picking and the editor. It runs in every page as wasm, where each frame and gesture is handled, and again inside the core, natively, for work no page is part of.
6. **Everything is linkable.** Every item, card, app, state value and control has a URL, so links, agents and the composer can point at it.
7. **Its own tools are apps.** Progress, Shadowheart, Documents and the rest are apps on the same bridge as anyone's (3.17).
8. **A whiteboard first.** A canvas opens ready to change: what the pointer is over lights up, a press selects it and the same press drags it, while cards and apps stay live. Browse mode, where nothing moves, is one key away.

## 3. Screens

What each screen must hold and do. How they look is left to the designer: the only fixed rules are no sidebar, no permanent panels, and controls that float over the content and get out of the way (principle 4). Each screen has a first mockup above it on the canvas, drawn as pen frames to react to and change by hand; they are a starting point, not the final look. "Always there" below means visible whenever that screen is in front; everything else appears on demand.

### 3.1 The frame around every desktop

Always there, on every screen:

- **The desktop's canvas**: its name, which opens Home (3.16) to switch desktops; a canvas an agent is changing shows that agent's colour.
- **Windows** (3.3) of this desktop, over the canvas.
- **Browse or edit**: which mode the canvas is in, and the control that switches it (3.2).
- **Open anything** (3.4) and its key (⌘K).
- **Light and dark**, and **the person's menu** (accounts, settings, sign out).
- **Floating agents** (3.6).
- **The composer** (3.5), folded or open.
- **What draws over what**, bottom to top: the canvas (with the bars on its selection), apps (the windows), the composer, the agents' indicators (3.6), then the floating controls (the canvas's name, browse or edit, the tools, open anything, light and dark, the person's button, zoom and new canvas) and the menus they open. The launcher, find, an item's menu and notices come above them all. A window filling the screen (full screen, or any window but a sheet on a phone) hides the floating controls and the indicators while it is open, as full screen on a Mac hides the menu bar, so its own top row is never under them.
- The frame's words and controls are interface, never text to select, and a pinch over them zooms nothing: the browser's page itself never zooms, only the canvas does.

### 3.2 The desktop: a canvas in the background

- The canvas edge to edge: drawings, HTML cards, apps, notes, links, panned and zoomed freely.
- **Edit, by default**: a canvas opens as a whiteboard, with nothing to switch on first. Its tools: select, hand, frame, text, note, shape, arrow, link, card (place an HTML card), insert (picture, file, app, document; files are saved in assets/). The current tool is clear.
- **Hover**: what a press would take lights up before the press: an item's own outline (round on a round item, along the line of an arrow), a handle under the pointer, a region's name. What lights up is what the press takes, and the cursor says what the press will do.
- **Press and drag**: a press selects on the way down, drawn in that same frame, and the same press, moved, drags: nothing is pressed once to select and again to move. Shift adds an item or takes it out. A drag from empty canvas draws a marquee that takes what it touches. A drag near the edge of the screen pans the canvas along.
- **What a press takes**: what the pointer touches, the topmost item drawn there, however deep it sits in groups and frames: a shape inside a group, the label on a button, a frame's own fill where nothing is on it. Hover lights the same item, so nothing is selected outside-in and nothing has to be gone into first; no key changes it, and Command held through a drag moves the touched item with snapping off. A double press types into words. A frame with no fill that lays out nothing is a **region**, an outline round things: its ground is the canvas's own (a marquee starts there), and the region is picked up by its name or its edge.
- **Cards and apps, live when asked**: in browse mode their buttons, inputs, links and text work at once. In edit mode a card or an app is an object like any other: a press selects it, a drag inside it or on its tab (its name, above its top left corner, shown while it is hovered or selected) moves it, and its corners and sides resize it. A double click on it makes it active, and does nothing more: from the next click its content takes the pointer and the keyboard, until Escape or a press on the canvas. A secondary press on it opens the canvas's menu for it. A card longer than its box scrolls inside it; a swipe it cannot take (past its end, or across a card that scrolls only up and down) pans the canvas.
- **Arrows**: an arrow is an item of its own (7.3). A press on its line selects it, with a handle on each end and one in the middle. Dragging an end joins it to the item it is dropped on (to the side it is dropped near, or to whichever side faces the other end when dropped in the middle) or leaves it free on the canvas; dragging the middle bends the line; a double press types its label. A selected item shows a link handle outside each of its four sides; a drag from one draws an arrow out of that side, or, let go on nothing, asks what to link to. An arrow follows the items it joins as they move.
- **The selection**: a 1.5 px outline in the accent colour with four small square handles on its corners and four link handles outside the middle of its sides; its sides resize too, and a drag from just outside a corner turns it. Its size shows only while it is resized. Several items have an outline each and one box round them all. A small bar floats by the selection with what can be done to it; for an arrow: straight, curved or elbow, its heads, dashed, flip, its label. No glow and no shadow. Agents' edits in progress show in their colour with their cursor and name, in both modes.
- **Typing**: a double press on a text, a note or a frame holding only words types in it, as Enter does with one selected; a double press on empty canvas starts a text there.
- **Browse, when asked**: one control or the E key switches the canvas to browse mode and back, and each canvas remembers which it was in. In browse mode it reads like a page: text in drawings can be selected and copied, link chips and text links follow with one press, nothing moves when pressed, and there are no outlines or handles.
- **On a card or app**: a way into its inspector (3.8) and to open it in a window, in both modes.
- **On an item with links**: chips for links that leave the canvas, a count of links coming in (3.9).
- **Zoom**: the zoom level, zoom to fit, zoom to selection, and a way back to where you were after following a link. Zooming into a canvas from Home, or out of it to Home, folds the composer.
- **Find**: a bar on ⌘F that searches this canvas's text and its cards', marks the matches and flies to each.
- **Layers**: the drawing at the bottom, cards and apps over it, the engine's outlines and handles over those, the floating controls and windows on top. Something drawn after a card that lies over it shows over the live card, and the card still works under it.
- States: empty canvas (a short hint of what to do first), loading, a canvas changed by someone else while open (their changes appear live, attributed).

### 3.3 Windows

- Apps open as windows on the desktop in front: a title bar with the app's name and icon, close, minimize and full-screen controls; drag to move, edges to resize; pressing a window brings it to the front.
- A card opened whole opens in a window too, at its own size, with the canvas it lives on one press away.
- **A window for each thing opened**: an app can be opened on something, as Documents is on a file or the Inspector on a card. Each thing has a window of its own, named for it, and opening it again brings that window forward.
- Each desktop keeps its own windows, as on a Mac: switching canvases shows that canvas's windows. A window can be moved to another desktop, or set to show on every desktop.
- Minimized windows tuck into a row at the bottom edge that shows when the pointer nears it; ⌘` cycles the windows of this desktop; double-pressing a title bar fills the screen.
- A new window opens at its app's or card's own size at a set place (250 across and 64 down, each next one 36 and 30 further, starting over after six); one closed on a desktop opens again where it was.
- Agents' windows open on top but never take the person's focus.
- An app's window shows restart, reload and, for a server app, its server's state (running, starting, stopped, failed with the error).
- States: an app that failed to load (the error and a restart), an app still starting.

### 3.4 Open anything (the launcher)

- One search field over canvases, cards, apps, agents, items on any canvas by name, files, and commands (new canvas, new card, new agent, toggle theme, show history).
- Results grouped by kind, each with where it lives; recent ones first when the field is empty.
- Enter opens it: a canvas becomes the desktop, a card or app opens in a window, an item on this canvas is flown to.
- Also used to choose a link's target (3.9) and the composer's agent (3.5).

### 3.5 Composer and conversation

- **Folded**: one control that opens it, with the current agent's face. At rest it reads a placeholder: ask this agent about this canvas, or this window. While the agent works or asks, it reads the agent's status in the placeholder's place, in the same words as the status line, and goes back to the placeholder when the work ends. The control keeps its size, so only the words change.
- **Open**: who it talks to (any agent, changed in place or with `@name`); what it is about (the window in front, or the canvas and the selection, and for a card or app "state and controls"), each removable; the message field; attachments (files, pictures, items dragged in); send and stop.
- **The status line**: one line on the open composer's top edge, like a tab it carries, says what is happening now: the tool running, the newest line of the reply, the agent's question with its answers, what was made; before anything was said, that the agent is ready. It spins for as long as the agent works. It is always there while the composer is open, unless the person hides it with the v at its end. Hidden stays hidden through new messages, other agents and a reload (C.4), until the person presses the chat button in the composer that shows it again; that button carries a small ring while the agent works and a dot when it asks. The line never covers the canvas.
- **The conversation**: pressing the status line opens the whole thread above the composer: messages, replies, tool calls folded to one line each with what they changed, links to what it made, earlier turns; one press takes it back to the line, and a new message from the composer always does. Whether the thread is open is kept in the workspace (C.4), so an app can open it: the Progress app's Conversation does (3.7), showing the line again if it was hidden.
- **Asks**: when an agent's runtime asks a question or wants a choice, it appears on the status line, in the conversation and on the agent's bubble, answerable from each; the folded composer reads the question.

### 3.6 Floating agents

- One bubble per agent at work, stacked along an edge: face, name, a ring showing progress, and one line of what it is doing now (from the narrator). While it works its bubble keeps one width, so only the words change.
- An idle agent shrinks to its face; a stopped or failed one says so.
- Drag to move, pin, tuck all away; a count when tucked.
- Press a bubble: the **Progress** app (3.7) opens on that agent's story, in a window beside the bubble.
- A new agent: from the launcher or the person's menu (3.10).

### 3.7 Progress

- The **Progress** app (3.17), opened from an agent's bubble (3.6), shows that agent's story: the task's title; who wrote the story (the narrator) and how fresh it is; overall progress; the steps, each with its goal, how it was done and the result, the current one marked; what the work made so far as links; the agent's latest question if it has one.
- Its window lists every agent's story, so the whole deck's work can be followed in one place, with how agents' work connects.
- Actions: place the story on a canvas as a progress card, talk (points the composer at this agent), stop, and open the full conversation.
- The app and the card are updated in place as the story changes, so nothing in them blinks while an agent works.
- **Progress card** (placed from the app): the same story, kept on a canvas and updated live while the work runs; the steps on one side, the log on the other, each log line with what it was for, how far it got, and its pictures or links.

### 3.8 Inspector (state and controls)

- The **Inspector** app (3.17), in a window of its own: opened from a card or app on a canvas (3.2), or from ⓘ in its window's title bar.
- **State**: each value with its name and current value, updated live; each copyable as a URL for links and agents.
- **Controls**: each with its label and its arguments as the right kind of input (choice, number, text, switch), and a way to run it.
- **Last change**: who changed what, and when (the person, an agent, the card itself).
- Actions: export the state (save as JSON beside the card, copy), send it to an agent, copy the card's URL.
- If the card or app exposes nothing, says so in one line.

### 3.9 Links

- **A link or an arrow**: an arrow joins two items on this canvas and is an item itself, drawn and changed on the canvas (3.2, 7.3). A link points from an item at anything else: another canvas, a card, an app, a state value, a file.
- **Drawing a link**: the link tool, pressed on an item, opens the launcher to choose its target; dragged from one item to another it draws an arrow instead.
- **Choosing a target**: search across this canvas, other canvases' items, cards, apps, exposed state values, files; a label for the link (optional) and how it shows (chip, hidden).
- **A link's details** (on selecting its item): its label, its target, follow, change target, remove.
- **Links in**: on any item, the list of what points at it, arrows that end on it among them, each one followable.
- **Broken links**: marked as broken where they are drawn, with the target's last known name and a way to point them elsewhere.

### 3.10 Agents and accounts

- **New agent**: name, face (picture or drawn), which runtime and model, which account pays, a short brief of what it is for.
- **An agent's page** (from its bubble or the launcher): its conversations, its current work, its settings (model, account, brief), reset, delete.
- **Accounts**: the person's Claude and other accounts, which agents use which, sign in and out; keys for apps.
- Opens as a window, the Agents app (3.17); never a permanent panel.

### 3.11 Arranging windows

- Drag a window to a screen edge to fill that half or quarter; windows keep their places on their desktop.
- A window is always within reach. One left where this screen does not reach, because it was placed on a wider screen or the browser's window has been made smaller, is drawn within the screen; the place it was left at is kept until the person moves it (C.5).
- The composer's subject follows the window last pressed, or the canvas when the person presses it.

### 3.12 History

- For the canvas, card or app in front: its changes over time, newest first, each with who made it (the person, which agent), when, and what changed (items added, moved, edited, removed).
- Preview any earlier version over the current one; restore it, or undo one agent's turn without touching other work.
- A card's history holds its code and its state together: look at an old version running in place, then restore the code, the state or both. Undoing an agent's turn takes back its canvas, code and state changes at once.

### 3.13 Settings

- Theme (light, dark, follow the system), the accent colour, language, the deck's folder, sync, keyboard shortcuts, screen reader support, which app opens each kind of file, and the places on this device that apps list files from.
- **Accent colour**: the colour every app uses for what is chosen or primary (the chosen row, the primary button, a bar that fills), chosen from a row of swatches beside the theme: each app's own (the default), eight colours, or any colour picked. Chosen, it replaces each app's own colour in every app at once, and the page's own accent (the shell's chosen controls, and cards, which take their tokens from the page) follows it; set back to each app's own, every app has its own colour again. Each app's icon keeps its own colour, so apps can still be told apart. Shades are worked out from the one colour so that words on it and in it read in light and in dark. Kept as `accent` in the settings, "#rrggbb" or null; anything else is refused. The canvas's selection outline, drawn by the engine, keeps its own blue for now.
- **Places**: folders of this device that Documents and Preview list beside the deck's own files, added by typing a folder's whole path (checked that it can be read) and taken out with a press. A file there is opened where it is and written back there.
- **Experimental**: features still being tried, each off until the person switches it on (`experimental` in the settings). For now one: zoom into and out of canvases (C.7).
- An app like any other, opening as a window (3.17).

### 3.14 First run and empty states

- First run: open or make a deck, sign in to an agent account, make a first canvas; one screen each, skippable.
- Each screen's empty state says what goes there and the one action that starts it.

### 3.15 Phone and tablet

- The same screens on touch: desktops as a switcher, one window at a time filling the screen, tools in reach of the thumb, the composer at the bottom, agents tucked to a count by default, the Inspector and Progress apps as sheets from the bottom. On a canvas a tap selects, a drag on the selection moves it, a long press picks up what is under the finger, and any other drag pans; every handle reaches twice as far for a finger.

### 3.16 Home: every canvas, by zoom level

The first screen, and the place zooming out always leads back to. Home is itself a canvas whose items are the person's canvases, so moving around it is the same pan and zoom as anywhere else, and zooming into a canvas goes into it.

- **Far out**: groups of canvases (a project, a client, a year) as labelled regions, each with how many canvases it holds and where work happened lately; agents at work show as their faces over the group.
- **Middle**: each canvas as a tile: its title, coloured boxes standing for what is on it, when it was last changed and by whom, the agents working in it, and its links to other canvases drawn between the tiles. A box sits where its item sits and keeps the item's own hue, muted; an item with no colour of its own is a grey box. No picture of a canvas is made for Home.
- **Close**: the tile and the canvas share one space, so zooming in changes who draws and never what is seen. The boxes grow with the tile; once it covers half the screen the canvas starts up unseen, and at four fifths it fades in exactly over its boxes and becomes the desktop in front: its tools appear, with its own windows. Nothing moves and no frame is empty. Zooming out until the canvas covers under two fifths of the screen, or one key, comes back to Home at the same place, the canvas shrinking into its tile (C.7). Going in and out by zooming alone is an experimental setting, off by default (3.13): with it off, a press on a tile, open anything, a link or the Home button still flies in and out, and zooming stays on the side it began.
- **Arranging**: drag tiles and groups where you want them; new canvas by drawing or double-pressing empty space; sort a group by recent or by name; pin a canvas to the top of its group.
- **Making, renaming and trashing a canvas**:
  - *Make*: the New canvas place at the end of each group, a double press on empty space, New canvas in the person's menu and in open anything. The canvas made comes in front with its title field open in the top row, "Untitled canvas" selected, so its name is typed at once; Enter keeps it, Escape keeps "Untitled canvas". One made with a title already (first run, open anything with words typed) is not asked.
  - *Rename*: Rename this canvas in the person's menu opens the same field in the top row. On Home, each tile has a menu, from its ⋯ button (in the tile's top right corner with its pin to the left, both shown while the tile is hovered or its menu is open) or a secondary press on it: Open, Rename, Move to the trash. Rename there types over the title in a field just above the tile, and Home stays in front. A canvas's name and every URL to it stay; only its title changes.
  - *Trash*: Move this canvas to the trash in the person's menu, or Move to the trash in its tile's menu. Nothing is asked first: the canvas waits in the trash 30 days, and a notice says so with Undo for ten seconds, which brings it back with its history and its tile where it stood (in New when its group is gone). From inside the canvas, Home comes forward; a canvas trashed on another screen while it is in front here does the same. Home itself cannot be trashed.
- **Finding**: open anything (3.4), a press on a tile and a link all fly the same way in: Home's camera to the canvas's tile, and on to the view last left there, so the person sees where it lives.
- Cards and apps not placed on any canvas sit on a shelf region of their own.
- States: first run (one empty group and a hint to make a canvas), a canvas being changed by an agent (its boxes change as it happens), a canvas still starting up when it is reached (its boxes hold the screen until it has drawn).


### 3.17 Built-in apps

ZimmoCanvas's own tools are apps, built on the same bridge as anyone's, so they can be changed or replaced like any other. They open as windows, and live in apps/ beside the person's own.

- **Progress**: every agent's story, kept by the narrator (3.7).
- **Shadowheart**: the voice companion, talking aloud with the person about the deck and its agents' work.
- **Documents**: opens markdown files, from the deck or anywhere on this device, each in a window of its own, written as they will read, with agents' edits shown to accept or reject (3.18).
- **Preview**: opens PDFs, from the deck or anywhere on this device, each in a window of its own, to read, mark up, fill in and rearrange (3.19).
- **Inspector**: a card's or app's state and controls (3.8), opened on the one it shows.
- **Agents**: agents' pages and accounts (3.10).
- **History** (3.12) and **Settings** (3.13).

### 3.18 Documents

A built-in app for writing. It opens real files where they are: a markdown file in the deck's assets, or anywhere on this device. A document is always Documents opened on its file, `#app/documents?open=<URL>`, a window or a canvas item of its own (D.10); the app opened on nothing is the list of files. A file picked in the list opens where the list is: that window, or that item on a canvas, becomes Documents opened on the file, the list kept open beside it, the same way Preview's library opens a PDF (3.19, D.10). Markdown is the one kind for now; Word and Google Docs come later through the same door (section 9).

- **The files** (the sidebar's first tab): the places documents live, the deck's assets and each folder of this device added in Settings, under Places (3.13), as small tabs over the list; the folder shown, step by step back up; its markdown files, newest change and size beside each; and a field to start a new document by its title. Recent documents and search by name are designed and not built.
- **A document's top row**: the sidebar button, its name and where it lives, read only when it is, and how saving stands (a quiet word with a dot: saved, saving, not saved with why); then formatted or plain markdown, find, and a menu to rename it or move it to the trash. Nothing else at rest.
- **One sidebar**: the files, the outline (the headings, a press goes to one) and the versions, as three tabs at its top, the one shown kept in the app's state. A sidebar button at the start of the document's top row, or `⌘\`, slides it closed so the page has the whole window, and slides it back, quickly (120 ms). With no document open the files always show, and the outline and versions say there is no document; in a narrow window the sidebar and the page take turns instead, with a way back.
- **The sidebar as wide as it is dragged**: a divider at its edge sets its width (180 to 480 px); at its narrowest its three tabs still fit, and nothing in it scrolls sideways. A divider is a hairline that takes no room, lit in the accent under the pointer; a double press puts its width back, and the arrow keys move it. The width is the app's own state, so every Documents window has it. In a narrow window there is no divider.
- **Written as it reads**: one pane, typed into directly, showing the document formatted. The markdown marks of the piece the caret is in show while it is there (the `**` round bold words, the `#` of a heading) and fold away when it leaves. Headings, lists, tasks that tick, quotes, code in its colours, tables, pictures, links, footnotes and maths are drawn in place. A switch shows the whole file as plain markdown.
- **Nothing jumps when a piece turns editable**: putting the caret in a piece takes away nothing that was drawn and moves nothing down the page. Short marks show in place on the caret's own line, and a heading's `#` hangs in the margin, so its words stay put. A picture, an equation and a footnote stay drawn, and their markdown shows in a strip that floats just under them, with the caret in it, while what is drawn follows the typing. A link's words are typed in place and its address in the strip. A table is edited as a table, cell by cell. One press on any of these opens it, and so does walking the caret into it with the arrow keys.
- **A press only places the caret**: a press between two lines, beside a line or under the last one puts the caret at the nearest place the text already has. It never makes a new line or an empty paragraph, as Decks's documents did. A line is made by typing, with Enter, and by nothing else.
- **The file is the truth, and there is no save**: what is typed goes into the document's text, which the core shares with every window and item of that document as one Loro history (D.11); it reaches the core within a moment, and the core writes the file from it. Two windows typing at once merge, each seeing the other's words come in. The app never rewrites markdown the person did not touch, so the file stays as its writers wrote it.
- **Agents' edits**: an agent edits the file with its own tools (or document.write), and its edit lands at once, in every window open on the document. The words it put in are tinted in its colour, the words it took out stay, struck through, and a mark in the margin shows whose edit it is; a chip on the edit under the pointer or caret says its name, with accept and reject. A bar over the page counts the edits waiting and from whom, steps through them, and takes or refuses them all. Accepting keeps the words and clears the marks; rejecting puts the old words back; typing inside an edit accepts it. The agent is told what was accepted and what was refused.
- **Other writers**: a change to the file by another program (an editor, git) arrives the same way, as an edit to review, said to be from another program.
- **Talking about it**: with a document's window in front, the composer's message is about it, and its agent is given what Documents exposes (D.6): the file's title and path, its outline, the words selected, the edits waiting, whether it is read only and how many words it has. The agent can go to a heading or find in it, and changes the file itself.
- **Versions** in the sidebar: one kept when typing pauses for a second and on both sides of every write from outside, each with who and why; any can be looked at and put back.
- **Find and replace** on ⌘F, in this document, in a bar at the top of the page drawn in the app's own kit: the words to find with how many matches and which one is selected (the first from the caret on is selected as they are typed), the way through them (Enter, Shift Enter), match case, a pattern and whole words as three small switches, and a second row opened on demand to replace one or all. Escape closes it.
- **On a canvas**: a markdown file dropped or inserted on a canvas becomes Documents opened on it there (`#app/documents?open=…`), live, at the size given, scrolling inside its box, its sidebar folded. Documents placed from edit mode is the list, and a file picked there turns that item into Documents opened on it. Renaming the open file moves the window or item to the new name; trashing it goes back to the list.
- States: a new empty document (a hint to start typing), a file that is gone (a bar says so, and offers to write it again where it was), a file that cannot be written (read only, said in the top row; nothing is saved), a file too large (over 8 MB) or not text (not opened, with why), a file changed while it was closed (the first window to open it shows the change as edits to review).

### 3.19 Preview

A built-in app for PDFs, carried from ZimmoOS's Preview: a reader, and the place to mark a PDF up, fill it in, sign it and rearrange its pages. It opens the real file where it is, in the deck's assets or anywhere on this device, and each PDF has a window of its own (section 9).

- **The library** (the app opened on nothing): the same places Documents lists (the deck's assets and the folders of this device added in Settings, under Places, 3.13), showing their PDFs, and recent ones. Pressing a PDF opens it where the library is, as Documents does: that window, or that item on a canvas (Preview placed from edit mode), becomes Preview opened on the PDF. Open another PDF, in its ⋯ menu, goes back to the library in the same place.
- **A PDF's window**: its pages in a column, scrolled and zoomed (fit the width, fit a page, a pinch); its name, the page being read and the tools in a row of the app's own, under the window's title bar. Words select and copy, links work, and the PDF's own outline is one press away. A selection starts anywhere: a drag from a page's margin, from between lines or from between pages selects from the words nearest where it started, and above a page's words counts as their start, below them as their end; the highlighter, underline and strike take words the same way.
- **Marks on words**: highlight, underline and strike through, by selecting words and pressing the mark, or by picking the mark and dragging over words.
- **Marks anywhere**: a pen, a box, an oval, a line, an arrow, typed words, and a sticky note that holds a comment. Each tool keeps the colour and width it was last used with.
- **A mark is an object**: what a press would take lights up, a press selects it and the same press moves it, with handles to resize, as on a canvas (3.2). Selected, it can be recoloured, given a comment, or removed. A mark the PDF came with can be picked up and changed the same way.
- **Basic edits**: fill in a form's fields; write words anywhere on a page; sign, with a signature drawn once and kept; turn pages; remove them; move them by dragging their small pictures; add a blank page; add the pages of another PDF; take pages out as a PDF of their own.
- **The file is the truth**: there is no save. Every mark is written into the file as a real PDF annotation, so any other reader shows it, and the PDF itself is kept as it came: a signature it carries stays valid. Changing its pages is the one thing that rewrites it; Preview asks first when the PDF is signed.
- **A side panel**, on demand: the pages as small pictures, the outline, and every mark with who made it and its comment; pressing one goes to it. The PDF's versions are there too, and any can be put back. Its button starts the top row, before the PDF's name, as Documents' sidebar button does, drawn in ink while the panel is open.
- **Agents**: an agent reads a PDF's words, finds in it and lists its marks, and can mark a passage by quoting it, leave a note, write on a page, fill a field and change pages. Its marks carry its name and colour, and one press removes all of one agent's. Only the person signs.
- **Find** on ⌘F, across the whole PDF.
- **On a canvas**: a PDF dropped or inserted on a canvas becomes Preview opened on it there (`#app/preview?open=…`), live, a page tall, as an item to move and resize; its window is one press away (Open in a window).
- States: a PDF that asks for a password (asked once, then remembered on this device), a file that is gone, a file that cannot be written (read only: marks are kept beside it and said to be), a PDF that cannot be read (says why), a very large PDF (pages are drawn as they come near).
- Left out: rewriting the PDF's own words, blacking words out for good, signing with a certificate, and reading words out of a scan.

## 4. Desktops and windows

- **A canvas is a desktop.** One fills the screen at a time (`#canvas/<name>`), chosen from Home (3.16) or open anything; zooming out of it goes back to Home.
- **What a window holds**: an app (`#app/<name>`), an app opened on something (`#app/documents?open=<URL>`), or a card opened whole (`#card/<name>`), with its place, size and stacking order on its desktop. How windows look and behave is in 3.3.
- Opening a link (section 7) to something on this canvas flies the camera to it; to a card or app it opens its window here, or brings it forward; to another canvas it switches to that desktop.
- Cards and apps can also sit on a canvas itself, as items, moving and zooming with it.
- The desktop in front, each canvas's camera and every window's place are remembered per person and restored on reload.

Detailed designs: A.1 URLs, C.4 Workspace state, C.5 Windows (appendix).

## 5. Architecture

```
 the page (one document)
   ├─ the shell: desktops and windows, composer, tools, floating agents, launcher      (Solid, small)
   ├─ the engine (Rust → wasm): document, layout, text, pick, editor, overlays, tiles on WebGPU
   ├─ cards: HTML in shadow roots, laid over the engine's drawing where the engine places them
   └─ apps: same-origin iframes, placed the same way
 the core (Rust, native): deck folder, histories (Loro), one API schema, sync,
   agents' sidecars, and the same engine for work no page is part of
```

- **The API schema.** One list of every call and event, with arguments and who may use it. The shell, the CLI, the SDK, the agents' MCP tools and the card and app API are generated from it.
- **The core** keeps the deck folder on disk, each canvas's history, and runs each agent runtime (Claude, Codex and others) as its own process: turns in, events out.
- **One WebSocket** (`/ws`) between page and core, carrying calls by id and events, with a limit on what may queue.
- **A core of its own.** ZimmoCanvas stands in its own repository and builds alone. Its core follows the design of ZimmoOS's (one API schema, windows, agent runtimes as sidecars), written again here with canvases, cards, links, pictures and Home; what was carried in from Decks and ZimmoOS is listed in 5.3.

### 5.1 Languages

| Language | Writes | Why this one |
|---|---|---|
| Rust, 2024 edition | The core and the engine | One language holds the document everywhere: the same engine runs in the page and inside the core |
| TypeScript 7 | The shell, the bridge, built-in apps, agent sidecars | The page's own language, and Node runs it as written |
| WGSL | The engine's shaders | The shader language of WebGPU, the browser's graphics interface |
| JSON Schema | The API schema | Plain data: the core checks every call against it, and the Rust and TypeScript types are generated from it |

Cards stay HTML, CSS, JS and JSX: what agents write best. No Python, no Go, no second server language.

### 5.2 The stack

The parts the program is built from, at the versions its Cargo.toml and package.json name. The last column says where each was used before; three were new here: notify, jsonschema and oxc; CodeMirror, Loro's JavaScript build and KaTeX come with Documents (3.18); pdf.js, pdf-lib and lopdf with Preview (3.19).

| Part | Where | Version | Its job | Used before in |
|---|---|---|---|---|
| tokio, axum, tokio-tungstenite | Core | 1, 0.8, 0.29 | Web requests, the WebSocket, the tools door for agents, a server app's own WebSocket passed through | ZimmoOS |
| loro | Core | 1.19 | Histories of canvases and cards | ZimmoOS |
| SQLite (rusqlite) | Core | 0.43 | Events, the log of calls, the link and search indexes | ZimmoOS |
| serde, reqwest | Core | 1, 0.13 | Reading and writing JSON; calls out to the web | ZimmoOS |
| notify | Core | 9 | Watching the deck's files | new here |
| jsonschema | Core | 0.65 | Checking each call against the API schema | new here |
| oxc | Core | 0.162 | Turning jsx into js when a card is served | new here |
| wgpu | Engine | 30 | Drawing on WebGPU, with WebGL 2 behind it | Decks |
| parley, swash | Engine | 0.12, 0.2 | Laying out text and shaping its letters | Decks |
| kurbo | Engine | 0.12 | Curves and geometry | Decks |
| lyon_tessellation | Engine | 1 | Turning shapes into triangles to draw | Decks |
| wasm-bindgen | Engine | 0.2.129 | The engine's face in the page | both |
| image, resvg | Engine, core | 0.25, 0.49 | Reading pictures; drawing SVG for the pictures the core makes | Decks |
| Solid | Shell | 2.0 | The shell's screens: it redraws only what changed | ZimmoOS |
| Vite, Vitest | Shell | 8, 5 | Building, and tests of single functions | ZimmoOS |
| Plain CSS kit | Shell | ZimmoOS's | One set of colours and sizes for shell, cards and apps | ZimmoOS |
| Playwright | Shell | 1.62 | Checks in a real browser, one per screen | both |
| CodeMirror | Documents | 6 | The page a document is typed into: the file's own characters, with what is drawn laid over them | new with Documents |
| loro-crdt | Documents | 1.20 | Loro's JavaScript build (its WebAssembly fetched once, beside the page): a document's text in the page, merged as the core merges it with the same Loro | new with Documents |
| KaTeX | Documents | 0.16 | Maths drawn in place, as MathML | new with Documents |
| pdf.js | Preview | 6 | Drawing a PDF's pages, its words, links and form fields | ZimmoOS |
| pdf-lib | Preview | 1 | Rewriting a PDF's pages: remove, move, add, take out | ZimmoOS |
| lopdf | Core | 0.47 | Writing marks into a PDF as an update at its end, and reading them back | ZimmoOS |
| Node sidecar | Agents | 24 | One process per agent, lines of JSON in and out | ZimmoOS |
| Claude Agent SDK | Agents | 0.3 | The first agent runtime; Codex and others after | both |
| Tauri | Mac app | 2 | The Mac app: not built yet | ZimmoOS |

- **Indexes go in SQLite**: who links to what, and search, are lookups, so they are tables in `.zc/core.sqlite`, not JSON files.
- **Solid for the shell, plain TypeScript for built-in apps**: as ZimmoOS's own shell and apps are.
- **Not chosen**: React (a larger runtime that redraws more; both shells that exist are Solid); Tailwind, which Decks uses (its class names would live in the shell only, while plain CSS colours and sizes are shared with cards and apps); Electron (Tauri uses the Mac's own web view, which passed 30 of 30 trials for ZimmoOS); a Node server, as Decks has (a Rust core shares the engine with the page, and Node stays only in the agents' sidecars); esbuild for jsx (a separate program to ship and start, where oxc is a library inside the core).

### 5.3 The codebase

```
zimmo-canvas/                 one Cargo workspace, one npm package
  api/                        zimmo.api.json, every call and event; canvas.schema.json; bridge.schema.json
  crates/
    zimmo-history/            histories on Loro, for canvases, cards, files and documents' texts
    zimmo-engine/             doc, scene, text, paint, render, gpu (the drawing); edit (the editor);
                              web, its face in the page; shot, its face inside the core
    zimmo-core/               the core, as a library: a file per group of calls, canvas/, agents/
    zimmod/                   the program that starts the core
  src/
    canvas/                   the shell, in Solid: core, stage, desk, chrome, talk, agents, device
    bridge/                   makeBridge and /zimmo.js, for cards and apps
    apps/<name>/              built-in apps, in plain TypeScript, each with its app.json
    sidecar/                  one agent runtime per process
  plugin/skills/              what agents are taught: three written by hand, three made from api/
  rules/                      what differs by device and browser (devices.json), and how editing
                              behaves (editing.json); tests read them
  suite/                      checks against the running program, per call and per screen
  tools/                      gen-api, build-engine, demo-deck
  docs/                       this spec, DECISIONS.md and a document per layer
```

A repository of its own, github.com/DotIN13/zimmo-canvas, standing apart from Decks and ZimmoOS.

- **Where the engine runs**: every gesture and every frame is handled by the page's own engine, never by asking the core. The core's engine does three jobs: pictures for Home when no page shows that canvas, measuring what an agent inserts, and taking in a file edited by hand.
- **What may use what**: pages reach the core only by API calls over the WebSocket, and the engine only through its wasm face; the core uses the engine as a Rust library; a lower layer never knows a higher one.
- **A file is one subject**: named for it, up to 1,000 lines, opening with a sentence, the main thing first. Split where the subject divides, never by a line count.
- **Call groups match file names**: `link.resolve` is in links.rs, `card.restore` in cards.rs, so the API schema is the map of the core.
- **Tests sit beside the code**: windows.rs with windows_tests.rs, bridge.ts with bridge.test.ts; the checks against the running program are in suite/.
- **Generated code is kept, never edited**: it lives in gen/ folders so a change to the API shows as a diff, and a check fails when it is stale.
- **A rule comes first**: new behaviour is a row in rules/, then a test from that row, then code. Old code is never the reference.
- **Each program builds alone**: `cargo build -p zimmod`, so one program's features never leak into another.

| Came from | Is now |
|---|---|
| Decks's drawing engine, packages/stage | crates/zimmo-engine: doc, scene, text, paint, render and gpu, reworked |
| ZimmoOS's zimmo-pen | zimmo-engine/edit; its own drawing code was left behind |
| Decks's card runtime, packages/card-host | src/bridge, with an adapter (old-card.ts) so Decks cards still run |
| ZimmoOS's contracts/tools.json | The model for api/zimmo.api.json |
| ZimmoOS's sidecar for Claude | src/sidecar |
| Decks's measured device rules | rules/devices.json |
| Decks's editor in TypeScript | Not carried: the engine edits |
| Decks's Node server | Not carried: the core takes its place |

### 5.4 The editor's code

Editing (3.2, C.8) is carried by the engine's edit crate, which stays pure logic: it is handed an input and a view of the canvas, and answers the edits to make. What whiteboard editing changes, file by file; a file not named stays as it is.

```
crates/zimmo-engine/
  scene/src/
    arrows.rs           the router, as it is: two ends, a route and a bend in, the line out
    connectors.rs       new. Arrow items: reads each one's metadata, finds its ends' boxes,
                        routes it, and bakes the line back into the path (B.8)
    links.rs            chips and linked words only: no arrows
    shapes.rs           new. An item's own outline as a path: a rounded box, an ellipse, a line
  edit/src/
    target.rs           new. What is under the pointer and what a press there would do, as
                        one answer. Hover, the cursor and the press all read it
    pick.rs             which item a point means: what it touches, regions seen through
    handles.rs          new, out of select.rs. The box round a selection: corners, edges,
                        turn zones, side dots
    select.rs           the selection: a press, Shift, the marquee
    arrow.rs            new. An arrow in hand: drawn by the tool or out of a side dot, an
                        end moved and joined, the middle bent
    hosts.rs            new. Cards and apps in edit mode: live, selected by a press inside,
                        held by tab and edge
    drag.rs             moving: arrows follow, free ends move along, the screen's edge pans
    link.rs             links as chips: the link tool, the link and unlink edits
    gesture.rs          the gesture machine, with two new gestures: end and bend
    overlay.rs          what to paint: hover by shape, square handles, an arrow's handles
    gen/rules.rs        generated from rules/editing.json: every number of C.8
  paint/src/overlay.rs  how each kind of the overlay looks
  web/src/              the face: hostPointer, and the cursors' names
crates/zimmo-core/src/canvas/
  arrows.rs             new. Arrows on the core's side: baking for agents' and hand edits,
                        the upgrade of old arrow links, the answer that refuses show: "arrow"
  links.rs              the index also holds each arrow that joins two items
src/canvas/
  stage/Stage.tsx       tells the engine where the pointer is inside a card, and times a
                        long press there
  stage/world.ts        cards and apps take the pointer in both modes, none during a gesture
  stage/cursors.ts      new. The cursor CSS lacks, as a small picture: turn
  chrome/ItemBar.tsx    the bar by the selection
  chrome/ArrowBar.tsx   new. An arrow's bar: route, heads, dashed, flip, label
api/canvas.schema.json  the arrow's metadata; show loses "arrow"
rules/editing.json      new. C.8 as data: each row of its table and every number
suite/editing.test.mjs  new. One check against the running program per row of the table
docs/EDITOR.md          written again from C.8
```

- **One answer under the pointer**: target.rs works out once what the pointer is over. The hover outline, the cursor and the press are all read from that one answer, so what lights up can never differ from what a press takes.
- **The rules are data**: every row of C.8's table and every number (reach, travel, sizes) is in rules/editing.json. tools/gen-rules.mjs writes them into the engine and the page as constants; the edit crate's tests and the live checks are written from the rows, one each.
- **An arrow's line has one home**: scene/connectors.rs routes and bakes. The page's editor calls it while a drag runs, and the core calls the same function for an agent's insert and for a file edited by hand.
- **The page adds no gesture logic**: it forwards the pointer inside a card and times a long press. Everything else is the engine's, as before (C.1).
- **Built in this order**: each step with its tests: the rules file and the new look; the target and regions, with edit as the default; live cards; arrows as items, with baking and the upgrade; an arrow's handles and its bar; the live checks and docs/EDITOR.md.

Detailed designs: A.2 The API schema, A.3 Who is calling, A.4 The WebSocket (appendix).

## 6. The engine and editor (Rust, wasm)

- **Owns the document** for each open canvas: a pen tree in a Loro history, applied change by change.
- **Lays out and measures** with pen's rules (flex and absolute), the same in the page and in the core.
- **Draws** with wgpu on WebGPU (WebGL 2 as fallback): tiles, crisp text at any zoom, images (PNG, JPEG, WebP, GIF and SVG) decoded off the main thread; an SVG, which a worker cannot read, is drawn by the page and handed back.
- **Picks and snaps** from its own spatial index.
- **Edits by default**: a canvas opens in edit mode (3.2). In browse mode the engine follows links on one press and paints no outlines. In browse mode cards and apps take the pointer directly; in edit mode only the one a double click made active does.
- **Text on demand**: no copy of the text sits in the page. Real see-through text is made only for the item under the pointer, so the browser does the selecting and copying; find is ZimmoCanvas's own, drawn by the engine; a reading copy for screen readers is made when asked for (C.6).
- **Runs the editor in edit mode**: hover, select, move, resize, turn, draw, join with arrows, link, group, align, undo. Gestures go straight to the engine, which works out once what is under the pointer, so the hover outline, the cursor and the press always agree. It paints its own overlays in the frame of the input that changed them: hover outlines that follow an item's shape, selection outlines, square handles, guides, an arrow's handles. The shell only reads a settled selection (C.8).
- **Routes arrows**: an arrow item is routed at every layout from what it joins, so it follows in the same frame, and the line it drew is written back into its path with the same change (B.8).
- **Places DOM**: each card's shadow root and each app's iframe gets a transform from the engine once per frame, so they move with the canvas without lag, and its corners from its item's `cornerRadius` (12 when it sets none), the same as its frame is drawn with.
- **Keeps the layers in order**: the drawing canvas, the cards and apps, then the overlays canvas. What is drawn after a card and lies over it is painted again on the overlays canvas, cut to the card's box, so it shows over the live card while the card keeps the pointer.
- **Text editing** in place uses a real text field laid over the text while it has focus, for the keyboard, IME and screen readers.
- **Going into a canvas**: on Home each canvas is a portal item, drawn by Home's own engine as coloured boxes from that canvas's outline. Home and each canvas share one space: a tile shows the canvas's whole window, so every camera on Home has an exact twin in the canvas. As the tile grows the page starts that canvas's engine unseen, lays its stage over Home at the twin camera, and fades it in; the camera then belongs to the canvas. Leaving works out Home's twin and runs the same steps backwards. The engine says where each canvas's window lies on Home, and the page works out from the two cameras how much of the view it covers; there is no zoom limit over a tile, and none below inside a canvas (C.7).
- **Runs in two places**: in every page, one engine per open canvas, for every frame and gesture; and inside the core, natively, only for pictures when no page shows a canvas, measuring what an agent inserts, and taking in a hand-edited file.
- Where it came from: Decks's stage engine, which drew pen, measured text and picked, and ZimmoOS's zimmo-pen, the editor in Rust. Joined and reworked, they are zimmo-engine: nine crates, about 27,000 lines of Rust (5.3).

Detailed designs: C.1 The engine boundary, C.2 Placing cards and apps, C.3 Pictures, C.6 Text on demand, C.7 Going into a canvas, C.8 Editing on the canvas (appendix).

## 7. The document: pen, with two additions

The file format is pen.dev's `.pen` (version 2.26), kept openable in pen.dev. Pen stays pen: the only additions are **the card item** and **links**, both of which pen.dev keeps in the file and ignores. An arrow needs no addition: it is a pen path that says what it joins in pen's own `metadata` (7.3). Anything richer than pen draws (tabs, charts, state, inputs, media, maths, code) is an HTML card's job.

Every item type and field the engine draws is written down in `api/canvas.schema.json`, which the canvas-items skill is generated from; the generator refuses a field the engine never reads. A note is drawn as a square sticker: one colour, nearly square corners, lifted by a shadow, as tall as it is wide unless its words need more. An `image` item is a box filled with its picture.

### 7.1 Links between objects

Any item may point at any linkable thing.

- **`links`** on any item: `[{ "href": "<URL>", "label": "depends on", "show": "chip" | "none" }]`, named like pen's own text links. `href` is a URL from section 4, including another item on this canvas (`#item/<canvas>/<id>`, or just `<id>`), an item on another canvas, a card, an app, or an app's or card's exposed state (`#app/notes/state/selected`).
- **Shown** as a small chip at the item's corner; in browse mode a press on a chip follows the link, and in edit mode it selects the item, whose bar follows it. `show: "none"` hides the chip and leaves the item itself as the way to follow. An arrow between two items is an item of its own (7.3).
- **In text**: a link inside a text item's content, as markdown `[words](#item/plan/pricing)`; pen.dev shows the words as written.
- **A `link` item**: a standalone chip pointing at a URL, for To do lists and indexes.
- **Backlinks**: the core keeps an index of who points at what, so an item can list what links to it, and a deleted target leaves its links marked broken, never silently removed. An arrow that joins two items is in the index too, as a link from the item at its start to the item at its end.
- The editor's **link tool** adds a link to the item pressed, with the launcher to choose its target; dragged to another item it draws an arrow.

### 7.2 The card item

- `{ "type": "card", "url": "#card/<name>", "x", "y", "width", "height" }`: an HTML card placed on the canvas. `url` works as on pen's own browser item: the card's URL (a relative path works too); the card itself lives in the deck's cards/ folder, shared by every canvas. The engine reserves its box and places the card's DOM over it (section 8); pen.dev sees an unknown item and keeps it.
- Optional: `cornerRadius`, `stroke`, `strokeWidth`, `effect` (its frame on the canvas, with pen's own field meanings), `links`. `cornerRadius` rounds the live card too; a card rounded in its own HTML for when it stands alone uses the same radius.
- The card's own look and behaviour live in its folder, never in the pen file.

### 7.3 Arrows are items

Pen has no connector. An arrow is a pen `path` whose `metadata` says what it is: `{ "type": "arrow", "start": End, "end": End, "route", "bend", "heads", "label" }`. An end is an item, with the side it keeps to and the place along it when it keeps to one (`{ "item": "<id>", "side": "right", "along": 0.5 }`), or a point of the canvas (`{ "x", "y" }`). The engine routes the arrow at every layout, so it follows what it joins, and writes the line it drew back into the path's own `geometry`, `x`, `y`, `width` and `height` with the change that moved it: pen.dev opens the file and shows every arrow where it is. Being an item, an arrow has an id, a place in the order and a stroke of its own, and can be selected, bent, joined again, copied and removed (3.2). One that joins two items is a link from the first to the second: it is in the backlinks with its label, so it still means something an agent can read. A link with `show: "arrow"`, as files before version 0.10 had, becomes an arrow item when the core opens its canvas (B.8).

### 7.4 Apps use pen's own `browser` item

An app on a canvas is pen's `browser` item with `url` set to the app (`apps/<name>/`), so it needs no addition. The engine places the app's iframe over the item's box. An app opened on something is placed the same way, by its whole URL: a markdown file dropped on a canvas becomes Documents opened on it (D.10).

### 7.5 Kept outside the pen file

What is not drawing stays out of the file, so the file stays pen: the canvas's history and who changed what (Loro, beside the file), comments, agents' presence and cursors, each person's camera, and the backlink index.

### 7.6 Portals for Home

Home (3.16) needs a canvas shown inside a canvas, entered by zooming. Rather than a third addition, the card item points at a canvas: `{ "type": "card", "url": "#canvas/<name>" }` draws that canvas as coloured boxes, from its outline, and zooming in enters it (B.3, C.7). Home's tiles are made this way.

Detailed designs: B.1 The pen schema, with two additions, B.2 Links, B.3 Home's layout, B.8 Arrows (appendix).

## 8. Cards

- A card lives in the deck's own `cards/<name>/` folder, not inside a canvas, so any canvas can place it. Every placement shows the same card, and a change to it shows everywhere; Duplicate makes a separate copy when one is wanted.
- Each card has a manifest, `card.json`: its title, default size, whether it grows, and the files it depends on. `index.html` holds only the card's HTML; nothing about the card's frame is written into it.
- The watcher watches only `index.html` and the files the manifest lists, so files a card writes or keeps for itself never redraw it.
- **Code refreshes, state does not**: when a code part changes (html, js, jsx, json, the manifest) the card starts again with its state as it was; a css part restyles it in place; a state change never refreshes, the card is only told which keys changed (D.9).
- **One history per card**: past versions of its code parts and of its state are kept together in `card.loro`, so either can be restored and an agent's turn undone; pictures, video, fonts and files it does not list are not kept (D.8).
- **Only parts in a card's folder**: html, css, js, jsx and json, its parts and its state. Images, video, audio, fonts, PDFs, data and shared code go in the deck's `assets/`, foldered by project (workspace), as in `#asset/pricing/hero.png`; what every project uses goes in `assets/shared/`. Files too big for the deck stay outside it, named by a `file:///` or web URL. `card.json` lists what it uses.
- **Canvas folders hold no cards and no files**: only the canvas itself (`canvas.pen`), its history and its comments. A picture or PDF dropped on a canvas is saved in `assets/` and placed by its URL.
- A card is HTML, as in Decks: one screen, its own styles, a module handed the bridge (D.1), the same object apps get.
- **Drawn in the page**, in a shadow root of its own (for style isolation only), placed by the engine. No iframe, no sandbox.
- Light at rest: heavy work waits until the card is in use (`zimmo.view.active`), and stops when it is not.
- **Built responsive**: a card works at any size, placed small or large, resized, in a window from 280 by 180 to the whole screen, on a phone. It adapts to its own size (container queries on `card`), never the screen's, and measures with `zimmo.view` or `clientWidth`, never its size on screen, which the canvas's zoom changes.
- Its words select and copy like a page's; content longer than its box scrolls inside it.
- **Opened on something**: like an app, a card can be opened on a URL (`#card/chart?open=%23asset/launch/q3.json`), and then keeps state of its own for it (D.10).

Detailed designs: D.1 The bridge, D.3 A card's folder, D.4 The card's state, D.8 Card history, D.9 Refreshing a card (appendix).

## 9. Apps

- An app is a folder with a page and, if it needs one, a server (`app.json`: static or server, start command).
- **The only iframes**: an app runs in a same-origin iframe, in a window or on a canvas, with full access to the page's API.
- A server app is started by the core on demand and stopped when idle; its data lives in its folder.
- **Built responsive**: an app works in a window from 280 by 180 to the whole screen, on a canvas, on a phone (its window fills the screen) and in a plain browser tab.
- Framed in ZimmoCanvas, a pinch over an app zooms nothing; in a tab of its own the browser may zoom it.
- **Opened on something**: an app can be opened on a URL: a file, a card, anything (`#app/documents?open=<URL>`). Each thing an app is opened on is an **instance** of it with a URL of its own, so it has its own window, can be linked to, and can sit on a canvas. Opened on nothing, the app is its plain self. An app can open itself on something else in the place it is (open here): its window, or its item on a canvas, becomes that instance.
- **Says what it opens**: `app.json` lists the kinds of file an app opens. Opening a file's URL, from a link, the launcher, a drop or an agent, opens the app set for its kind on that file. Settings keeps which app that is; until the person chooses, it is the first app that opens the kind.
- **Three places for a value**: the app's own state, one for the whole app, shared by every instance (a preference: the type size); each instance's own state, one for each thing the app is opened on, the same wherever that instance shows (a choice made for this file: formatted or plain, where it was left); and the page's own memory, for what only one open page needs (the caret as it moves), which is not saved. The first two are kept in the app's one history, keyed by the URL opened on, and are saved, exposed, undone and told to an agent alike. Two windows on two files share only the app's own state; a window and a canvas placement of the same file share the instance's too (D.12).
- **Files anywhere on this device** are read and written through the API by their `file:///` URL, as the deck's own are by theirs. There is no sandbox (principle 2), and a file outside the deck is never copied into it.

Detailed designs: D.2 The bridge in an app, D.5 app.json, D.10 Instances, D.11 Documents, D.12 Instance state, D.13 Preview (appendix).

## 10. Exposing state and controls: `zimmo.expose`

Cards and apps tell the workspace what they hold and what they can do, so the person, agents and links can read and drive them without knowing their insides.

```js
const exposure = zimmo.expose({
  title: "Pricing",
  computed: () => ({ total }),                                      // worked out from its state
  controls: {
    setPlan: { label: "Set plan", args: { plan: ["Solo", "Team", "Business"] }, run: ({ plan }) => choose(plan) },
    addSeat: { label: "Add a seat", run: () => seats.value++ },
  },
});
exposure.changed();                                                  // say a computed value changed
```

- **State** is what the card saved (section 8) plus any computed values, plain JSON, pushed whenever it changes. Each value has a URL (`#card/<name>/state/plan`) that links and agents can use. An instance's own state is exposed under the instance's URL (`#app/documents/state/mode?open=<URL>`).
- **Controls** are named actions with labelled arguments (a list of choices, a number range, text, a boolean). Agents call them through the API (`control.run`, the same for cards and apps); the person can press them from the inspector.
- **The Inspector** (3.8) shows the person a card's or app's state, runs its controls, and exports the state.
- The same object is what ZimmoOS apps already call (`zimmo.expose`), so the two share it.

Detailed designs: D.6 zimmo.expose, D.7 The controls descriptor (appendix).

## 11. Agents

### 11.1 Floating agents

What the person sees of an agent at work is in 3.6 and 3.7. Behind it:

- A bubble's one line and its ring come from that agent's progress story (11.2, E.4).
- When an agent works on the canvas in front, a small cursor in its colour shows the item it is changing (E.5).

### 11.2 The narrator: one agent for the deck

- One narrator for the whole deck: an ordinary Claude agent, run by the same runtime adapter as any other, on Claude Haiku 5.5, with auto permission, so it never stops to ask.
- The core wakes it with a turn whenever any agent has new events, naming whose and which. It reads them, and anything else it wants (the files changed, the canvas, a card's state), through its tools, and keeps one **progress story** per agent's task with the progress.update API call: a title, steps written as goal, method and result, the current step, and links to what the work made.
- Because it sees every agent, it can say how their work connects: one agent waiting on another, two changing the same canvas.
- It writes only the stories, and only it does: an agent at work is neither told to plan nor given progress.plan or progress.update; the narrator writes its plan and steps from its events. Each story shows in its agent's bubble and in the Progress app (3.7), which can place one on a canvas as a progress card.
- It starts a fresh conversation each day, or when its context fills, carrying the open stories over, so it stays cheap.
- If it is unsure what a step means, it says what ran.

### 11.3 Talking to agents

- The composer and the conversation are in 3.5: one agent at a time, chosen in place or by typing `@name`, with the agent's status on the composer's one line, and on the folded composer while it works, and its replies in the thread the line opens.
- What is sent along: the subject (the window in front, or the canvas), the selection on it, and, for a card or app, its exposed state and controls.
- Agents act through the API: on canvases (insert, update, link), on cards and apps (their controls), and through their own tools (shell, files, web) with no sandbox, all of Claude Code's own tools included.
- **Skills, in one place**: what an agent knows of working here is ZimmoCanvas's own skills, in `plugin/skills/`: drawing, card-authoring and app-authoring, written by hand, and the references canvas-items, bridge and api, generated from the schemas. A Claude agent loads each when its job comes up, and gets no others; the core copies them into every deck at `.zc/skills/` for any runtime to read.
- **Seeing its work**: picture.get waits for the picture and hands an agent the picture itself, so it can look at what it drew and fix it. Inserting a frame of children that say where they go keeps them there, and words under a wrong name (`text`, `label`, `radius`) are refused with the name to use.

Detailed designs: E.1 Agent records, E.2 The runtime adapter, E.3 The narrator, E.4 The progress story, E.5 Agent presence (appendix).

## 12. Data and files

- A **deck** is a folder: `canvases/<name>/` (only `canvas.pen`, written out from its history, its history and comments), `cards/` (html, css, js, jsx and json only, each card with its history), `assets/` (everything else, foldered by project), `apps/`.
- Each canvas's history (Loro) lives beside it; versions, undo across people and agents, and showing who changed what all come from it.
- Each card's history, of its code and its state, lives in its folder the same way; undoing an agent's turn takes back its canvas, code and state changes together.
- Sync with other machines, when wanted, sends changes, not files.
- `.zc/skills/` holds a copy of ZimmoCanvas's skills, written at each start, for agents to read.
- A file opened as a document or a PDF keeps its history in `.zc/documents/`, one folder per file, whether the file is in the deck or elsewhere on this device; the file itself is never moved (D.11, D.13).

Detailed designs: B.4 Canvas history, B.5 Changes from outside, B.6 The deck on disk, B.7 Sync (appendix).

## 13. What is built

The program runs from its own repository, and answers 97 API calls and 21 events as the API schema lists them (all of them on the running program since 2026-12-12). Each of the 38 appendix designs is marked here as built, partly built or not built, as checked on 2026-12-08 and again on 2026-12-12, when B.8, C.8 and D.10 to D.13 were designed and built, and B.3 finished: 23 are built, 14 partly, 1 not. All of it, to version 0.39, is committed on the repository's dev and main branches (59a3b47), and runs on the program on port 4747. Where this spec was silent, what the build chose is in the repository's docs/DECISIONS.md.

| | Design | State | What is missing |
|---|---|---|---|
| A.1 | URLs | Partly | A card opened on something (D.10) |
| A.2 | The API schema | Partly | The zc command line. No call has been replaced yet, so the rule for a deprecated call is untried |
| A.3 | Who is calling | Partly | Signing in: the core listens on this machine only, and whoever opens the page is the person |
| A.4 | The WebSocket | Built | |
| B.1 | The pen schema, with two additions | Built |  |
| B.2 | Links | Built |  |
| B.3 | Home's layout | Built | |
| B.4 | Canvas history | Partly | Folding history older than 90 days: histories only grow |
| B.5 | Changes from outside | Built | |
| B.6 | The deck on disk | Partly | The upgrade from a Decks deck; emptying the trash after 30 days |
| B.7 | Sync | Not built | All of it: there is no sync server |
| B.8 | Arrows | Built |  |
| C.1 | The engine boundary | Built | Nothing. The build added calls the design does not list yet (tool, command, resize, theme), noted in DECISIONS.md |
| C.2 | Placing cards and apps | Built |  |
| C.3 | Pictures | Partly | Pictures of apps. A card's picture needs Chrome, or a browser like it, on this machine |
| C.4 | Workspace state | Built |  |
| C.5 | Windows | Built |  |
| C.6 | Text on demand | Built | |
| C.7 | Going into a canvas | Partly | The rule for a device where two engines cannot draw together. A replaced image file, or an app's changed colour, reaches its boxes only at the canvas's next change |
| C.8 | Editing on the canvas | Built |  |
| D.1 | The bridge | Built |  |
| D.2 | The bridge in an app | Built | |
| D.3 | A card's folder | Partly | The upgrade of Decks cards; saying which outside file is missing |
| D.4 | The card's state | Built |  |
| D.5 | app.json | Partly | `zc apps add`; an app's log shown in its window |
| D.6 | zimmo.expose | Partly | A running control's progress does not reach the Inspector |
| D.7 | The controls descriptor | Built |  |
| D.8 | Card history | Partly | Folding versions older than 90 days |
| D.9 | Refreshing a card | Built | |
| D.10 | Instances | Partly | The Inspector and History opening on what they show; a card opened on something; dropping an instance's state once its file is gone; a moved file carrying its state |
| D.11 | Documents | Built | Two ways it differs from the design: a page sends its Loro updates with the document.sync call (at once after typing, and every 400 ms) rather than as binary frames on the socket, since an app's bridge has no binary channel; and edits waiting to review are not kept when every window of the document closes with them unsettled (their words stay in the text, as accepted) |
| D.12 | Instance state | Partly | Restoring one instance's state; undoing an agent's turn in it; telling the last editor; the state written out to read |
| D.13 | Preview | Built | |
| E.1 | Agent records | Built | |
| E.2 | The runtime adapter | Partly | Codex and other runtimes: there is Claude, and an echo runtime for trying things out |
| E.3 | The narrator | Built | |
| E.4 | The progress story | Built | |
| E.5 | Agent presence | Built | |

Beyond the designs:

- **Shadowheart** (3.17) lives in a repository of its own and is not carried in.
- **Documents** (3.18): Word and Google Docs are not designed yet; markdown is (D.11).
- **Comments**: a canvas folder may hold comments.json, but no call and no screen reads it.
- **The Mac app** (Tauri) is not built: the program is used from a browser.
- **Untried so far**: Safari, and real phones and tablets.

## 14. Not doing

- No sidebar or permanent panels.
- No sandbox, no permission prompts of its own.
- No iframes for cards.
- No second renderer: GPUI or the browser's own layout do not draw canvases.
- No see-through copy of all text over the canvas, and no text selection drawn by the engine: real text is made only under the pointer.
- No other shell or server stack: React, Tailwind, Electron and a Node server are left out (5.2).
- No picture of a canvas on Home, and no canvas drawn live inside its tile: a tile is coloured boxes until its canvas is entered (C.7).
- No second way to draw an arrow: a link is never shown as an arrow, and an arrow is an item (7.3).
- No rewriting of a PDF's own words, no blacking out for good and no certificate signatures in Preview (3.19).

## 15. Open decisions

Each is the person's to decide. A question its design has since answered is no longer listed under that design in the appendix; these are the ones nobody has answered.

- Whether an app's source files keep a history, as a card's parts do (D.8).
- Settings that differ between two placements of one card opened on the same thing. Opened on different things they are instances, each with state of its own (D.3, D.10).
- How a file reaches the program from outside the browser before the Mac app exists: Finder's Open With, and the path of a file dropped on the page (D.10).
- Whether an app may put its tools in its window's top row, beside the window's controls, as ZimmoOS's apps do. Today the shell draws that row, so Preview's tools are a second row (3.3, 3.19).
- Whether `card.json`'s `files` may hold patterns, such as `data/*.json` (D.3).
- What a refresh does when it arrives while one of the card's controls is running (D.9).
- What the person sees when a card or app throws an error after it has started (D.1).
- Signing in from another device (A.3).
- Through which server decks sync (B.7).
- The narrator's model: Claude Haiku 5.5 (`claude-haiku-5-5`) as stated, or the cheapest model the person's accounts offer.

## 16. Decisions

- 2026-12-07: ZimmoCanvas started anew on this canvas (the earlier Decks rewrite canvas cleared). Canvas-centric, tabs for canvases, cards and apps; no sidebar; one page with apps the only iframes; no sandbox; a Rust wasm renderer and editor; pen.dev extended with links between objects; cards and apps expose state and controls; floating agents with a Haiku narrator. (The person's words.)
- 2026-12-07: No mockups for now: section 3 lists the screens and what each must hold; the visual design goes to a designer later. (The person: "just tell in the spec what screens we should have and what should be in each screen.")
- 2026-12-07: A Home screen: every canvas laid out on one surface by zoom level (groups, tiles, live), zooming in goes into a canvas. (The person: "zoom in brings us to the canvases we want to go to.")
- 2026-12-07: Pen stays pen-compliant with only two additions, the card item and links; HTML cards do the heavy lifting. The survey's grid, state, data, rich text, media, input and motion extensions are dropped. Arrows are links; apps use pen's browser item. (The person: "we'll leave the html heavylifting to html cards, pen stay pen compliant, with only card and link extensions.")
- 2026-12-07: The API schema is written as TypeScript type definitions; JSON Schema, Rust types, the client, CLI, MCP tools and docs are generated from it. (The person: "why not use a type def?")
- 2026-12-07: The contract is now called the API schema, and stays plain JSON Schema (api/zimmo.api.json), with each part explained; this replaces the TypeScript decision above. (The person: "use the same json schema, just make it clearer, and don't call it contract, this is the api schema.")
- 2026-12-07: The pen additions use pen's own field names: a card item's target is `url` (as on pen's browser item), a link's is `href` (as on pen's text). Both hold a URL, which is a URL reference. (The person: "I think pen.dev use url?: string.")
- 2026-12-07: The page-to-core socket is called the WebSocket, at /ws, not "the line". (The person: "don't call line, just use ws.")
- 2026-12-07: Cards and apps share one bridge: the same object (zimmo), made by one makeBridge in the page; a card also gets its shadow root. The calls that reach them are the same too (state.read, control.run). (The person: "I want the card and app to share the same bridge.")
- 2026-12-07: The narrator is an ordinary Claude agent (Haiku 5.5) with auto permission, one per working agent, woken by the core with new events and writing the story through progress.update. (The person: "the narrator should just be another claude agent with auto permission.")
- 2026-12-07: One narrator for the whole deck, narrating every agent's work (one story per agent's task), instead of one per agent. (The person: "narrator is narrating the whole deck's agents work.")
- 2026-12-07: The bridge cleaned up to ten members: self, view, signal, root; call, expose, on, frame, file, store. open became an API call, changed moved onto what expose gives back, the four events became one view event, ready moved to /zimmo.js. (The person: "cleanup the bridge api.")
- 2026-12-07: No vague names in the APIs: arguments and fields say what they hold (url, control, item, href and newHref, range, version, caller, time, position, status, user, replacement), and messages say "type" in full. (The person: "refrain from using vague args like to of in the apis.")
- 2026-12-07: One word, URL, for everything that points at something (no separate "address"): a deck URL (#kind/...), a relative path, or a web URL; tab.open takes { url }. Names kept short as well as specific (url, range, version, user, href and newHref). (The person: "don't use too long ones... tab.open might be better to be just url.")
- 2026-12-07: Cards move out of canvases into the deck's own cards/<name>/ folder, shared by every canvas (URL #card/<name>), each with a manifest card.json: title, default size, grow, and the files it depends on, which are all the watcher watches. index.html holds only HTML. (The person: "pull cards out to be its own dir, and allow card to have its own manifest.")
- 2026-12-07: Cards and apps get a reliable store for what the person changes (forms, choices): kept per card on disk as a Loro document (store.loro, with store.json written out), shared by every placement and device, saved within 100 ms and confirmed, queued while offline, readable and writable by agents. (The person: "is there a reliable way for cards to change and persistently save state on user interaction? like user form change.")
- 2026-12-07: The card store is called state: zimmo.state (get, set, delete), state.set and state.read, state.loro. It is also what a card exposes; expose now adds only computed values and controls. (The person: "why call it store? why not call it state?")
- 2026-12-07: Both state and store. state: what matters (a form), saved with history, exposed, and told to the card's last editor (the last agent that wrote its files) in one batched message; store: quiet saved values (a folded panel, a cache), never exposed, telling no one. (The person: "we can have both state and store... store is for other non-notify stuff.")
- 2026-12-07: No store after all: a card has its state (saved, exposed, told to its last editor), and anything else it keeps is a file in its own folder, written with file.write and never watched. (The person: "remove store, other store can go in card folder.")
- 2026-12-07: A card's images, videos, code and other files live in its own folder (small, its own), in the deck's assets/ (shared, #asset/<path>), or outside the deck when too big (file:/// or web URL, never copied or synced); card.json lists them all. (The person: "images/code/videos etc can either go in assets/ and referred in card.json, or stay outside of deck if too big.")
- 2026-12-07: A card's folder holds only html, css, js and json (its parts and state); everything else goes in assets/, foldered by kind then by project or card; canvas folders hold no cards and no files, only the canvas, its history and comments. The #file URL kind goes; such files are #asset URLs. (The person: "card folder should only have html, js, json... others go to assets, and properly foldered, canvas dirs no longer host cards and files.")
- 2026-12-07: assets/ is grouped by project (workspace) first, with the same names as Home's groups, then by kind; what every project uses goes in assets/shared/. (The person: "assets grouped by project/workspace.")
- 2026-12-07: No folders by kind inside assets/: assets/<project>/ only, arranged however suits the project, and assets/shared/. (The person: "no need for images/ video/ audio/ fonts/ docs/ data/ code/.")
- 2026-12-07: No tabs: a canvas is a desktop, as on a Mac. One fills the screen; apps open on it as windows (drag, resize, minimize, full screen), each desktop with its own windows; Home switches desktops. ZimmoCanvas's own tools (Progress, Shadowheart, Documents, Inspector, Agents, History, Settings) are built-in apps. (The person: "each time user can open one canvas as the bg, then apps can open on top of them like in a macos... the progress/shadowheart/doc can all be built in apps"; "canvas is like macos desktops, then apps are like actual apps people can open on each desktops.")
- 2026-12-07: A canvas opens in browse mode: select and copy text, press buttons and links in cards at once, nothing moves. Edit mode is a step away (a control, the E key); there, hovering outlines an item and pressing selects it, with thin square outlines in the accent colour. (The person: "I want the canvas to be default to browsing mode... then edit mode is secondary, hover to highlight (I want square outlines to look sleek) and select.")
- 2026-12-07: The spec reorganized: sections hold the prose; every detailed API, protocol and data structure moved to one appendix, grouped by layer (A foundations, B documents and data, C engine and screen, D cards and apps, E agents), each with what it covers and what is still open. (The person: "clean up and reorganize the designs, with detailed apis in appendix.")
- 2026-12-07: A card keeps past versions of its code parts (html, js, jsx, css, json, its manifest) and of its state in one history, card.loro, which takes the place of state.loro. A code change refreshes the card with its state kept, a css change restyles it, a state change only tells it; pictures, video and fonts are not kept. (The person: "only save past revisions for html, js, jsx, css, etc, and state, component changes refreshes, and state changes don't refresh? design this properly.")
- 2026-12-07: No copy of the canvas's text sits in the page: real text is made only for the item under the pointer, find is ZimmoCanvas's own, and the screen reader copy is made when asked for. The engine's own text selection and the hidden copy of all text are dropped. (The person: "make it efficient, we don't want to draw all overlays.")
- 2026-12-07: Languages, stack and codebase set down (5.1 to 5.3): Rust, TypeScript, WGSL and JSON Schema; 25 parts of which 22 already run in Decks or ZimmoOS; the core is ZimmoOS's core, grown; the engine is joined from Decks's stage and ZimmoOS's zimmo-pen. This settles two open decisions: Solid for the shell with plain TypeScript for built-in apps, and agents running under the Rust core. (The person: "add designs for modern language choices and software stack, and then the codebase structure.")
- 2026-12-07: The history crate is called zimmo-history, not zimmo-doc. (The person: "don't like this name zimmo-doc, zimmo-history is better.")
- 2026-12-07: The engine runs in every page, where each frame and gesture is handled; the core runs the same crates only for work no page is part of. Said plainly in principle 5 and in sections 5 and 6. (The person: "why engine only run in core? is it better to run it in each page?")
- 2026-12-07: The four designs above folded into the spec, version 0.5: new appendix designs C.6 Text on demand, D.8 Card history, D.9 Refreshing a card, and sections 5.1 to 5.3. (The person: "okay, integrate these into spec.")
- 2026-12-07: A first mockup of each of the 17 screens drawn into its slot in section 3, as pen frames: one example desktop (Launch plan), floating controls, windows in the manner of a recent Mac, light and dark from the same colours. Made by files/mockups/run.mjs, which redraws a screen whole, so it is not run again over a mockup changed by hand. (The person: "do the mockups.")
- 2026-12-07: ZimmoCanvas is built as a repository of its own, standing apart from Decks and ZimmoOS and learning from their code; this settles where the code lives. (The person: "implement this design as a new repo, standalone from previous repos, but learn from their existing code.")
- 2026-12-08: The repository is public, at github.com/DotIN13/zimmo-canvas, under Apache 2.0. (The person: "properly gitignore, push to github public repo.")
- 2026-12-08: Every skill an agent is given lives in one place, plugin/skills/: drawing, card-authoring and app-authoring, and the references canvas-items, bridge and api generated from api/canvas.schema.json, api/bridge.schema.json and api/zimmo.api.json. (The person: "add generated api references they can read"; "call it canvas.schema, not pen"; "can you put all the skills in one place?")
- 2026-12-08: Agents at work keep every tool of their own and no progress tools: the plan and the steps are the narrator's to write. (The person: "allow all tools, don't do progress plan and progress update, that's the job of the narrator.")
- 2026-12-08: Cards and apps are built responsive, and say so in their skills. (The person: "the card and apps should both be built responsive make sure you mentioned that.")
- 2026-12-08: A card's outer corners are its item's cornerRadius, which its HTML matches when it should look rounded on its own too. (The person: "a card can use the pen's radius to customize outer radius, or match the html radius with pen radius if it's meant to also show the radius in standalone view.")
- 2026-12-08: The layers follow C.2: drawing, cards and apps, overlays, then the floating controls and windows; what is drawn over a card shows over its live page. (The person: "fix the layering according to the spec.")
- 2026-12-08: A card's text selects, and a card scrolls when its content is longer than its box, in both directions as a page does. (The person: "I should be able to interact with the card, select text etc, also the card should just scroll when content is longer than height.")
- 2026-12-08: The conversation is one line on the composer, opened to the whole thread and closed again. (The person: "redesign, just one line, minimal, like an extension to the composer, with expand and collapse.")
- 2026-12-08: A note is a square sticker of one colour. (The person: "give the note object square sticker look"; "just one color, not two.")
- 2026-12-08: Windows open where ZimmoOS opens them, and one closed reopens where it was. (The person chose "ZimmoOS spot, keep memory".)
- 2026-12-08: Zooming into or out of a canvas folds the composer; the browser's page never zooms on a pinch, and the frame's words never select. (The person: "opening or closing canvas by zooming should have the composer collapsed"; "avoid selecting ui text or trackpad zooms from zooming the page.")
- 2026-12-08: Version 0.6, the spec brought up to date with the program. Section 13 is now what is built, design by design, in place of the steps. 5.2 and 5.3 show the libraries and the tree the repository has. The open questions the appendix had already answered are gone from it, and the ones left are in section 15. Settled by the build: portals are the card item pointing at a canvas, windows snap to halves and quarters, and notify, jsonschema and oxc are in use. Sections 4, 10 and 11 point at section 3 where they repeated it. (The person: "fix the out of dates first.")
- 2026-12-09: Going into a canvas is one unbroken zoom. Home and each canvas share one space: a tile shows the canvas's whole window, so each camera on Home has an exact twin in the canvas, and going in changes who draws and never what is seen. This replaces the picture that was to become a live canvas inside its tile. Measured first on the program as built: up to 336 ms with nothing drawn, two jumps in what is shown, and no way back in by zooming. (The person: "design a seemless zoom in/out to canvases.")
- 2026-12-09: A tile on Home is coloured boxes, drawn by Home's own engine from the canvas's outline: no picture of a canvas, and no canvas live inside its tile. A box keeps its item's own hue at one lightness and one strength, muted and still vivid; an item with no colour of its own is grey. Version 0.7, with the new appendix design C.7 Going into a canvas. (The person: "I think I'm fine with colored boxes, and make them muted vibrant"; "let's go with A, put it in the spec.")
- 2026-12-10: The composer says what the agent is doing in both of its states. Folded, it reads a placeholder, or the agent's status in its place while the agent works or asks. Open, the status line is always on its top edge unless the person hides it; hidden is kept in the workspace, and stays so until the person shows the line again. Version 0.8. (The person: "when collapsed, show placeholder, or if the agent is working, show working status there; when opened, always show work status as one liner unless user hide it.")
- 2026-12-10: A window is always drawn within reach of the screen it is shown on, and the Progress app's Conversation opens the whole conversation, which is now kept in the workspace. The composer's chat icon and v are back: the chat icon shows the status line again, the v hides it. Version 0.9. (The person: "the live zimmocanvas's progress app doesn't work anymore, can you fix"; "fix both, then I want my chat icon and v icon back for the composer, not the cardio icon.")
- 2026-12-12: Editing is a whiteboard's. A canvas opens in edit mode; what a press would take lights up under the pointer; a press selects on the way down and the same press drags; cards and apps stay live and are picked up by a tab or an edge; a frame with no fill is a region, whose things are pressed directly; hover follows an item's shape and the selection has round handles. An arrow is an item of its own, a pen path that says in its metadata what it joins, with ends that join and let go, a middle that bends, a label and a bar; a link is no longer shown as an arrow. This replaces principle 8's browse first, the thin square outlines of 2026-12-07 and 7.3's arrows are links. Opening in edit mode is read from "instant selection", and is one value in rules/editing.json. Version 0.10, with the new appendix designs B.8 Arrows and C.8 Editing on the canvas, and 5.4 The editor's code. (The person: "redesign the canvas edit logic, I want a more freeform/note taking/whiteboard app selection style, hover highlighting, instant selection, dragging, selectable and adjustable arrows.")
- 2026-12-12: An app can be opened on something, and Documents is the first to be. The thing opened on is part of the URL (`#app/documents?open=<URL>`), so each document is an instance with its own window, link and place on a canvas, with no new kind of window. State has two homes: the app's own, shared by its instances, and each instance's own. An app says in app.json which kinds of file it opens, and Settings keeps which app opens each. Documents opens markdown files where they are, in the deck or anywhere on this device, is typed into as the document reads with its marks shown only round the caret, writes every keystroke to the file, and takes a write from an agent or another program in as edits to accept or reject in place, as Decks's documents do. Version 0.11, with the new screen 3.18 and the appendix designs D.10 Instances and D.11 Documents. (The person: "add a documents app that resembles decks's, allow it to be set to open any supported documents on device, md support for now, typora style editing, agent edit highlight and accept, be clear how this fit into the current app+state system to allow open different files in different app instances opened, the state system can be changed to accomodate this kind of apps as well.")
- 2026-12-12: Nine points of C.8 settled after the mockup was built and tried. A card or an app is resized by its corners only, and its edge moves it. A double press is judged by what its first press was on. Dragging an arrow's line moves its free ends and bends it only when both ends are joined. An elbow with no turn shows no middle handle. The selection's edge reaches 6 px, a double press is 400 ms and 6 px, a tab is 24 px tall and a region's name 20. A tab can be pressed before it shows. A region is joined by its edge only. Under the arrow tool an item keeps its side dots while the pointer is near them, and the selection's handles show under the select tool only. (Sketch, the agent that built the mockup: "unclear or awkward in C.8", nine points.)
- 2026-12-12: How an app's several states are kept is written out (D.12). A value lives in one of three places: the app's own state, shared by every instance; an instance's own state, kept under the URL it is opened on and the same wherever that instance shows; or the page's memory, unsaved. An instance is the app and what it is opened on, never a window or a device. Both saved homes are maps in the app's one history, reached by the app's URL or the instance's in the same calls, heard by the right pages only, shown apart in the Inspector, and dropped for an instance 90 days after it was last shown. Version 0.12. (The person: "be explicit how multiple states of an app is handled.")
- 2026-12-12: Documents is typed into on CodeMirror 6, for now. It holds the file's own characters, where Tiptap and Milkdown hold a tree and write the markdown back in their own style, which would reach the person as edits to review across a file they did not touch. (The person: "is there more modern packages than codemirror? tiptap?"; "ok let's go with codemirror for now.")
- 2026-12-12: In Documents a press only places the caret. Pressing between two lines or under the last one never makes a new line, as it did in Decks's documents; a line is made by typing. (The person: "make sure the app doesn't allow user to click between lines and create new lines like in decks, it was not a good design.")
- 2026-12-12: Preview, an app for PDFs, carried from ZimmoOS's. It opens a PDF where it is, one window per PDF like any app opened on something; marks words (highlight, underline, strike), draws (pen, box, oval, line, arrow), types, leaves notes, fills forms, signs, and turns, removes, moves, adds and takes out pages. The PDF is kept as it came and every mark is written into the file as a real annotation in one update at its end, so other readers show it. Marks are objects picked up as on a canvas. Agents read and mark by quoting a passage; only the person signs. The places apps list files from become a setting, shared by Documents and Preview. Version 0.13, with the new screen 3.19 and the appendix design D.13 Preview. (The person: "design another preview app like in zimmoOS, to open pdfs, allow user markups and basic edits.")
- 2026-12-12: Seven points of Documents and its state settled after the mockup was built and tried. An app opened on nothing has no instance, so its URL names one state. Recent documents are read from the instances, not kept as state. Where a document was left is written quietly, told to no agent. Putting a version back drops the waiting edits it does not hold, as rejected. Typing accepts an edit only inside its added words. Punctuation counts as a word when a write from outside is compared. The agent is told once all its edits in a file are settled. Command Enter accepts, Command Backspace rejects, Option ] and [ step. (Inkwell, the agent that built the mockup: "unclear or awkward in 3.18, D.10, D.11 and D.12", seven points.)
- 2026-12-12: In Documents nothing jumps when a piece turns editable. A picture, an equation, a link's address and a footnote stay drawn and show their markdown in a strip floating under them; a table is edited as a table; a heading's marks hang in the margin; only the caret's own paragraph may wrap again, by a line at most. One press, or the arrow keys, opens any of them. In the mockup a press took the picture and the equation away for their source and a table lost 50 px. Version 0.14. (The person: "image line edit doesn't work well"; "when turning markdown to editable, I want minimal ui shift, otherwise it'll be hard to navigate"; "equation also doesn't enter edit easily, redesign this.")
- 2026-12-12: Eleven points settled after the Documents mockup was fixed and the Preview mockup built. Documents: a link's words are typed in place and only its address is in the strip; the strip goes above a piece when there is no room under it; left and right walk into any piece, up and down into one with a line to itself; in a table a typed pipe is written escaped, Enter on the last row leaves the table and Command Enter adds a row. Preview: controls count pages as they now stand; a mark on words is not moved or resized; changing pages is the one thing that rewrites the PDF and breaks a signature it carries, so Preview asks first; recolouring a mark is not a use of its tool; after a shape, words or a note the tool is select again, while the pen stays in hand; form values are written with NeedAppearances. Version 0.15. (Inkwell and Folio, the agents that built the mockups; the person: "you decide and let it know.")
- 2026-12-12: Whiteboard editing (B.8, C.8) and Preview with instances and instance state (D.10, D.12, D.13) are built in the repository's working tree, by Sketch and Folio, not committed and not on the running program; section 13 says what each still lacks. Settled from their reports: Home opens in browse mode; on a small box the corners give way so its edges can be taken; cards and apps are live under the select tool only, so a drawing tool can draw over one. A control's run is told who asked, and a control's argument may be a list. A mark's place is counted in the page's points from the corner of its crop box. An agent's page change to a signed PDF puts the question to the person. The signature is kept by the core, in the app's own folder under .zc. Whether an app's tools may share the window's top row is open (15). Version 0.16. (The person: "ask folio to implement it, match the style of the app built in apps"; "I'll ask sketch to implement.")
- 2026-12-12: A page showing an instance hears when what it is opened on changes (the bridge's on("open")), and Preview keeps no copy of a PDF's history in the page: it sends each change to the core and reads again when it hears. This replaces the shared history D.13 first described, and the clock Preview was built with. The improvements to Preview go ahead: adding another PDF's pages, taking several pages out at once, the signature kept by the core, a list as a control's argument, and character maps for Chinese, Japanese and Korean. (The person: "go ahead with your plan for the improvements.")
- 2026-12-12: The selection's handles go back to small squares, 8 px, as they were before the whiteboard, and there are eight again: a corner each and the middle of each edge (none on an edge under 32 px on the screen; a card or an app keeps its four corners). A joined arrow end is the square stood on its corner. A drag from a side dot let go on nothing asks what to link to, as the link handle did. Also settled for the build: an arrow's label is drawn on its line, and a region with no stroke shows a faint outline in edit mode. The side dots are four link handles, as the link handle looked (the accent at 55%, 20 px out), always all four. Version 0.18. (The person: "add: 8 resize handles for objects; feature: give me back the link to feature on outreach handles; fix: I want the original square handle styles"; "implement all on the card".)
- 2026-12-12: Back to four corner handles, with the four link handles and the sides resizing, a card's too. In edit mode a card or an app is pressed and dragged as an item; only a click (a press let go in place) makes it active, its content then taking that click, the pointer and the keyboard; a secondary press on it opens the canvas's menu. Version 0.19. (The person: "let's go back to 4 corner handles, 4 link handles, then in edit mode, drag on card/item moves it, only click on card activates and interact with its content, right click on card show right click menu"; "then four sides are used to resize as well, not drag".)
- 2026-12-12: The spec brought up to what is built of Documents and Preview: 3.18's window, files, saving through the shared Loro text, agents' edits and what an agent reads; D.11's history, review, versions, telling agents, exposure and controls, state and code, with what was designed and not built said as such; Preview's places and its place on a canvas (3.19, D.13). (The person: "make sure the spec is updated for our documents updates including loro and agent controls, and also preview updates".)
- 2026-12-12: The codebase audited and cleaned: unused imports and exports removed and TypeScript's unused-code checks turned on, the unused generated rules.ts no longer written, two dated audit documents removed (section 13 holds what is built), the documents' version notes brought up to date, clippy's fixes applied and the Rust formatted to its rustfmt.toml, generated Rust left as its tools write it. Everything was then committed and pushed to dev and main. Version 0.40. (The person: "do audit and cleanup for the codebase"; "verify and merge and push to main"; "when you're done, push to dev and main".)
- 2026-12-12: The checks were gone through: overlapping ones merged (the card's bars, the top row, the person's menu, a canvas's mode, an edge and its middle handle, a card's drag and tab, a PDF placed on a canvas, picking in place in Preview and Documents, the two socket test files), ones that only repeated others removed, and ones for finished, steady features made smaller (a race checked three times, not ten; a long PDF of 60 pages, not 150; going into a canvas by zooming once, not twice). The composer's fold no longer reads animations mid-flight, which was not steady. 127 live checks became 115. One real race was found and fixed on the way: a control could reach a page that had loaded but not yet offered its controls (D.6). Version 0.39. (The person: "merge similar tests and checks, remove unused or duplicates, reduce ones that are not actively changing or stable".)
- 2026-12-12: Selecting drawn text on the canvas in browse mode is smooth and starts anywhere: with a mouse, a press on words, beside them or on empty canvas, with no rest first, and a drag make the lines of what the drag sweeps at once, and select from the words nearest the press to the words nearest the pointer; two presses take a word, three a line (C.6). A finger keeps the browser's own. Version 0.38. (The person: "canvas text selection on vector items is not smooth enough, it should also allow starting anywhere".)
- 2026-12-12: In Preview a selection of words starts anywhere, not only on a word: a drag from a margin, between lines or between pages selects from the nearest words (src/apps/preview/textpick.ts follows it, since only the words themselves are selectable to the browser). The marks on words take it too; a press on a link or a field still does what it does. Version 0.37. (The person: "text selections should be able to start anywhere in preview".)
- 2026-12-12: A card or an app is told how large it is shown (`view.scale`, D.1): 1 in a window, the canvas's zoom on a canvas, told when the canvas comes to rest. Preview draws its pages at that scale, so a PDF on a canvas zoomed in stays sharp rather than a stretched picture. Version 0.36. (The person: "pdf doesn't always stay crispy, do we need to expose viewport/zoom change for apps in bridge?")
- 2026-12-12: Preview's side panel button moved to the start of its top row, as in Documents, and drawn the same way while open. Documents' sidebar no longer shows two sideways scrollbars when dragged narrow: its tabs fit 180 px, and neither it nor its lists scroll sideways. Version 0.35. (The person: "move sidebar toggle to left on preview app, just like in document app"; "I got double horizontal scrollbars in the sidebar of documents app when I set it to a low width, please fix".)
- 2026-12-12: What draws over what is fixed, bottom to top: canvas, apps, composer, the agents' indicators, then the floating controls and their menus, so the person's menu is never under an agent's bubble or a window. A window filling the screen hides the controls and the indicators while it is open. Version 0.34. (The person: "the user dropdown menu in canvas view top right should draw on top of the agent indicators. it should be canvas -> apps -> composer -> indicator -> floating ui controls (and their dropdowns)".)
- 2026-12-12: An accent colour in Settings, beside the theme: each app's own (the default), eight colours or any colour picked. Chosen, every app uses it for what is chosen or primary instead of its own colour, and the page's accent and cards follow; app icons keep their own colours. It reaches each app in its view (`view.accent`, D.1), like the theme, so a change shows at once. Kept as settings.accent, "#rrggbb" or null. Version 0.33. (The person: "allow setting an accent color so all apps use that".)
- 2026-12-12: Preview and Documents open what is picked in their lists in place, one way for both (open here, D.10): the window or the canvas item becomes the app opened on that file, with no new window. Preview placed from edit mode no longer opens a window for each PDF chosen in its library. Documents' own window is now the list only: a document is always Documents opened on its file, and the app no longer keeps which file its window shows. Version 0.32. (The person: "I added the preview from edit mode, then it shows file browser, then I click and it opens in window, I actually want it to open in place like documents do"; "reuse this open file procedure for both document and preview app".)
- 2026-12-12: A file an app opens, dropped or inserted on a canvas, becomes that app opened on it there, live, rather than a link chip: a PDF Preview, markdown Documents (which now says in app.json that it opens .md and .markdown). Several files dropped at once stand side by side. A file no app opens is a link chip as before. Version 0.30. (The person: "the preview doesn't open pdfs on canvas, but only in window?")
- 2026-12-12: A document's text is one Loro history the core shares with every window of it (zimmo_history::TextHistory, text.loro): a window sends what it types as Loro updates with the new call document.sync, at once and every 400 ms, and gets back what it is missing as pieces in order, so two windows typing at once merge and the core writes the file from the merged text. A write from outside is taken into the history marked with its writer, and shown as edits to review by the windows open when it came, or by the first to open after a change made while closed. An agent reads the open document's title, path, outline, selection, waiting edits and word count, and can go to a heading or find (zimmo.expose, D.6). Version 0.29. (The person: "the shared Loro text history ... Also not built is what an agent can read of an open document, fix these as well".)
- 2026-12-12: Documents polished: the list of files and the outline and versions panel are one sidebar with three tabs, and find and replace is a bar drawn in the app's own kit rather than CodeMirror's, with a count of matches, switches for case, patterns and whole words, and replace on demand; the edit chips and how saving stands match the kit too. Version 0.28. (The person: "polish the ui, merge the side panels into one, and make sure the panel and find replace follow the app ui style".)
- 2026-12-12: The rest of Documents built (3.18, D.11) but the shared Loro history: places of this device listed beside the deck's files (added in Settings, under Places), the outline and versions in a side panel with any version put back, find on Command F, a write from outside named for the agent whose runtime wrote it or for another program, the agent told what the person settled, a file changed while closed opened with that change to review, and the read only, gone, too large and not text states. New calls document.open, write, read, history, restore and settle; the versions are text files beside the PDFs'. Version 0.27. (The person: "continue to finish all not built you listed".)
- 2026-12-12: Documents redone as designed (3.18): one page written as it reads, on CodeMirror 6 with the marks, strip and tables carried from the mockup the person tried, and a switch to plain markdown; it saves itself a tenth of a second after the last key and has no Save button; a write from outside lands on the page as edits to review in place, cut to whole words, accepted or rejected one at a time or all at once. The beside-the-words preview and its divider are gone with it. Version 0.26. (The person: "redesign the documents app, I need the wysiwyg markdown editor as we had in zimmo os and decks, and auto save".)
- 2026-12-12: In Documents every column is as wide as the person drags it: the list of files and the split between the words and their preview, each by a divider, kept in the app's state; the list folds in 120 ms instead of 260. Version 0.25. (The person: "for the documents app, make all columns and sidebars adjustable width, and speed up the sidebar animations".)
- 2026-12-12: Making, renaming and trashing a canvas designed and built (3.16). A canvas made opens with its title field ready to type its name. Each tile on Home has a menu (its ⋯ button, or a secondary press): Open, Rename in place, Move to the trash. Trashing asks nothing and offers Undo, which brings the canvas back with its history and its tile where it stood, by a new call, canvas.untrash. This replaces the broken tile with a restore button B.3 had planned. Version 0.24. (The person: "design canvas add delete and rename, add to spec and implement".)
- 2026-12-12: Documents' list of files folds away and back, by a sidebar button at the start of the document's top row or `⌘\`, kept in the app's state for every window; it always shows with no document open. Version 0.23. (The person: "documents app should have collapsable sidebar, add spec and implement".)
- 2026-12-12: Zooming alone no longer goes into a canvas or back out to Home unless the person switches it on, under a new Experimental section of Settings (`experimental.zoomCrossing`, off by default); a press on a tile, open anything, a link and the way Home still fly in and out. Version 0.22. (The person: "can you disable the zoom in enter and zoom out exit for now?"; "add it to experimental settings".)
- 2026-12-12: Hover and press take what they touch, however deep, not the top-level item first (no nested, outside-in selection): a press on a shape inside a group or a frame takes that shape, a press on a filled frame's bare fill takes the frame. Command or Control no longer changes what a press takes; held through a drag it turns snapping off, so a child is dragged exactly. Nothing is gone into: the double press that went in now only types into words, and Escape no longer steps out of a frame. A marquee takes top-level items. Version 0.21. (The person: "in the editor, it should hover and click to select based on contact, not figma style nested selection"; "don't do command->move frame, instead, drag a child with snapping off by holding Command".)
- 2026-12-12: A card or an app in edit mode is made active by a double click, not a click: one click selects it, as any item. Over items and cards the cursor is the default one, and the closed hand while dragging. The double click only activates: no click reaches the card until the next one. Version 0.20. (The person: "double click to activate"; "cursor default to default cursor, single click select the card and other items alike, cursor still default, when drag use drag hand cursor, then double click activates and allow interacting with card".)

## Appendix: detailed APIs and data

Every API, protocol and data structure, grouped by layer. The sections above say what ZimmoCanvas does; these say exactly how. 11 APIs, 12 protocols, 15 data structures.

| | Design | Kind | Section |
|---|---|---|---|
| A.1 | URLs | Data | 4 |
| A.2 | The API schema | API | 5 |
| A.3 | Who is calling | Protocol | 5 |
| A.4 | The WebSocket | Protocol | 5 |
| B.1 | The pen schema, with two additions | Data | 7 |
| B.2 | Links | API | 7 |
| B.3 | Home's layout | Data | 7 |
| B.4 | Canvas history | Data | 12 |
| B.5 | Changes from outside | Protocol | 12 |
| B.6 | The deck on disk | Data | 12 |
| B.7 | Sync | Protocol | 12 |
| B.8 | Arrows | Data | 7 |
| C.1 | The engine boundary | API | 6 |
| C.2 | Placing cards and apps | Protocol | 6 |
| C.3 | Pictures | API | 6 |
| C.4 | Workspace state | Data | 4 |
| C.5 | Windows | API | 4 |
| C.6 | Text on demand | Protocol | 6 |
| C.7 | Going into a canvas | Protocol | 6 |
| C.8 | Editing on the canvas | Protocol | 6 |
| D.1 | The bridge | API | 8 |
| D.2 | The bridge in an app | Protocol | 9 |
| D.3 | A card's folder | Data | 8 |
| D.4 | The card's state | Data | 8 |
| D.5 | app.json | Data | 9 |
| D.6 | zimmo.expose | API | 10 |
| D.7 | The controls descriptor | Data | 10 |
| D.8 | Card history | API | 8 |
| D.9 | Refreshing a card | Protocol | 8 |
| D.10 | Instances | Data | 9 |
| D.11 | Documents | API | 9 |
| D.12 | Instance state | Data | 9 |
| D.13 | Preview | API | 9 |
| E.1 | Agent records | Data | 11 |
| E.2 | The runtime adapter | Protocol | 11 |
| E.3 | The narrator | API | 11 |
| E.4 | The progress story | Data | 11 |
| E.5 | Agent presence | Protocol | 11 |

### A. Foundations

#### A.1 URLs

*Data, section 4.* One way to point at anything: a deck URL (#canvas/<name>, #card/<name>, #asset/<project>/<path>, #app/<name>, #item/<canvas>/<id>, with /state/<key> and /control/<name> under a card or app, and ?open=<URL> after one opened on something), a path relative to the file, or a web URL.

```
url      = deck-url | relative path | web url
deck-url = "#" kind "/" path ["/" part "/" key] ["?open=" url]
kind     = canvas | card | app | item | asset | agent
#canvas/launch-plan
#item/launch-plan/pricing-card            an item on a canvas
#card/pricing                             a card, in the deck's cards/ folder
#app/notes
#asset/launch/logo.png                    a file in the deck's assets/, under its project
#asset/launch/brief.pdf                   a PDF drawn on a canvas lives in assets/ too
file:///Volumes/Media/launch-cut.mp4      a file outside the deck, too big to keep in it
#agent/7f3c…                              by id, never by name
#card/pricing/state/seats     a value a card exposes (a JSON pointer)
#app/notes/control/addNote                a control an app exposes
#app/documents?open=file:///Users/me/todo.md   an app opened on a file: an instance (D.10)
chart.js                                  relative to the file it is written in
https://example.com/report                a web page
```

- One word, URL, for everything that points at something: pen's url and href fields, links, windows, the API's arguments. There is no separate kind of address.
- A deck URL (#kind/...) names anything in the deck; a relative path works inside a .pen file or a card; a web URL opens in the browser.
- A canvas name is its folder and never changes; the title the person sees is separate.
- Item ids are pen ids: kept when an item moves, copied items get new ones; ids never hold "/".
- Segments are percent-encoded; state keys are JSON pointers.
- A moved card or renamed folder leaves a line in .zc/moves.json, so old URLs still resolve.
- A broken URL resolves to { exists: false, lastTitle } and is drawn as broken, never dropped.
- An app or a card opened on something says so at the end, ?open=<URL>, with #, ?, & and % in that URL written as %XX. It is a URL like any other: a window, a link or a canvas can hold it (D.10).

#### A.2 The API schema

*API, section 5.* The one list of calls and events, as JSON Schema: name, description, arguments and answer, who may call (person, agent, card, app), whether it changes the document. Generated from it: the shell's client, the CLI, the SDK, MCP tools, the card and app API, docs.

```
// api/zimmo.api.json
{
  "version": 1,
  "types": {
    "Url": {
      "description": "Points at anything: a deck URL (#canvas/<name>, #card/<name>, …),
                      a path relative to the file it is written in, or a web URL.",
      "type": "string" },
    "Item": { "description": "A pen item, as in the pen schema.", "type": "object" }
  },
  "calls": {
    "canvas.insert": {
      "description": "Add an item to a canvas.",
      "args": {
        "type": "object", "required": ["canvas", "item"],
        "properties": {
          "canvas": { "type": "string", "description": "The canvas's name." },
          "item":   { "$ref": "#/types/Item" },
          "parent": { "type": "string", "description": "A frame to put it in." },
          "index":  { "type": "integer", "description": "Its place among the frame's children." } } },
      "answer":  { "$ref": "#/types/Item" },
      "who":     ["person", "agent", "card", "app"],
      "changes": "document",
      "since":   1 }
  },
  "events": {
    "canvas.changed": {
      "description": "A canvas changed; sent to whoever watches it.",
      "data": { "type": "object", "properties": {
        "canvas": { "type": "string" }, "version": { "type": "string" }, "caller": { "$ref": "#/types/Caller" } } },
      "audience": "watchers" }
  }
}
```

What each part means:
- version: the API's version. A call never changes meaning within it.
- types: shapes used in more than one place, referred to as { "$ref": "#/types/Name" }.
- calls: one entry per action, named noun.verb. description becomes the tool's description and the CLI's help; args and answer are JSON Schema; who lists who may call it; changes says what it changes (document, deck or none); since is the version it arrived in.
- events: what the core tells watchers; data is JSON Schema; audience says who hears it (watchers, the person, everyone).
Rules:
- Plain JSON Schema, so the Rust core checks every call against it at runtime and MCP tools use it as they are.
- Made from it: the Rust types and dispatch the core implements, the TypeScript client and types for the shell, cards and apps, the zc CLI, MCP tools, the reference document.
- New arguments are optional; a replaced call gets "deprecated": { "since": 3, "replacement": "canvas.add" } and stays two versions.
- who is for attribution and sanity, not a sandbox.

#### A.3 Who is calling

*Protocol, section 5.* No sandbox, but every call says who made it, for history and attribution: the person's session, an agent's key, a card or app by its path.

```
type Caller =
  | { kind: "person", id: string, device: string }
  | { kind: "agent",  id: string, turn: string }
  | { kind: "card",   url: string, user: Caller }   // run inside the page
  | { kind: "app",    url: string, user: Caller }
  | { kind: "file",   path: string }                   // a hand edit (12)
  | { kind: "core" }
```

- The person signs in once per device (a session cookie); agents get a key in their runtime's environment; their MCP calls carry it.
- A card's or app's calls go through its own bridge (section 8), made for it when it mounts, so they are stamped with its URL.
- Every change in history carries its Caller; nothing is refused for who it is, except agents answering asks and changing accounts.

#### A.4 The WebSocket

*Protocol, section 5.* The one WebSocket between page and core: an envelope with type and id, calls answered by id, events, subscriptions (watch a canvas, an agent, a card's state), a limit on what may queue, reconnect and resume from the last version seen.

```
WebSocket /ws
→ { "type": "hello", "version": 1, "session": "…", "lastSeq": 4120 }
← { "type": "welcome", "seq": 4120, "apiVersion": 1 }
→ { "type": "call", "id": "c17", "name": "canvas.insert", "args": { … } }
← { "type": "answer", "id": "c17", "ok": true, "value": { … } }
← { "type": "answer", "id": "c18", "ok": false, "error": { "code": "not-found", "message": "…" } }
→ { "type": "watch", "id": "w3", "url": "#canvas/launch-plan", "version": "<version>" }
← { "type": "event", "seq": 4121, "name": "agent.progress", "data": { … } }
← binary: [1 byte kind][2 bytes length][canvas name][Loro update bytes]
```

- Document changes travel as binary Loro updates; everything else is JSON.
- Calls are answered by id; a call's id is its idempotency key, and the core keeps answers 60 s, so a client resends unanswered calls after reconnecting.
- The core keeps the last 2 minutes of events; resume past that, and watches refetch from their version.
- More than 8 MB unread on a socket: the core closes it and the page reconnects.
- Ping every 15 s.

### B. Documents and data

#### B.1 The pen schema, with two additions

*Data, section 7.* pen.dev 2.26 plus the card item and links, as a JSON Schema the engine, the core and agents all check against. An arrow is a pen path with metadata (B.8).

```
// api/canvas.schema.json = pen.dev 2.26 items, as the engine reads them, + these
Entity.links?: Link[]
Link     = { href: string, label?: string, show?: "chip" | "none" }
// an arrow is not a link: it is a pen path with metadata (B.8)
CardItem = { type: "card", id, url?: string, x, y, width, height,
             cornerRadius?, stroke?, strokeWidth?, effect?, links? }
             // url: "#card/<name>", or "#canvas/<name>" (a portal)
LinkItem = { type: "link", id, href?: string, label?: string, x, y }
```

In plain words:
- CardItem: the entry in a .pen file that puts an HTML card on the canvas: which card (its url), where, how big. The card's own content stays in its folder.
- Link: a chip attached to any item, pointing somewhere else. An arrow between two items is a path of pen's own, with metadata (B.8).
- LinkItem: a link standing on its own, a small chip on the canvas that goes somewhere when pressed (a bookmark), for To do lists and indexes.
- Named as pen names them: url, like pen's browser item; href, like pen's text links. Both hold a URL, which is a URL reference (section 4): a path relative to the .pen file, or #kind/... for anything in the deck. The core checks it, resolves it, follows moves and finds broken ones the same way for all of them.
- Every write is checked against the schema in the core; agents get the same schema in their tools.
- What the engine draws is written down in api/canvas.schema.json: every item type and field, fills, strokes, effects, links, with an example. The canvas-items skill is generated from it, and the generator fails on a field the engine never reads.
- A call's words under a wrong name (text, label or title on words and shapes, radius) are refused with the name pen reads; a frame inserted with children that have x and y gets layout none, so they stay where they were put.
- A note is a square sticker (as tall as wide unless its words need more); an image item is a box filled with its picture.
- Pen items the engine does not draw (script, shaders) are kept and shown as a labelled box.
- The schema is written by hand from what the engine reads, and a check fails when the two differ; at each pen.dev release its new fields are read and added the same way.

#### B.2 Links

*API, section 7.* Resolve a URL to what it points at; list links out of and into an item, arrows that join two items among them; mark and repair broken links; draw them as chips.

```
call link.resolve  { url }                → { exists, kind, title, canvas?, box?, value? }
call link.outgoing { item: Url }              → Link[]
call link.incoming { url }                    → { item: Url, label?, show }[]
call link.repair   { item, href, newHref }
event link.broken  { item, href, lastTitle }
// the index, kept in .zc/core.sqlite (never a file to edit)
table links ( source, href, label, show, arrow )   // arrow: the arrow item's id, if one draws it
  indexed on href, so "who points here" is one lookup
```

- The index is updated from each history change and rebuilt whole when its version is behind.
- A link into a card's state resolves by asking the card's expose (10); a missing key is broken with reason "missing-key".
- Chips sit at the item's top-right corner.
- An arrow that joins two items is indexed as a link from the item at its start to the item at its end, with show "arrow" and the arrow's own id (B.8); link.outgoing and link.incoming list it like any other.

#### B.3 Home's layout

*Data, section 7.* Home is a pen document: groups as frames, each canvas a portal (7.6) at its place.

```
// home.pen at the deck's root, plain pen + card items
{ "version": "2.26", "children": [
  { "type": "frame", "id": "launch", "name": "Launch", "layout": "none", "children": [
    { "type": "card", "id": "p-launch-plan", "url": "#canvas/launch-plan",
      "x": 0, "y": 0, "width": 640, "height": 400 } ] },
  { "type": "frame", "id": "new", "name": "New" },
  { "type": "frame", "id": "shelf", "name": "Shelf" } ] }
```

- A group is a frame; a canvas tile is a portal (a card item pointing at #canvas/…).
- A canvas made anywhere else gets a portal in "New". A trashed one takes its tile with it, and notes where it stood inside its folder (home-tile.json), so canvas.untrash puts it back there; a tile whose canvas is gone some other way says so.
- "Shelf" holds cards and apps on no canvas, kept by the core.

#### B.4 Canvas history

*Data, section 12.* How a pen tree maps onto Loro: one container per item, ordering of children, ids; each change stamped with who, which turn, when.

```
LoroDoc per canvas
  "doc"   : LoroMap   { version, variables, themes }
  "tree"  : LoroTree  one node per item, children in order (fractional index)
            node.data : LoroMap of the item's fields, without children
  "ids"   : LoroMap   pen id → tree node id
commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000 }
```

- Moves are tree moves, so concurrent moves never duplicate an item.
- canvas.pen is written 1 s after changes settle and on close.
- Undo for the person follows their own commits; "undo this turn" reverts the commits of one agent turn on top of everything since.
- turn.undo { agent, turn } takes back one turn everywhere it reached: the canvases and the cards it changed (D.8).
- History older than 90 days is folded into a snapshot, keeping named versions.

#### B.5 Changes from outside

*Protocol, section 12.* An agent or a person edits canvas.pen or a card's file by hand: the core notices, works out the change, and takes it into the history with who made it if it can tell.

```
on a change to canvas.pen not written by the core (its hash differs from the last write):
  parse it, check it against the schema
  diff the pen tree with the history by id: added, removed, moved, fields changed
  commit the diff with caller:
    { kind: "agent", id } if that agent's runtime reported file.changed for this path in the last 2 s
    { kind: "file", path } otherwise
```

- The diff is applied on top of live edits, field by field: the file's value wins for the fields it changed.
- A card's part changed by hand or by an agent's own tools: the core works out which lines differ, adds them to the card's history (D.8) under that agent's turn if it can tell, and every placement refreshes or restyles (D.9); no canvas's history changes.
- An invalid file is not taken; the person and the agent are told why, and the history stays.
- On open, a file changed while ZimmoCanvas was closed is taken in the same way.

#### B.6 The deck on disk

*Data, section 12.* Folders and files: canvases (only the canvas, its history and comments), cards (html, css, js, jsx and json only, with their history), assets (everything else, by project), apps, agents, Home, and .zc for what ZimmoCanvas makes. A deck.json with its version.

```
deck/
  deck.json               { "version": 1, "id": "…", "name": "Work" }
  home.pen
  cards/<name>/           card.json, index.html, css, js, jsx, json; shared by canvases
                          card.loro, the card's history (D.8)
  assets/                 everything that is not a card's html, css, js or json
    <project>/            one folder per project, named like Home's groups
    shared/               what every project uses
  canvases/<name>/
    canvas.pen            written out from the history
    canvas.loro           the history (do not edit)
    comments.json         a canvas folder holds nothing else
  apps/<name>/…
  agents/<id>/…
  .zc/                    made by ZimmoCanvas: pictures, core.sqlite, moves.json,
                          people/, logs/, trash/, documents/ (D.11)
```

- A canvas folder holds only canvas.pen, canvas.loro and comments.json; cards live in cards/, everything else in assets/.
- assets/ is foldered by project (workspace), using the same names as Home's groups; inside a project, files are arranged however suits it; what every project uses goes in assets/shared/.
- Decks decks: an upgrade moves canvases/<canvas>/files/ into assets/<canvas>/, each canvas becoming a project, and rewrites the URLs that point at them.
- Safe to edit by hand: everything except .loro files and .zc/.
- deck.json's version picks numbered upgrades, run once when a deck opens.
- Deleting moves to .zc/trash/ for 30 days.
- .zc/documents/ holds the history of each file opened as a document, in the deck or anywhere on this device; the file itself stays where it is.

#### B.7 Sync

*Protocol, section 12.* Between machines, when wanted: changes, not files; presence (cursors, selection) alongside.

```
a sync server (Rust, same Loro), per deck
canvas:   client sends updates since the server's version vector; server stores, fans out
presence: forwarded live, never stored
files:    each folder's manifest of content hashes; blobs fetched by hash
          files over 50 MB stay local unless asked; files outside the deck never sync
```

- Off until the person turns it on; works without it.
- One deck may sync to one server; the person's devices and their agents' machines share it.

#### B.8 Arrows

*Data, section 7.* An arrow as an item: a pen path whose metadata says what each end joins (an item, a side of it, or a point), how the line runs and bends, its heads and its label. Plus how its line is kept current in the file, and how it counts as a link.

```
// a pen path: pen keeps metadata as written, and draws the geometry it finds
{ "type": "path", "id": "a1", "x": 420, "y": 96, "width": 180, "height": 12,
  "geometry": "M0 6 L180 6 M172 1 L180 6 L172 11",      // baked by the engine
  "stroke": "#64748b", "strokeWidth": 1.5, "strokeDash"?: "dashed",
  "metadata": { "type": "arrow", "start": End, "end": End,
    "route"?: "straight" | "curved" | "elbow",          // straight when left out
    "bend"?:  [dx, dy] | number,    // curved: its middle pulled, in canvas units
                                    // elbow: where it turns, 0 to 1 of the way
    "heads"?: "end" | "both" | "none",                  // end when left out
    "label"?: string } }
End = { "item": id, "side"?: "top" | "right" | "bottom" | "left", "along"?: number }
    | { "x": number, "y": number }                      // free: a point of the canvas
```

- The ends are the truth. The engine routes every arrow at each layout from its ends' boxes (scene/arrows.rs), so an arrow follows what it joins in the same frame.
- An end with an item and no side leaves whichever side faces the other end. With a side it leaves that side's middle, or the place along it, from 0 at the side's top or left to 1.
- Baking: geometry, x, y, width and height are what the engine last drew, written with the same change that moved an end, an item the arrow joins, or its style. One function does it (scene/connectors.rs), for the page's editor and for the core: an agent's insert or move, a file edited by hand. They are never read back.
- An agent inserts { type: "path", metadata: { type: "arrow", start, end } } and nothing more; the core bakes the rest.
- When an end's item is removed the end stays where it was, as a point. Nothing removes an arrow but removing it.
- An arrow with an item at both ends is a link from the first to the second: it is in the index (B.2) with its label, so links in and out list it, and an agent can read what joins what.
- Its label is drawn on the middle of the line, on the ground's colour. Its colour, width and dashes are the path's own stroke fields.
- Copied with the items it joins, an arrow joins the copies; copied alone, its joined ends become points.
- links[].show: "arrow" is gone. A call that writes it is refused, with the arrow item's shape in the answer. A file that still has one, or a link with no show to an item of its own canvas (which used to draw as an arrow), is upgraded when the core opens the canvas: each becomes an arrow item just above its source, in one change named "arrows become items".

### C. Engine and screen

#### C.1 The engine boundary

*API, section 6.* What crosses between the shell (TypeScript) and the engine (wasm): document changes in and out, camera, input events, selection, picking, overlay state, pictures, text handed over on demand, and the list of DOM hosts to place.

```
// wasm-bindgen, one Engine per open canvas
class Engine {
  constructor(canvas: string, fonts: Uint8Array[], theme: "light" | "dark")
  apply(update: Uint8Array): void           // changes from the core
  takeChanges(): Uint8Array | null          // the editor's own, to send
  input(e: InputEvent): boolean             // pointer, wheel, key; true = taken
  frame(now: number): FrameOut              // once per animation frame
  events(): EngineEvent[]                   // drained after frame()
  hosts(): Float32Array                     // a view on wasm memory, no copy
  setCamera(c: Camera); camera(): Camera
  setMode(mode: "browse" | "edit"): void    // edit is the default
  hostPointer(item: string | null, pressed: boolean): void   // inside a card (C.8)
  setText(id: string, text: string)         // after editing in a text field
  textAt(x: number, y: number): string | null   // the text item under a point
  textLines(item: string): TextLines            // its lines, made as real text (C.6)
  textBetween(startPoint: Point, endPoint: Point): string[]   // a drag's items
  textRange(item: string, offset: number, length: number): string   // for Copy
  find(query: string): Match[]                  // drawn as highlights by the engine
  readingCopy(): ReadingNode[]                  // with screen reader support on
  picture(url: string, width: number, height: number): Promise<ImageBitmap> }
type EngineEvent = { selection: string[] } | { follow: Url }
  | { editText: { id, box, style, text } } | { cursor: string } | { open: Url }
  | { textReady: string } | { textGone: string } | { mode: "browse" | "edit" }
type TextLines = { matrix: number[], font: string,
                   lines: { text, offset, x, y, width, height }[] }
type Match = { item: string, offset: number, length: number, box: Box }
```

- One frame() call per animation frame; input goes in as it arrives.
- Host placements are read from shared memory every frame without copying.
- Text is measured and shaped inside the engine from the fonts it was given; the shell never measures.
- The engine draws its own overlays; the shell only reads the settled selection.
- Edit mode, the default: input goes to hover, selection and tools, as C.8 lays out. Browse mode: to links, cards and the real text made on demand (C.6); the engine draws no text selection of its own, and no outlines.
- A card's or an app's own page has the pointer inside its box in both modes. The page says where it is with hostPointer, so the engine can light and select the card without taking the press.
- The engine runs in every page, one per open canvas, where each frame and gesture is handled. The core runs the same crates natively only for work no page is part of: pictures, measuring what an agent inserts, taking in a hand-edited file.

#### C.2 Placing cards and apps

*Protocol, section 6.* Each frame the engine gives every card's shadow root and every app's iframe a box and a transform, so they move with the canvas. Plus the life of each: mount, wake, sleep, unmount, as it nears or leaves the screen.

```
hosts(): Float32Array, 12 numbers per host
[ id, state, a, b, c, d, tx, ty, width, height, zIndex, _ ]
state: 0 far      no DOM, the engine draws the picture
       1 near     mounted, asleep (zimmo.view.awake = false), hidden behind its picture
       2 shown    awake and visible
       3 active   selected or opened (zimmo.view.active = true)
```

- The shell keeps one layer over the engine's canvas; each host is a div with a shadow root (card) or an iframe (app), moved by a CSS matrix every frame.
- Mount within one screen of the view, unmount beyond three; at most 40 cards and 6 apps mounted, least recently seen first out.
- Cards and apps take the pointer directly in both modes. In edit mode a press inside one also selects it, and it is moved by its tab or its edge (C.8).
- While a pan, a drag or any other gesture is in hand, no card or app takes pointer events.
- A card holding focus owns the keyboard (engine.input answers false) until Escape or a click on the canvas.
- hostInfo() gives each host its radii: its item's cornerRadius, 12 when it sets none; the page rounds the live card or app by them, in canvas units, as its frame is drawn.
- Layers, bottom to top: the drawing canvas, the hosts' layer, the overlays canvas, the text field. The stage is a stacking context of its own, so zIndex orders hosts only among themselves.
- An item drawn after a host that overlaps it is painted again on the overlays canvas, cut to the live host's box, and over its picture on the drawing canvas; the host stays live under it. Hosts, groups and frames with no fill or outline do not cover.
- A wheel over a card scrolls it when it can scroll the way the gesture mostly goes, else pans the canvas; a pinch always zooms the canvas.

#### C.3 Pictures

*API, section 6.* A picture of a canvas, a card or a frame at a given size, kept current as things change: for sleeping cards, the launcher, links, and agents looking at what they made. Home's tiles ask for none (C.7).

```
call   picture.get { url: Url, width: number, height?: number, theme, wait?: boolean }
answer { url: "/pictures/<hash>.webp", version, stale: boolean }
key    hash(URL, contentVersion, sizeBucket, theme)
cache  .zc/pictures/<hash>.webp, size buckets 128, 256, 512, 1024, 2048 px
```

- Canvases and pen frames are drawn by the engine in a worker; HTML cards and apps by a headless browser in the core.
- contentVersion is the canvas history's version, or a hash of a card's index.html and the files its manifest lists.
- After a change a picture is remade at most every 2 s; until then the old one is served with stale: true.
- Least used pictures are removed past 2 GB.
- With wait (an agent's default), the answer waits up to 20 s for the picture of what is there now. Through the tools endpoint an agent is given the picture itself, to look at what it made.
- PNG, JPEG, WebP, GIF and SVG fills are drawn; SVG by resvg in the core, and in the page by the main thread, since a worker cannot read it.
- A card's picture is laid out at its card.json size; width only scales it.

#### C.4 Workspace state

*Data, section 4.* Per person: the desktop in front, each canvas's camera, the mode it was left in (edit or browse) and its windows (place, size, order, minimized or full screen), windows shown on every desktop, Home's camera, the composer (folded or open, its status line shown or hidden, the whole conversation open or not), tucked agents.

```
// .zc/people/<person>/workspace.json
{ "version": 2,
  "desktop": "#canvas/launch-plan",                       // the desktop in front
  "desktops": {
    "#canvas/launch-plan": {
      "camera": { "x": 120, "y": -40, "zoom": 0.8 },
      "mode": "edit",                                     // edit | browse, as it was left
      "windows": [ { "id": "w1", "url": "#app/progress", "x": 880, "y": 90,
                     "width": 420, "height": 560, "z": 2, "mode": "open" } ],   // open | minimized | full
      "focus": "w1" } },
  "everywhere": [ { "id": "w9", "url": "#app/shadowheart", "x": 24, "y": 600,
                    "width": 320, "height": 240, "z": 9, "mode": "open" } ],
  "home": { "camera": { "x": 0, "y": 0, "zoom": 0.1 } },
  "composer": { "open": false, "agent": "#agent/7f3c…",
                "line": true, "thread": false },                // both: 3.5
  "agents": { "tucked": false } }
```

- One file per person, written 500 ms after a change; the last writer wins across devices.
- Windows belong to the desktop they were opened on; those in everywhere show on every desktop.
- A window whose URL no longer resolves stays, marked broken, until closed; a moved one follows .zc/moves.json.
- A canvas opened for the first time has no windows, its camera fits its contents, and it is in edit mode; mode keeps the one it was left in (3.2).
- composer.line false hides the status line of the open composer (3.5) until the person shows it again; left out, it is shown.
- composer.thread true opens the whole conversation above the composer; a card or an app may set it, as the Progress app's Conversation does.
- workspace.update { set: { camera: { canvas, x, y, zoom } } } sets that desktop's camera; a page showing it follows a camera an agent, a card or an app sets, never one from the person's other screens.

#### C.5 Windows

*API, section 4.* The API calls that switch desktops and open, move, stack and close windows, for the person, agents and links alike.

```
// API calls for desktops and windows
desktop.show { canvas: Url }                                   // switch to that canvas's desktop
window.open  { url, x?, y?, width?, height?, desktop? }   → { window, url }   // this desktop unless said
window.close { window }
window.move  { window, x?, y?, width?, height?, desktop?, everywhere? }
window.focus { window }
window.mode  { window, mode: "open" | "minimized" | "full" }
window.list  { desktop? }   → { window, url, title, x, y, width, height, mode }[]
event window.changed  { window, desktop, change: "opened" | "closed" | "moved" | "focused" | "mode" }
event desktop.changed { canvas }
```

- A card or app opened from a link, the launcher or an agent opens with window.open; one already open on this desktop comes forward instead of opening twice. The URL is the whole of it: an app opened on two files is two URLs and two windows (D.10).
- window.open with a file's URL (an #asset/ or a file:/// one) opens the app set for that kind of file on it, and answers the instance's URL with the window (D.10).
- Agents may open, move and close windows; a window an agent opens appears on top without taking the person's focus.
- A window's first size comes from the app's app.json or the card's card.json, then from its last place on that desktop.
- A window is drawn where it was left when at least 80 px of its top row is on the screen. Else the page draws it moved in, each way only as far as it must, until it is wholly on the screen (8 px from the edges, 62 px from the top). The kept place changes only when the person moves the window.
- Its first place is 250 across and 64 down, each next window on the desktop 36 and 30 further, starting over after six; one closed opens again where it was on that desktop.
- desktop.show is what Home and links use; zooming out of a canvas goes back to Home.

#### C.6 Text on demand

*Protocol, section 6.* Selecting, finding and reading drawn text without a copy of it in the page: real see-through text is made only for the item under the pointer, find is ZimmoCanvas's own, and a reading copy for screen readers is made when asked for.

```
at rest          no text elements in the page
pointer rests on a text item, or a finger touches it
                 engine.textAt(x, y) → the item
                 engine.textLines(item) → its lines, from the engine's own layout
                 the page makes one see-through element per line, in the cards'
                 layer, stretched to the engine's width
press and drag   with a mouse, anywhere a link or a portal does not take it (on
                 words, beside them, on empty canvas), at once with no rest:
                 engine.textBetween(startPoint, endPoint) → the items the drag
                 sweeps, made at once in reading order; the selection runs from
                 the place in their words nearest the press to the one nearest
                 the pointer. Two presses take a word, three a line
                 with a finger, the browser's own: a long press, the handles, the menu
copy             engine.textRange(item, offset, length): words from the document
pointer leaves   removed after 2 s, when nothing in them is selected
find, on ⌘F      engine.find(query) → matches the engine draws and flies to;
                 cards' text is marked with the CSS highlight API
screen readers   off until asked for (a hidden first Tab stop, or Settings):
                 engine.readingCopy() for the frames in view

measured in headless Chromium: browser work per moved frame,
60 frames of panning and zooming, 3 lines per item
  a copy of all text    8,000 items: 10.9 ms    300 items: 1.7 ms
                        117 ms to build it, as 55,800 elements
  text on demand        0.1 ms, the same as no text at all
                        one item made in under 0.1 ms, forty in 0.5 ms
```

- Nothing is made at rest, so panning and zooming cost what they cost with no text at all.
- With a mouse the selecting is the page's own (src/canvas/stage/text.ts): the browser would start a selection only on lines already made, so a quick press on a text, or one beside it, selected nothing. A press on empty canvas lets a selection go.
- The elements live in the cards' layer and move by its one transform; nothing is written per frame.
- Copy takes the words from the document, so a wrapped line is not a line break.
- At most 400 lines are made at once; past that, and for Select all, the engine draws the highlight as plain boxes, as it does for find, and Copy still works.
- Text under 6 px on screen is not made.
- A selection stays inside the drawing or inside one card.
- The browser's own find does not see drawn text: ⌘F opens ZimmoCanvas's find while the canvas has focus.
- The reading copy covers the frames in view (role, text, link, box) and is rebuilt when the view rests; the browser translates it.
- The figures come from software drawing: read them against each other, not as what a Mac's GPU gives.

#### C.7 Going into a canvas

*Protocol, section 6.* One unbroken zoom between Home and a canvas. Crossing by zooming alone is behind the experimental setting `experimental.zoomCrossing`, off by default (3.13); the flights (a press on a tile, open anything, a link, the way Home) run either way. The two share one space: the window a tile shows, the twin cameras, the outline Home draws a tile from as coloured boxes, the stages by how much of the view the tile covers, and the colour of a box.

```
// one space: a tile shows the canvas's whole window, scaled
window = everything drawn on the canvas plus 5%, at least 1,600 by 1,000, shaped 16:10
s      = tile width / window width           // the tile's picture area (B.3)
o      = where the window's corner lies on Home (the window sits centred in the tile)
canvas camera = { zoom: home.zoom * s,
                  x: window.x + (home.x - o.x) / s,  y: window.y + (home.y - o.y) / s }
home camera   = the same turned round, worked out when the canvas is left

// the outline: what Home draws a tile from, kept in .zc/core.sqlite (never a file)
Outline    = { canvas, version, window: Box, boxes: OutlineBox[] }
OutlineBox = [x, y, width, height, kind, hue]        // 12 bytes packed
  x, y, width, height   0 to 65,535 across the window
  kind                  card | app | note | text | image | shape | frame | line
  hue                   0 to 359, or -1 for none
call  home.outlines {}            → Outline[]        // every canvas, when Home opens
event outline.changed { canvas, version, window, boxes }   // at most every 500 ms

// the stages, by how much of the view the tile covers
under 50%    boxes, drawn by Home's engine
50%          the page starts the canvas's stage unseen: engine, document, twin camera
80%          once that stage has drawn a frame: it fades in over 120 ms and takes the
             camera and the input; desktop.show; Home's stage sleeps
coming out   zooming out, once its size alone would cover under 40%: Home wakes at its
             twin camera and the canvas fades to its boxes; its stage is kept 30 s, and
             at most three stages are kept in all

// the colour of a box, in oklch: lightness, strength, hue
with a hue    light 0.77 0.12 hue      dark 0.62 0.12 hue
with none     light 0.90 0.012 260     dark 0.36 0.012 260      (a quiet grey)
card stripe   along its top: light 0.66 0.15 hue, dark 0.50 0.15 hue
text          a grey bar; a line stays thin and grey
```

- A tile shows the canvas's whole window, so a point of the canvas has one place on Home, and every camera on Home has an exact twin in the canvas: the same pixels. Going in changes who draws, never what is seen.
- The window is never smaller than a screen at 100%, so a canvas holding one small note is not entered at several hundred percent.
- The outline is a box per item, two levels deep. The core works it out natively from the layout it already does, and sends it with each change to the canvas: about 12 bytes a box.
- A box's hue is its item's own: its fill's, a note's colour, the main colour of an image (worked out once for each asset), a card's color from card.json (D.3), or else the main colour of the picture kept for the card while it sleeps (C.3). An item with no colour of its own has no hue and its box is grey, so colour on a tile always means something.
- Every box with a hue has one lightness and one strength, so a tile reads as one palette, muted and still vivid. Only the hue varies.
- Home's engine draws every tile from its outline, in the same pass as the rest of Home. No picture of a canvas is asked for, and Home needs no hidden browser.
- The boxes hold the screen until the canvas has drawn its first frame at the twin camera, however fast the zoom, so no frame is empty. Starting a canvas took up to 336 ms when measured.
- While a canvas is in front, Home's camera is not kept moving: its twin is worked out when the canvas is left. workspace.json keeps each canvas's own camera as before (C.4).
- The engine says where each canvas's window lies on Home (portalPlace, the function its painter places the boxes with); the page works out from the two cameras how much of the view the window covers, and decides the stages. There is no zoom limit over a tile, and none below inside a canvas: zooming out always ends on Home.
- Pressing a tile, open anything and a link fly the same road in about 450 ms: Home's camera to the tile, then through the twin to the view last left in that canvas. The canvas's name, or one key, flies back out.
- Cards and apps on a canvas wake only once it is entered (C.2).
- It passes when no frame is empty, a point on the canvas moves under 1 px at the handover, no frame takes over 33 ms during it, and Home shows every tile without asking for a picture.
- On a device where two engines cannot draw together for the fade (rules/devices.json), the canvas's first frame takes the boxes' place at once.

#### C.8 Editing on the canvas

*Protocol, section 6.* What the pointer does in edit mode: what lights up under it, what a press there takes, what a drag does, and the handles of a selection and of an arrow, with every size and distance. The same rules are data in rules/editing.json.

```
// edit mode, the select tool. The first row that fits is the answer: handles before
// items, the selection's own before anything under it
a handle is under it     shows             a drag from it
a corner handle          the handle fills  resizes
an edge of the selection a resize cursor   resizes that side
just outside a corner    a turn cursor     turns
a link handle            the handle fills  draws an arrow out of that side, or
                                           a link when let go on nothing
an arrow's end handle    the handle fills  moves the end: it joins, or goes free
an arrow's middle handle the handle fills  bends the line; a double press straightens

the pointer is over   lights up       a press         a drag           a double press
an item, however deep its outline     selects it      moves it         types in its words
a region's name, edge its outline     selects it      moves it, and    renames it
                                                      what is on it
a region's ground,    nothing         clears the      a marquee        a text starts
  or empty canvas                     selection                        there
an arrow's line       the line        selects it      moves free ends, types its label
                                                      or bends it
inside a card or app  outline and tab selects it      moves it         makes it active
inside the active one nothing more    the card's own  the card's own   the card's own
a card's tab          outline and tab selects it      moves it         opens a window
a link chip           its outline     selects it      moves it         follows it
```

- One answer: the engine works out once what the pointer is over, and the hover outline, the cursor and the press all read that answer. What lights up is what a press takes.
- By contact: hover and press take the topmost item drawn under the pointer, however deep it sits in groups and frames. A filled frame is taken by its fill where nothing is drawn on it; the gap between a group's children is no item; a region's ground is no item (a region is a frame with no fill and layout none). A copy of a component is one item: a press on any part of it takes the copy. No key changes what is taken: Command or Control held through a drag only turns snapping off, so a child is dragged exactly. Nothing is gone into, so a double press on an item only types into its words (a text, a note, or a frame or group that holds only words).
- A press selects at pointer down, and its outline is painted in the frame that handled it. Until the pointer has travelled 3 px (8 for a finger) it is a press; after that, a drag. Shift adds an item or takes it out. A press on one of several selected items narrows to it on release, unless it moved.
- A marquee takes the top-level items it touches, and an arrow when it crosses its line; a region, or a frame with things in it, only when it lies wholly inside, and what is on a region on its own. Shift adds to what was selected.
- Over an item, a card, a chip or a line the cursor is the default one, and a press there selects it alike; while something is dragged it is the closed hand. A handle shows the cursor of what it does (resize, turn, a crosshair to draw).
- Moving snaps edges and centres within 6 px and shows a guide; Shift keeps to one axis, Option carries a copy, Command turns snapping off. Within 32 px of the screen's edge the canvas pans, up to 18 px a frame, faster nearer the edge. Dropped on a region or on a frame that takes drops, the items become its children.
- The look, in screen pixels: hover is 2 px at 60% of the accent and follows the item's shape; the selection is 1.5 px, square to its box; of several, 1 px each and 1.5 px round them all. Handles are small squares, 8 across, the ground's colour inside a 1 px accent line, and filled with the accent under the pointer: one at each corner, and none on the sides, which resize when taken (6 px reach) as a card's do. An arrow's free end is the square, its joined end the square stood on its corner. Link handles are four squares 8 across, the accent at 55%, 20 outside the middle of each side, always all four, for one selected item that is not an arrow, and for the item under the arrow tool, which keeps them while the pointer is within reach of one; the one under the pointer is the whole accent and grows to 12. The selection's handles are painted under the select tool only. The size tag shows only during a resize. No glow, no shadow.
- On a box under 32 px on a side the corners' reach shrinks to a quarter of that side, 3 px at least, so its edges can still be taken.
- A drag from a link handle let go on another item draws an arrow to it, as above. Let go on nothing, it asks what to link to (the launcher, as the link handle did): an item of this canvas chosen there gets an arrow, anything else becomes a link chip on the item; nothing chosen, nothing is made.
- In edit mode a card or an app takes the pointer only once a double click has made it active, and under the select tool only: with any other tool in hand the hand pans across one and a drawing tool draws over one. A secondary press on a card or an app, active or not, selects it and opens the canvas's menu for it.
- Home opens in browse mode, where a press on a tile goes in; E switches it to edit mode to arrange its tiles.
- Reach: a handle 8 px, an arrow's line 6, the selection's edge 6, a region's edge 6, turning from 8 to 22 px outside a corner. A finger reaches twice as far.
- A double press is two presses within 400 ms and 6 px, and is judged by what the first press was on. The first press on an arrow's line selects it and may bring its middle handle up under the pointer: the second still types the label.
- An arrow's end, dropped within 12 px of an item's edge, joins that side at the place along it, snapping to the side's middle within 10 px; dropped deeper inside the item it joins with no side, and leaves whichever side faces the other end. Dropped anywhere else, or with Command held, it is a free point. While an end is dragged the item under it is outlined and the middles of its four sides are marked. A joined end's handle is a square stood on its corner, a free one's a square. A region is joined only within 12 px of its edge, since its inside is ground; a turned item is joined by the upright box round it.
- An arrow's middle handle curves a straight arrow (bend [dx, dy]) or slides an elbow's turn (bend 0 to 1); a double press on it takes the bend away. An elbow with no turn to slide (its ends meet in one corner, or line up) shows no middle handle. Dragging the line itself moves the arrow as far as its ends allow: a free end goes with the pointer, a joined end stays. With both ends joined, the drag bends it.
- An arrow moved with a selection moves as far as its ends allow: a free end goes along, a joined end stays with its item. An item removed leaves each arrow it joined a free end where it was.
- A card or an app is pressed as an item: the press selects it and a drag moves it; a double press, its second press let go where it began (within 3 px), makes it active and nothing more: the page gives it the pointer, and its content takes the clicks after. The active card has the keyboard and the pointer until Escape or a press on the canvas; the page reports where the pointer is inside it (hostPointer). While a gesture is in hand no card or app takes the pointer. A card or an app is resized by its corners and its sides, and does not turn. Its tab, 24 px tall and 4 px above its top left corner, can be pressed whether or not it shows: reaching it shows it.
- Escape steps out of one thing at a time: the gesture in hand, the card that has the keyboard, the text typed in, the tool, the selection. It never leaves edit mode: E and the control do (3.2).
- A finger: a tap selects, a drag on the selection moves it, a long press of 500 ms picks up what is under it, a card too; any other drag pans, and two fingers pan and pinch.
- A region's name is 14 px type in a row 20 px tall, 4 px above its top left corner.
- Browse mode has none of this and paints no overlay.
- rules/editing.json holds every row and number here. Each row is a test of the edit crate and a check against the running program (5.4).

### D. Cards and apps

#### D.1 The bridge

*API, section 8.* The one object every card and app gets from the page: self, view (theme, size, active, awake), signal, root for cards; call for every API call, expose, on, frame, file, state; and instance, what it is opened on.

```
// the same object for every card and app; the page makes one for each
interface Bridge {
  readonly self: Url             // "#card/pricing" or "#app/notes"
  readonly view: View                // how it is shown right now
  readonly signal: AbortSignal       // aborted when it is taken down
  readonly root?: ShadowRoot         // cards only; an app has its own document

  call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>>
                                     // any API call; rejects with ApiError { code, message }
  expose(what: Exposed): Exposure    // section 10; Exposure = { changed(keys?: string[]): void }
  on(event: "view", fn: (view: View, changed: (keyof View)[]) => void): () => void
  on(event: "state", fn: (keys: string[], caller: Caller) => void): () => void       // the app's
  on(event: "instance", fn: (keys: string[], caller: Caller) => void): () => void    // D.12
  on(event: "open", fn: (version: string, caller: Caller) => void): () => void  // what it is opened on changed
  frame(draw: (t: number) => void): () => void      // runs only while awake
  file(name: string): string         // a URL the page can load: its own file, an #asset/, or one outside the deck
  state: State                       // saved values that matter (section 8): exposed, told to an agent
  readonly instance: Instance        // what it is opened on, with state of its own for that (D.10)
}
interface View { theme: "light" | "dark"; accent: string | null; scale: number; width: number; height: number; active: boolean; awake: boolean }
interface Instance { url: Url; open: Url | null; state: State }

// a card's module:  export default function (zimmo: Bridge) { … }
// an app's page:    window.zimmo, after await zimmo.ready (from /zimmo.js)
```

- Eleven members, each doing one thing: who it is (self), what it is opened on (instance), how it is shown (view, on), when it ends (signal), its place in the page (root, cards only), and five things it can do (call, expose, frame, file, state). Anything else a card keeps is a file in its folder, written with call("file.write").
- call is the only way to act: opening a window is call("window.open", { url }); a web URL opens in the browser, never a method of its own. CallName, Args and Answer are generated from the API schema, so a wrong call fails to compile.
- view holds everything that changes how it is shown; one "view" event says what changed. accent is the colour the person chose in Settings ("#rrggbb", 3.13), null while each app keeps its own; a built-in app takes it at once (shared/accent.ts), and an app of the deck may. scale is how large it is shown, in screen pixels per CSS pixel of its own beyond the screen's density: 1 in a window, the canvas's zoom on a canvas (worked out from the matrix that places it), told once the canvas is still and never during a pan or a zoom. A card or an app that draws pixels of its own (a canvas, a picture made to size) draws them at scale times devicePixelRatio to stay sharp; words and the rest of the page the browser keeps sharp by itself. on and frame give back a function that stops them, and both stop by themselves when signal aborts.
- expose gives back the handle that says the state changed, so a card that exposes nothing never sees changed.
- Decks cards run through a small adapter in the page that gives them the old card object (card.root, card.on("theme"), card.active) on top of this bridge; it is not part of the bridge.
- Written down in api/bridge.schema.json with card.json and app.json; the bridge skill is generated from it, and the generator fails when its members differ from src/bridge/face.ts or a manifest field is one the core never reads.
- view.width and view.height are the card's own size, unchanged by zoom: what a card measures with, never its size on screen.

#### D.2 The bridge in an app

*Protocol, section 9.* How the bridge reaches an app in its iframe: the page sets window.zimmo, made by the same function that makes a card's.

```
// the page, when an app's iframe loads (same origin)
iframe.contentWindow.zimmo = makeBridge("#app/notes", iframeHost)
// for a card, the same function with a shadow root as host
module.default(makeBridge("#card/pricing", shadowHost))
// the app's page
<script src="/zimmo.js"></script>     // waits for the object, sets zimmo.ready
await zimmo.ready
// opened in a plain browser tab: /zimmo.js builds the same bridge over the WebSocket
```

- One makeBridge in the page makes every card's and app's bridge; only the host differs (a shadow root or an iframe).
- A direct object, no messages: same origin and no sandbox make it possible and fast.
- In a plain browser tab, /zimmo.js builds the bridge over the WebSocket, so an app runs the same outside the canvas.
- Framed in ZimmoCanvas, /zimmo.js keeps a pinch from zooming the page round the app; the app's own code still hears the wheel.

#### D.3 A card's folder

*Data, section 8.* A card's folder at the deck's root, shared by every canvas: index.html and card.json, its manifest (title, default size, grow, the files it depends on: its own html, css, js, jsx and json, its assets, or big files outside the deck).

```
cards/pricing/                  at the deck's root, shared by every canvas
  card.json                     the manifest
  index.html                    the card's HTML, nothing else
  style.css, chart.jsx, data.json  its other parts: html, css, js, jsx, json only
  card.loro, state.json         its history (D.8), its state written out; not watched
  cache.json, …                 anything else it keeps: not in files, so never watched
// cards/pricing/card.json
{ "version": 1,
  "title": "Team pricing earns most at 12 seats",
  "size": { "width": 1000, "height": 625 },        // where a new placement starts
  "grow": false,                                   // true: its content sets its height
  "files": ["index.html", "style.css", "chart.jsx", "data.json",   // its own parts, in this folder
            "#asset/launch/logo.png", "#asset/shared/d3.js",  // in the deck's assets/
            "file:///Volumes/Media/launch-cut.mp4"],       // outside the deck
  "notify": "last-editor",           // who is told when the person changes its state
  "color": "#0891b2" }               // optional: the hue of its box on Home (C.7)
```

- Shared: every canvas places the card by its URL (#card/pricing); one folder, however many placements, and a change shows on all of them. Duplicate makes a new folder when a separate copy is wanted.
- size is only where a new placement starts; each placement can then be resized on its canvas without touching the card.
- The watcher acts only when index.html or a file matching files changes: a code part refreshes the card and a css part restyles it (D.9). files also decides what is copied when the card is duplicated or exported, what syncs, and which parts keep past versions (D.8).
- A card's folder holds only its parts and its state: html, css, js, jsx and json (the core turns jsx into js when it serves it). Everything else (images, video, audio, fonts, PDFs, large data, shared code) goes in the deck's assets/, foldered by project (workspace) (#asset/pricing/hero.png). Files too big for the deck (a long video, a dataset) stay where they are and are named by a file:/// or web URL.
- card.json's files lists its own parts, its assets and its outside files. Files in the card's folder and in assets/ are watched, copied with the card and synced; files outside the deck are read in place, never copied or synced, and a card whose outside file is missing on this machine shows what is missing.
- A card with no manifest yet (one an agent just wrote) gets one made with the defaults and files: ["index.html"]; its page says so.
- color is optional: the hue of the card's box on Home's tiles (C.7). Left out, the core takes the main colour of the card's picture; with neither, the box is grey.
- Decks cards: an upgrade moves each canvases/<canvas>/cards/<name>/ to cards/<name>/ (a clash gets the canvas's name added), moves its pictures and other files into assets/<its canvas>/, writes card.json from its <meta name="card"> and <title>, and rewrites the placements' URLs.
- A file of another kind saved into a card's folder is moved to assets/ by the core, which rewrites the card's references and says so.

#### D.4 The card's state

*Data, section 8.* What a card or app keeps when the person changes something that matters (a form, a choice): saved on disk, shared by every placement and device, exposed, and told to the card's last editor. Anything else it keeps is a file in its folder.

```
// state: what the person changes that matters, like a form; saved, exposed, and told to the agent
const plan = zimmo.state.get("plan") ?? "Team"            // loaded before the module runs, never waits
select.onchange = () => zimmo.state.set("plan", select.value)   // shown at once, saved within 100 ms
zimmo.on("state", (keys, caller) => redraw(keys))         // changed in another placement, device, or by an agent
// opened on something (D.10): state of this instance's own, with the same four calls
zimmo.instance.state.set("mode", "plain")                 // this document's window, no other
// anything else it keeps (a folded panel, a cache) is a file in its own folder
await zimmo.call("file.write", { url: zimmo.file("cache.json"), content: JSON.stringify(cache) })

// API calls
state.set    { url: "#card/pricing", key: "plan", value: "Business" }   → { version }
state.delete { url, key }
state.read   { url, pointer? }        → its state, with any computed values (section 10)
event state.changed { url, keys, version, caller }

// told to the agent: a message to the card's last editor, batched over 3 s
"You made Pricing. The person changed its state: plan Team → Business, seats 12 → 15."

// on disk, beside the card
cards/pricing/card.loro     every change of state and code, with who made it (D.8)
cards/pricing/state.json    the current state, written out for people and git
```

- state is for what matters (a form, a choice): saved reliably, shared by every placement and device, exposed (state.read, the inspector, links), kept with history, and told to an agent when the person changes it.
- zimmo.state is shared by every instance of a card or app. What belongs to one instance (an app opened on one file) is zimmo.instance.state: a map of its own in the same history, reached by the instance's URL in state.set, state.read and state.changed (D.10).
- Anything else a card keeps (a folded panel, a scroll position, a cache) is a file in its own folder, written with file.write. Files not listed in the manifest are never watched, so writing them never redraws the card, and they tell no one.
- Told to whom: the card's last editor, the last agent that wrote any of its files, which the core keeps. card.json may say "notify": "none", or name another agent's URL. An agent's own change is never told back to it.
- How: one message per card, batched over 3 s, listing each key's old and new value. It is an ordinary message to that agent, so it wakes it.
- Reliable: set() changes the value at once, then goes out as an API call whose id makes a retry safe; the core writes it and answers. Offline, changes wait in the browser (IndexedDB) and go when the WebSocket is back.
- State is a map inside the card's one history (card.loro, D.8), so two edits at once merge key by key and undo works. Its files are never in the manifest's files. Values are JSON, up to 1 MB per card.

#### D.5 app.json

*Data, section 9.* An app's manifest: title, kind (static or server), start command, what it serves, how long it may idle, the kinds of file it opens.

```
{ "title": "Notes",
  "kind": "server",               // static | server
  "root": ".",                    // what is served for static
  "start": "node server.js",      // gets PORT, ZIMMO_WS, ZIMMO_KEY
  "install": "npm install",
  "idleMinutes": 10,
  "window": { "width": 420, "height": 560 },   // its window's first size
  "opens": [{ "kind": "markdown", "extensions": ["md", "markdown"] }],   // files it opens
  "icon": "book-open",          // a lucide icon's name
  "color": "#0891b2" }           // its own accent, until the person chooses one for every app (3.13)
```

- A server app listens on PORT on 127.0.0.1; the core proxies /app/<name>/ to it and starts it on the first request.
- Logs go to .zc/logs/apps/<name>.log, shown in the app's window.
- zc apps add <git url> clones into apps/ and runs install.
- opens lists the kinds of file the app can be opened on, each with the file endings that mean it (D.10). Left out, the app opens no files.
- A built-in app says what it is in its own app.json too; the core lists apps from what it finds, with no table of them.

#### D.6 zimmo.expose

*API, section 10.* What a card or app declares through the bridge beyond its saved state: a title, computed values, controls with labelled arguments, and a handle whose changed() says a computed value moved. The calls that reach it, the same for cards and apps: state.read, state.set, control.run.

```
const exposure = zimmo.expose({
  title: "Pricing",
  computed: () => ({ total: seats * prices[plan] }),   // worked out from its state, read-only
  controls: {
    setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team", "Business"] } },
               run: ({ plan }) => zimmo.state.set("plan", plan) },
    rebuild: { label: "Rebuild", progress: true,
               run: async (_, report) => { report(0.5, "halfway"); … } } } })
exposure.changed(["total"])                            // a computed value moved
// the API calls that reach any card or app, by its URL
state.read  { url, pointer?: string }       → its state and computed values
state.set   { url, key, value }             (section 8)
control.run { url, control: string, args }  → { ok, value } | error "control-failed"
event state.changed    { url, keys, version, caller }
event control.progress { url, control, fraction, message }
```

- A card's state is what it saved (section 8); computed() adds values worked out from it, plain JSON, read on demand and after changed().
- A control answers when run resolves; with progress it may report as it goes. run is handed three things: the arguments, the report function, and who asked (the person, an agent, a card or an app), so what it makes can carry their name.
- Cards and apps answer the same calls, through their bridge.
- A control asked for while the page offers none yet (it has loaded, but offers its controls a moment later, as Preview does once its PDF is open) waits for them, up to 15 s; once it offers some, a name it does not offer is not there at once.

#### D.7 The controls descriptor

*Data, section 10.* How a control and its arguments are described: a choice of values, a number with a range, text, a switch, a file; required or optional; a label and a hint.

```
type Arg =
  | { type: "choice", values: string[] }
  | { type: "number", min?: number, max?: number, step?: number }
  | { type: "text", multiline?: boolean }
  | { type: "switch" }
  | { type: "file", accept?: string[] }
  | { type: "list", of: "number" | "text" }
  & { label?: string, hint?: string, required?: boolean, default?: Json }
```

- Six kinds cover the inspector's inputs (a list is typed as values with commas between); each maps to JSON Schema (choice to enum, number to minimum and maximum, file to a URL string) for the API schema and MCP.
- required is true unless said; default fills the inspector's input.

#### D.8 Card history

*API, section 8.* Past versions of a card's code parts (html, css, js, jsx, json and its manifest) and of its state, kept together in one history per card, and the calls that list, read, compare and restore them and undo one agent's turn. Pictures, video, fonts and files the card does not list are not kept.

```
cards/pricing/
  card.json  index.html  style.css  chart.jsx  data.json
                 the code: these files are the truth, agents edit them directly
  state.json     the state, written out to read
  card.loro      one history of both (do not edit)

LoroDoc per card
  "files" : LoroMap  path → LoroText     each listed part in this folder, up to 1 MB
  "state" : LoroMap  key → JSON value    section 8
commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000,
                  "kind": "code" | "state" }

card.history { url, kind?: "code" | "state", limit? }         → Revision[]
card.read    { url, version }                                 → { files, state }
card.diff    { url, version, base? }       → lines per file, keys old → new
card.restore { url, version, include: ("code" | "state")[] }  → { version }
card.label   { url, version, label }       a named version, kept for good
turn.undo    { agent, turn }               canvases and cards together
event card.changed  { url, files, version, caller }   code: the card refreshes (D.9)
event state.changed { url, keys, version, caller }    state: the card hears it
Revision = { version, kind, caller, turn?, time, label?,
             files?: { path, added, removed }[], keys?, started?: "ok" | "failed" }
```

- The files stay the truth for code: an agent writes a part with its own tools, the core sees the file change (B.5), works out which lines differ and commits them under that agent's turn.
- One revision is what one agent changed in one turn, or what a person changed within 60 seconds.
- Restoring the code writes the old parts back to the files as a new change, so the card refreshes; its state stays, and the card says so if the state has keys that code never used.
- Restoring the state is an ordinary state change: the card is told, nothing refreshes.
- turn.undo takes back that turn's code, state and canvas changes together; later work by others is kept, and any clash is listed.
- Looking before restoring: the old version runs in place, straight from the history (#card/pricing?version=…); its state cannot be changed and no file is touched.
- Going back adds a change on top. No version is ever erased, so going back can itself be undone.
- Everything is kept for 90 days, then one version a day and any the person named.
- Not kept: pictures, video, fonts and other assets (a deleted one waits in .zc/trash/ for 30 days), files the card does not list, files outside the deck.
- A duplicated card starts a history of its own, noting where it came from.

#### D.9 Refreshing a card

*Protocol, section 8.* What a card does when something of its own changes: a code part refreshes it with its state as it was, a css part restyles it in place, a state change only tells it. Plus what happens while the person is using the card, and when new code fails to start.

```
what changed                        kept?      what the card does
a code part: html, js, jsx, json    kept       refreshes: starts again, state as it was
a style part: css                   kept       restyles in place; nothing starts again
its manifest, card.json             kept       refreshes
its state                           kept       no refresh: on("state") names the keys
a picture, font or video it lists   not kept   refreshes
a file it does not list (a cache)   not kept   nothing

a refresh: signal aborts → the module runs again with a new bridge;
           its state is loaded before it runs
```

- State outlives every refresh, so an agent can change a card's code while the person is using it.
- Many files written at once make one refresh, 150 ms after the last write.
- While the person is typing in the card, the refresh waits and a small mark offers it; it happens once they leave the card.
- New code that fails to start: the card shows the error over its last picture, with Go back one version and Tell the agent; the revision is marked failed (D.8).
- A card that never listens for state is refreshed instead when someone else changes its state.
- Two devices changing one file are merged line by line; if the result will not start, it is the failed case above.
- A jsx part is turned into js by the core when served, kept by the hash of its text.

#### D.10 Instances

*Data, section 9.* An app or a card opened on something: the instance's URL and window, its own state beside the app's shared state, which app opens which kind of file, and how long an instance's state is kept.

```
// an instance: an app (or a card) and the URL it is opened on
#app/documents                                  opened on nothing: its list of files
#app/documents?open=%23asset/launch/brief.md    on a file of the deck
#app/documents?open=file:///Users/me/todo.md    on a file elsewhere on this device
#app/inspector?open=%23card/pricing             on a card
#app/documents/state/mode?open=file:///Users/me/todo.md     a value of its own state

// the bridge, inside any instance (D.1)
zimmo.self              "#app/documents"        the app, whatever it is opened on
zimmo.instance.url      "#app/documents?open=file:///Users/me/todo.md"
zimmo.instance.open     "file:///Users/me/todo.md"         null when opened on nothing
zimmo.state             the app's own state: every instance shares it (D.4)
zimmo.instance.state    this instance's own: get, set, delete, keys

// which app opens which kind of file
app.json                "opens": [{ "kind": "markdown", "extensions": ["md"] }]
settings                "openWith": { "markdown": "#app/documents" }
call app.openers { url }   → { app: Url, title, chosen: boolean }[]   // "Open with"
call window.open { url: "file:///Users/me/todo.md" }
  → { window, url: "#app/documents?open=file:///Users/me/todo.md" }
```

- What it is opened on is part of the URL, so everything that takes a URL takes an instance: window.open, a link, the launcher, an item on a canvas, state.read, control.run.
- One window per URL per desktop, as before (C.5). So there is one window per document, opening it again brings it forward, and two files are two URLs, two windows and two pages of the app.
- The URL after ?open= comes last, with #, ?, & and % in it written as %XX. Opened on nothing there is no ?open, and the instance is the app itself.
- State has two saved homes, the app's own and each instance's own, kept under the URL opened on. D.12 says exactly where each value lives, how it is reached and heard, and when an instance's is dropped.
- A window's title is the instance's exposed title (D.6), beside the app's name and icon.
- A page showing an instance hears on("open") when what it is opened on changes: a file written by another page, an agent or another program. It is told the new version and who made it, and reads what it needs again.
- Opening a URL that names a file (an #asset/ or a file:/// one): the core finds the file's kind by its ending from the apps' opens, takes the app Settings names for that kind, else the first app that opens it, and opens that app on the file. A kind no app opens is shown as it was before, or said to have no app.
- A card is opened on something the same way (#card/chart?open=…). Placements of it opened on different things are different instances, each with its own state; two placements opened on the same thing still share everything.
- file.read, file.write and file.list take file:/// URLs as well as the deck's own: anywhere on this device, with no sandbox (principle 2). A file outside the deck is never copied in and never synced.
- The Inspector opens on the card or app it shows, and History on what it lists, so each has a window per subject.
- Open here: an app asks to be opened on another URL, or on nothing, where it is, by an event on its iframe element (`zimmo-open-here`, with `{ open }`; shared/app.ts openHere). It bubbles to what holds the app. On a canvas, the stage sets the item's url to the new instance, one change the person can undo. In a window, the window is opened again on the new instance at the same place and size, and the old one closes. A page in a plain browser tab is held by nothing, and does what the app says instead: Preview opens a window, Documents opens the file in the page. Preview's library and Documents' list of files both open what is picked this way, and nothing else does.

#### D.11 Documents

*API, section 9.* A file opened as a document: its text in a history the page and the core share, every keystroke written to the file, a write from outside taken in as edits to review, accept and reject, versions. And the page it is typed into.

```
// calls, as built
document.open    { url }   → { url, path, title, readOnly, content, hash }   // then the file is watched
document.sync    { url, update?, version }   → { pieces: { update, by? }[], version, hash, readOnly, gone }
                           // update, version: base64 of a Loro update and of the page's version vector;
                           // each piece one change in order, by set for a write from outside (to review)
document.write   { url, content }   → { hash }       // whole words in as the caller; an agent's marked
document.read    { url, version? , hash? }   → { content, hash, by, readOnly } | { same: true }
document.history { url }   → { version, time, caller, why, added, removed }[]
document.restore { url, version }   → { version }    // person, app only
document.settle  { url, agent, accept }   → { told }  // person, app only
// designed, not built: event document.review, event document.reviewed, and the binary frames
// ← binary: [1 byte kind][2 bytes length][the file's URL][Loro update bytes]   (document.sync instead)
ReviewEdit = { id, caller, turn?, time, start, end,     // where it is, in characters
               added: string, removed: string }         // words put in, words taken out

// kept by the core for each file, in the deck
.zc/documents/<id>/doc.json    { url, path, opened, hash }     // id: a hash of the path
.zc/documents/<id>/text.loro   the text's history the pages share (zimmo_history::TextHistory)
.zc/documents/<id>/versions/<n>.md, texts.json   the versions, with when, by whom and why

// told to the agent whose edits were settled, gathered over 3 s
"The person went through your edits to todo.md: accepted 2, rejected 1."
```

- The text lives in a Loro history that the core and every page of the document hold: one LoroText, "text" (zimmo_history::TextHistory, `text.loro`). The page (CodeMirror 6 over a replica in Loro's JavaScript build, shared-text.ts) puts each change the person makes into its replica as the smallest change from what it held, and sends what the core lacks with document.sync, 40 ms after typing and every 400 ms; the core merges it and writes the file from the merged text at once. Two pages typing in one document merge. What a page lacks comes back as pieces in the order they happened: another page's typing, merged into the page quietly; a write from outside, marked with its writer and laid over the page as edits to review.
- The file is the truth, and the app never reformats it. The page edits the markdown's own characters; what is drawn is laid over them: marks folded away except round the caret, headings sized, pictures, tables and maths drawn in place.
- A write to the file that the core did not make is noticed by the watcher and taken into the history as one change with who made it: the agent whose runtime said it wrote the file (B.5), else another program. The page compares the text before and after it line by line, and each run of changed lines, narrowed to the whole words that changed (a mark of punctuation counting as a word of its own), is a ReviewEdit (outside.ts). An outside piece keeps its writer for the pages open when it came, and for the first page to get it when none was (a change made while the document was closed); a page opened later gets it as part of the text, already reviewed.
- Turning a piece editable moves nothing down the page. With the caret in a picture, an equation, a table, a heading, a list item, a quote or code, the content is exactly as tall as it was and the point pressed is still over the piece pressed. With the caret in bold, italic, code or struck words their marks show in place, so that paragraph alone may wrap again, by one line at most.
- By kind. Bold, italic, inline code, strike: the marks show in place, in a quiet colour. A heading: its # marks hang in the left margin. A list item, a task, a quote: the mark takes the slot its bullet, box or bar had. A picture, an equation (in a line or on a line of its own), a footnote: it stays drawn, and its markdown shows in a strip that floats just under it, over the text below and out of the flow, or just above it when there is no room under it in the window; what is drawn follows the typing; Escape, Enter or leaving closes the strip. A link: its words are typed in place, and the strip holds its address alone. A table stays a table: a press puts the caret in the cell pressed, Tab goes to the next cell, Enter to the row below (on the last row it leaves the table), Command Enter adds a row under the caret's, a typed pipe is written as \| so the cell stays one cell, and its pipes never show. Code: its fence lines keep their height, showing the fence or the language's name.
- Entering is one press on the piece, or the caret walked into it with the arrow keys: left and right enter any piece, up and down enter one that has a line to itself. It opens with the caret at about the place pressed (across an equation, by how far along it the press was). Nothing drawn is ever replaced by its source in formatted mode; the plain markdown switch is where the whole file shows as written.
- A press never changes the text. Between two blocks, in a margin or under the last line, it puts the caret at the nearest place the text already has; no line and no paragraph is made by pressing. Only keys, a paste, a drop of words and a tick on a task change the file.
- A ReviewEdit's place is kept in the page's editor and mapped through every change, so it stays on its words while the text round it changes. Edits still waiting when every page of the document closes are not kept: their words stay in the text, as accepted (the design kept them as cursors in the history).
- Accept forgets the edit. Reject puts the removed words back and takes the added ones out, as one ordinary change by the person. Typing inside an edit's added words accepts it; an edit that only took words out is accepted by typing at its place; typing at an edit's edge leaves it waiting. The keys: Command Enter accepts the edit the caret is in, Command Backspace rejects it, Option ] and Option [ step to the next and the one before. Only the person, or the app at the person's press, may settle: an agent cannot accept its own edits.
- The agent is told once its edits in that file have stood settled for three seconds (document.settle, gathered by agent and file); edits still waiting are not reported.
- A version is kept when typing pauses for a second, and on both sides of every write from outside or version put back, as text (`versions/<n>.md`, with when, by whom and why in `texts.json`). The sidebar's Versions tab lists them with words added and taken out, shows one, and puts it back as one change by the person; document.restore does the same for an agent or the History app. Edits still waiting that the version put back covers are rejected, and their agent is told; the rest stay waiting.
- The file is watched from its first open until the core stops, wherever it is. One changed while the core was not looking is taken in when its history is next read, as a change by whoever wrote it, which the first page to open it shows as edits to review.
- A file over 8 MB, or not text, is not opened as a document. One that cannot be written opens read only.
- Exposed (D.6), through zimmo.expose, for the composer's agent with the window in front and for any agent by exposure.read: the title, the path, the outline (each heading's level and words), the words selected (up to 4,000 characters), how many edits wait, whether it is read only, and how many words it has. Controls, by control.run: go_to { heading } goes to the first heading starting with those words and answers it; find { words } opens the find bar on the words, selects the next match and answers how many there are.
- The app's own state, shared by its windows: which of the sidebar's tabs shows, how wide it is, and formatted or plain markdown. Whether the sidebar is folded is each document's own (its instance's state): folded for a file dropped or followed from a link, open for one picked in the list, which sets it before it opens the file there. The places it lists (folders of this device the person added) are a setting, shared with every app that opens files (3.13, D.13). Designed and not built: the page's width and type size, recent documents from state.instances, and where the caret and scroll were left.
- Where the code is: crates/zimmo-history/src/text.rs (the text history); crates/zimmo-core/src/documents.rs (the calls, the versions, the watching of the files, telling agents); src/apps/documents/ is main.ts (the window), files.ts (places and paths), shared-text.ts (the page's Loro replica), outside.ts (writes from outside as edits), panel.ts (outline and versions), find.ts (find and replace), and editor/ (editor.js, marks.js for what is folded and drawn, strip.js, review.js, carried from the mockup).

#### D.12 Instance state

*Data, section 9.* Where each value of an app or card opened on several things lives: the app's own state, each instance's own, or one page's memory. How the two saved ones are kept on disk, reached by the calls, heard in the page, shown, undone, told to an agent, and dropped.

```
// three places a value can live, for an app or a card opened on things
                    shared by                   saved   in Documents, for example
zimmo.state         every instance of the app   yes     type size, places, recents
zimmo.instance      one instance: the app on    yes     formatted or plain, the
  .state              one thing, wherever shown         heading read, where it was left
the page's memory   one open page               no      the caret as it moves

// on disk: one history for each app or card, as before, now with its instances
.zc/apps/documents.loro             (for a card: cards/<name>/card.loro)
  "state"      map  key → value                           the app's own
  "instances"  map  <URL opened on> → { "state": map key → value, "used": time }
.zc/apps/documents.state.json       both, written out to read

// the calls: the URL says whose state it is
state.read      { url: "#app/documents" }                        → the app's own
state.read      { url: "#app/documents?open=file:///Users/me/todo.md" }  → that one's
state.set       { url, key, value, quiet? }   state.delete { url, key }  // either URL
state.instances { url: "#app/documents" }  → { open: Url, used: time, shown: boolean }[]
state.forget    { url: "#app/documents?open=…" }        // drops one instance's state
event state.changed { url, keys, version, caller }      // url: the app's, or one's

// in the page
zimmo.state.set("typeSize", 18)            every open page of the app hears on("state")
zimmo.instance.state.set("mode", "plain")  pages showing this one hear on("instance")
```

- An instance is the app and the URL it is opened on, and nothing else. Its window on another desktop, its placement on a canvas and the same file opened on another device are one instance, with one state. Two windows of one app on two files are two instances, and share only the app's own state.
- Which place a value belongs in: what the person set for the whole app (a preference) goes in zimmo.state; what they set for this one thing goes in zimmo.instance.state; what only this page needs while it is open stays in the page. A value never lives in two places.
- Both saved homes follow D.4: they are for what matters, shown at once, saved within 100 ms, merged key by key when two changes meet, exposed, and kept in the history. What changes all the time (the caret) is not written as it changes: the page keeps it, and writes where it was left once, when it sleeps or closes. That write is quiet (quiet: true): saved, kept in history and heard by other pages, but told to no agent, since the person chose nothing.
- A change to the app's state reaches every open page of the app, whatever each is opened on, as on("state"). A change to an instance's state reaches only the pages showing that instance, as on("instance"). The page that made the change is not told of it.
- Opened on nothing, there is no instance: zimmo.instance.open is null and zimmo.instance.state is zimmo.state itself. So #app/documents names one thing, the app's own state, and an app or card never opened on anything works as it always did.
- Exposed (D.6): each page exposes under its instance's URL, so computed values and controls belong to the instance. The Inspector opened on an instance shows two groups, this instance's state and the app's own. A value's URL says which: #app/documents/state/typeSize, or #app/documents/state/mode?open=<URL>.
- An agent asked about a window is given both: the instance's state with its computed values, and the app's own under "app". state.read of the app's URL never includes its instances; state.instances lists them, each with whether it is shown now.
- History: every set is one change in the app's history, and says the instance when it has one. The History app shows which; restore takes either URL (the app's own state, or one instance's); undoing an agent's turn takes back its sets in both homes.
- Told to the agent (D.4): a change the person makes in either home is told to the app's last editor, in one message gathered over 3 s that names the instance: "The person changed Documents on todo.md: mode formatted → plain."
- Kept and dropped: an instance's state stays when its window closes, so the thing opens as it was left. It is dropped 90 days after the instance was last shown, when state.forget is called, or 30 days after what it was opened on is found gone. A moved or renamed file carries its state to the new URL (.zc/moves.json).
- Limits: 1 MB of JSON for the app's own state, 64 KB for each instance.
- Nothing of an instance is kept per window or per device. A window's place and size are the workspace's (C.4), and are not state.

#### D.13 Preview

*API, section 9.* A PDF opened in Preview: what a mark is, where marks, form values and page turns are kept, the file as it is written for any reader, the calls, what an agent can ask of an open PDF, and how it uses instances and state.

```
// an instance like any other (D.10)
#app/preview?open=%23asset/launch/contract.pdf
app.json   "opens": [{ "kind": "pdf", "extensions": ["pdf"] }]

// what is put on a PDF
Mark = { id, page, kind, color, width?, comment?, caller, time,
         rects?,      // marks on words: the boxes of the words, in the page's points
         points?,     // a pen's strokes
         box?,        // a shape, typed words, a note, a signature
         text?, from? }           // from: the PDF's own annotation this one replaced
kind = "highlight" | "underline" | "strike" | "pen" | "box" | "oval" | "line" | "arrow"
     | "text" | "note" | "signature"

// kept by the core for each PDF, beside a document's (D.11)
.zc/documents/<id>/doc.loro    marks, fields (form values), turns (by page), gone
.zc/documents/<id>/base.pdf    the PDF as it came

// the file on disk, for any reader
<the PDF as it came>
%ZIMMO-MARKS 1 <where the original ends> <the whole file's length> <the state, packed>
<one PDF update: each mark an annotation with its picture, field values, /Rotate>

// calls
pdf.open    { url }  → { title, pages, readOnly, locked, version, base: Url }
                        // then the page watches the file's URL for its marks (A.4)
pdf.change  { url, marks?, fields?, turns?, gone? }      // what to set or take away
pdf.unlock  { url, password }
pdf.rebase  { url, bytes }     // the page rewrote the pages; the old file is a version
pdf.extract { url, pages: number[], newUrl }  → { url }
pdf.versions { url } → { version, time, caller }[]      pdf.restore { url, version }

// what an agent can ask of an open PDF: its controls (D.6), by control.run
info   text { page | from, to }   find { query }   marks   fields   go_to { page }
mark_text { page, text, kind?, color?, comment? }      note { page, text, x?, y? }
write { page, text, x, y, width?, size? }   fill { field, value }   remove_mark { id }
turn { pages, by }   remove_pages { pages }   move_pages { pages, before }
add_blank_page { before }
```

- The PDF is kept as it came. What is put on it is added as one update at the end of the file, so nothing above it changes: a signature the PDF carries stays valid, and every other reader shows the marks, since each is a real annotation with its own picture.
- The line before the update holds the exact state the file was written from. So a file written here and read again is no change, and a copy made elsewhere keeps its marks as marks. A file whose length no longer matches the line was changed by another program: it is then the PDF as it came, and what was added before is part of it.
- Marks, form values and turns live in a Loro history the core keeps for the file. The page does not hold a copy: it sends each change with pdf.change, the core merges it key by key and writes the file within 300 ms, and every page showing that PDF hears on("open") at once and reads it again. So two pages, or the person and an agent, marking one PDF see each other without waiting.
- Changing pages (remove, move, add, take out) rewrites the PDF. The page does it, with pdf-lib, and hands the core the new bytes; the old file is kept as a version first. A mark names its page by the page's own number inside the PDF, so it stays on its page when pages move. This is the one case where the PDF as it came is changed: a signature the PDF carried no longer holds, and Preview says so and asks before the first page change to a signed PDF.
- An annotation the PDF came with is drawn by pdf.js. A press on one picks it up: it is taken away and a mark like it put in its place in one change, so it can be moved, recoloured and removed as any mark.
- Marks are picked up as items on a canvas are (C.8): what a press would take lights up, a press selects and the same press moves, and the selection has the canvas's handles. A mark on words (highlight, underline, strike) is selected, recoloured, given a comment and removed, but not moved or resized: it belongs to its words. A note moves and does not resize.
- After a shape, typed words or a note is made, the tool in hand is select again and the new mark is selected. The pen and the marks on words stay in hand until Escape or another tool.
- A tool's colour and width are remembered when a mark is made with it, or when they are chosen with the tool in hand. Recolouring a mark that exists is not a use of the tool.
- Who made a mark is kept. An agent's marks show its colour in the list, one press removes all of one agent's, and undoing its turn takes them back. They are not reviewed one by one as a document's edits are: a mark changes none of the PDF's own content.
- In the controls a page is counted as the pages now stand, 1 for the first; marks answers each mark with both that and the page's own number inside the PDF.
- A form value is written into the update with NeedAppearances set, so each reader draws it in its own way.
- A mark's boxes and points, and the x and y an agent gives to write and note, are in the page's own points, counted from the top left corner of its crop box with y going down, as a screen and the canvas count. The core turns them into the PDF's own, from the bottom left, when it writes the file.
- An agent's change to the pages of a signed PDF puts the question to the person, and waits for the answer.
- An agent marks a passage by quoting its words (mark_text), never by coordinates. control.run on a PDF that has no window opens its window behind the others first, since the controls run in the page.
- The signature is the person's. The core keeps it in the app's own folder under .zc/apps/preview/, never in state, never exposed, and no control places it.
- State (D.12). The app's own: the colour and width last used with each tool. An instance's own: the page and zoom it was left at, the side panel. The page's memory: the tool in hand, what is selected. The marks are none of these: they are part of the PDF.
- A locked PDF: Preview hands the core the password that opened it. The core keeps it in .zc/, never in the file, its state or its history, and writes the update enciphered with the PDF's own key. Until a locked PDF has been opened here nothing is added to it.
- A PDF that cannot be written keeps its marks in its history and shows them here; other readers do not see them, and Preview says so.
- Typed words are written in Helvetica when they are Western, and in a font readers stand in for themselves when they are Chinese, Japanese or Korean.
- Pages are drawn by pdf.js in the app's page, only those near the window, at the zoom times how large the app is shown (view.scale, D.1) times the screen's pixel density, so a PDF on a canvas zoomed in stays sharp; no page holds more than 16 million pixels. In ZimmoOS a 43 MB PDF showed its first page in 365 ms, and a mark took 40 to 100 ms.
- On a canvas: a PDF dropped or inserted on a canvas is placed as pen's `browser` item on `#app/preview?open=<URL>`, 560 by 760, live: the page there is an instance like a window's, hears a change to the file at once (open.changed) and takes control.run like one. A file whose kind no app opens stays a link chip. Several files dropped at once stand side by side.
- The library opens a PDF picked in it where it is (open here, D.10): on a canvas its item's url becomes `#app/preview?open=<URL>`, in a window the window does; Open another PDF, in the ⋯ menu, opens it on nothing again in the same place. In a plain browser tab a PDF picked opens a window.
- The places the library lists are settings.places: file:/// URLs of folders added in Settings, under Places (3.13), each checked to be readable when added, shared with Documents.
- Where the code goes: crates/zimmo-core/src/pdf.rs holds the file's form (reading the line back, writing the update, with lopdf) and the calls; documents.rs shares the history for each file and its watching; src/apps/preview/ is engine.ts, view.ts, model.ts, marks.ts, links.ts, pages.ts, adding.ts (another PDF's pages), find.ts, side.ts, controls.ts, library.ts and main.ts, carried from ZimmoOS's Preview.

### E. Agents

#### E.1 Agent records

*Data, section 11.* An agent (id, name, face, runtime, model, account, brief), its conversations, turns, and the events of a turn (messages, tool calls, results, asks, files changed).

```
agents/<id>/agent.json
{ "id": "7f3c…", "name": "Ada", "face": { "svg": "…" },
  "runtime": "claude", "model": "claude-opus-5-5", "account": "max-1",
  "brief": "Pricing and launch pages", "created": 1765150000000,
  "permission": "ask",        // ask | edit | auto
  "role": null }               // or { "narrates": "deck" } for the narrator
agents/<id>/conversations/<conversation>.jsonl, one event per line
{ "seq": 42, "turn": "u9", "time": 1765150300000,
  "kind": "message" | "tool.call" | "tool.result" | "ask" | "answer"
        | "file.changed" | "usage" | "status",
  "author": "agent" | "person", "data": { … } }
```

- A turn starts with { kind: "status", data: { turn, subject, selection } } and ends with usage.
- Kept until reset; reset deletes conversations and the runtime's session, keeps agent.json; delete removes the folder, and history keeps the name it had.

#### E.2 The runtime adapter

*Protocol, section 11.* How the core drives each runtime (Claude, Codex, others) as its own process: start, a turn in, events out, an ask and its answer, stop, rewind, fork.

```
one process per agent, JSON lines on stdin and stdout
core → { "type": "start", "agent": "7f3c…", "session": "…", "cwd": "…", "permission": "ask",
         "mcp": { "url": "http://127.0.0.1:4800/mcp", "key": "…" } }
core → { "type": "turn", "turn": "u9", "message": "…",
         "context": { "subject": "#card/…", "selection": [], "exposed": { … } } }
core → { "type": "answer", "ask": "a3", "value": "yes" }
core → { "type": "stop" } | { "type": "rewind", "toTurn": "u7" } | { "type": "fork", "fromTurn": "u7" }
rt   → { "type": "event", "turn": "u9", "kind": "tool.call", "data": { … } }
rt   → { "type": "ask", "ask": "a3", "question": "…", "choices": ["yes", "no"] }
rt   → { "type": "done", "turn": "u9", "usage": { "tokens": …, "ms": … } }
```

- Tools reach ZimmoCanvas through the MCP endpoint, generated from the API schema, with the agent's key.
- A crashed runtime is restarted with backoff and resumed from its session; the turn in progress is marked failed.
- First adapters: Claude (Agent SDK), then Codex and others.
- A Claude agent keeps all of Claude Code's own tools and is given ZimmoCanvas's skills, plugin/skills/ and no others, to load as a job needs one. The core copies them to the deck's .zc/skills/ for any runtime.
- The tools endpoint answers in compact JSON; an inserted or changed item comes back as its own fields and the ids inside it.

#### E.3 The narrator

*API, section 11.* One ordinary Claude agent per deck, on Haiku with auto permission, narrating every agent's work: how it is woken, the API calls it uses (agent.events, progress.read, progress.update), its brief, when it starts fresh.

```
// one narrator per deck, an agent like any other: agents/narrator/agent.json
{ "id": "narrator", "name": "Narrator", "runtime": "claude",
  "model": "claude-haiku-5-5", "permission": "auto",
  "role": { "narrates": "deck" },
  "brief": "Keep a progress story for every agent's task in this deck: read their events, write with progress.update, nothing else." }
// the core wakes it with a turn, through the runtime adapter
{ "type": "turn", "turn": "n41", "message": "new events: Ada 35 to 46, Bo 12 to 15",
  "context": { "events": { "#agent/7f3c…": [35, 46], "#agent/a91e…": [12, 15] } } }
// the API calls it uses most (it may use any)
agent.events    { agent, range }   → the events in range [first, last], each cut to one line
progress.read   { agent }          → that agent's story
progress.update { agent, changes: [ addStep | setStep | setCurrent | addMade | setQuestion | relate ] }
                // relate: { agent: "#agent/…", relation: "waits on" | "same canvas" | … }
```

- Made with the deck and never deleted; it shows in the launcher and the person's menu, not as a bubble of its own.
- Woken after 10 new events from any agents, or 8 s after the last one, at most every 5 s; each turn names only what is new.
- A fresh conversation each day, or when its context is three quarters full, starting from the open stories.
- Auto permission: it never asks. It may read anything; by its brief it writes only the stories.
- Budget: 0.05 US dollars per working agent per hour, pooled for the deck; over it, woken at most every 60 s. A failed turn keeps the last stories, and each bubble shows its agent's last tool.

#### E.4 The progress story

*Data, section 11.* The narrator's output: title, steps (goal, method, expected, result, status), the current step, what was made (URLs), the agent's open question.

```
{ "version": 1, "agent": "#agent/7f3c…", "task": "Redesign the pricing page",
  "status": "working",                       // working | done | stuck
  "current": 3,
  "steps": [ { "id": 3, "title": "Compare them", "goal": "…", "method": "…",
               "expect": "…", "result": null, "verdict": null,   // held | failed
               "status": "active" } ],        // todo | active | done
  "made": [ { "url": "#card/pricing", "title": "Pricing card" } ],
  "question": null,                          // { "text", "ask" }
  "range": [1, 46], "updated": 1765150312000 }
```

- The same fields as Decks's progress.json (task, steps with goal, method, expect), so one progress card shows both.
- The narrator writes it with progress.update: changes (add step, set step, set current, add made), applied to the story, so steps keep their ids.
- Only the narrator writes stories: an agent at work is not given progress.plan or progress.update.

#### E.5 Agent presence

*Protocol, section 11.* What shows an agent at work on a canvas: its cursor, the items it is changing, the bubble's one line.

```
event agent.presence {
  agent: "#agent/7f3c…", canvas: "launch-plan",
  items: ["pricing-card"], position: { x: 610, y: 260 },
  status: "Comparing three price layouts", expires: 1765150317000 }
call presence.set { canvas, items?, position?, status? }     // an agent may say it itself
```

- The core sends one whenever an agent's call changes items on a canvas: those items, the middle of the last one, and the narrator's current step title.
- Marks last 5 s after the last touch.
