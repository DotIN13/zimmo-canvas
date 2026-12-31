---
name: app-authoring
description: How to write a ZimmoCanvas app - a tool used again and again, in a window or on a canvas, with its own data and, when needed, its own server - static and server apps, app.json, building it responsive, the bridge in a page, calls from a server. Read before you make or change an app.
---

# Writing an app

An app is a tool used again and again: its own page in a window or on a canvas, with its own data
and, when it needs one, its own server. Make a card instead when the answer is something to read or
look at once. Read beside this:

- The **bridge** skill (`.zc/skills/bridge/SKILL.md`): the bridge an app is handed, every member, and app.json.
- The **api** skill (`.zc/skills/api/SKILL.md`): every call `zimmo.call` can make.
- The **canvas-items** skill (`.zc/skills/canvas-items/SKILL.md`): the canvas items, for placing the app.

## Make it

1. Make a folder `apps/<name>/` in the deck with `index.html` and an `app.json`:

   ```json
   { "title": "Reading list", "kind": "static", "icon": "book-open", "color": "#0891b2", "window": { "width": 720, "height": 560 } }
   ```

2. Open it: `window_open { url: "#app/<name>" }` puts it in a window on the desktop in front.
   Or place it on a canvas: `canvas_insert { canvas, item: { type: "browser", url: "#app/<name>", x, y, width, height } }`.
3. Look at it with `picture_get { url: "#item/<canvas>/<id>", width }` once it is placed, or open
   `/app/<name>/` in a browser to try it alone.

The core lists every folder in `apps/` as an app (`app_list`); one with no app.json is a static page
named after its folder.

## A static app

Its files are served at `/app/<name>/`. Write it in TypeScript or JSX if you like: a `.ts`,
`.tsx` or `.jsx` file is compiled to JavaScript as the core serves it (types taken out, nothing
checked), with no step to run. Import your own files by their whole name (`./rows.ts`).

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Reading list</title>
  <script src="/zimmo.js"></script>
  <link rel="stylesheet" href="/zimmo/kit.css" />
  <link rel="stylesheet" href="app.css" />
</head>
<body>
  <div id="app"></div>
  <script type="module" src="main.ts"></script>
</body>
</html>
```

```ts
// main.ts
import { start, h, fill, button, icon } from "zimmo/kit";

const zimmo = await start("reading-list");          // the app's folder name
const root = document.getElementById("app")!;
const books = (): string[] => (zimmo.state.get("books") as string[] | undefined) ?? [];
const draw = () => fill(root,
  h("header", { class: "a-top" }, h("span", { class: "a-mark" }, icon("book-open", 15)), h("h1", null, "Reading list")),
  h("main", { class: "a-page" }, ...books().map((title) => h("div", { class: "a-item" }, title)),
    button("Add one", () => zimmo.state.set("books", [...books(), "A book"]), { icon: "plus", primary: true })),
);
draw();
zimmo.on("state", draw);
```

- Load `/zimmo.js` with a plain script tag before your own code. `window.zimmo` is then the bridge,
  the same one a card gets, without `root`: the app has its own document.
- **Use the kit.** `/zimmo/kit.css` is the shell's look: its tokens, the `z-` controls (z-button,
  z-choice, z-input, z-chip, z-switch, z-menu...) and the apps' `a-` frame (a-top, a-mark, a-split,
  a-side, a-page, a-item, a-fields, a-veil, a-ask, a-empty). `zimmo/kit` is the built-in apps' own
  code: `start(name)` waits for the bridge, keeps `data-theme` in step and gives the page the
  app's colour (app.json `color`) or the accent the person chose; `h`, `icon` (a lucide name),
  `button`, `choice`, `askFirst`, `notice`, `glideList` and the rest are listed in the **bridge**
  skill. Every app page the core serves has an import map, so the bare name works in any module.
  Write your own styles only for what is the app's own, on the kit's `--z-` and `--a-` tokens.
- `root` in app.json serves a folder inside the app's own instead.

## Talking to agents from the app

`zimmo/agents` is the agent kit: the parts ZimmoCanvas's own chat is made of, for an app that wants
a composer of its own (ask about what is open, review this, explain that). Link
`/zimmo/agents.css` beside `kit.css`.

```ts
import { agentsOf, chat } from "zimmo/agents";

const agents = agentsOf(zimmo);            // the deck's agents, kept live
await agents.ready;
const panel = chat(zimmo, agents, {
	agent: agents.all()[0].id,
	about: () => [{ url: zimmo.instance.url, label: "This report" }],   // what a message is about
	marked: () => String(getSelection()),                                // goes under it as a quote
	open: (url) => zimmo.call("window.open", { url }),                   // a link pressed in a reply
	progress: () => zimmo.call("window.open", { url: "#app/progress" }),
	settings: () => zimmo.call("window.open", { url: "#app/agents" }),
	usage: () => zimmo.call("window.open", { url: "#app/settings" }),
});
document.querySelector("#ask").append(panel.element);
```

- One agent has one conversation: what is said in the app shows in the agent's chat on the
  canvas too, marked with the app it came from.
- Take less when less is wanted: `agentFace` and `ringOf` for a face that shows how its task
  stands, `talkWith(zimmo, id)` for the conversation as data, `composer` or `conversation` alone.
  The **bridge** skill lists every export.
- To only open the person's chat with an agent, make no composer: follow its URL,
  `zimmo.call("workspace.update", { set: { composer: { agent: "#agent/<id>", open: true } } })`.

## Drawing over the canvas: a layer

An app may also show a page over the canvas and its windows, for something that should float
there (as the agents' faces do). Name the page in app.json, `"layer": "layer.html"`. It shows only
once the person switches the app on in Settings, On the canvas: say so when you make one.

```ts
import { start, keepSolid } from "zimmo/kit";

const zimmo = await start("notes");
keepSolid(zimmo);                         // every [data-solid] element is where the layer is solid
zimmo.on("desk", (desk) => place(desk));  // the canvas in front, its camera, the selection
```

- The page is as large as the screen and see-through. It is drawn, and takes the pointer, only
  inside its solid boxes: mark each floating piece `data-solid` (`data-solid="12"` leaves 12 px
  round it for a shadow). Everything else stays the canvas's. Keep the pieces small and few.
- `zimmo.desk` says what is in front. A canvas point `p` is on the screen at
  `(p - desk.camera) * desk.camera.zoom`, so a piece can stand beside an item and follow it.
- The layer and the app's window are two pages of one app: they share `zimmo.state`.
- Give the body no background, and draw panels nearly opaque: a blur does not reach the canvas
  behind another page.

## A build command

For an app with its own toolchain (npm packages, a bundler, a framework), app.json names a build:

```json
{ "title": "Charts", "kind": "static", "install": "npm install",
  "build": { "run": "npm run build", "out": "dist", "watch": ["src", "package.json"] } }
```

- It runs after install, before the app is first opened, and again when a watched file changes
  (the whole folder less `out` and node_modules, when `watch` is left out). What it writes to
  `out` is served, unless `root` says otherwise. `app_build { app }` builds now and answers how
  it went; its output goes to the app's log (`app_logs`).
- While it builds the app is listed as building; when it fails, failed with the log's last lines,
  and the last good build stays served under the error. You are told when a build of an app you
  edited fails.
- Most apps need none of this: TypeScript and JSX are compiled as they are served.

## A still picture

Only 6 apps run at once on a canvas. Put a `still.jpg` beside the app's index.html, in the shape of
its box: the canvas shows it while the app is not running. Without one the box is white with the
app's title.

## A server app

For an app that needs a process of its own: a database, files outside the deck, a long job, an
outside service.

```json
{ "title": "Feeds", "kind": "server", "install": "npm install", "start": "node server.mjs", "idleMinutes": 10 }
```

- `start` is run in the app's folder when it is first opened, after `install` has run once (and
  after its first good build, when it has one). It must listen on `127.0.0.1` at the port in
  `PORT`. The core passes every request for `/app/<name>/…` on to it, so its pages load
  `/zimmo.js` and get the bridge just as a static app's do.
- **`serve`** names its folder of page files (`"serve": "public"`): the core serves those itself,
  compiling TypeScript and adding the import map, and passes only the rest (its `/api/…`, its
  WebSocket) to the process. Its page then shows while the process starts. Fetch the server with
  addresses relative to the page (`fetch("api/rows")`).
- It is stopped after `idleMinutes` unused and started again when next opened. Keep what matters on
  disk or in the bridge's state, not in memory.
- To make calls from the server itself, connect to the core's WebSocket at `ZIMMO_WS` with
  `?key=` and the value of `ZIMMO_KEY` (or send it as an `x-zimmo-key` header); calls on that
  socket are made as the app. Send `{ "type": "hello", "version": 1, "session": "<any id>" }`,
  then `{ "type": "call", "id": "c1", "name": "canvas.list", "args": {} }` for any call in
  the **api** skill, and read `{ "type": "answer", "id": "c1", "ok": true, "value": … }`. Use a
  new id for every call: an id is kept for a minute so a call sent twice runs once.
- Its output goes to a log the person can read; `app_restart { app }` stops and starts it.

## Built to be responsive

An app must work at every size it is shown at: a window the person resizes down to 280 by 180,
a window filling the screen, a box on a canvas, a phone (where its window fills the screen and is
operated by touch), and a plain browser tab. app.json's `window` is only its first size.

- Put `<meta name="viewport" content="width=device-width, initial-scale=1">` in its page.
- Lay out with flex and grid that wrap; widths in `%`, `fr` or `min()`; no fixed pixel width on the
  page. Below about 600 px wide, side panels go below or behind a tab, tables become lists, and
  toolbars wrap or fold into a menu.
- Use `@media (width < 600px)` for the page as a whole (an app's page is its own document, so the
  media queries read its frame), and `@container` for parts that are placed in panels of their own.
- Scale type with `clamp()`, keep it 14 px or larger, and keep buttons at least 40 px tall for
  touch. Nothing that only works on hover.
- Redraw charts and canvases on `zimmo.on("view", …)` when the size changes.
- Check it narrow and wide: apps have no picture, so open `/app/<name>/` in a browser and narrow the
  window, or ask the person to look at it in a small window.

## Behave well

- **State** (`zimmo.state`) is for what the person chose and would miss: it is kept in the app's
  history and seen by agents. Bigger data belongs in files (`file_write`, `file_read`) or a server
  app's own store.
- **Listen** with `zimmo.on("state", …)`: an agent, another window or another device may change it.
- **Asleep**: when `zimmo.view.awake` is false the app is out of sight; stop clocks and polling.
  Animate with `zimmo.frame(draw)`, which pauses by itself.
- **Expose** what others may read or do with `zimmo.expose({ computed, controls })`, as a card does:
  it then shows in the Inspector and agents can run its controls (`control_run`).
- Ask before anything that cannot be undone, in the app's own page, never with the browser's
  `confirm`.
