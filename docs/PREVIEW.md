# Preview: how it is built

Spec 3.19 says what Preview is and D.13 how it works. This says where each part lives, how the
file is written, and what is left. It is carried from ZimmoOS's Preview (`zimmo-os/src/apps/preview`,
`zimmo-os/crates/zimmo-core/src/pdf.rs`), rebuilt on this repository's bridge, core and shared kit.

## Opened on a file (D.10, D.12)

- `urls.rs` reads `?open=<URL>` off a deck URL: it is what the app or card is opened on, and not
  part of what the URL names. `instances.rs` holds `Instance { holder, open }`, finds the app for
  a file by its ending from the apps' `opens` (and the `openWith` setting), and answers
  `app.openers`. `window.open` of a file's URL opens the chosen app on it; one window per URL per
  desktop then gives one window per file. `behind: true` puts a new window under the others
  without focus, for `control.run`.
- The app's history (`zimmo_history::CardHistory`) gains an `instances` map: each URL opened on,
  with its own state and when it was last shown (`card/instances.rs`). `state.read`, `state.set`
  (with `quiet`), `state.delete` take the app's URL or an instance's; `state.instances` lists them
  newest first and drops those not shown for 90 days; `state.forget` drops one. The figures are in
  `rules/instances.json`.
- Exposures and controls are kept under the instance's URL. `control.run` on an instance with no
  page opens its window behind the others and waits up to 20 s for it to expose the control.
- The bridge (`src/bridge`) gains `zimmo.instance { url, open, state }`, `on("instance")` and
  `on("open")`; a quiet set is `instance.state.set(key, value, { quiet: true })`.
- **Hearing a change at once.** Every change to a PDF's history (a page's `pdf.change`, an agent's
  control, a rewrite) emits `open.changed { url, version, caller }`, and the core watches each
  open file's folder (`documents.rs`) so another program's write is taken in 150 ms after it
  settles and heard the same way. A window passes it to its page (`Windows.tsx`), a plain tab hears
  it on its own socket; the page's `on("open")` reads `pdf.open` again (reading the PDF itself
  again when its pages were rewritten elsewhere). Preview has no clock for the PDF any more. A window passes its instance's
  URL to `app-host.ts`; a plain tab says it in its address (`/app/preview/?open=…`).

## The file (D.13)

```
.zc/documents/<id>/doc.json      { url, path, opened, written }    id: a hash of the path
.zc/documents/<id>/doc.loro      marks, fields, turns, gone        (zimmo_history::FileHistory)
.zc/documents/<id>/base.pdf      the PDF as it came, kept once; served at /documents/<id>/base.pdf
.zc/documents/<id>/versions/     the file before each page rewrite, and versions.json
.zc/pdfkeys.json                 the password of each locked PDF opened here
.zc/apps/preview/signature.json  the person's signature (signature.read, signature.keep: the person
                                 or Preview only; never in state, never exposed)

<the PDF as it came>
%ZIMMO-MARKS <1, or 2 sealed> <where it ends> <the whole length> <the state, base64>
<one PDF update: each mark an annotation with its own picture, field values, /Rotate>
```

- `pdf.rs` is the file's form and the calls (`pdf.open`, `pdf.change`, `pdf.unlock`, `pdf.rebase`,
  `pdf.extract`, `pdf.versions`, `pdf.restore`); `signature.rs` keeps the person's signature
  (`signature.read`, `signature.keep`); `pdf_draw.rs` draws each mark as an annotation
  and writes form values with NeedAppearances (ZimmoOS's code); `documents.rs` keeps each file's
  history and writes the file 300 ms after the last change.
- A mark, and the x and y an agent gives to write and note, are in the page's own points from the
  top left corner of its crop box, y going down, as the page stands unturned, the page named by
  its object number (D.13; the controls' descriptions say so). `pdf.rs` turns it into the PDF's units from the crop box (else the
  media box), the box pdf.js draws.
- Taking a file in: a file written here is known by its hash; one with a valid line is lifted (a
  copy made elsewhere keeps its marks as marks); any other is a PDF as it came, and a history that
  disagrees is replaced as a change by "outside". An unchanged file (same size and time) is not
  read again, so reading `pdf.open` on a clock stays cheap.
- A locked PDF gets nothing written until its password is known (`pdf.unlock`); then the update
  is enciphered by lopdf with the PDF's key and the line sealed with ChaCha20-Poly1305 under a key
  made from the password and the PDF.

## The page

`src/apps/preview/`, plain TypeScript on the shared kit; pdfjs-dist 6.5.438 and @cantoo/pdf-lib
2.11.1 (fetched only when pages change) from npm. `engine.ts` is pdf.js with an ordinary module
worker (the page is a same-origin frame). `view.ts` the sheets, zoom and the page being read;
`marks.ts` the tools and picking up; `links.ts` links, form fields and the annotations the PDF came
with (drawn and picked up as marks); `pages.ts` turns and rewrites; `find.ts` the find bar and an
agent's quotes (each waits for the page's words, laid over it once whether or not the page is
drawn, so a control that comes first on a PDF just opened finds them); `side.ts` pages, outline, marks and versions; `controls.ts` D.13's controls (pages as a list
argument, D.7).

- **Adding pages** (`adding.ts`): a PDF dropped on the small pictures, or picked from the library
  in a sheet, shows its pages to choose (all chosen at first) and where they go; pdf-lib copies them
  in (`pages.ts`, `insertFrom`), this PDF's own pages keep their numbers, so their marks stay.
  The added pages come from the other PDF as it came, and what that PDF has put on them follows
  them as marks of this one (new ids, the same kind, colour, comment, maker and time), with its
  form values on them: read from its history, or lifted from a dropped file's own line.
- **Several pages at once**: Shift and Command with a press choose small pictures as in a list;
  the chosen ones are taken out as a PDF of their own (`pdf.extract`, which carries
  the marks, form values and turns on those pages into the new PDF's file and history), turned,
  removed, or dragged together.
- **Character maps and standard fonts**: `vite.config.ts` copies pdfjs-dist's `cmaps`,
  `standard_fonts`, `wasm` and `iccs` beside the page (`/app/preview/pdfjs/`), and `engine.ts`
  names them, so a Chinese, Japanese or Korean PDF without its own fonts draws.

## A large PDF

Measured 2026-12-12 in a headed Chrome (1100 by 800) against a debug build of the core on this
Mac. The PDF is read by its address in pieces (HTTP ranges), its pages' sizes asked all at once,
its annotations and outline read after the first page shows; pages more than four screens from
the window give their drawing back.

| PDF | first page, first open | first page, opened again | page's JS heap after load | after scrolling to the end | pages drawn at the end |
|---|---|---|---|---|---|
| 400 pages of words, 0.9 MB | 160 ms | 124 ms | 4 MB | 20 MB | 3 |
| 300 pages of scans, 84 MB | 2,250 ms | 257 ms | 4 MB | 4 MB | 3 |

- The first open of the 84 MB file is the core taking it in once (a copy as `base.pdf`, and lopdf
  counting its pages, unoptimised in a debug build); after that pdf.open answers from what it
  worked out (`Documents::facts`). ZimmoOS showed a 43 MB PDF's first page in 365 ms.
- The 20 MB after scrolling the long one is the words laid over each page passed (kept, so find
  answers at once); the drawings themselves stay at about 4 million pixels however far it goes.
- The heap of pdf.js's own worker is not in these figures.
- Measured with `/tmp/folio/measure.mjs`-style steps: open, wait for the first drawn page, scroll a
  screen every 30 ms to the end, collect garbage, read `JSHeapUsedSize` from the Chrome DevTools
  protocol and count the pages with a drawing.

## Checked by

- `cargo test -p zimmo-history` (instances, a file's history), `cargo test -p zimmo-core` (urls,
  instances, state, pdf: the form, a locked PDF, the calls end to end).
- `npx vitest run src/apps/preview src/bridge`.
- `suite/preview.test.mjs`: each bullet of 3.19 and each rule of D.13 that can be seen, in Chrome
  against a real core, the file on disk read back with pdf.js.

## Undo of a page change

A page change keeps, for Undo, the pages' own numbers before and after and the PDF's bytes each
time (`pages.ts`, `PageStep`). Undo is its opposite, made on the PDF as it now is (`arrange`):
pages added are taken out, pages moved go back, pages removed come back in their places from the
bytes before, under their own numbers, with the marks that went with them; a mark made since by
another window or an agent stays. Redo does the change again the same way. The versions list stays
the way back wholesale. An agent's marks made through a control are not on the person's Undo.

## On a canvas

An app opened on something can be placed as a canvas item (`browser`, url `#app/preview?open=…`):
the engine keeps what it is opened on (`engine-scene` hosts.rs), and the canvas's world passes
`open.changed`, the app's state changes and who asked a control to the app's page, as windows do.

## Left for later

- Inspector and History on instances (D.10's last rule); restoring one instance's state; undoing
  an agent's turn in an instance's state; moved files carrying their state (`.zc/moves.json`).
- The window's controls and the app's tools sit in two rows (the shell's row, then the app's): an
  app cannot put its tools in the shell's row.

