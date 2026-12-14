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
  zimmo-sync/             what a machine and the cloud must do alike (B.7): the line's messages, the
                          ledger of what the cloud confirmed, a history's name, the short name of a state
                          both sides compare, and the figures of rules/sync.json
  zimmo-cloud/            Zimmo Cloud, a program of its own (B.7, B.10): accounts and machines, a deck's
                          numbered change list and its histories merged with zimmo-history, files by
                          fingerprint, shared canvases as plain files, backup, check and sweep. It uses
                          zimmo-history and zimmo-sync and nothing of the core
src/                      everything that runs in the page (one npm package, built by Vite into shell/)
  api/gen/                generated types of the API
  canvas/                 the shell, in Solid 2.0
    core/                 the client (generated), the socket, stores, the mirror for the person's presses
    stage/                the engine in the page: face.ts (C.1), engine.ts (loads the wasm, the frame
                          loop, the tile worker), world.ts (places cards and apps, C.2), text.ts (C.6)
    desk/ chrome/ talk/ agents/ device/     the screens of spec section 3
  bridge/                 makeBridge and /zimmo.js (D.1, D.2), the card runtime with the refresh rules
                          (D.9), and the adapter that runs old Decks cards
  look/                   tokens.css and kit.css: the one look the shell, cards and apps share
  apps/<name>/            built-in apps in plain TypeScript, each using only the bridge (3.17)
  sidecar/                one agent runtime per process (E.2)
rules/                    what differs by device and browser, as JSON the code and the tests read
suite/                    a check per call and per screen
tools/                    gen-api.mjs, build-engine.mjs
```

What may use what:

- Pages reach the core only by API calls and events over the one WebSocket, and by plain GETs for
  files. Pages reach the engine only through its wasm face (`src/canvas/stage/face.ts`).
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
4. Generated code lives in `gen/` folders, is kept, and is never edited: change the schema and run
   `node tools/gen-api.mjs`.
5. A rule comes first: new behaviour is a row in `rules/`, then a test from that row, then code.
6. Each program builds alone: `cargo build -p zimmod`.
7. Comments say why, in plain words, for a reader who has not seen the old code. No history of
   earlier versions in comments. Names say what a thing holds: `url`, `canvas`, `item`, `version`,
   `caller`; never `to`, `of`, `from`, `at`, `by`, `t`, `v` as argument or field names.
8. Words the person reads are sentence case. No middle dots, no em dashes, no words in capitals.
9. Rust: edition 2024, `cargo fmt` with the repository's rustfmt.toml (tabs), no `unwrap` on
   anything that can fail at run time. TypeScript: strict, tabs, no framework outside `src/canvas`.
10. This Mac's disk is nearly full and others build in the same target folder. Build one package
    at a time (`cargo build -p <name>`), never the whole workspace, keep scratch files in
    `.scratch/` and delete them, and do not download browsers or other large things.

## Running it

```
node tools/gen-api.mjs                     after changing the schema
node tools/build-engine.mjs                builds crates/zimmo-engine/web to wasm into src/canvas/stage/pkg
npm run build                              the page, into shell/
cargo run -p zimmod -- --deck <folder>     the core on http://127.0.0.1:4747 (--port to change)
cargo test -p <crate>                      one crate's tests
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
| `GET /outside?path=…` | a file outside the deck that a card's manifest lists |
| `GET /pictures/<hash>.webp` | a picture the core keeps (C.3) |
| `GET /zimmo.js` | the bridge for an app's page (D.2) |
| `POST /mcp` | the tools an agent is given, generated from the schema (E.2) |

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

- One `Engine` per open canvas (`src/canvas/stage/face.ts` is C.1 as TypeScript, with a few
  additions marked as such).
- It owns the document: a replica of the canvas's history (`zimmo_history::CanvasHistory`), which
  it brings in step with `apply(update)` and from which `takeChanges()` hands the person's own
  changes back as Loro updates. The drawing crates' own `Document` mirrors it, kept in step with
  the edits the history answers.
- It draws with wgpu on WebGPU (WebGL 2 as fallback) in tiles painted off the main thread, shapes
  and measures text itself from the fonts it was given, picks and snaps from its own index, and
  paints its own overlays as thin square lines.
- `hosts()` is a view on wasm memory, 12 numbers per card or app; the engine decides each host's
  state (far, near, shown, active): mounted within one screen of the view, unmounted beyond three,
  at most 40 cards and 6 apps, least recently seen first out.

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
  sockets.rs        the pages connected, what waits for each, binary frames
  socket.rs         one page's end of the WebSocket (A.4)
  http.rs           everything served over HTTP
  mcp.rs            the tools endpoint for agents (E.2)
  keys.rs           what a runtime or a server app shows to say who it is (A.3)
  watch.rs          changes from outside (B.5)
  canvas/           canvases.rs (B.4, home), cards.rs (D.3, D.8), state.rs (D.4), exposures.rs and
                    controls.rs (D.6), links.rs (B.2), outlines.rs (C.7: each canvas as boxes)
  turn.rs           turn.undo across canvases and cards
  search.rs         open anything
  workspace.rs      the person's workspace (C.4), desktop.show
  windows.rs        windows (C.5)
  files.rs          file.read, file.write, file.list, asset.put
  pictures.rs       pictures (C.3): the engine natively, cards by headless Chrome
  jsx.rs            a .jsx part turned into JavaScript (oxc)
  apps.rs           apps and server apps (D.5)
  settings.rs       the person's settings
  sync/             sync with the cloud, the machine's side (B.7): mod.rs (what is kept, the sync.* calls,
                    signing in with a code), line.rs (the WebSocket to the cell, the hourly comparison),
                    histories.rs (the deck's histories by their names on the line), files.rs (a project's
                    files by fingerprint), own.rs (the person's settings, workspace, notifications, the pin)
  share/            sharing a canvas (B.10): copy.rs (the copy, from an allowlist), still.rs and strip.rs
                    (a card as a page that runs nothing), cloud.rs (the share.* calls), fetch.rs and
                    intake.rs (what arrives, checked and taken in by the same allowlist), fork.rs
                    (canvas.fork, canvas.origin, canvas.take and the merge of three), trust.rs
  apps_git.rs       apps in git (D.15): a repository an app, a commit a turn, the pin and following it
  agents/           mod.rs (records, agent.*), conversations.rs (E.1), turns.rs, runtimes.rs (E.2),
                    accounts.rs, progress.rs (E.4), presence.rs (E.5), narrator.rs (E.3)
src/sidecar/        main.ts (the lines of E.2), claude.ts (the Claude Agent SDK), echo.ts
src/canvas/         main.tsx, shell.css
  core/             deck.ts (the connection and the store), actions.ts (what a press means), Icon.tsx,
                    Kbd.tsx (a keystroke hint), AppIcon.tsx (how each kind of thing is shown: an app by
                    its icon and colour), motion.ts (what leaves gets a moment, what moves glides)
  stage/            Stage.tsx (one canvas on the page) beside the engine's own files
  desk/             Desktop.tsx, Windows.tsx, FirstRun.tsx, Home.tsx (what the deck knows, over Home's tiles),
                    journey.ts and Journey.tsx (C.7: Home's desktop stays, a canvas's is laid over it),
                    reach.ts (where a window is drawn when it was left off this screen)
  chrome/           Chrome.tsx (top row, tools, zoom, notices), ItemBar.tsx (over the selected item: its
                    inspector, its window, its links), HostBar.tsx (the same two ways in, in browse
                    mode), Launcher.tsx, Find.tsx, ItemMenu.tsx, Share.tsx (the sheets to share a
                    canvas and to open a shared one, B.10) with share-words.ts (what they say)
  talk/             Composer.tsx, Conversation.tsx (the status line and the thread it opens),
                    thread.ts (the thread as rows, and its status in one line), made.ts (what a
                    turn made)
  agents/           Bubbles.tsx, Face.tsx
  device/           device.ts
  picture.ts        the page that shows one card alone, for its picture
suite/              lib.mjs, core.test.mjs (the live core), screens.test.mjs (the page in Chrome)
                    sharing.test.mjs (a cloud, two cores and Chrome on each: sync and sharing, B.7, B.10)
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
