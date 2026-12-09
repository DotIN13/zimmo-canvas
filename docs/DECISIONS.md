# Decisions made while building

`docs/SPEC.md` (version 0.5) is followed as written. This file records only what the spec left open
or is silent on, each with the reason. Newest last.

- **A repository of its own.** The person: "implement this design as a new repo, standalone from
  previous repos, but learn from their existing code." This settles section 15's "where the code
  lives". The tree of section 5.3 is kept, without ZimmoOS's own shell. Code is carried in from
  Decks (the drawing crates, the card runtime, the measured device rules) and from ZimmoOS (the
  editor in Rust, the sidecar for Claude), and reworked.
- **Additions to the engine's face.** C.1 names no way to choose a tool, run an editor command,
  size the surface, or learn what a host's number stands for. `src/canvas/stage/face.ts` adds
  resize, setTheme, setTool, command, hostInfo, setPicture, setPresence, setBroken, showMatch,
  setCaller and five events, each marked as an addition.
- **Who a change is by, in the engine.** A change made in the page is committed there with its
  commit message (B.4), so the page tells the engine who the person is with setCaller.
- **An item with no id is given one** from its name or its type when a canvas is made or a file
  is taken in, since every edit names an item by id (A.1: "item ids are pen ids").
- **The core listens on this machine only, and signs nobody in.** A.3 speaks of a session cookie
  per device; with one person on 127.0.0.1 there is nobody to tell apart, so the page is the
  person and a browser page of any other origin is refused. Listening beyond this machine needs
  the sign-in first and is not built. For a private network that already knows who is on it (a
  tailnet), `zimmod --origin <address>` names another address the page may be opened at, with
  something like `tailscale serve` passing that address on to the core; whoever can open it is
  the person.
- **Who may make a call.** A.3: "nothing is refused for who it is, except agents answering asks
  and changing accounts." So every call is open to the person, cards, apps and agents, except
  `agent.answer`, `account.add` and `account.remove` for agents, and the calls only a page makes
  about itself (`control.done`, `control.report`, `card.started`).
- **A control runs in one page.** `control.request` names the page that last reported the card or
  app running (`page`), so two tabs of one deck do not both run it. The page learns its own number
  from `welcome`.
- **A running control reports through a call.** D.6 has the event `control.progress` and no way
  for the page to send it: `control.report { request, fraction, message }`.
- **An app's state has a history too.** D.4 gives apps the same state calls as cards, so an app
  has a history holding only state, in `.zc/apps/<name>.loro` (a built-in app has no folder in the
  deck to keep it in).
- **JSX is written against `h` and `Fragment`.** D.3 says a jsx part is turned into js and names
  no runtime. A part that brings its own `h` uses it; one that brings none gets the kit's
  (`/shell/lib/jsx.mjs`), which makes real DOM elements, so JSX needs no library.
- **Pictures of cards use this machine's Chrome.** C.3: "HTML cards and apps by a headless
  browser in the core." No browser is bundled: the core runs the Chrome (or Chromium, Edge,
  Brave) it finds, on a page that shows the card alone, and `ZIMMO_BROWSER` names another.
  Without one a card has no picture and is drawn as its frame and title. Apps are not pictured.
- **Accounts.** 3.10 asks for the person's accounts and which agents use which. An account is
  this Mac's own Claude login (always there), an API key, or the folder of another Claude Code
  login; `account.add` and `account.remove` are the calls. A key is kept in `.zc/keys/`, readable
  only by the person, and no call answers it.
- **A story before the narrator has spoken.** E.4's story is the narrator's. Until it writes one
  (or when no account can run it), the core keeps a plain story from what it sees: the message
  that began the turn, and whether the turn ended. It is marked `inferred`. The person: "don't do
  progress plan and progress update, that's the job of the narrator". So an agent at work is not
  given `progress.plan` or `progress.update` among its tools, nor told to plan; only the narrator is.
- **The echo runtime.** E.2 names Claude first, "then Codex and others". Beside Claude the
  sidecar has `echo`, which says back what it is told and needs no account: for trying the
  product out and for the checks. Codex is not built.
- **Home's first layout.** B.3 gives the shape and no positions: a tile is 300 by 190, four to a
  row in its group; a group is as large as its tiles need (an empty one has room for one) and
  grows as tiles arrive, pushing the groups to its right along; groups stand side by side 80
  apart and start a new row past 2,600 across. A canvas made anywhere gets its tile in "New"
  unless a group is named. What the person then drags stays where they put it.
- **Permissions in Claude's words.** ask is the SDK's default mode with every question shown to
  the person, edit is acceptEdits, auto is bypassPermissions.

## Not built yet

Said plainly, so nothing here is taken for done:

- **Sync between machines** (B.7): no sync server. Settings says so.
- **Folding old history** (B.4, D.8: 90 days, then one version a day): histories only grow.
- **Upgrading a Decks deck** (B.6, D.3): no importer for `canvases/<canvas>/cards/` and `files/`.
- **The `zc` command** (A.2, D.5 `zc apps add`): agents use the tools endpoint, people the page.
- **Shadowheart** (3.17) lives in its own repository and is not carried in.
- **Documents**: markdown only; Word and Google Docs are not built.
- **Live canvases inside Home's tiles** (3.16 "Close"): a tile shows a picture, and zooming in
  switches to the canvas; the picture does not become the live canvas without a cut.
- **History's preview** of an earlier version over the current one (3.12): History lists, compares,
  restores and undoes a turn, but does not run an old version in place.
- **A control's progress in the Inspector**: the core sends `control.progress`, but an app's bridge
  hears only its own view and state (D.1), so the Inspector shows that a control runs, then its
  answer.
- **Codex and other runtimes**; **signing in on other devices**; **Tauri**.

## Changed after the first build

- **A built-in app says what it is in its own app.json.** The person: "apps should have their
  default in manifest." The core no longer holds a table of the built-in apps: each has
  `src/apps/<name>/app.json` (title, kind, icon, colour, its window's first size), built into
  `shell/apps/<name>/` with its pages, and the core lists whatever is there. `icon` (a lucide
  icon's name) and `color` (a hex) are additions to D.5's manifest, for any app.
- **Every skill in one place.** The person: "can you put all the skills in one place?" They are
  `plugin/skills/` (a Claude Code plugin): drawing, card-authoring and app-authoring written by
  hand, and api, canvas-items and bridge generated by `tools/gen-api.mjs` from the schemas in
  `api/`. A Claude agent is given this plugin and only its skills (Claude Code's bundled ones are
  left out), and loads each when its job comes up. The core copies every SKILL.md into the deck at
  `.zc/skills/<name>/` at each start, for any runtime to read as files.
