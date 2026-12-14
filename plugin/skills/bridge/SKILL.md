---
name: bridge
description: The bridge every card and app is handed (self, view, signal, root, call, expose, on, frame, file, state), the shapes it uses, and the card.json and app.json manifests. Read with card-authoring or app-authoring when writing their code.
---

# The bridge

Generated from `api/bridge.schema.json` by `tools/gen-api.mjs`. Do not edit: change the schema and run the tool.

The bridge: the one object every card and app gets from ZimmoCanvas, and the manifests that say what a card or an app is. A card's module and an app's page reach the deck only through it. tools/gen-api.mjs writes the bridge skill (plugin/skills/bridge) from this file, and checks that the bridge's members here are exactly those of src/bridge/face.ts and that every manifest field is one the core reads.

## How a card gets it

A card's index.html runs in a shadow root on the canvas. Each <script type="module"> exports a default function, called with the bridge once the card's state is loaded. A function it returns is called when the card is taken down. Scripts that are not modules do not run.

```html
<script type="module">
  export default function (zimmo) {
    const count = zimmo.root.querySelector("#count");
    const show = () => (count.textContent = String(zimmo.state.get("count") ?? 0));
    show();
    zimmo.root.querySelector("button").addEventListener("click", () => zimmo.state.set("count", (zimmo.state.get("count") ?? 0) + 1).then(show), { signal: zimmo.signal });
    zimmo.on("state", show);
  }
</script>
```

## How an app gets it

An app is a page in its own frame. It loads /zimmo.js with a plain script tag before its own code; window.zimmo is the bridge once window.zimmo.ready has resolved. In a plain browser tab /zimmo.js opens its own connection and gives the same bridge.

```html
<script src="/zimmo.js"></script>
<script type="module">
  await zimmo.ready;
  document.documentElement.dataset.theme = zimmo.view.theme;
  zimmo.on("view", (view) => (document.documentElement.dataset.theme = view.theme));
  const canvases = await zimmo.call("canvas.list", {});
</script>
```

## Its members

| Member | Value | What it does |
|---|---|---|
| `self` | Url | Who it is: "#card/pricing" or "#app/notes". Calls it makes are made as this. |
| `view` | View | How it is shown right now; kept current. |
| `signal` | AbortSignal | Aborted when it is taken down: pass it to addEventListener and fetch so they end with it. |
| `root` | ShadowRoot | A card only: its place in the page. Query its elements here, never on document. An app has a document of its own. |
| `call` | (name, args) => Promise<answer> | Any call of the API (the api skill), made as this card or app. Rejects with { code, message }. |
| `expose` | (what: Exposed) => Exposure | Says what it offers beyond its saved state: a title, values worked out from its state, controls the inspector and agents can run. |
| `on` | ("view" \| "state" \| "instance" \| "open", listener) => stop | on("view", (view, changed) => …) when it is resized, rethemed, selected or put to sleep; on("state", (keys, caller) => …) when its state changed in another placement, on another device, or by an agent. A card that never listens for state is restarted instead. on("instance", (keys, caller) => …) when the state of what it is opened on changed in another page showing it, or by an agent (D.12); opened on nothing, it hears what "state" hears. on("open", (version, caller) => …) when what it is opened on changed: a file written by another page, an agent or another program (D.10); read it again. The answer stops listening. |
| `frame` | (draw: (time) => void) => stop | A drawing loop that runs only while awake, paused when it is out of sight. Use it for every animation instead of requestAnimationFrame. |
| `file` | (name) => string | An address the page can load: one of its own files ("data.json"), an #asset/<project>/<path>, or a file outside the deck its manifest lists. Needed for addresses set from a script; addresses written in its HTML and CSS are made whole for it. |
| `state` | State | Saved values that matter (a form, a choice), shared by every placement, kept in its history, seen by agents. |
| `instance` | Instance | What it is opened on (D.10): { url, open, state }. url is its own URL (#app/preview?open=%23asset/a.pdf), open the URL it is opened on or null, state that instance's own saved values (the page and zoom a PDF was left at); opened on nothing, state is the app's own. |

## View

How a card or app is shown.

| Field | What it is |
|---|---|
| `theme` | "light" \| "dark" |
| `accent` | string \| null: the accent colour the person chose in Settings ("#rrggbb"), which every app uses for what is chosen or primary; null while each app keeps its own colour. A change is heard with on("view") |
| `scale` | number: how large it is shown, in screen pixels per CSS pixel of its own beyond the screen's pixel density: 1 in a window, the canvas's zoom on a canvas (2 zoomed in, 0.5 out), told once the canvas is still. Draw pixels of your own (a canvas, a picture made to size) at scale times devicePixelRatio to stay sharp |
| `width` | number: its width in CSS pixels |
| `height` | number: its height in CSS pixels |
| `active` | boolean: the person has it selected or open in a window; the time to start what is heavy (a 3D scene, a video, a big chart) |
| `awake` | boolean: false while it is kept but out of sight; loops and animations stop |

## State

Its saved values: JSON under string keys.

| Field | What it is |
|---|---|
| `get(key)` | the value, at once; undefined when there is none |
| `set(key, value)` | shows at once everywhere it is placed; resolves when the core has it on disk. Waits and retries while the core is out of reach. set(key, value, { quiet: true }) is told to no agent: where the person left something |
| `delete(key)` | takes the key away |
| `keys()` | the keys it has |
| `all()` | every key and value |

## Instance

What a card or app is opened on, and that instance's own state (D.10, D.12).

| Field | What it is |
|---|---|
| `url` | Url: its own URL; self when opened on nothing |
| `open` | string \| null: the URL it is opened on |
| `state` | State: this instance's own saved values; the app's own when opened on nothing |

## Exposed

What expose() takes.

| Field | What it is |
|---|---|
| `title` | string: the title it shows; its <title> otherwise |
| `computed` | () => Record<string, Json>: values worked out from its state, read on demand |
| `controls` | Record<string, Control>: things the person (from the inspector) and agents (control.run) can make it do |

## Control

One thing it can be asked to do.

| Field | What it is |
|---|---|
| `label` | string: what the button says |
| `args` | Record<string, ControlArg \| string[]>: its arguments; a list of words is a choice among them |
| `progress` | boolean: true when run reports how far it has got |
| `run(args, report, caller)` | does it; report(fraction, message?) says how far; caller says who asked; what it answers goes back to whoever asked |

## ControlArg

One argument of a control, as the inspector draws it.

| Field | What it is |
|---|---|
| `type` | "choice" (with values) \| "number" (min, max, step) \| "text" (multiline) \| "switch" \| "file" (accept) \| "list" (of: "number" or "text"; typed in the inspector as values with commas between) |
| `label` | string |
| `hint` | string |
| `required` | boolean |
| `default` | Json |

## Exposure

What expose() answers.

| Field | What it is |
|---|---|
| `changed(keys?)` | says a computed value moved, so the inspector and agents read it again |

## card.json

Beside a card's index.html in cards/<name>/. card.create writes it; edit it to change the size or list more files.

| Field | Value | What it does |
|---|---|---|
| `version` | 1 | The manifest's own version. |
| `title` | string | Its title, said as a finding. |
| `size` | { width, height } | Its size when placed, in canvas units; 1000 by 625 by default. |
| `grow` | boolean | True: as tall as its content, instead of its size's height. |
| `files` | string[] | Its parts (index.html, its css, js, jsx and json, kept in its history and refreshed when changed), assets it uses, and outside files it may load. |
| `notify` | "last-editor" \| "none" \| "#agent/<id>" | Who hears when the person changes its state: the agent that last edited it, nobody, or the agent named. |
| `accent` | "#rrggbb" \| "app" | Optional. The card's accent colour (--z-accent and its shades): a hex colour that suits its content, or app to follow the accent the person chose in Settings. Left out, the theme's own blue. |
| `color` | string | Optional. A hex colour: the hue of the card's box on its canvas's tile on Home. Left out, its accent when that is a hex colour, else the main colour of the card's picture is taken; with neither, the box is grey. |

## app.json

In an app's folder, apps/<name>/. With none, the app is a static page named after its folder.

| Field | Value | What it does |
|---|---|---|
| `title` | string | What the person sees. |
| `kind` | "static" \| "server" | static: its files are served as they are. server: start runs its own server, reached through /app/<name>/. |
| `root` | string | A static app's folder of files to serve, inside its own; "." by default. |
| `start` | string | A server app's shell command. It is given PORT to listen on (127.0.0.1), ZIMMO_WS (the core's WebSocket) and ZIMMO_KEY (who it is, for calls of its own). |
| `install` | string | A shell command run once, before the first start (npm install, say). |
| `build` | { run, out?, watch? } | Optional (D.14). A command that builds the app (run, in its folder, after install), the folder it writes (out, dist by default; served when there is no root), and the files whose change builds it again (watch, the whole folder less out and node_modules by default). |
| `serve` | string | Optional, a server app only (D.14): its folder of page files, served by the core itself (TypeScript and JSX compiled, the import map added) while every other request goes to the process. |
| `idleMinutes` | number | A server app unused this long is stopped, and started again when next opened; 10 by default. |
| `icon` | string | A lucide icon's name, for its tile and window. |
| `color` | string | A hex colour for its icon. |
| `window` | { width, height } | Its window's first size. |
| `opens` | { kind, extensions }[] | The kinds of file it opens (D.10): a file's URL opens in the app Settings names for its kind, else the first that opens it, as #app/<name>?open=<URL>. |

## zimmo/kit

zimmo/kit (D.14): what the built-in apps share, served to every app as /zimmo/kit.js with its styles at /zimmo/kit.css. Every app page the core serves has an import map naming it: import { start, h, icon } from "zimmo/kit" works in any module, compiled or not. Link the styles with <link rel="stylesheet" href="/zimmo/kit.css"> and use the kit's z- controls and the apps' a- frame (a-top, a-page, a-item, a-veil...). An export that changes takes a new name.

| Export | Value | What it does |
|---|---|---|
| `start` | (name) => Promise<Bridge> | Waits for the bridge, keeps data-theme in step, and gives the page the app's colour (its app.json color) or the person's accent. name is the app's folder. |
| `h` | (tag, props?, ...children) => Element | An element: props are attributes, on… are listeners; children are nodes or text. |
| `fill` | (parent, ...children) => void | Replaces an element's children. |
| `append` | (parent, children) => void | Adds children. |
| `part` | (host, draw, options?) => (shown) => void | A part of the page drawn again only when what it shows changed, so focus and scroll stay. |
| `morph` | (parent, ...children) => void | Brings an element's children to the given ones, keeping those that did not change. |
| `copy` | (words) => Promise<boolean> | Copies words to the clipboard. |
| `icon` | (name \| IconNode, size?) => SVGSVGElement | A lucide icon by its name ("hard-drive"), drawn as the built-in apps draw them. |
| `iconNode` | (name) => IconNode | A lucide icon's drawing by name. |
| `button` | (label, press, { icon?, small?, primary?, danger?, title?, disabled? }) => HTMLButtonElement | A kit button; icon may be a lucide name. |
| `iconButton` | (name \| IconNode, label, press, { danger? }) => HTMLButtonElement | A button that is only an icon; label is what it does. |
| `choice` | (options, current, pick, label) => Choice | A choice among a few, the chosen one on a sliding thumb (z-choice). |
| `toggle` | (label, on, change, disabled?) => Toggle | A switch. |
| `fieldRow` | (label, control, extra?) => HTMLElement | A label and its control, one row (a-field-row). |
| `keys` | (shortcut) => HTMLElement | A keystroke hint. |
| `ICON` | { button, small, row, head } | The icon sizes the kit uses. |
| `askFirst` | ({ title, words, action, danger? }) => Promise<boolean> | Asks before something that cannot be undone, in the app's own page: title, what will happen (words), the button's word (action). |
| `askWords` | ({ title, label, value?, action }) => Promise<string \| null> | Asks for a few words. |
| `notice` | (words, bad?) => void | A short line at the foot of the page that goes by itself. |
| `attempt` | (doing, done?) => Promise<boolean> | Runs a promise, saying done or why it failed. |
| `glideList` | (host) => (rows, chosen?) => void | A list of a-item rows whose chosen row's ground glides. |
| `divider` | (options) => HTMLElement | A hairline between two panes, dragged to change their widths. |
| `withMenu` | (opener, items, label) => HTMLElement | A menu that pops open under its button. |
| `whileAwake` | (zimmo, wait, read) => Poll | Reads every wait ms while the app is in sight. |
| `ago` | (time) => string | "3 min ago". |
| `day` | (time) => string | "Today", "Yesterday" or a date. |
| `moment` | (time) => string | A date and time. |
| `clock` | (time) => string | The time of day. |
| `shortWhen` | (time) => string | A short when. |
| `dayWhen` | (time) => string | A day and a time. |
| `size` | (bytes) => string | "1.2 MB". |
| `count` | (number, one, many?) => string | "3 files". |
| `cut` | (words, most) => string | Words cut to a length with an ellipsis. |
| `said` | (error) => string | An error as words. |
| `openUrl` | (zimmo, url) => Promise<void> | Opens a deck URL as the shell does. |
| `fileUrl` | (path) => string | A server path as a file:/// URL. |
| `chooseOnServer` | (zimmo, options?) => Promise<Chosen \| null> | The folder chooser over the server's folders. |
| `accentFor` | (color, theme) => { fill, on, soft, ink } | The readable shades of one colour for a theme. |
