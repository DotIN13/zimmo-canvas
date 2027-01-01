# How ZimmoCanvas is put together

`docs/SPEC.md` is the design, and it is followed as written. This file is the map of the code:
where each part of the spec lives, and what each part may use.
Where the spec is silent, `docs/DECISIONS.md` says what was chosen. Read the spec's section for
your part before writing anything.

ZimmoCanvas stands alone: nothing here depends on another repository. Code worth keeping from
Decks and ZimmoOS is carried in and reworked.

## The parts (spec 5.3)

```
api/zimmo.api.json        every call and event (A.2); the rest is generated from it or checked against it
api/canvas.schema.json    every canvas item and field the engine draws; the canvas-items skill is generated from it, and
                          the generator fails on a field the engine never reads
api/bridge.schema.json    the bridge cards and apps are handed, and card.json and app.json; the bridge skill is
                          generated from it, and the generator fails when its members differ from
                          src/bridge/face.ts or a manifest field is one the core never reads.
plugin/                   every skill agents are given, in one place (a Claude Code plugin): skills/drawing,
                          card-authoring and app-authoring written by hand; skills/api, canvas-items and
                          bridge generated from the schemas above. Claude agents load them as skills; the
                          core also copies each into the deck at .zc/skills/<name>/SKILL.md for any runtime
crates/
  zimmo-history/          histories on Loro: a canvas as B.4 lays it out, a card as D.8 does; who made
                          each change in Loro's commit messages; versions, going back, undoing a turn.
                          Used by the core, and inside the engine in the page
  zimmo-engine/           the one engine (spec 6), joined from two halves:
    doc scene text paint render gpu    Decks's drawing: the pen document, layout, text shaping,
                                       the display list, wgpu on WebGPU with WebGL 2 behind it, tiles
    edit                  the editor in Rust (from ZimmoOS's zimmo-pen): gestures, tools, commands
    web                   its face in the page (C.1): the Engine class, built to wasm
    shot                  its face inside the core: pictures drawn natively
  zimmo-core/             the core, as a library: the deck on disk, every call, the WebSocket, agents
    src/canvas/           canvases, cards, links, pictures, Home
  zimmod/                 the program that starts the core
  zimmo-sync/             what a machine and the cloud must do alike on the line (B.7): its messages, the
                          ledger of what the cloud confirmed, a history's name, the short name of a state
                          both sides compare, and the figures of rules/sync.json
  zimmo-logic/            what a machine's core and the cloud must do alike for a page (C.9): the page's
                          socket (A.4), what each place may do (rules/places.json), the deck's rules
                          (naming, making, renaming and trashing a canvas, its tile on Home), a card's
                          page cut into its scripts, and what a file in a shared copy may be called. No
                          disk, no network: histories and words in, histories and words out
  zimmo-cloud/            Zimmo Cloud, a program of its own (B.7, B.10, C.9): accounts and machines, a
                          deck's numbered change list and its histories merged with zimmo-history, files
                          by fingerprint, shared canvases, the page's socket and the viewer's files,
                          backup, check and sweep. It uses zimmo-history, zimmo-sync and zimmo-logic,
                          and nothing of the core or the engine
src/                      everything that runs in a page (one npm package)
  api/gen/                generated types of the API
  stage/                  one canvas on a page (C.9): the engine's face, gestures, text on demand, the
                          places of cards and apps, and the editing bars. It knows its holder
                          (holder.ts) and nothing of the shell or the viewer; uses.test.ts keeps it so
  canvas/                 the shell, in Solid 2.0: the page a machine's core serves (built into shell/)
    core/                 the connection and the store, what a press means, the core's holder
    desk/ chrome/ agents/           the screens of spec section 3; apps' layers are mounted in desk/
  cloud/                  the cloud's viewer (C.9): the page Zimmo Cloud serves (built into viewer/),
                          for a person's own deck and for a canvas shared with them
  bridge/                 makeBridge and /zimmo.js (D.1, D.2), the card runtime with the refresh rules
                          (D.9), how tall a card's contents are (fit.ts, D.3), a card as a still page
                          (B.10), and the adapter that runs old Decks cards
  look/                   the one look every page shares: tokens.css and kit.css, and the few pieces
                          the shell and the viewer both draw with (Icon, Kbd, motion, focus, theme, device)
  apps/<name>/            built-in apps in plain TypeScript, each using only the bridge (3.17)
  kit/                    what an app may import: kit.ts as zimmo/kit (D.14), agents/ as zimmo/agents,
                          the agent kit (D.17)
  sidecar/                one agent runtime per process (E.2)
rules/                    what differs by device, browser and place, as JSON the code and the tests read
suite/                    the main things a person does on each screen, in a real browser
tools/                    gen-api.mjs, gen-rules.mjs, build-engine.mjs, demo-deck.mjs, vitest-temp.mjs
```

Who uses whom, each arrow one way:

```
zimmod → zimmo-core ─┬→ zimmo-logic → zimmo-history
                     ├→ zimmo-sync
                     └→ zimmo-engine (doc, scene, text, paint, shot)
zimmo-cloud ─────────┬→ zimmo-logic
                     ├→ zimmo-sync
                     └→ zimmo-history          (never zimmo-core, never the engine)
src/canvas (the shell) ─┬→ src/stage → src/bridge, src/look, the engine's wasm
src/cloud (the viewer) ─┘            (never each other; the stage never either of them)
```

What may use what:

- Pages reach the core only by API calls and events over the one WebSocket, and by plain GETs for
  files. Pages reach the engine only through its wasm face (`src/stage/face.ts`).
- A stage reaches whoever keeps its canvas only through its holder (`src/stage/holder.ts`): the
  shell hands it the core's (`src/canvas/core/holder.ts`), the viewer the cloud's
  (`src/cloud/holder.ts`) or a shared copy's (`src/cloud/share.ts`), a test one made in memory
  (`src/stage/testing.ts`).
- The core and the cloud never use each other. What both must do alike is in `zimmo-logic` (for
  a page) and `zimmo-sync` (on the line). Only the core's tests of sync start a cloud, in their
  own process.
- Cards and apps reach everything only through their bridge.
- The core uses the engine as a Rust library. A lower layer never knows a higher one.
- Every gesture and every frame is handled by the page's own engine, never by asking the core. The
  core's engine does three jobs: pictures when no page shows a canvas, measuring what an agent
  inserts, and taking in a file edited by hand.

## Rules for this code (spec 5.3, and the person's own)

1. A file is one subject, named for it, up to about 1,000 lines. It opens with a few lines saying
   what it is. The main thing comes first, then what it calls. Split where the subject divides,
   never by a line count, and never leave a file of leftovers.
2. Call groups match file names: `link.resolve` is in links.rs, `card.restore` in cards.rs.
3. Tests sit beside the code (`desk.rs` with `desk_tests.rs` or a `tests` module; `x.test.ts`).
   One is worth keeping when it guards the person's data, who may do what, what programs say to
   each other, what the engine draws, or a main thing a person does. Wording, looks and animation
   are looked at, not tested, and nothing is checked twice: a check in `suite/` is for what only
   the real programs and a browser show. None waits out a long pause (`pause` in `lib.rs` is a
   tenth in tests), reads once what is still on its way, or leaves a folder behind.
4. Generated code lives in `gen/` folders, is kept, and is never edited: change the schema and run
   `node tools/gen-api.mjs`.
5. A rule comes first: new behaviour is a row in `rules/`, then a test from that row, then code.
6. Each program builds alone: `cargo build -p zimmod`.
7. Comments say why, in plain words, for a reader who has not seen the old code. No history of
   earlier versions in comments. Names say what a thing holds: `url`, `canvas`, `item`, `version`,
   `caller`; never `to`, `of`, `from`, `at`, `by`, `t`, `v` as argument or field names.
8. Words the person reads are sentence case. No middle dots, no em dashes, no words in capitals.
9. Rust: edition 2024, `cargo fmt` with the repository's rustfmt.toml (tabs), no `unwrap` on
   anything that can fail at run time. TypeScript: strict, tabs; Solid in the shell, the stage,
   the viewer and the look's few components, and no framework in the bridge or the apps.
10. This Mac's disk is nearly full and others build in the same target folder. Build one package
    at a time (`cargo build -p <name>`), never the whole workspace. Scratch work (trial builds,
    scripts, logs, pictures) goes in the system's temporary folder, never in the repository, and
    is deleted when the work is done. Do not download browsers or other large things.

## Running it

```
node tools/gen-api.mjs                     after changing the schema
node tools/build-engine.mjs                builds crates/zimmo-engine/web to wasm into src/stage/pkg
npm run build:page                         the page, into shell/ (npm run build checks the types first)
npm run build:viewer                       the cloud's viewer, into viewer/
cargo run -p zimmod -- --deck <folder>     the core on http://127.0.0.1:4747 (--port to change)
cargo run -p zimmo-cloud -- --data <folder> --port 4780 --address http://127.0.0.1:4780 --viewer viewer
cargo test -p <crate>                      one crate's tests
npm test                                   the page's own tests (vitest)
npm run check                              the suite: real programs and a real browser, four files at once
```

## What the core serves

| Address | What |
|---|---|
| `GET /` and `/shell/…` | the page |
| `GET /ws` | the one WebSocket (A.4) |
| `GET /cards/<name>/<path>` | a card's part as it is on disk; `?version=<v>` reads it from the card's history (D.8) |
| `GET /cards/<name>/index.html.m<n>.js` | the nth module script of a card's index.html |
| `GET /assets/<project>/<path>` | a file in the deck's assets |
| `GET /app/<name>/…` | an app: its folder, or its server through the core (D.5) |
| `GET /outside?path=…` | a file outside the deck that a card's manifest lists; with `&agent=…&seq=…`, a picture, video or sound that this event of the agent's conversation names |
| `GET /pictures/<hash>.webp` | a picture the core keeps (C.3) |
| `GET /zimmo.js` | the bridge for an app's page (D.2) |
| `POST /mcp` | the tools an agent is given, generated from the schema (E.2) |

## What the cloud serves

| Address | What |
|---|---|
| `GET /` | the viewer on the signed-in account's deck (C.9); the sign-in page for anyone else |
| `GET /account` | the account's page: machines, a machine's code, shared canvases |
| `GET /ws` | the page's socket, the same shapes as the core's (A.4); `?share=<id>` for a guest on a canvas edited together |
| `GET /line` and `/api/…` | a machine's line (B.7), and what accounts, machines and shares are asked over HTTP |
| `GET /view/<file>` | the viewer's own files |
| `GET /assets/<project>/<path>` | a file of the account's deck, never as a page |
| `GET /cards/<name>/<part>` | a part of one of the deck's own cards: HTML as text, a script as a script |
| `GET /s/<id>` and `/s/<id>/<path>` | a share (B.10): the viewer on it, and its files, a script only under `live/` |
| `GET /report/<id>` | the form to say what is wrong with a share |

Every file goes out by one table (`kinds.rs`): a page is never answered as a page, and a script
is a script only where its code may run.

## The WebSocket (A.4)

```
→ { "type": "hello", "version": 1, "session": "…", "lastSeq": 4120 }
← { "type": "welcome", "seq": 4120, "apiVersion": 1 }
→ { "type": "call", "id": "c17", "name": "canvas.insert", "args": { … } }
← { "type": "answer", "id": "c17", "ok": true, "value": { … } }
← { "type": "answer", "id": "c18", "ok": false, "error": { "code": "not-found", "message": "…" } }
→ { "type": "watch", "id": "w3", "url": "#canvas/launch-plan", "version": "<version>" }
← { "type": "event", "seq": 4121, "name": "agent.event", "data": { … } }
⇄ binary: [1 byte kind][2 bytes length][canvas name][Loro update bytes]
```

- Document changes travel as binary Loro updates; everything else is JSON.
- A binary frame's kind is 1 for an update. Watching `#canvas/<name>` with the Loro version the
  page has (base64 of its version vector, empty for none) is answered with one binary frame
  holding everything it is missing, then one for each change. The page sends its engine's
  `takeChanges()` the same way. A page never gets its own update back.
- A call's `id` is its idempotency key: the core keeps answers for 60 s, so a page sends
  unanswered calls again after it reconnects and none runs twice.
- A card's or app's call carries `"caller": { "kind": "card", "url": "#card/pricing" }`, set by
  its bridge (A.3); left out, the caller is the person.
- The core keeps the last 2 minutes of events for a page that reconnects with `lastSeq`. More
  than 8 MB unread on a socket and the core closes it. A ping every 15 s.

## The engine (spec 6, C.1, C.2, C.6)

- One `Engine` per open canvas (`src/stage/face.ts` is C.1 as TypeScript, with a few
  additions marked as such).
- It owns the document: a replica of the canvas's history (`zimmo_history::CanvasHistory`), which
  it brings in step with `apply(update)` and from which `takeChanges()` hands the person's own
  changes back as Loro updates. The drawing crates' own `Document` mirrors it, kept in step with
  the edits the history answers.
- It draws with wgpu on WebGPU (WebGL 2 as fallback) in tiles painted off the main thread, shapes
  and measures text itself from the fonts it was given, picks and snaps from its own index, and
  paints its own overlays as thin square lines.
- `hosts()` is a view on wasm memory, 12 numbers per card or app; the engine decides each host's
  state (far, near, shown, active): mounted within half a screen of the view, unmounted beyond one,
  at most 40 cards and 6 apps, least recently seen first out. A card drawn too small to read is far
  too: the engine draws its picture, which `src/stage/pictures.ts` keeps at the size it shows at.
- It keeps each image at about the size it is drawn (`web/src/fills.rs`), and after four still
  seconds gives back what only movement needs (`Screen::rest`).

## The deck on disk (B.6)

```
deck/
  deck.json               { "version": 1, "id": "…", "name": "Work" }
  home.pen                Home's layout (B.3)
  cards/<name>/           card.json, index.html, css, js, jsx, json; card.loro (D.8); state.json written out
  assets/<project>/…      everything that is not a card's own part; assets/shared/
  canvases/<name>/        canvas.pen (written out from the history), canvas.loro, comments.json
  apps/<name>/…
  agents/<id>/…           agent.json, conversations/<conversation>.jsonl (E.1)
  .zc/                    pictures/, core.sqlite, moves.json, people/, logs/, trash/
```

## Where each thing is, in the core

```
crates/zimmo-core/src/
  lib.rs            Core: the parts, each behind its own lock; start, stop, the regular work
  api/              the schema as Rust: who may call, the checker, the tools made from it; gen/
  calls.rs          the table that sends a call to its handler, and what every call goes through
  deck.rs           the deck's folder: names, paths that stay inside it, the trash
  urls.rs           one way to point at anything (A.1)
  db.rs             .zc/core.sqlite: events, the log of calls, the link and search indexes
  events.rs         events with their numbers, the last two minutes kept
  socket.rs         one page's end of the WebSocket (A.4); its frames, words and queues are zimmo-logic's
  http.rs           everything served over HTTP
  mcp.rs            the tools endpoint for agents (E.2)
  keys.rs           what a runtime or a server app shows to say who it is (A.3)
  watch.rs          changes from outside (B.5)
  canvas/           canvases.rs (B.4, home), cards.rs (D.3, D.8), fit.rs (a card as tall as its
                    contents, D.3), state.rs (D.4), exposures.rs and controls.rs (D.6), links.rs (B.2),
                    arrows.rs (B.8), outlines.rs (C.7: each canvas as boxes), canvases_sync.rs and
                    cards_sync.rs (how sync reads and takes each, B.7)
  turn.rs           turn.undo across canvases and cards
  search.rs         open anything
  workspace.rs      the person's workspace (C.4), desktop.show
  windows.rs        windows (C.5)
  files.rs          file.read, file.write, file.list, asset.put
  pictures.rs       pictures (C.3): the engine natively, cards by headless Chrome
  compile.rs        a .ts, .tsx or .jsx part turned into JavaScript when served (oxc; D.9, D.14)
  apps.rs           apps and server apps (D.5)
  instances.rs      an app or a card opened on something (D.10)
  documents.rs      a history for each file opened in an app (D.11, D.13)
  pdf.rs, pdf_draw.rs, signature.rs    PDFs for Preview: the calls, marks drawn in, the signature (D.13)
  notifications.rs  what agents and apps need from the person (B.9); notifications_sync.rs on the line
  sandbox.rs        the agents' sandbox (3.23, E.9)
  settings.rs       the person's settings
  sync/             sync with the cloud, the machine's side (B.7): mod.rs (what is kept, the sync.* calls,
                    signing in with a code), line.rs (the WebSocket to the cell, the hourly comparison),
                    histories.rs (the deck's histories by their names on the line), files.rs (a project's
                    files by fingerprint), own.rs (the person's settings, workspace, notifications, the pin),
                    join.rs (a machine that joins brings its deck with it)
  share/            sharing a canvas (B.10): allowed.rs (the allowlist: what of a canvas is ever
                    shared), copy.rs (the copy made by it), still.rs and strip.rs (a card as a page
                    that runs nothing), cloud.rs (the share.* calls), fetch.rs and intake.rs (what
                    arrives, checked and taken in by the same allowlist), fork.rs
                    (canvas.fork, canvas.origin, canvas.take and the merge of three), trust.rs
  apps_git.rs       apps in git (D.15): a repository an app, a commit a turn, the pin and following it
  agents/           mod.rs (records, agent.*), conversations.rs (E.1), turns.rs, runtimes.rs and
                    installs.rs (E.2), accounts.rs, signin.rs, progress.rs, templates.rs and
                    shown.rs (what an agent's work has to show) (E.4),
                    presence.rs (E.5), narrator.rs (E.3), assistants.rs (E.7), abilities.rs and
                    limits.rs (how far accounts' plans are used) (E.8)
```

## Where each thing is, in the cloud

```
crates/zimmo-cloud/src/
  main.rs           the program: its arguments, and check, restored, reports, takedown, putback
  lib.rs            Cloud: the parts, opened from one data folder
  accounts.rs       who is let in: accounts, machines, sign-ins, a machine's code
  changes.rs        a deck's change list on disk: numbered, appended, synced before anything is answered
  deck.rs           one deck as a cell keeps it: histories merged, changes numbered, what moved or went
  rooms.rs          the decks open, and a machine's side of one: join, push, what is passed on
  rooms/pages.rs    a page's side of a room (C.9): what it follows and sends, the deck's rules applied,
                    the cards it runs with their state, who is here
  line.rs           one machine's WebSocket (B.7)
  page.rs           one page's WebSocket (C.9): the calls the cloud answers, a guest's one canvas
  blobs.rs          the bytes of files, by fingerprint
  shares.rs         shared canvases (B.10): copies kept as plain files and checked, and who may look or edit
  kinds.rs          what a file is answered as: a page never as a page, a script only where it may run
  web.rs            HTTP for accounts: signing in, a machine's code, the account's page (account.html,
                    look.css), the fonts
  web_shares.rs     HTTP for shares: how an owner's machine sends one, how whoever may look reads it
  view.rs           HTTP for the viewer: its own files, a deck's files and cards' parts, the socket
  keep.rs           looking after it all: backup, the check, the sweep, how much an account keeps
```

## Where each thing is, in the page

```
src/sidecar/        main.ts (the program, and the lines of E.2), contract.ts (what a runtime is and what it is
                    handed), runtimes.ts (the list), installs.ts, echo.ts (the stand-in), stand-ins/ for
                    the tests. What every runtime uses: instructions.ts (what an agent is told), context.ts
                    (what a message is about), words.ts, pictures.ts, terminal.ts, sandbox.ts (the rules,
                    read once) and seatbelt.ts (macOS's own fence made from them); deltas.ts (words as
                    they come, gathered before they are told), asks.ts (questions put to the person and
                    taken back) and marks.ts (the places a conversation can go back to). acp-bridge.ts is
                    a program of its own: the core's tools for an agent that cannot reach them over HTTP
  claude/ codex/ opencode/ pi/ acp/    one folder a runtime: a file of its name (one agent's runtime),
                    events.ts or map.ts (its events as E.2 says them), helpers.ts (the agents it starts
                    itself), listing.ts, login.ts and sandbox.ts where it has them, and its tests.
                    codex/ also has run.ts (what is known of one turn) and requests.ts (what it asks);
                    claude/ has rewind.ts (going back to an earlier message)
src/stage/          Stage.tsx (one canvas on the page), holder.ts (all it knows outside itself, C.9),
                    face.ts (C.1), engine.ts (loads the wasm, the frame loop, the tile worker),
                    world.ts (places cards and apps, C.2), pictures.ts (the pictures of cards that are
                    not running) and sizes.ts (a picture made smaller), text.ts (C.6), clipboard.ts, links.ts,
                    testing.ts (a holder in memory), uses.test.ts (the stage imports nothing above it)
  bars/             Tools.tsx (the tools and zoom), ItemBar.tsx (over the selected item), ArrowBar.tsx,
                    ItemMenu.tsx, Find.tsx: the bars every place a canvas is edited shows
src/look/           tokens.css, kit.css, theme.ts, motion.ts (what leaves gets a moment, what moves
                    glides), focus.ts, device.ts, Icon.tsx, Kbd.tsx (a keystroke hint), Notices.tsx
                    (what was just said, at the foot of the page), kinds.ts (what kind of thing a URL
                    is, with the word and the icon for it)
src/cloud/          main.tsx (opens a deck's view or a share's, by the address), cloud.css
  page.ts, place.ts what the page keeps whatever it shows: the theme, what was said,
                    how an address is read
  deck.ts, holder.ts, where.ts       a deck: the socket and what is known of it, the cloud's holder,
                    where the page is
  deck-view.tsx     the deck's view: CanvasView.tsx (one canvas, Home among them), TopRow.tsx,
                    Together.tsx (the sheet to edit together), DeckList.tsx (for a browser that cannot draw)
  share.ts, shared-view.tsx          a shared copy: read, held, trusted or not; and its view
src/canvas/         main.tsx, shell.css, picture.ts (the page that shows one card alone, for its picture)
  core/             deck.ts (the connection and the store), actions.ts (what a press means),
                    holder.ts (the core's holder), desk.ts (what is in front: the canvas, its camera,
                    the selection, the window; D.16), layers.ts (the layers on the page, and asking
                    one to run a control), AppIcon.tsx (how each kind of thing is shown: an app by
                    its icon and colour)
  desk/             Desktop.tsx, Windows.tsx, FirstRun.tsx, Home.tsx (what the deck knows, over Home's tiles),
                    journey.ts and Journey.tsx (C.7: Home's desktop stays, a canvas's is laid over it),
                    reach.ts (where a window is drawn when it was left off this screen),
                    Layers.tsx (apps' layers over the canvas and the windows, cut to their solid
                    boxes, D.16)
  chrome/           Chrome.tsx (top row, what the stage's bars are given), HostBar.tsx (a
                    card's or app's inspector and window, in browse mode), Launcher.tsx,
                    Notifications.tsx, Share.tsx (the sheets to share a canvas and to open a shared
                    one, B.10) with share-words.ts (what they say), Picture.tsx (a
                    picture looked at, over the desktop), Ask.tsx (a question asked first, over
                    the desktop)
  agents/           Face.tsx (an agent's face, where the shell itself shows one)
src/kit/            kit.ts (zimmo/kit: what the built-in apps share, D.14)
  agents/           zimmo/agents, the agent kit (D.17). What is known: live.ts (the agents and their
                    tasks, kept live), talk.ts (one conversation), thread.ts (it as rows, its
                    status in one line and what turns while it works), ring.ts, made.ts (what a turn made), context.ts. What is
                    drawn: face.ts, things.ts (what was made, as a list to open),
                    peek.ts, composer.ts with composer-parts.ts, picker.ts and paying.ts, conversation.ts with
                    plan-card.ts and words.ts, feed-view.ts (the feed, from feed.ts, which gathers the
                    events into entries, and shell.ts, which reads what a command changed), story.ts,
                    chat.ts (the whole chat). index.ts is what
                    an app imports; testing.ts is a deck in memory for the tests
suite/              lib.mjs (starting a core, a cloud and a browser; what the checks share),
                    screens.mjs (the deck and the steps the screens' checks share), core.test.mjs (the
                    live core), screens-*.test.mjs (the desktop, agents, Documents, Settings, Home),
                    editing.test.mjs, text.test.mjs and preview.test.mjs (the page in Chrome),
                    sharing.test.mjs (a cloud, two cores and Chrome on each: sync and sharing, B.7,
                    B.10), cloud.test.mjs (the deck in the cloud's viewer), cloud-share.test.mjs (a
                    shared canvas there, in its two states), cloud-together.test.mjs (Edit together),
                    stills.test.mjs (cards as pictures and live, C.3), fit.test.mjs (a card as tall as
                    its contents, D.3)
```

## The core's regular work

Four times a second: canvases whose changes settled a second ago are written out (canvas.pen whole,
canvas.loro appended; a canvas.pen changed outside since the last write is taken in first, and one
that is not valid is left alone, spec B.5), the workspace is written half a second after it changed, and last editors
are told of state the person changed. Once a second the narrator is woken if there is enough new.
Every five seconds server apps that idled too long are stopped. The watcher acts on a path 150 ms
after its last write. On the same clock, apps' changes that rested are committed (D.15) and a share
that follows its canvas is sent again once the canvas has rested five seconds (B.10). Sync has a
task of its own: it keeps the line to the cloud, sends a history 300 ms after its last change, and
each hour compares what both sides hold (B.7).

Zimmo Cloud's own regular work: each hour the files no deck names any more are swept, and every 15
minutes a backup is written when a folder for it was given (`--backup`).

Each of these steps, and every change to a canvas, runs whole while holding the canvases' lock, the
canvas's one owner (principle 9): nothing lands between reading canvas.pen and acting on it. A file
changed outside is compared with the base, the canvas as the core last wrote or took it in, and only
its own edits go on top of the canvas as it is now. The settings have their own owner the same way
(settings.rs), and a list in them changes one entry at a time.
