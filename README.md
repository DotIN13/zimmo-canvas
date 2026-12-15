# ZimmoCanvas

A canvas-centric workspace for one person and their agents. A canvas is a desktop: drawings, HTML
cards, apps and notes, panned and zoomed freely, with windows over it and agents working beside
you. `docs/SPEC.md` is the design; this repository builds it and stands alone.

## Run it

```
npm install                      the page's and the sidecar's packages (Node 24 or newer)
npm run wasm                     the engine, built to wasm (needs Rust, wasm-bindgen-cli 0.2.129)
npm run build:page               the page, into shell/
cargo run -p zimmod -- --deck ~/ZimmoCanvas --open
```

The core listens on http://127.0.0.1:4747 and keeps everything in the deck's folder as ordinary
files. Agents run on the server's own Claude login unless you add an account (your menu, Agents and
accounts). With no account, the `echo` runtime lets you try everything.

## Deploy it

ZimmoCanvas runs on a server with Windows, macOS or Linux, and its page opens in a browser on any
device. On the server:

- Node 24 or newer, for the agents' sidecar, and Claude Code (installed, or the copy the Agent SDK
  brings with `npm install`).
- Nothing else for the other agent runtimes (Codex, OpenCode, Pi, Antigravity): ZimmoCanvas
  installs each on its first use into a folder of its own and keeps it up to date (Settings, Agents).
  The server needs to reach npm and, for Antigravity, Google's download server.
- Chrome, Edge, Chromium or Brave, for pictures of cards; or set `ZIMMO_BROWSER` to one.
- For the agents' sandbox (Settings, Agents; spec 3.23):
  - **Linux:** shell commands need bubblewrap and socat installed (`apt install bubblewrap socat`,
    or your system's packages). Without them a sandboxed agent's turn stops rather than run a
    command unconfined, and Settings says so.
  - **macOS:** nothing to install; the system's own sandbox is used.
  - **Windows:** nothing to install; shell commands are kept to the listed folders, but not out of a
    path blocked inside one, which agents are asked to keep out of instead.

## Sync and sharing

Sync between your machines and sharing a canvas by link go through Zimmo Cloud, a program of its
own in this repository (spec B.7, B.10). Nobody runs one for everyone yet, so run your own:

```
cargo run -p zimmo-cloud -- --data ~/zimmo-cloud --port 4780 --address http://127.0.0.1:4780
```

Then, in ZimmoCanvas: Settings, Deck and sync, type that address and Sign in. Open the address it
shows, make an account there and type the code. A canvas is shared from your menu, Share this
canvas; someone else's is opened from Open a shared canvas.

- Beyond one machine, put it behind TLS and give `--address` the https address people reach it at.
- `--viewer <folder>` serves the viewer: your deck drawn and edited in a browser at the cloud's
  address, and shared canvases opened there (spec C.9). Build it first with `npm run build:viewer`
  and give it the `viewer` folder. Without it the cloud lists the deck and shows shares as plain
  pages.
- `--backup <folder>` writes a backup there every 15 minutes. `zimmo-cloud check --data <folder>`
  reads one through, and `zimmo-cloud restored --data <folder>` is run once on data put back
  from one.
- `zimmo-cloud reports --data <folder>`, `takedown <share>` and `putback <share>` are for whoever
  runs it.

What is and is not built of this is in section 13 of the spec.

## Check it

```
cargo test -p zimmo-history      each crate alone: zimmo-core, engine-edit, engine-web, and the rest
npx vitest run                   the page's unit tests
npx tsc --noEmit
cargo build -p zimmod -p zimmo-cloud && npm run build:page && npm run check     the live checks in suite/
```

## Read next

- `docs/ARCHITECTURE.md`: the map of the code and the rules for it.
- `docs/DECISIONS.md`: what was chosen where the spec is silent, and what is not built yet.
- `plugin/skills/api/SKILL.md`: every call and event, generated from `api/zimmo.api.json`.
- `plugin/skills/`: every skill agents are given, in one place: drawing, writing cards and apps, and the generated references.
- `docs/ENGINE.md`, `docs/EDITOR.md`, `docs/HOSTS.md`, `docs/APPS.md`: each part in detail.
