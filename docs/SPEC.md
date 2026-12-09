# ZimmoCanvas: the spec

Version 0.5, 2026-12-07. Nothing is built. This document is the design; change it when a decision changes, and log the decision at the end (section 16).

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
8. **Browse first, edit second.** A canvas opens in browse mode, read and used like a page; editing is one step away.

## 3. Screens

What each screen must hold and do. How they look is left to the designer: the only fixed rules are no sidebar, no permanent panels, and controls that float over the content and get out of the way (principle 4). Each screen has a first mockup above it on the canvas, drawn as pen frames to react to and change by hand; they are a starting point, not the final look. "Always there" below means visible whenever that screen is in front; everything else appears on demand.

### 3.1 The frame around every desktop

Always there, on every screen:

- **The desktop's canvas**: its name, which opens Home (3.16) to switch desktops; a canvas an agent is changing shows that agent's colour.
- **Windows** (3.3) of this desktop, over everything else.
- **Browse or edit**: which mode the canvas is in, and the control that switches it (3.2).
- **Open anything** (3.4) and its key (⌘K).
- **Light and dark**, and **the person's menu** (accounts, settings, sign out).
- **Floating agents** (3.6).
- **The composer** (3.5), folded or open.

### 3.2 The desktop: a canvas in the background

- The canvas edge to edge: drawings, HTML cards, apps, notes, links, panned and zoomed freely.
- **Browse, by default**: the canvas reads like a page. Text in drawings and cards can be selected and copied; buttons, inputs and links in cards work at once, with no need to select the card first; link chips and text links follow with one press. Nothing moves when pressed, and there are no handles.
- **Edit, when asked**: one control or the E key turns it on, Escape turns it off; tools appear only in edit mode: select, hand, frame, text, note, shape, arrow, link, card (place an HTML card), insert (picture, file, app, document; files are saved in assets/). The current tool is clear.
- **In edit mode**, hovering an item outlines it, and pressing selects it: thin square outlines in the accent colour, 1 px on hover and 1.5 px when selected, with small square handles; no rounded corners, glow or shadow, even round the round items. A card in edit mode is an object to move; double-pressing it lets its own buttons and text work again, until Escape.
- **The selection** (edit mode): outline, handles, size; for a link, its ends and label. Agents' edits in progress show in their colour with their cursor and name, in both modes.
- **On a card or app**: a way into its inspector (3.8) and to open it in a window, in both modes.
- **On an item with links**: chips for links that leave the canvas, a count of links coming in (3.9).
- **Zoom**: the zoom level, zoom to fit, zoom to selection, and a way back to where you were after following a link.
- **Find**: a bar on ⌘F that searches this canvas's text and its cards', marks the matches and flies to each.
- States: empty canvas (a short hint of what to do first), loading, a canvas changed by someone else while open (their changes appear live, attributed).

### 3.3 Windows

- Apps open as windows on the desktop in front: a title bar with the app's name and icon, close, minimize and full-screen controls; drag to move, edges to resize; pressing a window brings it to the front.
- A card opened whole opens in a window too, at its own size, with the canvas it lives on one press away.
- Each desktop keeps its own windows, as on a Mac: switching canvases shows that canvas's windows. A window can be moved to another desktop, or set to show on every desktop.
- Minimized windows tuck into a row at the bottom edge that shows when the pointer nears it; ⌘` cycles the windows of this desktop; double-pressing a title bar fills the screen.
- Agents' windows open on top but never take the person's focus.
- An app's window shows restart, reload and, for a server app, its server's state (running, starting, stopped, failed with the error).
- States: an app that failed to load (the error and a restart), an app still starting.

### 3.4 Open anything (the launcher)

- One search field over canvases, cards, apps, agents, items on any canvas by name, files, and commands (new canvas, new card, new agent, toggle theme, show history).
- Results grouped by kind, each with where it lives; recent ones first when the field is empty.
- Enter opens it: a canvas becomes the desktop, a card or app opens in a window, an item on this canvas is flown to.
- Also used to choose a link's target (3.9) and the composer's agent (3.5).

### 3.5 Composer and conversation

- **Folded**: one control that opens it, with the current agent's face.
- **Open**: who it talks to (any agent, changed in place or with `@name`); what it is about (the window in front, or the canvas and the selection, and for a card or app "state and controls"), each removable; the message field; attachments (files, pictures, items dragged in); send and stop.
- **The conversation**: the thread with the chosen agent rises above the composer: messages, the agent's replies, its tool calls folded to one line each with what they changed, links to what it made. Scrolls back through earlier turns; folds away again.
- **Asks**: when an agent's runtime asks a question or wants a choice, it appears in the conversation and on the agent's bubble, answerable from either.

### 3.6 Floating agents

- One bubble per agent at work, stacked along an edge: face, name, a ring showing progress, and one line of what it is doing now (from the narrator).
- An idle agent shrinks to its face; a stopped or failed one says so.
- Drag to move, pin, tuck all away; a count when tucked.
- Press a bubble: its **progress panel** (3.7) opens beside it.
- A new agent: from the launcher or the person's menu (3.10).

### 3.7 Progress

- Pressing an agent's bubble opens the **Progress** app (3.17) on that agent's story: the task's title; who wrote the story (the narrator) and how fresh it is; overall progress; the steps, each with its goal, how it was done and the result, the current one marked; what the work made so far as links; the agent's latest question if it has one.
- Its window lists every agent's story, so the whole deck's work can be followed in one place, with how agents' work connects.
- Actions: place the story on a canvas as a progress card, talk (points the composer at this agent), stop, and open the full conversation.
- **Progress card** (placed from the app): the same story, kept on a canvas and updated live while the work runs; the steps on one side, the log on the other, each log line with what it was for, how far it got, and its pictures or links.

### 3.8 Inspector (state and controls)

- Opens over a selected card or app, or from ⓘ in its window's title bar.
- **State**: each value with its name and current value, updated live; each copyable as a URL for links and agents.
- **Controls**: each with its label and its arguments as the right kind of input (choice, number, text, switch), and a way to run it.
- **Last change**: who changed what, and when (the person, an agent, the card itself).
- Actions: export the state (save as JSON beside the card, copy), send it to an agent, copy the card's URL.
- If the card or app exposes nothing, says so in one line.

### 3.9 Links

- **Drawing a link**: the link tool, or a handle on a selected item; drag to another item on the canvas, or release anywhere to choose a target with the launcher.
- **Choosing a target**: search across this canvas, other canvases' items, cards, apps, exposed state values, files; a label for the link (optional) and how it shows (arrow, chip, hidden).
- **A link's details** (on selecting it): its label, both ends, follow, change target, remove.
- **Links in**: on any item, the list of what points at it, each one followable.
- **Broken links**: marked as broken where they are drawn, with the target's last known name and a way to point them elsewhere.

### 3.10 Agents and accounts

- **New agent**: name, face (picture or drawn), which runtime and model, which account pays, a short brief of what it is for.
- **An agent's page** (from its bubble or the launcher): its conversations, its current work, its settings (model, account, brief), reset, delete.
- **Accounts**: the person's Claude and other accounts, which agents use which, sign in and out; keys for apps.
- Opens as a window, the Agents app (3.17); never a permanent panel.

### 3.11 Arranging windows

- Drag a window to a screen edge to fill that half or quarter; windows keep their places on their desktop.
- The composer's subject follows the window last pressed, or the canvas when the person presses it.

### 3.12 History

- For the canvas, card or app in front: its changes over time, newest first, each with who made it (the person, which agent), when, and what changed (items added, moved, edited, removed).
- Preview any earlier version over the current one; restore it, or undo one agent's turn without touching other work.
- A card's history holds its code and its state together: look at an old version running in place, then restore the code, the state or both. Undoing an agent's turn takes back its canvas, code and state changes at once.

### 3.13 Settings

- Theme (light, dark, follow the system), language, the deck's folder, sync, keyboard shortcuts, screen reader support.
- An app like any other, opening as a window (3.17).

### 3.14 First run and empty states

- First run: open or make a deck, sign in to an agent account, make a first canvas; one screen each, skippable.
- Each screen's empty state says what goes there and the one action that starts it.

### 3.15 Phone and tablet

- The same screens on touch: desktops as a switcher, one window at a time filling the screen, tools in reach of the thumb, the composer at the bottom, agents tucked to a count by default, the inspector and progress panel as sheets from the bottom.

### 3.16 Home: every canvas, by zoom level

The first screen, and the place zooming out always leads back to. Home is itself a canvas whose items are the person's canvases, so moving around it is the same pan and zoom as anywhere else, and zooming into a canvas goes into it.

- **Far out**: groups of canvases (a project, a client, a year) as labelled regions, each with how many canvases it holds and where work happened lately; agents at work show as their faces over the group.
- **Middle**: each canvas as a tile: its title, a picture of its contents kept current, when it was last changed and by whom, the agents working in it, and its links to other canvases drawn between the tiles.
- **Close**: a tile shows its canvas live; zooming further goes into it, with no cut: the canvas fills the screen, its tools appear, and it becomes the desktop in front, with its own windows. Zooming out past a canvas's edges, or one key, comes back to Home at the same place.
- **Arranging**: drag tiles and groups where you want them; new canvas by drawing or double-pressing empty space; sort a group by recent or by name; pin a canvas to the top of its group.
- **Finding**: open anything (3.4) flies Home's camera to a canvas's tile before going in, so the person sees where it lives.
- Cards and apps not placed on any canvas sit on a shelf region of their own.
- States: first run (one empty group and a hint to make a canvas), a canvas being changed by an agent (its tile shows the change as it happens), a canvas whose picture is still being made.


### 3.17 Built-in apps

ZimmoCanvas's own tools are apps, built on the same bridge as anyone's, so they can be changed or replaced like any other. They open as windows, and live in apps/ beside the person's own.

- **Progress**: every agent's story, kept by the narrator (3.7).
- **Shadowheart**: the voice companion, talking aloud with the person about the deck and its agents' work.
- **Documents**: writing and editing markdown, Word and Google Docs files, with agents' edits shown to accept or reject.
- **Inspector**: a card's or app's state and controls (3.8).
- **Agents**: agents' pages and accounts (3.10).
- **History** (3.12) and **Settings** (3.13).

## 4. Desktops and windows

- **A canvas is a desktop.** One fills the screen at a time (`#canvas/<name>`), chosen from Home (3.16) or open anything; zooming out of it goes back to Home.
- **Apps open as windows on a desktop**: apps (`#app/<name>`) and cards opened whole (`#card/<name>`), each with its place, size and stacking order.
- **Each desktop keeps its own windows**: switching canvases shows that canvas's windows. A window can be moved to another desktop, or set to show on every desktop.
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
 the core (Rust, native; ZimmoOS's core, grown): deck folder, histories (Loro), one API schema, sync,
   agents' sidecars, and the same engine for work no page is part of
```

- **The API schema.** One list of every call and event, with arguments and who may use it. The shell, the CLI, the SDK, the agents' MCP tools and the card and app API are generated from it.
- **The core** keeps the deck folder on disk, each canvas's history, and runs each agent runtime (Claude, Codex and others) as its own process: turns in, events out.
- **One WebSocket** (`/ws`) between page and core, carrying calls by id and events, with a limit on what may queue.
- **Built on ZimmoOS's core.** The core is ZimmoOS's, with canvases, cards, links, pictures and Home added, so calls, windows, sync and agent runtimes are not written twice (5.3).

### 5.1 Languages

| Language | Writes | Why this one |
|---|---|---|
| Rust, 2024 edition | The core and the engine | One language holds the document everywhere: the same engine runs in the page and inside the core |
| TypeScript 7 | The shell, the bridge, built-in apps, agent sidecars | The page's own language, and Node runs it as written |
| WGSL | The engine's shaders | The shader language of WebGPU, the browser's graphics interface |
| JSON Schema | The API schema | Plain data: the core checks every call against it, and the Rust and TypeScript types are generated from it |

Cards stay HTML, CSS, JS and JSX: what agents write best. No Python, no Go, no second server language.

### 5.2 The stack

25 parts, of which 22 already run in Decks or ZimmoOS; the versions are the ones those projects use today. Three are new to us and untried here: notify, jsonschema and oxc.

| Part | Where | Version | Its job | Runs today in |
|---|---|---|---|---|
| tokio, axum | Core | 1, 0.8 | Web requests, the WebSocket, the tools door for agents | ZimmoOS |
| loro | Core | 1.19 | Histories of canvases and cards | ZimmoOS |
| SQLite (rusqlite) | Core | 0.43 | Events, the log of calls, the link and search indexes | ZimmoOS |
| serde, reqwest | Core | 1, 0.13 | Reading and writing JSON; calls out to the web | ZimmoOS |
| notify | Core | to choose | Watching the deck's files | new |
| jsonschema | Core | to choose | Checking each call against the API schema | new |
| oxc | Core | to choose | Turning jsx into js when a card is served | new |
| wgpu | Engine | 30 | Drawing on WebGPU, with WebGL 2 behind it | Decks |
| parley, swash | Engine | 0.12, 0.2 | Laying out text and shaping its letters | Decks |
| kurbo | Engine | 0.12 | Curves and geometry | Decks |
| i_overlay | Engine | 9.2 | Joining and cutting shapes | ZimmoOS |
| wasm-bindgen | Engine | 0.2.129 | The engine's face in the page | both |
| image, pulldown-cmark | Engine | 0.25, 0.13 | Pictures; markdown inside text | Decks |
| Solid | Shell | 2.0 | The shell's screens: it redraws only what changed | ZimmoOS |
| Vite, Vitest | Shell | 8, 5 | Building, and tests of single functions | ZimmoOS |
| Plain CSS kit | Shell | ZimmoOS's | One set of colours and sizes for shell, cards and apps | ZimmoOS |
| Playwright | Shell | 1.62 | Checks in a real browser, one per screen | both |
| Node sidecar | Agents | 24 | One process per agent, lines of JSON in and out | ZimmoOS |
| Claude Agent SDK | Agents | 0.3 | The first agent runtime; Codex and others after | both |
| Tauri | Mac app | 2 | The Mac app, later | ZimmoOS |

- **Indexes go in SQLite**: who links to what, and search, are lookups, so they are tables in `.zc/core.sqlite`, not JSON files.
- **Solid for the shell, plain TypeScript for built-in apps**: as ZimmoOS's own shell and apps are.
- **Not chosen**: React (a larger runtime that redraws more; both shells that exist are Solid); Tailwind, which Decks uses (its class names would live in the shell only, while plain CSS colours and sizes are shared with cards and apps); Electron (Tauri uses the Mac's own web view, which passed 30 of 30 trials for ZimmoOS); a Node server, as Decks has (a Rust core shares the engine with the page, and Node stays only in the agents' sidecars); esbuild for jsx (a separate program to ship and start, where oxc is a library inside the core).

### 5.3 The codebase

```
zimmo-os/                       one Cargo workspace, one npm workspace
  api/zimmo.api.json   grows    every call and event (today contracts/tools.json); types are generated from it
  crates/
    zimmo-history/     renamed  histories on Loro (today zimmo-doc)
    zimmo-engine/      joined   doc, scene, text, paint, render, gpu (Decks's drawing); edit (zimmo-pen);
                                web, its face in the page; shot, its face inside the core
    zimmo-core/        exists   the core, as a library
      src/canvas/      new      canvases, cards, links, pictures, Home
    zimmod/            exists   the program that starts the core
  src/
    canvas/            new      the ZimmoCanvas shell, in Solid
    bridge/            new      makeBridge and /zimmo.js, for cards and apps
    apps/<name>/       grows    built-in apps, in plain TypeScript
    sidecar/           exists   one agent runtime per process
    shell/             exists   ZimmoOS's own shell
  rules/               new      what each gesture does on each device; tests are written from these
  suite/               exists   a check per call and per screen
  docs/SPEC.md                  this spec, once building starts
```

Drawn inside ZimmoOS's repository. Whether ZimmoCanvas lives there or in a repository of its own is open (section 15).

- **Where the engine runs**: every gesture and every frame is handled by the page's own engine, never by asking the core. The core's engine does three jobs: pictures for Home when no page shows that canvas, measuring what an agent inserts, and taking in a file edited by hand.
- **What may use what**: pages reach the core only by API calls over the WebSocket, and the engine only through its wasm face; the core uses the engine as a Rust library; a lower layer never knows a higher one.
- **A file is one subject**: named for it, up to 1,000 lines, opening with a sentence, the main thing first. Split where the subject divides, never by a line count.
- **Call groups match file names**: `link.resolve` is in links.rs, `card.restore` in cards.rs, so the API schema is the map of the core.
- **Tests sit beside the code**: desk.rs with desk_tests.rs, as zimmo-core does now; a browser check beside each screen.
- **Generated code is kept, never edited**: it lives in gen/ folders so a change to the API shows as a diff, and a check fails when it is stale.
- **A rule comes first**: new behaviour is a row in rules/, then a test from that row, then code. Old code is never the reference.
- **Each program builds alone**: `cargo build -p zimmod`, so one program's features never leak into another.

| Today | Goes to |
|---|---|
| Decks's drawing engine, packages/stage | crates/zimmo-engine, as it is |
| ZimmoOS's zimmo-pen | zimmo-engine/edit; its own drawing code retires |
| Decks's card runtime, packages/card-host | src/bridge, with an adapter so old cards still run |
| ZimmoOS's contracts/tools.json | api/zimmo.api.json, with the canvas calls added |
| Decks's editor in TypeScript | Not carried: the engine edits |
| Decks's Node server | Not carried: the core takes its place |

Detailed designs: A.2 The API schema, A.3 Who is calling, A.4 The WebSocket (appendix).

## 6. The engine and editor (Rust, wasm)

- **Owns the document** for each open canvas: a pen tree in a Loro history, applied change by change.
- **Lays out and measures** with pen's rules (flex and absolute), the same in the page and in the core.
- **Draws** with wgpu on WebGPU (WebGL 2 as fallback): tiles, crisp text at any zoom, images decoded off the main thread.
- **Picks and snaps** from its own spatial index.
- **Browses by default**: in browse mode the engine follows links on one press and lets cards and apps take the pointer directly.
- **Text on demand**: no copy of the text sits in the page. Real see-through text is made only for the item under the pointer, so the browser does the selecting and copying; find is ZimmoCanvas's own, drawn by the engine; a reading copy for screen readers is made when asked for (C.6).
- **Runs the editor in edit mode**: hover, select, move, resize, rotate, draw, connect, link, group, align, undo. Gestures go straight to the engine; it paints its own overlays (hover and selection outlines, handles, guides, link handles) as thin square lines. The shell only reads a settled selection.
- **Places DOM**: each card's shadow root and each app's iframe gets a transform from the engine once per frame, so they move with the canvas without lag.
- **Text editing** in place uses a real text field laid over the text while it has focus, for the keyboard, IME and screen readers.
- **Going into a canvas**: on Home each canvas is a portal item. Far away it is drawn from a picture; as it grows on screen the engine loads that canvas's document in the background, draws it live inside the tile, and once it fills the screen hands the camera over to that canvas's own coordinates. Leaving runs the same steps backwards. Only canvases near the camera are loaded.
- **Runs in two places**: in every page, one engine per open canvas, for every frame and gesture; and inside the core, natively, only for pictures when no page shows a canvas, measuring what an agent inserts, and taking in a hand-edited file.
- Starting point: two halves that exist. Decks's stage engine (8 crates, 15,500 lines of Rust, 4.2 MB of wasm) already draws pen, measures text and picks; ZimmoOS's zimmo-pen (12,600 lines) already has the editor in Rust. Joined, they are zimmo-engine (5.3).

Detailed designs: C.1 The engine boundary, C.2 Placing cards and apps, C.3 Pictures, C.6 Text on demand (appendix).

## 7. The document: pen, with two additions

The file format is pen.dev's `.pen` (version 2.26), kept openable in pen.dev. Pen stays pen: the only additions are **the card item** and **links**, both of which pen.dev keeps in the file and ignores. Anything richer than pen draws (tabs, charts, state, inputs, media, maths, code) is an HTML card's job.

### 7.1 Links between objects

Any item may point at any linkable thing.

- **`links`** on any item: `[{ "href": "<URL>", "label": "depends on", "show": "arrow" | "chip" | "none" }]`, named like pen's own text links. `href` is a URL from section 4, including another item on this canvas (`#item/<canvas>/<id>`, or just `<id>`), an item on another canvas, a card, an app, or an app's or card's exposed state (`#app/notes/state/selected`).
- **Shown** as an arrow to an item on the same canvas (routed by the engine, following the items as they move), or as a small chip at the item's corner for anything elsewhere. Pressing a chip follows the link.
- **In text**: a link inside a text item's content, as markdown `[words](#item/plan/pricing)`; pen.dev shows the words as written.
- **A `link` item**: a standalone chip pointing at a URL, for To do lists and indexes.
- **Backlinks**: the core keeps an index of who points at what, so an item can list what links to it, and a deleted target leaves its links marked broken, never silently removed.
- The editor's **link tool** draws a link by dragging from one item to another, or to the launcher for a target elsewhere.

### 7.2 The card item

- `{ "type": "card", "url": "#card/<name>", "x", "y", "width", "height" }`: an HTML card placed on the canvas. `url` works as on pen's own browser item: the card's URL (a relative path works too); the card itself lives in the deck's cards/ folder, shared by every canvas. The engine reserves its box and places the card's DOM over it (section 8); pen.dev sees an unknown item and keeps it.
- Optional: `cornerRadius`, `stroke`, `strokeWidth`, `effect` (its frame on the canvas, with pen's own field meanings), `links`.
- The card's own look and behaviour live in its folder, never in the pen file.

### 7.3 Arrows are links

Pen has no connector. A link with `show: "arrow"` is the canvas's arrow: it follows both items, carries a label, and means something an agent can read. A plain line that connects nothing is a pen `path`.

### 7.4 Apps use pen's own `browser` item

An app on a canvas is pen's `browser` item with `url` set to the app (`apps/<name>/`), so it needs no addition. The engine places the app's iframe over the item's box.

### 7.5 Kept outside the pen file

What is not drawing stays out of the file, so the file stays pen: the canvas's history and who changed what (Loro, beside the file), comments, agents' presence and cursors, each person's camera, and the backlink index.

### 7.6 Portals for Home (open)

Home (3.16) needs a canvas shown inside a canvas, entered by zooming. Rather than a third addition, the card item can point at a canvas: `{ "type": "card", "url": "#canvas/<name>" }` draws that canvas's picture, then the canvas itself live as it grows, and zooming in enters it. Decision open (section 15).

Detailed designs: B.1 The pen schema, with two additions, B.2 Links, B.3 Home's layout (appendix).

## 8. Cards

- A card lives in the deck's own `cards/<name>/` folder, not inside a canvas, so any canvas can place it. Every placement shows the same card, and a change to it shows everywhere; Duplicate makes a separate copy when one is wanted.
- Each card has a manifest, `card.json`: its title, default size, whether it grows, and the files it depends on. `index.html` holds only the card's HTML; nothing about the card's frame is written into it.
- The watcher watches only `index.html` and the files the manifest lists, so files a card writes or keeps for itself never redraw it.
- **Code refreshes, state does not**: when a code part changes (html, js, jsx, json, the manifest) the card starts again with its state as it was; a css part restyles it in place; a state change never refreshes, the card is only told which keys changed (D.9).
- **One history per card**: past versions of its code parts and of its state are kept together in `card.loro`, so either can be restored and an agent's turn undone; pictures, video, fonts and files it does not list are not kept (D.8).
- **Only parts in a card's folder**: html, css, js, jsx and json, its parts and its state. Images, video, audio, fonts, PDFs, data and shared code go in the deck's `assets/`, foldered by project (workspace), as in `#asset/pricing/hero.png`; what every project uses goes in `assets/shared/`. Files too big for the deck stay outside it, named by a `file:///` or web URL. `card.json` lists what it uses.
- **Canvas folders hold no cards and no files**: only the canvas itself (`canvas.pen`), its history and its comments. A picture or PDF dropped on a canvas is saved in `assets/` and placed by its URL.
- A card is HTML, as in Decks: one screen, its own styles, a module handed the bridge (section 8), the same object apps get.
- **Drawn in the page**, in a shadow root of its own (for style isolation only), placed by the engine. No iframe, no sandbox.
- Light at rest: heavy work waits until the card is in use (`zimmo.view.active`), and stops when it is not.

Detailed designs: D.1 The bridge, D.3 A card's folder, D.4 The card's state, D.8 Card history, D.9 Refreshing a card (appendix).

## 9. Apps

- An app is a folder with a page and, if it needs one, a server (`app.json`: static or server, start command).
- **The only iframes**: an app runs in a same-origin iframe, in a window or on a canvas, with full access to the page's API.
- A server app is started by the core on demand and stopped when idle; its data lives in its folder.

Detailed designs: D.2 The bridge in an app, D.5 app.json (appendix).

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

- **State** is what the card saved (section 8) plus any computed values, plain JSON, pushed whenever it changes. Each value has a URL (`#card/<name>/state/plan`) that links and agents can use.
- **Controls** are named actions with labelled arguments (a list of choices, a number range, text, a boolean). Agents call them through the API (`control.run`, the same for cards and apps); the person can press them from the inspector.
- **The inspector**: selecting a card or app on a canvas, or pressing ⓘ in its window's title bar, shows its state and controls in a small floating panel.
- **Export**: the state can be saved as JSON beside the card, copied, or sent to an agent ("export state").
- The same object is what ZimmoOS apps already call (`zimmo.expose`), so the two share it.

Detailed designs: D.6 zimmo.expose, D.7 The controls descriptor (appendix).

## 11. Agents

### 11.1 Floating agents

- Each agent at work is a floating bubble at the right edge: its avatar, its name, a ring showing progress, and one line of what it is doing now.
- Bubbles stack; the person can drag one anywhere, pin it, or tuck it away. An idle agent's bubble fades to its avatar only.
- When an agent works on the canvas in front, a small cursor with its colour shows where (the item it is changing).
- Pressing a bubble opens its **progress** (11.2) in a floating panel beside it. Pressing **Talk** in the panel points the composer at that agent.

### 11.2 The narrator: one agent for the deck

- One narrator for the whole deck: an ordinary Claude agent, run by the same runtime adapter as any other, on Claude Haiku 5.5, with auto permission, so it never stops to ask.
- The core wakes it with a turn whenever any agent has new events, naming whose and which. It reads them, and anything else it wants (the files changed, the canvas, a card's state), through its tools, and keeps one **progress story** per agent's task with the progress.update API call: a title, steps written as goal, method and result, the current step, and links to what the work made.
- Because it sees every agent, it can say how their work connects: one agent waiting on another, two changing the same canvas.
- It writes only the stories: its brief says so, though nothing stops it, as with any agent. Each story shows in its agent's bubble and progress panel. **Open** turns one into a progress card on a canvas.
- It starts a fresh conversation each day, or when its context fills, carrying the open stories over, so it stays cheap.
- If it is unsure what a step means, it says what ran.

### 11.3 Talking to agents

- The composer talks to one agent at a time, chosen from a picker of all the person's agents, or by typing `@name`.
- What is sent along: the subject (the window in front, or the canvas), the selection on it, and, for a card or app, its exposed state and controls.
- Agents reply in the composer's thread, which opens as a floating conversation above the composer and folds away again.
- Agents act through the API: on canvases (insert, update, link), on cards and apps (their controls), and through their own tools (shell, files, web) with no sandbox.

Detailed designs: E.1 Agent records, E.2 The runtime adapter, E.3 The narrator, E.4 The progress story, E.5 Agent presence (appendix).

## 12. Data and files

- A **deck** is a folder: `canvases/<name>/` (only `canvas.pen`, written out from its history, its history and comments), `cards/` (html, css, js, jsx and json only, each card with its history), `assets/` (everything else, foldered by project), `apps/`.
- Each canvas's history (Loro) lives beside it; versions, undo across people and agents, and showing who changed what all come from it.
- Each card's history, of its code and its state, lives in its folder the same way; undoing an agent's turn takes back its canvas, code and state changes together.
- Sync with other machines, when wanted, sends changes, not files.

Detailed designs: B.4 Canvas history, B.5 Changes from outside, B.6 The deck on disk, B.7 Sync (appendix).

## 13. Steps

| Step | What | Done when |
|---|---|---|
| 1 | The shell: one page, desktops and windows, launcher, composer, floating chrome over Decks's engine | a canvas as the desktop, with a card and an app open as windows on it |
| 2 | The engine owns the editor: gestures, overlays, DOM placement | drag, resize and text editing feel native; Solid draws no overlays |
| 3 | Links: fields, arrows, chips, backlinks, the link tool | a link to another canvas's item opens and flies to it |
| 4 | `zimmo.expose` and the inspector; card and app controls in the API schema | an agent changes a card's plan through its control |
| 5 | Floating agents and the narrator | an agent's work reads as a progress story in its bubble |
| 6 | HTML cards in the page: the card item, shadow roots placed by the engine, light at rest | the Decks deck's cards draw on a ZimmoCanvas canvas as they do in Decks |
| 7 | Home: portals, pictures kept current, going in and out by zoom | zooming from Home into a canvas and back has no cut and no wait over a second |

## 14. Not doing

- No sidebar or permanent panels.
- No sandbox, no permission prompts of its own.
- No iframes for cards.
- No second renderer: GPUI or the browser's own layout do not draw canvases.
- No see-through copy of all text over the canvas, and no text selection drawn by the engine: real text is made only under the pointer.
- No other shell or server stack: React, Tailwind, Electron and a Node server are left out (5.2).

## 15. Open decisions

- Where the code lives: in ZimmoOS's repository (recommended: the core crates are shared directly) or a repository of its own that takes them as a dependency.
- Whether an app's source files keep a history, as a card's parts do.
- Untried parts: the three new to us (notify, jsonschema, oxc) each get a trial before anything relies on them.
- Snapping windows to halves and quarters: in step 1, or later.
- Portals: the card item pointing at a canvas (recommended, keeps pen to two additions), or a separate `canvas` item.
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

## Appendix: detailed APIs and data

Every API, protocol and data structure, grouped by layer. The sections above say what ZimmoCanvas does; these say exactly how. 9 APIs, 10 protocols, 12 data structures.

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
| C.1 | The engine boundary | API | 6 |
| C.2 | Placing cards and apps | Protocol | 6 |
| C.3 | Pictures | API | 6 |
| C.4 | Workspace state | Data | 4 |
| C.5 | Windows | API | 4 |
| C.6 | Text on demand | Protocol | 6 |
| D.1 | The bridge | API | 8 |
| D.2 | The bridge in an app | Protocol | 9 |
| D.3 | A card's folder | Data | 8 |
| D.4 | The card's state | Data | 8 |
| D.5 | app.json | Data | 9 |
| D.6 | zimmo.expose | API | 10 |
| D.7 | The controls descriptor | Data | 10 |
| D.8 | Card history | API | 8 |
| D.9 | Refreshing a card | Protocol | 8 |
| E.1 | Agent records | Data | 11 |
| E.2 | The runtime adapter | Protocol | 11 |
| E.3 | The narrator | API | 11 |
| E.4 | The progress story | Data | 11 |
| E.5 | Agent presence | Protocol | 11 |

### A. Foundations

#### A.1 URLs

*Data, section 4.* One way to point at anything: a deck URL (#canvas/<name>, #card/<name>, #asset/<project>/<path>, #app/<name>, #item/<canvas>/<id>, with /state/<key> and /control/<name> under a card or app), a path relative to the file, or a web URL.

```
url      = deck-url | relative path | web url
deck-url = "#" kind "/" path ["/" part "/" key]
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

Open: escaping, ids that survive moves and renames, how a broken URL reads.

#### A.2 The API schema

*API, section 5.* The one list of calls and events, as JSON Schema: name, description, arguments and answer, who may call (person, agent, card, app), whether it changes the document. Generated from it: the shell's client, the CLI, the SDK, MCP tools, the card and app API, docs.

```
// api/zimmo.api.json
{
  "version": 1,
  "types": {
    "Url": {
      "description": "Points at a canvas, item, card, app, asset or agent (see URLs).",
      "type": "string", "pattern": "^#(canvas|item|card|app|asset|agent)/" },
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

Open: file format, versioning, how a call is deprecated.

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

Open: how a card's call is told apart from the page's own, keys for agents, sessions on other devices.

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

Open: JSON or binary for document changes, heartbeat, what happens to a call in flight on reconnect.

### B. Documents and data

#### B.1 The pen schema, with two additions

*Data, section 7.* pen.dev 2.26 plus the card item and links, as a JSON Schema the engine, the core and agents all check against.

```
// schema/pen-zc.schema.json = pen.dev 2.26 (generated from its types) + these
Entity.links?: Link[]
Link     = { href: string, label?: string, show?: "arrow" | "chip" | "none" }
CardItem = { type: "card", id, url?: string, x, y, width, height,
             cornerRadius?, stroke?, strokeWidth?, effect?, links? }
             // url: "#card/<name>", or "#canvas/<name>" (a portal)
LinkItem = { type: "link", id, href?: string, label?: string, x, y }
```

In plain words:
- CardItem: the entry in a .pen file that puts an HTML card on the canvas: which card (its url), where, how big. The card's own content stays in its folder.
- Link: an arrow or chip attached to any item, pointing somewhere else.
- LinkItem: a link standing on its own, a small chip on the canvas that goes somewhere when pressed (a bookmark), for To do lists and indexes.
- Named as pen names them: url, like pen's browser item; href, like pen's text links. Both hold a URL, which is a URL reference (section 4): a path relative to the .pen file, or #kind/... for anything in the deck. The core checks it, resolves it, follows moves and finds broken ones the same way for all of them.
- Every write is checked against the schema in the core; agents get the same schema in their tools.
- Pen items the engine does not draw (script, shaders) are kept and shown as a labelled box.
- The pen part is regenerated from pen.dev's types at each pen.dev release; the two additions are checked by our own tests.

Open: what to do with pen items the engine does not draw (scripts, shaders), and following pen.dev's new versions.

#### B.2 Links

*API, section 7.* Resolve a URL to what it points at; list links out of and into an item; mark and repair broken links; draw them (arrow, chip).

```
call link.resolve  { url }                → { exists, kind, title, canvas?, box?, value? }
call link.outgoing { item: Url }              → Link[]
call link.incoming { url }                    → { item: Url, label?, show }[]
call link.repair   { item, href, newHref }
event link.broken  { item, href, lastTitle }
// the index, kept in .zc/core.sqlite (never a file to edit)
table links ( source, href, label, show )
  indexed on href, so "who points here" is one lookup
```

- The index is updated from each history change and rebuilt whole when its version is behind.
- A link into a card's state resolves by asking the card's expose (10); a missing key is broken with reason "missing-key".
- Arrows are routed by the engine; chips sit at the item's top-right corner.

Open: the backlink index's shape and when it is rebuilt, links into a card's state that changes shape.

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
- A canvas made anywhere else gets a portal in "New"; a deleted one leaves a broken tile with a restore button.
- "Shelf" holds cards and apps on no canvas, kept by the core.

Open: where Home's file lives, what happens when a canvas is made or deleted outside Home, the shelf for cards and apps on no canvas.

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

Open: how often canvas.pen is written out, undoing one agent's turn, keeping history small.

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

Open: diffing pen trees, conflicts with live edits, files changed while the app is closed.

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
                          people/, logs/, trash/
```

- A canvas folder holds only canvas.pen, canvas.loro and comments.json; cards live in cards/, everything else in assets/.
- assets/ is foldered by project (workspace), using the same names as Home's groups; inside a project, files are arranged however suits it; what every project uses goes in assets/shared/.
- Decks decks: an upgrade moves canvases/<canvas>/files/ into assets/<canvas>/, each canvas becoming a project, and rewrites the URLs that point at them.
- Safe to edit by hand: everything except .loro files and .zc/.
- deck.json's version picks numbered upgrades, run once when a deck opens.
- Deleting moves to .zc/trash/ for 30 days.

Open: names, what is safe to edit by hand, upgrades between versions.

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

Open: through which server, which files sync (canvases, cards, apps, Home), large files.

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
  setMode(mode: "browse" | "edit"): void    // browse is the default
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
- Browse mode: input goes to links, cards and the real text made on demand (C.6); the engine draws no text selection of its own. Edit mode: to hover, selection and tools. Hover and selection outlines are square, 1 px and 1.5 px, in the accent colour.
- The engine runs in every page, one per open canvas, where each frame and gesture is handled. The core runs the same crates natively only for work no page is part of: pictures, measuring what an agent inserts, taking in a hand-edited file.

Open: shared memory or copies, one call per frame or per event, how the engine asks the shell for text measurement or fonts.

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
- In browse mode cards and apps take the pointer directly; in edit mode they take it only after a double-press, until Escape.
- While a pan or drag is in progress, iframes take no pointer events.
- A card holding focus owns the keyboard (engine.input answers false) until Escape or a click on the canvas.

Open: how many may be awake, what a sleeping card shows (its picture), focus and keyboard when a card holds them.

#### C.3 Pictures

*API, section 6.* A picture of a canvas, a card or a frame at a given size, kept current as things change: for Home's tiles, sleeping cards, the launcher and links.

```
call   picture.get { url: Url, width: number, height?: number, theme }
answer { url: "/pictures/<hash>.webp", version, stale: boolean }
key    hash(URL, contentVersion, sizeBucket, theme)
cache  .zc/pictures/<hash>.webp, size buckets 128, 256, 512, 1024, 2048 px
```

- Canvases and pen frames are drawn by the engine in a worker; HTML cards and apps by a headless browser in the core.
- contentVersion is the canvas history's version, or a hash of a card's index.html and the files its manifest lists.
- After a change a picture is remade at most every 2 s; until then the old one is served with stale: true.
- Least used pictures are removed past 2 GB.

Open: who renders (engine in a worker, the core headless), when a picture is stale, where they are cached.

#### C.4 Workspace state

*Data, section 4.* Per person: the desktop in front, each canvas's camera and windows (place, size, order, minimized or full screen), windows shown on every desktop, Home's camera, folded or open composer, tucked agents.

```
// .zc/people/<person>/workspace.json
{ "version": 2,
  "desktop": "#canvas/launch-plan",                       // the desktop in front
  "desktops": {
    "#canvas/launch-plan": {
      "camera": { "x": 120, "y": -40, "zoom": 0.8 },
      "windows": [ { "id": "w1", "url": "#app/progress", "x": 880, "y": 90,
                     "width": 420, "height": 560, "z": 2, "mode": "open" } ],   // open | minimized | full
      "focus": "w1" } },
  "everywhere": [ { "id": "w9", "url": "#app/shadowheart", "x": 24, "y": 600,
                    "width": 320, "height": 240, "z": 9, "mode": "open" } ],
  "home": { "camera": { "x": 0, "y": 0, "zoom": 0.1 } },
  "composer": { "open": false, "agent": "#agent/7f3c…" },
  "agents": { "tucked": false } }
```

- One file per person, written 500 ms after a change; the last writer wins across devices.
- Windows belong to the desktop they were opened on; those in everywhere show on every desktop.
- A window whose URL no longer resolves stays, marked broken, until closed; a moved one follows .zc/moves.json.
- A canvas opened for the first time has no windows, and its camera fits its contents.

Open: where it is kept (beside the deck, per device or synced), how it restores after a canvas is renamed or deleted.

#### C.5 Windows

*API, section 4.* The API calls that switch desktops and open, move, stack and close windows, for the person, agents and links alike.

```
// API calls for desktops and windows
desktop.show { canvas: Url }                                   // switch to that canvas's desktop
window.open  { url, x?, y?, width?, height?, desktop? }        → { window }   // this desktop unless said
window.close { window }
window.move  { window, x?, y?, width?, height?, desktop?, everywhere? }
window.focus { window }
window.mode  { window, mode: "open" | "minimized" | "full" }
window.list  { desktop? }   → { window, url, title, x, y, width, height, mode }[]
event window.changed  { window, desktop, change: "opened" | "closed" | "moved" | "focused" | "mode" }
event desktop.changed { canvas }
```

- A card or app opened from a link, the launcher or an agent opens with window.open; one already open on this desktop comes forward instead of opening twice.
- Agents may open, move and close windows; a window an agent opens appears on top without taking the person's focus.
- A window's first size comes from the app's app.json or the card's card.json, then from its last place on that desktop.
- desktop.show is what Home and links use; zooming out of a canvas goes back to Home.

Open: windows opened twice, sizes on first open, what agents may do to the person's windows.

#### C.6 Text on demand

*Protocol, section 6.* Selecting, finding and reading drawn text without a copy of it in the page: real see-through text is made only for the item under the pointer, find is ZimmoCanvas's own, and a reading copy for screen readers is made when asked for.

```
at rest          no text elements in the page
pointer rests on a text item, or a finger touches it
                 engine.textAt(x, y) → the item
                 engine.textLines(item) → its lines, from the engine's own layout
                 the page makes one see-through element per line, in the cards'
                 layer, stretched to the engine's width
press and drag   the browser selects: a word, a line, the phone's handles and menu
                 engine.textBetween(startPoint, endPoint) → the items the drag
                 sweeps, made in reading order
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
- The elements live in the cards' layer and move by its one transform; nothing is written per frame.
- Copy takes the words from the document, so a wrapped line is not a line break.
- At most 400 lines are made at once; past that, and for Select all, the engine draws the highlight as plain boxes, as it does for find, and Copy still works.
- Text under 6 px on screen is not made.
- A selection stays inside the drawing or inside one card.
- The browser's own find does not see drawn text: ⌘F opens ZimmoCanvas's find while the canvas has focus.
- The reading copy covers the frames in view (role, text, link, box) and is rebuilt when the view rests; the browser translates it.
- The figures come from software drawing: read them against each other, not as what a Mac's GPU gives.

Open: a selection that runs from a drawing into a card, matching line widths in every font.

### D. Cards and apps

#### D.1 The bridge

*API, section 8.* The one object every card and app gets from the page: self, view (theme, size, active, awake), signal, root for cards; call for every API call, expose, on, frame, file, state.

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
  on(event: "state", fn: (keys: string[], caller: Caller) => void): () => void
  frame(draw: (t: number) => void): () => void      // runs only while awake
  file(name: string): string         // a URL the page can load: its own file, an #asset/, or one outside the deck
  state: State                       // saved values that matter (section 8): exposed, told to an agent
}
interface View { theme: "light" | "dark"; width: number; height: number; active: boolean; awake: boolean }

// a card's module:  export default function (zimmo: Bridge) { … }
// an app's page:    window.zimmo, after await zimmo.ready (from /zimmo.js)
```

- Ten members, each doing one thing: who it is (self), how it is shown (view, on), when it ends (signal), its place in the page (root, cards only), and five things it can do (call, expose, frame, file, state). Anything else a card keeps is a file in its folder, written with call("file.write").
- call is the only way to act: opening a window is call("window.open", { url }); a web URL opens in the browser, never a method of its own. CallName, Args and Answer are generated from the API schema, so a wrong call fails to compile.
- view holds everything that changes how it is shown; one "view" event says what changed. on and frame give back a function that stops them, and both stop by themselves when signal aborts.
- expose gives back the handle that says the state changed, so a card that exposes nothing never sees changed.
- Decks cards run through a small adapter in the page that gives them the old card object (card.root, card.on("theme"), card.active) on top of this bridge; it is not part of the bridge.

Open: the adapter that runs Decks cards on it, errors a card or app throws.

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

Open: what an app sees of the page, the bridge in a plain browser tab.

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
  "notify": "last-editor" }          // who is told when the person changes its state
```

- Shared: every canvas places the card by its URL (#card/pricing); one folder, however many placements, and a change shows on all of them. Duplicate makes a new folder when a separate copy is wanted.
- size is only where a new placement starts; each placement can then be resized on its canvas without touching the card.
- The watcher acts only when index.html or a file matching files changes: a code part refreshes the card and a css part restyles it (D.9). files also decides what is copied when the card is duplicated or exported, what syncs, and which parts keep past versions (D.8).
- A card's folder holds only its parts and its state: html, css, js, jsx and json (the core turns jsx into js when it serves it). Everything else (images, video, audio, fonts, PDFs, large data, shared code) goes in the deck's assets/, foldered by project (workspace) (#asset/pricing/hero.png). Files too big for the deck (a long video, a dataset) stay where they are and are named by a file:/// or web URL.
- card.json's files lists its own parts, its assets and its outside files. Files in the card's folder and in assets/ are watched, copied with the card and synced; files outside the deck are read in place, never copied or synced, and a card whose outside file is missing on this machine shows what is missing.
- A card with no manifest yet (one an agent just wrote) gets one made with the defaults and files: ["index.html"]; its page says so.
- Decks cards: an upgrade moves each canvases/<canvas>/cards/<name>/ to cards/<name>/ (a clash gets the canvas's name added), moves its pictures and other files into assets/<its canvas>/, writes card.json from its <meta name="card"> and <title>, and rewrites the placements' URLs.
- A file of another kind saved into a card's folder is moved to assets/ by the core, which rewrites the card's references and says so.

Open: settings that differ per placement, patterns in files, a canvas that wants its own copy.

#### D.4 The card's state

*Data, section 8.* What a card or app keeps when the person changes something that matters (a form, a choice): saved on disk, shared by every placement and device, exposed, and told to the card's last editor. Anything else it keeps is a file in its folder.

```
// state: what the person changes that matters, like a form; saved, exposed, and told to the agent
const plan = zimmo.state.get("plan") ?? "Team"            // loaded before the module runs, never waits
select.onchange = () => zimmo.state.set("plan", select.value)   // shown at once, saved within 100 ms
zimmo.on("state", (keys, caller) => redraw(keys))         // changed in another placement, device, or by an agent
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
- Anything else a card keeps (a folded panel, a scroll position, a cache) is a file in its own folder, written with file.write. Files not listed in the manifest are never watched, so writing them never redraws the card, and they tell no one.
- Told to whom: the card's last editor, the last agent that wrote any of its files, which the core keeps. card.json may say "notify": "none", or name another agent's URL. An agent's own change is never told back to it.
- How: one message per card, batched over 3 s, listing each key's old and new value. It is an ordinary message to that agent, so it wakes it.
- Reliable: set() changes the value at once, then goes out as an API call whose id makes a retry safe; the core writes it and answers. Offline, changes wait in the browser (IndexedDB) and go when the WebSocket is back.
- State is a map inside the card's one history (card.loro, D.8), so two edits at once merge key by key and undo works. Its files are never in the manifest's files. Values are JSON, up to 1 MB per card.

Open: size limits, offline changes, two edits at once, who is told.

#### D.5 app.json

*Data, section 9.* An app's manifest: title, kind (static or server), start command, what it serves, how long it may idle.

```
{ "title": "Notes",
  "kind": "server",               // static | server
  "root": ".",                    // what is served for static
  "start": "node server.js",      // gets PORT, ZIMMO_WS, ZIMMO_KEY
  "install": "npm install",
  "idleMinutes": 10,
  "window": { "width": 420, "height": 560 },   // its window's first size
  "icon": "icon.svg" }
```

- A server app listens on PORT on 127.0.0.1; the core proxies /app/<name>/ to it and starts it on the first request.
- Logs go to .zc/logs/apps/<name>.log, shown in the app's window.
- zc apps add <git url> clones into apps/ and runs install.

Open: environment and ports for server apps, logs, how an app is installed from elsewhere.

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
- A control answers when run resolves; with progress it may report as it goes.
- Cards and apps answer the same calls, through their bridge.

Open: argument types, long-running controls and their progress, errors.

#### D.7 The controls descriptor

*Data, section 10.* How a control and its arguments are described: a choice of values, a number with a range, text, a switch, a file; required or optional; a label and a hint.

```
type Arg =
  | { type: "choice", values: string[] }
  | { type: "number", min?: number, max?: number, step?: number }
  | { type: "text", multiline?: boolean }
  | { type: "switch" }
  | { type: "file", accept?: string[] }
  & { label?: string, hint?: string, required?: boolean, default?: Json }
```

- Five kinds cover the inspector's inputs; each maps to JSON Schema (choice to enum, number to minimum and maximum, file to a URL string) for the API schema and MCP.
- required is true unless said; default fills the inspector's input.

Open: one shared type list with the API schema's JSON Schema, or a smaller one of its own.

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

Open: the same for an app's source files, how long versions are kept.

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

Open: what counts as using a card, a refresh while one of its controls is running.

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

Open: what is kept and for how long, what an agent's reset and delete remove.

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

Open: stdio JSON lines or a socket, how tools reach the API (MCP), crash and restart.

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

Open: how often it is woken, its cost ceiling, what happens when it fails.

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

Open: one schema with the progress card's progress.json, how a story is updated rather than rewritten.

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

Open: events from the API (which item a call touches) or from the agent itself, how long a mark stays.
