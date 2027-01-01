# Decisions made while building

`docs/SPEC.md` is followed as written. This file records only what the spec left open
or is silent on, each with the reason. Newest last.

- **A repository of its own.** The person: "implement this design as a new repo, standalone from
  previous repos, but learn from their existing code." This settles section 15's "where the code
  lives". The tree of section 5.3 is kept, without ZimmoOS's own shell. Code is carried in from
  Decks (the drawing crates, the card runtime, the measured device rules) and from ZimmoOS (the
  editor in Rust, the sidecar for Claude), and reworked.
- **Additions to the engine's face.** C.1 names no way to choose a tool, run an editor command,
  size the surface, or learn what a host's number stands for. `src/stage/face.ts` adds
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
- **Before the narrator has spoken there is no task.** The person: "only narrator add tasks". The
  core notes what an agent was asked and whether that is over (`.zc/asked/`), which its record tells
  as `work`, so its face can say it finished and its peek what it was asked. Progress lists none of
  it until the narrator's first report makes it a task; with no account to run the narrator,
  Progress stays empty. The person also: "don't do progress plan and progress update, that's the
  job of the narrator". So an agent at work is not given `progress.plan` or
  `progress.update` among its tools, nor told to plan; only the narrator is.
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
- **History's preview** of an earlier version over the current one (3.12): History lists, compares,
  restores and undoes a turn, but does not run an old version in place.
- **A control's progress in the Inspector**: the core sends `control.progress`, but an app's bridge
  hears only its own view and state (D.1), so the Inspector shows that a control runs, then its
  answer.
- **Codex and other runtimes**; **signing in on other devices**; **Tauri**.

## Going into a canvas (C.7), built 2026-12-09

Spec 0.7's design C.7 is built: a tile on Home is coloured boxes drawn from the canvas's outline,
Home's desktop stays on the page, and a canvas's is laid over it at the twin of Home's camera.
What the design left open, or what the build does differently:

- **The page works out the stages.** The engine says where a canvas's window lies on Home
  (`portalPlace`, the same function its painter places the boxes with); the page works out from the
  two cameras how much of the view the window covers and decides who draws
  (`src/canvas/desk/journey.ts`, with tests). The engine's old `enter` and `leave` events are gone.
- **Two measures of a window.** Going in asks how much of the view the window really covers.
  Coming out asks how much it would cover from the middle, by its size alone, and only while
  zooming out: a canvas panned aside, or opened small, is not left.
- **Drawn whole.** A canvas is laid over Home once `frame()` says `whole`: every tile the view
  needs is held at the sharpness the engine wants at that moment. Stand-ins stretched from another
  level do not count, so in a zoom faster than the worker paints, the boxes hold until it rests.
- **Cards wake with their canvas.** A canvas that is not in front has none of its cards or apps on
  the page: one started unseen shows their pictures, and one that was left takes them down.
- **From one canvas to another** (a link, open anything) the other is shown at once. Only from
  Home does the camera fly.
- **A flight ends when the person moves.** A pinch, a wheel or the zoom control during a flight
  takes the camera, and nothing is gone into.
- **Zoom limits.** Home's greatest zoom is 256, so a tile can fill any screen. A canvas's least
  zoom is the rule's 0.02, or less when its window is so large it could not otherwise shrink
  enough to be left.
- **The outline.** At most 2,000 boxes a canvas, the smallest dropped first. A frame with neither
  fill nor edge is no box and uses up no level. A path with a fill is a shape; a bare stroke is a
  line. `prompt` and `context` items are notes. `outline.changed` is not written to the
  events log: the outline is already kept in its own table.
- **Hues.** A card's is its card.json `color`, else the main colour of a picture of it the cache
  already holds. An image's is worked out once on a 64 pixel copy and kept. An SVG has none: the
  core does not read SVG.

Not built, or not measured:

- **The rule for a device where two engines cannot draw together** during the fade
  (rules/devices.json): every device fades.
- **A replaced image file, or an app's changed colour**, reaches its boxes at that canvas's next
  change, not at once.
- **The numbers.** No empty frame was found in 157 recorded frames of going in, out, in again, a
  press, the way Home and open anything (before: up to 336 ms empty). In a Chrome window on this
  Mac, with pinches made by a script at a steady speed, the page drew every 16.7 ms and the longest
  frame within 300 ms of a handover took 18.6 ms (the design asks for none over 33 ms). That a
  point moves under one pixel at the handover rests on the arithmetic's tests and on looking at
  the frames.
- **A hidden Chrome is no measure of speed.** It draws this page at 13 to 20 frames a second,
  the page as it was before as much as this one, whatever the window's size.
- **Not tried:** Safari and the WebGL 2 build, a real pinch on a trackpad or a touch screen.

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
- **The composer says what the agent is doing, folded and open (spec 0.8, 2026-12-10).** The
  person: "when collapsed, show placeholder, or if the agent is working, show working status
  there; when opened, always show work status as one liner unless user hide it."
  - The status is worked out in one place with no page in it, `src/canvas/talk/thread.ts`
    (`statusOf`), and read by both the folded control and the line. The composer reads the
    thread (the newest 200 events and what follows) once for the agent it talks to, folded or
    open; before, the line read it for itself and only while it was shown.
  - Folded, the control keeps its size and reads the status only while the agent works or asks;
    at rest the placeholder stands, also right after a turn.
  - The line spins for as long as the agent works. Before, it stopped between two tools, when
    the words are still the last tool's, and looked finished.
  - Hidden is `composer.line: false` in the workspace (C.4), which the core merges key by key,
    so the core did not change. It is never set back by the page itself: not by a new message,
    another agent or a question. The chat button that shows the line again carries a small
    ring while the agent works and a dot when it asks, so a hidden line does not hide a
    question. (The first build drew a pulse icon there and a cross to hide; the person: "I want
    my chat icon and v icon back for the composer, not the cardio icon.")
  - The echo runtime takes three seconds over three steps for a message that starts with "slow",
    so work in progress can be watched and checked.
  - Not done: the mockup of 3.5 on the spec's canvas still shows the whole thread, as drawn
    before the line. Not tried: a touch screen, Safari.
- **A window is always within reach, and Conversation opens the conversation (spec 0.9,
  2026-12-10).** The person: "the live zimmocanvas's progress app doesn't work anymore, can you
  fix", then "fix both". The report itself was never seen failing; these are the two faults
  found while looking.
  - A window keeps the place it was left at, and that place can be off the screen it is shown
    on next (their Progress window was 1,910 px from the left; a browser window narrower than
    that showed nothing, and a press on a bubble only brought it forward where it was). The
    page now draws such a window within the screen (`src/canvas/desk/reach.ts`, figures in
    `rules/devices.json`: 80 px of the top row must be on the screen, else it is moved in to 8
    px from the edges and 62 px from the top). The kept place is not rewritten: on the wider
    screen the window is where it was. A drag starts from where the window is drawn, and a
    press on the top row without a move no longer tells the core a place.
  - Whether the whole conversation is open is `composer.thread` in the workspace, beside
    `composer.line`, so that an app can open it: the Progress app's Conversation sets
    `{ agent, open, line: true, thread: true }`; Talk sets only `{ agent, open }`. Before,
    both did the same and the thread could only be opened from the line. It is taken back to
    the line by a message sent from the composer (in `send`), no longer by any new turn seen
    in the thread: that rule would close a thread just opened for another agent as its lines
    arrived.
- **An update changes words in place: nothing is taken off the page and put back
  (2026-12-10).** The person: "the conversation and agent bubbles often gets close and re-opens
  as they are updates, please fix."
  - The rule this page had been breaking: **an effect runs again whenever what its first
    function reads is read anew, even when it works out the same value as before.** Only a memo
    holds a value still. So an effect whose first function reads a store (an agent, the
    workspace) and returns an id, a count or a joined string must read a memo of that value.
    Checked with a three-line test on `createEffect`.
  - The conversation (from the composer's redesign of the same day): the composer's effect on
    `agent()?.id` ran at every update about the agent, cleared the thread and read it again,
    so an open conversation was taken off and put back: 16 times in one slow turn. It reads a
    memo of the id now.
  - The bubbles (older): the effect that glides them ran at every update about any agent, and
    `glidingList` remembered each bubble's place after starting its glide, when it is drawn
    shifted back to the old place, so the next run saw a move and glided again: 20 glides
    while one story was told in five steps. The sizes are one memoed value, and the place
    remembered is the resting one, measured before the glide starts; a glide cut short goes on
    from where it is seen.
  - `agent.changed` is taken with `reconcile` into the agent already held, as the workspace
    is, in place of swapping the object: only what reads a changed field is told.
  - The same change to the effects on the focused window (`Windows.tsx`) and the number of
    canvases (`Journey.tsx`).
  - Found on the way: a bubble found the question an agent waits on by its id alone
    (`answered.has(id)`), and a runtime that starts again counts from one again (echo: a1),
    so an answered a1 hid a new a1. It had only worked because the questions were read again
    at every update. `waitingAsk` in `thread.ts` reads the events in order.
  - Seen once more and not chased: the live check of links between tiles on Home ("1 link")
    sometimes never sees the count, also before these changes.
- **The composer folds and opens as one piece (2026-12-10).** The person: "the oneliner doesn't
  have proper close animation when composer collapse." The way in and the way out are on
  `.z-composer-stack`, which holds the panel and what it carries on its top edge (the status
  line or the whole conversation), so the line rides the panel's top edge as both shrink into
  the folded control. Before, only the panel shrank; the line had a way out written
  (`.z-leaving.z-conversation-line`) that never matched, since nothing gave the line that
  class, and it stood whole in the air until it was taken off. Hiding the line with its v
  still has no way out of its own.
  - The panel is in front of the line by its own style (`.z-composer { position: relative;
    z-index: 1 }`). It had been in front only because its grow animation, which fills both
    ways, made it a layer of its own; moving that animation to the stack put the line (which
    has its own, `z-rise`) in front, over the panel's top border. The person: "styling is
    wrong, the hiding behind styling." The live check of the fold looks at which is in front.
- **Sync, sharing and apps in git, as built (B.7, B.10, D.15).** What the design left open, chosen
  while building on 2026-12-14:
  - Zimmo Cloud is one program for now (`crates/zimmo-cloud`): accounts in SQLite, every deck,
    file and share as files under one data folder. The design's gateway, cells and object storage
    are not built; the parts are separate in the code (rooms, blobs, shares), so each can move out.
  - Every figure both sides must agree on is in `rules/sync.json` and `rules/share.json`, read by
    the core, the cloud and their tests, never written twice.
  - A machine never lists what to send: a part of the core says a history was touched, and the
    ledger asks the history itself what the cloud lacks. So a crash loses no change and sends none
    twice.
  - The hourly comparison sums a history's content written one way (keys in order, numbers by
    their bits, empty top-level parts left out, since a machine's document holds empty parts the
    cell's copy does not). A copy that differs is replaced by the cloud's and put in the trash,
    with a notification: both sides hold the same changes, so a difference is damage, and the
    cell's copy is the one every other machine already has.
  - The sweep drops a file only when every deck of its account could be read and none names it,
    and a manifest that does not read as one is an error, never "no files".
  - A shared copy is checked three times: made from an allowlist on the owner's machine, checked
    file by file by the cloud before a version is shown (so a machine that was tampered with
    cannot share a script), and taken in by the same allowlist where it is forked.
  - Shares are answered under a content policy that runs nothing. (Until 0.61 they could have an
    address of their own, `--shares`, and a share for named people was reached by a one use word
    swapped for a cookie. Both are gone: one address, and the account's own sign-in. See the
    viewer's entry below.)
  - Looks are counted by day and never by person. A share can be reported by anyone and taken
    down by whoever runs the cloud (`zimmo-cloud reports`, `takedown`, `putback`).
  - The copy holds one picture of the whole canvas only when a picture of it as it is now exists
    (`pictures::current`): an older one may show what the person took off before sharing. The
    Share sheet has it drawn first. Cards' pictures are still the last ones drawn, as designed.
  - A fork's origin and trust are kept on the machine that forked, in `.zc/shared/`, which does
    not sync. Trust is given to one version; code already trusted keeps running when a newer
    version is taken, until that version is trusted too.
  - An app is published by giving the address of a repository that exists; the machine's own git
    and its sign-in do the work. Signing in to GitHub from ZimmoCanvas is not built.
  - A canvas's list of ids is an index, and its tree is believed (`zimmo-history`, canvas.rs).
    One holder taking an item off while another moves it could leave, once their changes met,
    an item on the canvas that the list had lost: it could not be changed or taken off again. A
    lookup now checks the list against the tree, finds in the tree what the list does not name,
    and lists it again. Found by the test of five machines editing one canvas at random with
    lines cut, answers lost and the cell restarted (`deck_tests.rs`), which must end with every
    machine, a machine that joins late, and the cell holding the same canvas.
  - The person's menu, as it leaves, no longer closes whatever was opened from it: a press made
    in a sheet within a moment of choosing it used to shut the sheet.
  - The interface: sync is a pane of Settings (an app may make the `sync.*` calls, `sync.check`
    and `share.list`); sharing, forking and trust are the person's alone, so their sheets are in
    the shell (`src/canvas/chrome/Share.tsx`) and no app can make those calls.
  - Checked in a browser by `suite/sharing.test.mjs`, with a cloud and two cores: signing in with
    the code, the comparison, sharing, the link's page, a fork on a second machine, taking a newer
    version, trust and taking it back, and stopping the share. `ZIMMO_CHECK_TARGET` names a folder
    of built programs, as `ZIMMO_CHECK_INSTALL` names a built page, so a build can be checked
    before it replaces the one in use.
- **The cloud's pages look like ZimmoCanvas (B.7, B.10), 2026-12-14.** The account page, a
  share's page, the report form and the small pages around them are drawn with ZimmoCanvas's own
  colours, shapes and typefaces: a desk, sheets of paper on it, the name on a glass pill.
  - The look is written out once in `crates/zimmo-cloud/src/look.css` and put into every page.
    Nothing of the app is shared at run time: the cloud serves its pages alone, so the values of
    `src/look/tokens.css` are copied, and a change there is made here by hand.
  - Inter and JetBrains Mono are kept in the program (from `public/fonts`) and answered at
    `/fonts/<name>` and `/s/font/<name>`. The pages' policies name `font-src 'self'` and
    `img-src 'self'` and still no script on a share's plain page.
  - The account page lists the account's shared canvases beside its machines and its deck, with
    the link and Stop sharing, read from `/api/shares`, which a signed-in page could always ask.
    Removing a machine and stopping a share ask once more in their own row.
  - A link that opens nothing is said as a page (`gone`), since a person followed it there; a
    file that is not there is still a bare 404.
  - A card's picture was cut off when the card was narrower than a browser's narrowest window
    (about 500 pixels): the picture page filled the window. It is now given the card's own size
    (`picture.html?…&width=&height=`, `src/canvas/picture.ts`).
- **One deck for an account, and a joining machine's deck merged into it (B.7), 2026-12-14.**
  An account keeps one deck. Signing a machine in is joining it, sync is on from that moment,
  and what the machine already held is merged in with nothing lost.
  - The cloud decides which deck is the account's: the first one offered (`POST /api/deck`,
    `accounts.claim`). A machine asks before its first Hello and whenever it is signed in, and
    the line refuses a Hello for any other deck (`Why::Deck`), on which the machine asks again
    by itself. `sync.set` takes no deck, and the rules' figure for decks is gone.
  - A history made apart under a taken name is kept twice, not merged and not trashed
    (`sync/join.rs`). Two canvases made apart share no item, so laying one over the other would
    only pile them up; the account's keeps the name and the newcomer's goes by `<name>-2`, its
    title ending "(from <machine>)", its history whole. A card goes the same way and keeps its
    title. An empty canvas goes to the trash and nobody is told. An app's state, settings and
    the workspace are the account's, as before.
  - What a machine brought is not listed anywhere: it is whatever the ledger has had nothing
    confirmed of. Changes arrive in order and the ledger learns each as it is taken, so the
    rule holds at every moment of the join. Only those canvases have references rewritten
    (`url`, `href`, `links`), in one change by the core.
  - Tiles are placed when the machine has caught up, not as Home arrives. Home comes change by
    change; a tile placed early for a name whose own tile was still on its way stood twice (a
    test caught it).
  - The notification is titled with the machine's name, because notifications are the person's
    and sync to every machine: "This machine joined" would be wrong on the others.
  - The same rule settles two machines of the deck making one name while apart, which used to
    put one machine's canvas in the trash with a line under Needs a look. The machine whose push
    the cloud refused finds out, keeps its own beside, and moves one of the two tiles with it.
  - Underneath that was a flaw of merging itself: two machines that each add an item under the
    same id while apart left two items with one id, and an edit by id could mean either (in a
    debug build the history's own check stopped it). `CanvasHistory::mend` gives every such
    item after the first, in the tree's order, the next free id; the core runs it on what
    arrives from the line. Every holder agrees on the order, so two that mend make one change.
  - A page showing a canvas that is replaced is told and starts again (`Canvases::let_out`,
    the socket's `replaced`, `canvas.replaced` in the page). The pictures of the join showed
    why: the joining machine's open page went on drawing its old Home, from the copy of the
    history its engine held, and its next edit would have laid that copy over the account's.
    The core also takes no update from a page that is not following the canvas, so a page
    that missed the word still writes nothing. Reloading is blunt and it is right here: a
    join happens once for a machine, and the page has nothing of its own left to keep.
  - The cloud's page lists the deck: counts, when it last changed, each canvas by title with
    its item count, read from the histories the cloud already keeps (`Deck::summary`, kept per
    change number). It is a list. The cloud has no engine, so it draws no canvas.
- **One stage and the cloud's viewer, as built (C.9, B.10), 2026-12-14.** The design is the
  spec's; these are the choices the building made.
  - The viewer is one build with a small entry (`src/cloud/main.tsx`) that loads the deck's view
    or a share's by the address, so a share's page never opens the deck's socket.
  - No frames and one address, kept by three things: every HTML file of a deck or a share is
    answered as `text/plain` with `nosniff`; the viewer's page policy runs script files of its
    own address only, so a script written into mounted HTML and a handler on an element do not
    run; and a script file is answered only under `/cards/` (the person's own cards) and under a
    share's `live/` (code its owner sent). `--shares`, `/look/<id>`, the look cookie and every
    `sandbox` in a policy are removed.
  - A card's page is mounted from text, so the modules written inside it cannot run as written.
    The cloud answers each as a file, `index.html.m<n>.js`, cut out by the same function the core
    uses (`zimmo_logic::cards::module_scripts`), and the card host loads those.
  - A still page is cleaned twice more than the design asks: by the owner's machine, by the
    cloud's check, and again by the page that mounts it (`src/bridge/still.ts`), which is the one
    that would be hurt.
  - Trust in a browser is kept in `localStorage`, by share id and version, so a new version asks
    again. It is that browser's alone. A trusted share's card keeps its state in the page: the
    share has no deck to write it to.
  - A card of the person's own deck runs with the calls the cloud can answer (`card.read`,
    `state.*`, `presence.set` and two that say nothing). State set in a browser is the card's own
    change in its history, numbered and sent on like a machine's.
  - Edit together is a share with `edit: true`, named people and no files. Its guests join the
    owner's deck's room as listeners limited to one history (`Ear::Page { only }`), which is how
    the rest of the deck stays out of reach: the room refuses, whatever a page asks. It is
    switched on from the canvas's menu in the viewer; a machine's share sheet does not offer it
    yet.
  - A guest is checked against the share at every word it sends, and says where it is every ten
    seconds, so a stopped share ends its page within that time. Cutting it off at the moment of
    stopping would need the share's keeper to reach into rooms, and was left.
  - Who is here is a call (`presence.set`) the room passes on as `person.presence`, kept nowhere.
    It crosses pages only: machines keep presence of agents and their own pages, and joining the
    two is left to build.
  - `/api/who` answers `{ name }` or null with 200, for a share's page that wants to show who is
    signed in without an error in the console for someone who is not.
  - Left out and said so in section 13: forking in the browser, card parts that need building,
    files put in from a browser, cards' pictures on the cloud.
- **Agents float on the canvas, in an app of their own (spec 0.62, 2026-12-14).** The person: "I
  want agents to float on canvas, each avatar and circle shows its working progress, hover to
  inspect current working status, click to enter the chat composer for that agent"; "agents and
  composer should be its own built in app"; "the agents built in app and other composer apps can
  use the same agent kit". What was chosen while building it:
  - The shell's composer, conversation and bubbles are gone (`src/canvas/talk/`, `Bubbles.tsx`).
    The earlier entries here about the folded composer, its status line and the bubbles' glide
    describe code that no longer exists; what they decided about words (one line of status, a
    question answerable where it shows) carried over into the kit's chat and peek.
  - A layer is an iframe cut with `clip-path`, not a set of small frames: one page keeps one
    state and can animate a face across the screen, and the clip is what lets a press through.
    Since 2026-12-22 ZimmoCanvas's own layer is not cut where the only pointer is a mouse: the cut
    was a mask worked out again at every move of a face, at work or under the mouse. Unseen
    catchers over the solid boxes hand it the pointer (`src/canvas/desk/layer-cut.ts`).
    A blur behind glass does not reach through an iframe, so the layer's panels are nearly
    opaque, and their shadows are short enough to fit the margin of their solid box.
  - Which chat is open is in the workspace, so links and other screens open it; where faces
    stand is the Agents app's own state. The layer tells its own word apart from news by what was
    said: while its update is on its way it follows nothing, and for 400 ms after only its own
    word coming back is let pass.
  - Agents are listed in the order they were made, and two made in the same moment by their id:
    the core's list and the kit's agree, so faces do not swap places between two reads.
  - A question's answers are not yet in the conversation at the moment an agent turns to asking;
    the layer reads again a few times, 400 ms apart, before it shows the peek without them.
  - On a phone the faces are tucked whenever the screen turns narrow, whatever was kept, and a
    chat is a sheet that covers the page's tools (`layer.cover`).
  - A notification's banner moves left of the faces' row while the Agents layer shows.
  - Steering, sending a plan and forking were the person's alone. With the composer in an app
    they would have been refused, so a composer says `when: "now"` for typed words, and
    `assistant.send`, `assistant.drop` and `agent.fork` take an app.
  - With the layer switched off, the page opens a chat asked for by an app in the Agents app's
    window, and sets `composer.open` back to false so asking again is a change again.
  - Echo answers "draw …" by putting a note on the canvas through the deck's tools, so a check
    can watch a face go to its agent's work.
  - Not built from the drawing: dropping a canvas item on a face, and putting a story on the
    canvas from the chat.
- 2026-12-31: Several browser tabs on one deck (3.1, C.4). The canvas in front and the open chats
  are each tab's own (src/canvas/core/tab.ts); windows and cameras stay per canvas in the core.
  - The core still keeps one `desktop` and one `composer`, those of the tab used last, so agents and
    window.open without a desktop need no change. `composer.tab`, `at` and `front` say which tab,
    since when, and on which canvas. Not in localStorage: it reaches other tabs after the event does.
  - A claim and its desktop.show are two calls; `front` lets a tab turned to in between know the
    late one for what it is, and `at` settles two claims that cross.
- 2026-12-31: Chats are windows (3.5), not part of the agents' layer: `#app/agents?open=%23agent/<id>`. The
  person: "the chat panels should be just like normal apps, shouldn't live in a separate layer, also follow
  workspace open states". This undoes the layer's own window handling of 2026-12-15 (chats.ts, grips.ts).
  - src/canvas/core/chats.ts opens them; the layer only follows the windows (open-chats.ts). Escape no
    longer closes a chat, as it closes no other window; ⌘J and the face do.
  - `frontWindow` (what a message is about) is never a chat: else every message would be about its own chat.
  - A press inside an app's page now raises its window; before, only its title bar did.
  - `composer.open` is a request, taken back once the window is open. Chats left in the old lists
    (`shown`) become windows on the canvas in front, once.
- 2026-12-31: The feed (3.5), Pictures (3.25) and Code (3.26). feed.ts and shell.ts read the events and touch no
  page; feed-view.ts draws them. The narrator is not needed: the headline is the agent's own words.
  - Agents change files through the shell far more than through an edit tool (some 11,600 shell
    calls to 47 edits in one deck), so shell.ts reads commands: heredocs, sed -i, and the pairs of
    strings a Python or Node script hands to replace(). A script that works its texts out is not read.
  - `/outside` served only what a card's manifest lists. A picture an agent looked at in a temporary
    folder is served when the request names the event that names the file. SVG is not: opened by
    itself it could run a script of the deck's origin.
  - Files are served with `x-changed`, when the file last changed in milliseconds: Last-Modified
    has whole seconds, and browsers then guess how long to keep a file.
  - A chat keeps the newest 200 events; the feed reads earlier ones itself, 1,500 at a time.
  - `#agent/<id>?attach=<url>` puts a file with the message being written, as `?at=` shows a message.
  - Codex's own edits now carry their patch, cut as other results are; older ones show names only.
  - Pictures show at once and files are folded to one line, as asked: with lines of code open in every
    entry the feed was hard to read.
  - Pictures and Code are each one window. The feed puts what was pressed in the app's state as
    `ask` and opens its window (src/apps/shared/asked.ts); `?open=` still opens either on one file.
  - Code colours with CodeMirror's own parsers where there is one and @codemirror/legacy-modes for
    the rest. The lines marked are found by their words, not their numbers: the file may have moved on.
- 2027-01-01: Nothing dragged jumps or flickers (the person: "the drag and drop of canvas and drag and
  drop of windows are buggy, sometimes they snap and flicker in position").
  - Windows: bringing one to the front made the page read the workspace again, and the old place came
    back over the drag. What this page changes of a window is held (src/canvas/core/held.ts) until a
    workspace read after the core took it, and laid over every one that comes before.
  - Items in a row or a column are drawn under the pointer, not as a faint box, and glide to their
    place at the release (Canvas.shifts, Canvas.settle). The document still changes only then.
  - Tiles are painted a few frames after a change, while cards move at once. The page paints the part
    its own change reached until the worker says its tiles have caught up (notes `mark`, `caughtUp`).
  - Another's value for a field the person is dragging waits for the release (mirror.rs).
- 2027-01-01: Less memory (from a report on a tab of 2.8 GB beside a GPU process of 2.2 GB). Measured on a
  window of 1720 by 900 at two pixels to the pixel.
  - Chrome keeps some 95 MB of pictures for each full-size canvas element, two a stage, for as long as it
    has a context: hidden, made smaller or taken off the page, until its garbage is collected.
    `Engine.sleep` and `free` unconfigure them. Home's stage, always there, was one of these.
  - The cleaning after 4 still seconds is counted in frames, and a stage left mid-gesture draws none, so it
    kept everything: it cleans as it goes to sleep.
  - A picture of a card taken off the canvas was never let go of, nor one still on its way:
    `Engine.releasePicture`. The worker lets go of an image no item names.
  - The texture for coloured glyphs (16 MB, in every page device and worker) is made with the first emoji.
  - A chat keeps at most 600 events and goes back to 250, not while its older ones are being read.
  - Left as they were: the tile budget (it is only reached in a gesture, and given back after), the
    page's own copy of each image (a drag would begin without it), and minimized windows, which
    stay on the page since closing them would lose what is going on in them.
