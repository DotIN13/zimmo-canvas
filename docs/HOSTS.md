# Cards and apps on the page

How a card and an app are put on the page, what they are handed, and what the shell gives and is
told. The spec's sections are 8, 9 and 10, with C.2 and D.1 to D.9 in its appendix. This file says
how those are carried out in the code, and where the code had to choose.

## Where things are

```
src/bridge/
  face.ts             the bridge's contract (D.1): Bridge, BridgeDeps, BridgeControl, MakeBridge
  host-face.ts        the hosts' contract: HostDeps, CardManifest, Mounted, MountCard, MountApp
  bridge.ts           makeBridge: the ten members, and the page's hold on them
  state.ts            a card's or app's saved state in the page: one store for each URL
  outbox.ts           state changes that wait in IndexedDB while the core is out of reach
  report.ts           says what a card or app exposes, a little after it changes
  addresses.ts        where the core serves what a card or app names
  socket.ts           the WebSocket an app's page opens in a plain browser tab
  app.ts              what an app's page loads as /zimmo.js; built as a bundle of its own
  card.ts             mountCard: a card in a shadow root, and the refresh rules carried out
  refresh.ts          the refresh rules (D.9) as a machine with no page in it
  piece.ts            a card's index.html read as a piece
  card-addresses.ts   a card's addresses read against its own folder; where a link goes
  card.css            the base styles of every card, with the --b-* tokens Decks cards use
  old-card.ts         the old `card` object for Decks cards
  app-host.ts         mountApp: an app in a same-origin iframe
  chrome.ts, .css     what a host shows over a card or app: a failure, a starting word, the refresh mark
  styles.ts           one stylesheet shared by many shadow roots
  still.ts, .css      mountStill: a shared card that runs nothing, its picture and its cleaned page (B.10)
  testing.ts          a core, an outbox and a frame clock for the tests
src/stage/
  world.ts            the cards and apps of one canvas, placed as the engine says (C.2)
public/lib/           libraries cards import by name
```

## The bridge

`makeBridge(self, host, deps, state)` answers `{ bridge, control }`. The bridge has exactly the ten
members of D.1: self, view, signal, root (a card only), call, expose, on, frame, file, state. The
control is how the page tells it what changed and takes it down.

- **State.** `state.get` reads what the page holds and never waits. `state.set` and `state.delete`
  change the value at once and resolve when `deps.call("state.set" | "state.delete", …)` answers.
  Changes go one at a time in the order made. Two changes to one key that have not left yet travel
  as the later one.
- **One store for each URL.** Every bridge made for the same URL on a page (two placements of a
  card, or a placement and a window) shares one store. A change made through one shows in the
  others at once, and their `on("state")` listeners are told with the card itself as the caller.
- **Out of reach.** When a call rejects with code `"offline"`, every change not yet sent is written
  to IndexedDB (database `zimmo-state-outbox`) and tried again after 1 s, then 2, 4 and so on up to
  30 s. It is also tried the moment any call of any bridge gets through, and when the page calls
  `retryWaitingState()` from bridge.ts, which a shell should do when its WebSocket is back. The
  promise `set` gave stays open until the change lands. Changes left by an earlier visit are shown
  and sent first by the next bridge made for that URL. Where two pages of a deck are open, only one
  of them (the holder of a Web Lock) reads what was left, so nothing is sent twice.
- **Refused.** A change the core refuses for any other reason is taken back: the key returns to
  what it held, every bridge of the URL is told with `{ kind: "core" }` as the caller, and the
  promise rejects with the core's error.
- **A change from elsewhere.** `control.stateChanged(keys, state, caller)` takes each named key
  from the state given. A key with a change of this page still on its way is left alone, since the
  page's value is the newer one and its own echo follows. Keys whose value did not differ tell
  nobody, so the echo of a card's own change is silent.
- **View.** `control.setView(patch)` changes `bridge.view` in place and calls the `"view"`
  listeners once with the keys that changed.
- **Frames.** `frame(draw)` runs once for each animation frame while `view.awake`, with one frame
  request for all of a bridge's loops and none while it is asleep. A loop that throws is stopped.
- **Expose.** `expose(what)` takes the title, the computed values and the controls. A control's
  argument given as a list of words becomes `{ type: "choice", values }`. `control.runControl`
  fills defaults, checks each argument against its kind, and rejects with `not-found`, `bad-args`
  or `control-failed`. `control.exposure()` is the whole of it as plain JSON.
- **Taking it down.** `control.dispose()` aborts `signal` and stops every listener and loop. A
  card may still call and save from its abort listener.

Two things the card host needs are not in face.ts. A host may pass `exposureChanged()` and
`stateUnheard(keys, caller)` in the `host` argument (`BridgeHost` in bridge.ts): the first is
called whenever what is exposed may have changed, the second when someone else changed the state
of a card that has never listened for state.

## How a card is mounted

`mountCard(element, url, deps)` puts this in the element and answers a `Mounted`:

```
div.zimmo-card             a frame the size of the element
  div.zimmo-card-host      one for each start of the card; its open shadow root holds the card
  div.zimmo-host-chrome    only while a failure or a waiting refresh is shown
```

A start goes like this:

1. `deps.card(url)` gives the manifest, the saved state and the version. `index.html` is fetched
   from `deps.fileUrl(url, "index.html")` with `?version=<version>`.
2. The HTML is parsed in a template, where nothing runs. `<title>` becomes the title it exposes
   unless it exposes one itself. `<meta name="card">` is read as JSON and only its `bg` ("grid" or
   "dots") is used. `<title>`, `<meta>`, `<base>` and links that are not stylesheets are taken out.
3. Every address of something to load is made whole against the card's folder: `src`, `srcset`,
   `poster`, `data`, the `href` of a stylesheet link, of an SVG `use` or `image` and of a link with
   `download`, `url()` and `@import` in a `<style>` or a `style` attribute, and the same inside a
   `<template>`. `#asset/…` and `file:///…` go through `deps.fileUrl`. The card's own stylesheets
   get `?version=<version>`. A link's `href` stays as written.
4. `<script type="module">` blocks are taken out and listed. The nth inline one is imported from
   `index.html.m<n>.js?version=<version>` beside the card; one with `src` from its own address with
   the version. A script that holds data (`application/json` and the like) stays in the card.
   Scripts that are not modules do not run, and the console says how many were left out.
5. Every module is imported before anything changes on screen. A bare name such as `d3` is
   resolved by the page's import map.
6. A new host element gets a shadow root with, in this order: a small style that names the layer
   `zimmo` first, the card's content inside `div.card-body.card-page`, and one adopted stylesheet
   shared by every card, holding `src/look/tokens.css` and `card.css` inside `@layer zimmo`. Rules
   in a layer lose to rules outside any layer, so any rule a card writes wins whatever its
   specificity, and a card's `:host { --z-accent: … }` overrides the token.
7. The bridge is made with the state (loaded before any code runs), then each module's default
   export is called in order with it and awaited. What a module answers, if it is a function, is
   called when the card is taken down. A start that is still going after 8 s counts as started.
8. `deps.started(url, version, true)` is called and `Mounted.started` resolves.

Inside a card:

- A press on a link calls `deps.open(href, url)` and never moves the page. A deck URL goes as
  written; a link to another card's folder (`../sales/index.html`) goes as `#card/sales`; any
  other goes as a whole address. A plain `#section` and a `javascript:` link open nothing. A link
  with `download` is left to the browser.
- A form that is sent does not send the page anywhere.
- `@font-face` rules a card writes are also said once in the page, since a browser ignores them
  inside a shadow root. They stay for the life of the page.
- `data-theme` on the host follows the view, which is what the tokens read. `data-asleep` is set
  while the card is not awake and pauses its CSS animations.
- What it exposes is reported through `deps.exposed(url, exposure)` after it starts and whenever
  its state, a computed value, its title or its controls change: at most one report every 100 ms,
  and none when nothing differs from the last.

## Refreshing a card (D.9), as implemented

`refresh.ts` decides and `card.ts` carries out. The wait and the typing rule are read from
`rules/devices.json` (`refresh.settle`, `refresh.typingHold`).

| What happened | What the card does |
|---|---|
| `Mounted.refresh(version)`: a code part changed | Starts again 150 ms after the last change: the signal aborts, the module runs again with a new bridge, with the state as it was (changes still on their way included) |
| `Mounted.restyle(version)`: only css parts changed | 150 ms after the last change each of the card's own stylesheet links is loaded again at the version, and the one before goes when the new one has arrived. Nothing starts again. `@import`s of its own parts in a `<style>` are loaded again too |
| Many changes | One refresh or restyle after the last. A restyle beside a refresh is a refresh |
| The person is typing in the card when the wait runs out | The refresh waits and a small "Refresh" mark shows in the card's corner. It happens when focus leaves the field for anything that is not another field of the card, or when the mark is pressed. A restyle does not wait |
| New code fails to start | The error shows over what the last good start drew, with "Go back one version" (`deps.goBack`) and "Tell the agent" (`deps.tellAgent`), and `deps.started(url, version, false, error)` is called. The last good start is stopped; its drawing stays, inert, until a later start succeeds |
| Someone else changes the state of a card that never listened for state | Refreshes by the same rules, at the version it has |
| Its own change of state, or one it listens for | No refresh |

"Typing" means focus in a text field, a text area, a select or editable content. "Fails to start"
means index.html could not be read, a module would not import, or a default export threw or
rejected. `World.cardChanged(url, files, version)` picks between refresh and restyle: a restyle
when every changed file ends in `.css`, a refresh otherwise.

## Old Decks cards

A module is called with one object that is the bridge and also carries the members a Decks card
expects (`old-card.ts`), so an old card runs unchanged and a new card never touches them.

| Old member | Here |
|---|---|
| `card.root`, `card.signal`, `card.file(name)`, `card.frame(draw)` | the bridge's own |
| `card.url` | the whole address of the card's index.html |
| `card.path` | `cards/<name>/index.html` |
| `card.theme`, `card.size` (`{ w, h }`), `card.active`, `card.awake` | read from `view` |
| `card.on("theme" \| "size" \| "active" \| "awake", fn)` | heard from the view's changes; `on("view")` and `on("state")` work beside them |
| `card.document` | the root dressed as a document: `body` is the card's own element, searches look in the card |
| `card.elements` | the page's `customElements` |
| `card.store` | strings in this browser's localStorage under `zimmo.card:<name>:<key>`, or on the page when storage is refused |
| what the default export answers | called when the card is taken down |

`card.store` is kept in localStorage and not in the card's state, on purpose: state is shared
with every device, kept in history and told to the card's last editor, which would wake an agent
each time an old card remembered a folded panel.

`card.decks.<group>.<verb>(…)` is done with `call` where the API has a call of the same meaning:

| Old verb | Call |
|---|---|
| `agent.list()`, `agent.get(nameOrId)` | `agent.list` |
| `agent.send(nameOrId, { task, cards })` | `agent.send { agent, message, subject, attachments }`, the cards as URLs; answers `{ delivered: true, turn }` |
| `canvas.list()`, `canvas.create(title)` | `canvas.list`, `canvas.create` |
| `card.list()`, `card.get(path)` | `card.list`, `card.read` |
| `file.read(path)`, `file.write(path, text)`, `file.url(name)` | `file.read` (with `text` beside `content`), `file.write`, `bridge.file` |
| `view.goto(canvas)`, `view.open(what, { kind })` | `desktop.show`, `window.open` |
| `apps.list()`, `apps.restart(name)`, `apps.logs(name, { tail })` | `app.list`, `app.restart`, `app.logs` |
| `now()` | answered in the page |

Every other verb rejects with `card.decks.<verb>: ZimmoCanvas has no call of this meaning for a
Decks card.` Among them are `here()`, the canvas verbs that took the card's own canvas for granted
(`canvas.read`, `insert`, `update`, `fit`, `screenshot`), `view.camera`, `view.focus`, `web.*` and
`studio.*`.

Not covered, and so different from Decks:

- Paths. `file.read` and `file.write` pass the path on as it is, and a Decks path under
  `canvases/<canvas>/cards/…` is not where the file is now.
- `[data-md]`, `[data-mermaid]`, maths and coloured code are not drawn by the host. The `hljs-*`
  colours are in card.css for a card that colours its own code.
- The embed, live document and shared browser parts of Decks's card.css and card.js.
- A registry of custom elements for each card.
- Cards from someone else's canvas are not cleaned: every card's scripts run.
- Scripts that are not modules. Decks ran them as modules; here they are left out and counted.
- The `<body>` tag's own attributes are not carried to the card's element.

## Apps

`mountApp(element, url, deps, how?)` puts an iframe on the app's address (`deps.fileUrl(url,
"index.html")` without the file's name, so `/app/<name>/`). `how.page` names another of the app's
pages to show; `how.layer` makes it a layer (below).

- `deps.app(url)` says what it is. A static app loads at once. A server app that is not running
  shows "Starting <title>", is woken by one request to its address, and the core is asked again
  after 0.3 s, then a little less often up to every 2 s, until it runs or has failed. After 60 s
  it is given up on. A failure shows the error and a "Restart" button, which calls
  `app.restart { app }` and begins again.
- Its state is read before its page loads, from `exposure.read` (the `state` in it), else from
  `state.read`.
- The bridge is set on the iframe's window twice over, whichever comes first: when the page's
  `/zimmo.js` sends a `zimmo-wanted` event to the iframe element, which happens before any of the
  app's own code runs, and when the iframe has loaded, for a page that never loaded `/zimmo.js`.
- Each page the iframe shows gets a bridge of its own, started with the state as it was; the
  bridge of the page before is taken down.
- **Open here** (D.10): an app asks to be opened on another URL, or on nothing, where it is, with
  a `zimmo-open-here` event (detail `{ open }`) on its iframe element, which bubbles. On a canvas
  the stage takes it (`Stage.tsx`) and sets the item's `url` to the new instance with the editor's
  `set` command, one change to undo; the world then mounts the new instance. In a window
  `Windows.tsx` takes it, opens a window on the new instance at the same place and size, and closes
  the old one. Nothing takes it in a plain tab, and the app does what it chose instead
  (`openHere(zimmo, open, otherwise)` in `src/apps/shared/app.ts`).
- `Mounted.refresh` loads the app again; the shell can call it when `app.changed` says so.
  `Mounted.restyle` does nothing.
- An app takes no pointer while the camera moves because the world turns the pointer off on the
  element that holds it. `mountApp` used alone, in a window, is not concerned.

`/zimmo.js` (`app.ts`): inside the canvas it defines `window.zimmo` so that the bridge lands when
the page sets it, asks for it at once, and sets `zimmo.ready`. Until the bridge is there
`window.zimmo` is only `{ ready }`. In a plain browser tab it opens its own WebSocket to `/ws`,
reads the app's state, makes the same bridge, and then: the tab's size, the system's theme and
whether the tab is in front are the view; `state.changed` and `control.request` events for the
app are passed on and answered with `control.done`; what it exposes goes out as
`exposure.report`; when the socket comes back, waiting state changes are sent. `socket.ts` sends
calls left unanswered again after a reconnect, by the same id, unless they are older than 55 s.

## The world (C.2)

`createWorld(layer, deps)` in `src/stage/world.ts`. The engine decides which hosts are
mounted, awake and active; the world carries it out.

```
world.setHosts(entries)    Map<number, { id, kind, url }>, when the set of hosts changes
                           (hostEntries(engine.hostInfo()) makes it)
world.place(table)         every frame, with engine.hosts(): 12 numbers for each host
world.setMode(mode)        browse: cards and apps take the pointer. edit: none do
world.letIn(id)            in edit mode the item with this id takes the pointer; null ends it
world.setMoving(moving)    while true, apps take no pointer
world.setTheme(theme)
world.cardChanged(url, files, version)
world.stateChanged(url, keys, state, caller)
world.runControl(url, name, args, report)
world.holdsFocus()         true while the person types in a card or app here
world.destroy()
```

- Each host is a `div.zimmo-host` in the layer at `left: 0; top: 0` with `transform-origin: 0 0`,
  moved by `matrix(a, b, c, d, tx, ty)`, sized by the row's width and height, ordered by its
  zIndex.
- A host is mounted when its state leaves 0 and taken down when it returns to 0, when it is no
  longer in the table, or when `setHosts` no longer lists it under the same URL.
- State 1 hides the element and sets `awake: false`; 2 shows it with `awake: true`; 3 adds
  `active: true`.
- `place` allocates nothing. It keeps each host's last row and writes a style, or calls
  `setView`, only for a number that changed.
- While the camera moves, hosts get `will-change: transform` in the browsers for which
  `rules/devices.json` (`layers`) says moving layers is good, and lose it at rest.

## What the shell must provide

`HostDeps` (host-face.ts), which holds `BridgeDeps` (face.ts):

| Dep | What it must do |
|---|---|
| `call(name, args, caller)` | Makes the call over the WebSocket with the caller given. While the socket is down it must reject with `{ code: "offline" }` and not queue the call itself |
| `fileUrl(self, name)` | Where the core serves a name. `fileAddress` in `src/bridge/addresses.ts` does this and can be used as it is |
| `theme()` | The theme now |
| `hear(names, fn, about?)` | Passes the core's events on by name as they come, and with `about` what only watchers of that URL are told. `hearOn(socket)` in `src/bridge/socket.ts` does this. Left out, a card or app hears nothing |
| `desk` | `{ now(), on(fn) }`: what is in front of the person (the canvas, its camera, the selection, the window in front), and a way to be told when it changes, at most once a frame. Left out where there is no canvas |
| `card(url)` | `{ manifest, state, version }`, read fresh each time: it is asked at every start |
| `app(url)` | The app as the core lists it, read fresh each time |
| `open(href, from)` | Opens a deck URL, a card or a web address |
| `exposed(url, exposure)` | Passes it to the core (`exposure.report`) |
| `started(url, version, ok, error?)` | Passes it to the core (`card.started`) |
| `goBack(url)`, `tellAgent(url, error)` | The two ways out of a failed start |

A card on a canvas says how tall its contents are whenever its box is another height (`src/bridge/fit.ts`,
through `Mounted.onContents`). The world passes it, with the item, to whoever made it; a machine's holder
sends it on as `card.measured`, and the core makes the box as tall when the card grows (D.3).

And the shell passes these on:

- `card.changed` to `world.cardChanged`, and to `Mounted.refresh` or `restyle` (by `needOf(files)`
  in refresh.ts) for a card in a window.
- `state.changed` to `world.stateChanged` and to `Mounted.stateChanged` for a window. It is safe
  to pass it to every mounting of the URL.
- `control.request` to `world.runControl` or a window's `Mounted.runControl`, answering with
  `control.done`.
- Its theme to `world.setTheme` and `Mounted.setView({ theme })`.
- For a window: `setView({ width, height, active, awake })`.
- `retryWaitingState()` when the socket is back.

## The import map

Cards import shared libraries by bare name, so the page must hold this import map before any card
is mounted. Only d3 is in this repository; the other three are what Decks cards already import,
from the addresses Decks uses.

```html
<script type="importmap">
{ "imports": {
    "d3": "/lib/d3.mjs",
    "three": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/",
    "gsap": "https://cdn.jsdelivr.net/npm/gsap@3.15.0/+esm",
    "chart.js": "https://cdn.jsdelivr.net/npm/chart.js@4.5.1/+esm"
} }
</script>
```

`/lib/d3.mjs` is `public/lib/d3.mjs` wherever the page's build serves `public/` (under `/shell/`
if that is where the page lives). Vendored in `public/lib`:

| File | What | Licence |
|---|---|---|
| `d3.mjs` | d3 7.9.0 as one ES module, 283 KB, copied from Decks | ISC |

three, gsap and chart.js are not vendored: Decks has no single file of them.

## What it costs

- A card at rest: one frame element, one host element with a shadow root, one small style
  element, two listeners on its root (presses on links, forms sent) and one observer of its
  size. No timer, no frame. Its stylesheet is one object shared by every card.
- A sleeping card runs nothing: its frame loops are stopped and its CSS animations paused.
- Everything a start made goes when it ends: its bridge, its listeners on the root (they are tied
  to the bridge's signal), its host element.
- What stays for the life of the page: the browser's own module cache, which keeps every version
  of a card's modules it has imported, and the `@font-face` rules cards declared.

## Known limits

- A module's own relative imports (`import "./chart.js"`) carry no version, so the browser gives
  the copy it imported first until the page is loaded again. The core could add the version to
  relative imports in the modules it serves.
- Rotation is whatever the engine's matrix says. Corners are the item's: the engine's host info
  gives each host its `radii` (the item's `cornerRadius`, 12 when it sets none), and the world sets
  them as the element's `border-radius` in canvas units, so they match the frame the engine draws.
- A host in state 2 is shown as soon as the engine says so, even while the card is still loading.
  `Mounted.started` says when it has drawn, if the engine wants to keep its picture until then.
- In two browser tabs of one app, a `control.request` is run by both.
- The IndexedDB outbox is tested against a small stand-in, not a real IndexedDB, in the unit
  tests; it was seen working in Chrome.

## An app's layer (D.16)

An app whose app.json names a `layer` page may draw over the canvas and the windows. The shell
mounts it with `mountApp(host, url, deps, { page, layer: { solid, cover } })`
(`src/canvas/desk/Layers.tsx`): an iframe as large as the screen with a see-through background,
whose bridge has `zimmo.layer`.

- `layer.solid(boxes)` reaches the shell as `how.layer.solid`. The shell keeps only real boxes
  (`solidBoxes` in `src/bridge/layers.ts`) and cuts the iframe's holder to them with a CSS
  `clip-path` (`clipOf`). A clip path limits what is pressed as well as what is drawn, so outside
  the boxes the pointer reaches the canvas and the windows. With no boxes the holder is cut to
  nothing.
- `layer.cover(on)` sets `data-cover` on the holder, which the shell's style lifts over its own
  floating controls.
- Which layers are mounted is `layersShown(apps, settings.layers)`: the person's switches, else
  ZimmoCanvas's own apps only, at most four. The page keeps what is mounted in
  `src/canvas/core/layers.ts`, and `runLayer(app, control, args)` runs a control a layer exposes,
  as the person. What a layer exposes is not reported to the core: `exposed` is a no-op for it, so
  the core goes on hearing of the app's window alone.
- Keys: on each load of the layer's page the shell listens for `keydown` in it and hands on, as
  an event on its own window, the few keys that work from anywhere, when the layer took none of
  them (`reachesPage` in Layers.tsx).
- `state.changed` for the app goes to the layer as to a window, and `app.changed` loads it again.
- An app in a layer finds its solid boxes with `keepSolid` (`src/apps/shared/solid.ts`, exported
  from zimmo/kit): every `[data-solid]` element, measured again as the page changes.

## Layers of the stage

Bottom to top, as C.2 has them: the engine's drawing canvas, the cards' and apps' layer, the engine's
overlays canvas (outlines, handles, guides, agents at work), and the field a text is typed in. The
stage is a stacking context of its own (`isolation: isolate`), so a host's `zIndex` (its place among
the canvas's hosts, in paint order) orders it among the other hosts and never lifts it over the
overlays or over the shell's controls and windows.

A drawn item that comes after a card in paint order and overlaps it would be hidden by the card's
page, which sits above the drawing. So the engine paints such items again on the overlays canvas,
above the cards, cut to each live card's box, and on the drawing canvas over each card's picture.
The card stays live under them: the overlays canvas takes no pointer, so the card's buttons and text
still work there in browse mode, and in edit mode the engine picks by paint order as it always does.
Other cards and apps, groups, and frames with no fill or outline do not cover.
