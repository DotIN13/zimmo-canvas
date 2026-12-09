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

Its files are served as they are, at `/app/<name>/`.

```html
<!doctype html>
<html data-theme="light">
<head>
  <meta charset="utf-8" />
  <title>Reading list</title>
  <script src="/zimmo.js"></script>
  <link rel="stylesheet" href="app.css" />
</head>
<body>
  <ul id="books"></ul>
  <form id="add"><input name="title" placeholder="A book" /> <button>Add</button></form>
  <script type="module">
    await zimmo.ready;
    const theme = (view) => (document.documentElement.dataset.theme = view.theme);
    theme(zimmo.view);
    zimmo.on("view", theme);

    const list = document.getElementById("books");
    const show = () => list.replaceChildren(...(zimmo.state.get("books") ?? []).map((title) => Object.assign(document.createElement("li"), { textContent: title })));
    show();
    zimmo.on("state", show);
    document.getElementById("add").addEventListener("submit", (event) => {
      event.preventDefault();
      const title = new FormData(event.target).get("title").trim();
      if (title) zimmo.state.set("books", [...(zimmo.state.get("books") ?? []), title]);
      event.target.reset();
    });
  </script>
</body>
</html>
```

- Load `/zimmo.js` with a plain script tag, before your own code, then `await zimmo.ready`.
  `window.zimmo` is then the bridge, the same one a card gets, without `root`: the app has its own
  document.
- Keep `data-theme` in step with `zimmo.view.theme`, and style both themes yourself. The shell's
  kit is not served to your own apps: bring your own stylesheet.
- `root` in app.json serves a folder inside the app's own instead (`"root": "dist"` for a built app).

## A server app

For an app that needs a process of its own: a database, files outside the deck, a long job, an
outside service.

```json
{ "title": "Feeds", "kind": "server", "install": "npm install", "start": "node server.mjs", "idleMinutes": 10 }
```

- `start` is run in the app's folder when it is first opened, after `install` has run once. It
  must listen on `127.0.0.1` at the port in `PORT`. The core passes every request for
  `/app/<name>/…` on to it, so its pages load `/zimmo.js` and get the bridge just as a static app's do.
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
