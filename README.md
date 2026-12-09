# ZimmoCanvas

A canvas-centric workspace for one person and their agents. A canvas is a desktop: drawings, HTML
cards, apps and notes, panned and zoomed freely, with windows over it and agents working beside
you. `docs/SPEC.md` (version 0.5) is the design; this repository builds it and stands alone.

## Run it

```
npm install                      the page's and the sidecar's packages (Node 24 or newer)
npm run wasm                     the engine, built to wasm (needs Rust, wasm-bindgen-cli 0.2.129)
npm run build:page               the page, into shell/
cargo run -p zimmod -- --deck ~/ZimmoCanvas --open
```

The core listens on http://127.0.0.1:4747 and keeps everything in the deck's folder as ordinary
files. Agents run on this Mac's own Claude login unless you add an account (your menu, Agents and
accounts). With no account, the `echo` runtime lets you try everything.

## Check it

```
cargo test -p zimmo-history      each crate alone: zimmo-core, engine-edit, engine-web, and the rest
npx vitest run                   the page's unit tests
npx tsc --noEmit
cargo build -p zimmod && npm run build:page && npm run check     the live checks in suite/
```

## Read next

- `docs/ARCHITECTURE.md`: the map of the code and the rules for it.
- `docs/DECISIONS.md`: what was chosen where the spec is silent, and what is not built yet.
- `plugin/skills/api/SKILL.md`: every call and event, generated from `api/zimmo.api.json`.
- `plugin/skills/`: every skill agents are given, in one place: drawing, writing cards and apps, and the generated references.
- `docs/ENGINE.md`, `docs/EDITOR.md`, `docs/HOSTS.md`, `docs/APPS.md`: each part in detail.
