# The built-in apps

The apps of spec 3.17 that ZimmoCanvas brings itself: Progress, Inspector, History, Agents,
Settings, Documents and Preview (3.19). Each is a folder in `src/apps/<name>/`, written in plain TypeScript, and
each reaches the deck only through its bridge (`zimmo`, spec D.1): nothing here imports from
`src/canvas`, and nothing here uses a framework. They are built as pages of the shell
(`vite.config.ts`) and served by the core at `/app/<name>/`, so each runs the same in a window of
the canvas and in a plain browser tab. What is built of each is in the spec's section 13.

## Where things are

```
src/apps/
  shared/                what the six share; not a page
    app.ts               starting: the bridge, the theme, opening a URL by its kind
    accent.ts            the app's colour (its own, or the person's accent) as four shades
    controls.ts          button, icon button, choice, switch, a row of a label and a control, keystroke hints
    rows.ts              a list kept by key, whose chosen row's highlight glides
    menu.ts              a small menu under a button
    dom.ts               h() for elements, icon(), part() that redraws only on change, copy()
    poll.ts              reading again while awake
    panels.ts            asking first, asking for a few words, a notice, attempt()
    face.ts              an agent's face, and the person's
    diff.ts              a line diff, a unified diff read into the same lines, and its view
    time.ts, values.ts   times and values in words
    shared.css           the scale of what is pressed, the frame, rows, panels (classes a-…)
  progress/              main.ts, story.ts (reading a story), card.ts and log.ts (the progress card)
  inspector/             main.ts, controls.ts (controls, arguments, what is exported)
  history/               main.ts, preview.ts (a card as it was), revisions.ts (a change in words)
  agents/                main.ts, agent-page.ts, fields.ts, face-drawing.ts, accounts.ts, model.ts
  settings/              main.ts, shortcuts.ts (the list to read)
  documents/             main.ts, files.ts (paths and names), shared-text.ts (Loro), outside.ts,
                         panel.ts (the sidebar's tabs), find.ts, editor/ (CodeMirror 6)
  preview/               main.ts, library.ts, engine.ts (pdf.js), view.ts, model.ts, marks.ts, links.ts,
                         pages.ts (pdf-lib), find.ts, side.ts, controls.ts (what an agent can ask)
```

Every app has an `index.html`, a `main.ts` and a css file of its own. Tests sit beside what has
logic: `*.test.ts`.

## How an app is made

- **The page.** `index.html` loads `/zimmo.js` with a plain script tag, sets the theme before the
  first paint, and loads `main.ts` as a module. `main.ts` imports `src/look/tokens.css`,
  `src/look/kit.css`, `shared/shared.css` and the app's own css.
- **Starting.** `useAccent(name)` gives the page its app's colour at once; `startApp()` waits for
  `zimmo.ready` and keeps `data-theme` in step with `zimmo.view.theme`.
- **Its subject.** An app is told what to show through its own state, which the shell sets before
  it opens the window. Each app reads it at start and listens with `zimmo.on("state")`, so a
  window that is already open is told the same way. An app also writes a choice the person makes
  in it back to that state.

  | App | State | Means |
  |---|---|---|
  | progress | `task`, `agent` | a task's id, or an `#agent/<id>` URL for that agent's task now; the newer of the two is shown |
  | inspector | `subject` | a `#card/<name>` or `#app/<name>` URL |
  | history | `subject` | `#canvas/<name>`, `#card/<name>` or `#app/<name>` |
  | agents | `view`, `agent` | `view` is `"new"` for the New agent form or `"accounts"`; `agent` is an `#agent/<id>` URL |
  | documents | (its instance) | opened on a markdown file as `#app/documents?open=<URL>` (D.10); opened on nothing it is the list of files. The app's own state keeps `sideTab`, `sideWidth` and `mode`; each instance keeps `side` (folded or open) |
  | preview | (its instance) | opened on a PDF as `#app/preview?open=<URL>` (D.10); the page reads `zimmo.instance.open` |

- **Staying current.** An app hears only its own view and state through the bridge. What must stay
  current is read again on a clock while `zimmo.view.awake`, never two reads at once, and not at
  all while asleep (`whileAwake`). Progress and Inspector read every 1.5 s, Documents every 2 s,
  History and Agents every 3 s, Settings every 4 s.
- **Drawing.** `part(host, draw)` draws a part of the page again only when what it shows differs.
  `glideList` keeps a list's rows by key. Forms and Settings are made once and filled in place.
  So a read that finds nothing new touches nothing, no field loses its focus, and no list jumps.
- **Asking first.** A restore, an undo, a reset, a delete, a move to the trash and removing an
  account are asked first in the app's own panel (`askFirst`), never with the browser's confirm.

## One look

- **Its own colour.** `app.list` answers a colour and an icon for each app. `accent.ts` makes four
  shades of the colour and sets them on the page: `--a-fill` and `--a-on` (a primary button, a
  switch that is on), `--a-soft` (the chosen row), `--a-ink` (the colour as words: a link, a
  focus ring). Each is worked out to read in light and in dark, and tested for all six.
- **The person's accent.** When an accent colour is chosen in Settings (3.13) it reaches every app
  in its view (`zimmo.view.accent`), and `useAccent` makes the four shades from it instead of the
  app's own colour, and sets the kit's `--z-accent` from it too; a change shows at once. Set back to
  null, each app has its own colour again.
- **One scale.** Everything pressed is 36 px high, 32 px in the small size, and 40 px below
  480 px wide; buttons in a row are one height. Spaces are multiples of 4 px. Icons are 16 px in
  a button and a row and 14 px in a small button, at one stroke.
- **Faces.** An agent is always its face: its colour with its drawing, photo, emoji or first
  letter. The person is a dark circle with Y.
- **Keystroke hints.** `keys("Shift Command G")` is one box, 22 px high, in the interface's font:
  ⇧⌘G on a Mac, Shift Ctrl G elsewhere.
- **Motion.** What arrives rises (`z-rise`), what opens pops (`z-pop`), the chosen row's
  highlight and a choice's thumb glide, a switch's thumb slides. 120 to 260 ms, transform and
  opacity only, none under reduced motion.
- **Narrow.** Below 600 px a list and its page take turns, with a way back. Progress keeps a rail
  of faces. Settings is one page.

`src/look/kit.css` gained one control for the apps, under a comment naming them: `.z-choice`, a
choice among a few with a thumb of paper that slides (the mockups' choice control).

## The kit for the deck's own apps (spec D.14)

What the built-in apps share is also served to every app of the deck, so the person's apps and an
agent's look and behave like these:

- `src/kit/kit.ts` re-exports `src/apps/shared` (and adds `start(name)` and icons by lucide name);
  `vite.kit.config.ts` builds it into `shell/kit/kit.js`, with `kit.css` made of tokens.css,
  kit.css and shared.css. The core serves both at `/zimmo/kit.js` and `/zimmo/kit.css`.
- Every app page the core serves gets an import map first in its head, so `import … from
  "zimmo/kit"` works in any module. Built-in apps are served as built, without it.
- Its exports are listed in `api/bridge.schema.json` under `kit`, each with a since, and
  `tools/gen-api.mjs` fails when they differ from `src/kit/kit.ts`. An export that has to change
  takes a new name: the deck's apps keep importing the old one.
- An app's `.ts`, `.tsx` and `.jsx` files are compiled as they are served (`compile.rs`), and an
  app may name a build command instead (`apps.rs`, build and serve in app.json).

## Progress (spec 3.7)

Every agent's work in a list (face, task, and a line on where it stands or how it connects:
"Waits on Ada", "Step 3 of 5", "Done 1 h ago"), the chosen story beside it.

- Reads `progress.read` and `agent.list`.
- The story: the task; who told it (`by`: the narrator, the agent's own plan, you, or inferred
  from its message) and how fresh; a bar with one piece a step and "Step 3 of 5"; each step with
  its mark, the one in hand open with its goal, how and result so far, any other opened by a
  press; what was made as links; how it connects to other agents' work; the agent's question.
- **The question.** The story holds its words and its ask id. Its choices are read from the
  agent's own events (the `ask` event with that id). A choice, or an answer in words, goes to
  `agent.answer`.
- **At the foot.** Place on canvas, Talk and Conversation (both point the composer at the agent
  and open it, which shows the thread), and Stop while the agent is at work.
- **Place on canvas** makes the agent's progress card with `card.create` (one card an agent,
  `progress-<id>`; a card from an earlier build is brought up to date with `file.write`) and puts
  it on the canvas in front with `canvas.insert`, a little in from the corner of the camera.
- **The progress card** (`card.ts`) reads `progress.read` and `agent.events` for its agent every
  2 s while awake: the steps on one side, the log on the other. A log line is what was said or
  done, with what came of it ("Came to: …", or "Still running"), and the links and pictures it
  names (`log.ts`, whose own text is written into the card).

## Inspector (spec 3.8)

- Reads `exposure.read` for its subject; for a card also `card.history` (kind state, limit 1) and
  `card.diff` for that change.
- **State**: a row a value: its name, "worked out" beside a computed one, its value, and a link
  that copies its URL (`#card/pricing/state/plan`).
- **Controls**: a row a control. One whose only argument is a choice among a few words is those
  words, pressed to run it, with the one that holds now marked. One with nothing to fill is Run.
  Any other is Run with its fields under it: a select, a number with min, max and step, text, a
  switch, a file's URL, a list (values with commas between). The answer or the error shows under
  the control.
- **Last change**: "Ada set plan from Solo to Team, 2 min ago", with the face of who did it.
- **Actions**: Export (Copy as JSON; Save beside the card, as `cards/<name>/state-export.json`),
  Send to agent (`agent.send`, the card as its subject), Copy URL.
- One line when it exposes nothing. With no subject it offers the deck's cards.

Controls and computed values come from a page that has the card or app open.

## History (spec 3.12)

- Reads `canvas.history` or `card.history`, `agent.list`, and `card.diff` once for each change of
  a card.
- **The list**: who (a face), what ("Set seats from 12 to 15", "Changed index.html"), a line
  under it ("2 lines added, 1 removed", "State"), when, a version's name. For a card, Code, State
  or Both.
- **Beside it, the chosen change.** For a card: the card as it was before that change, running in
  place with the state it had then (`preview.ts`: the card host of `src/bridge`, given
  `card.read` at the version and the parts the core serves at `?version=`). It can be tried;
  nothing done in it is kept. Under it: the files the change touched with lines added and removed
  (a press shows the lines) and the values it set, before and after.
- **The ways back**, each asked first: Restore the code, Restore the state, Restore both
  (`card.restore` to the version before the change); for a canvas, Restore the canvas to before
  this (`canvas.restore`); Undo an agent's whole turn (`turn.undo`), saying what it reached and
  what clashed. Name it (`card.label`) names the version looked at.
- A canvas as it was cannot be looked at (the core has no call for it): the pane shows the canvas
  as it is now and says so.

## Agents (spec 3.10)

- Reads `agent.list`, `runtime.list`, `account.list` and `progress.read`.
- Agents or Accounts at the top. The list of agents, the narrator apart, New agent at its foot.
- **An agent's page**: its face, name and what it is doing, with Talk and a way to its story in
  Progress; its settings as rows (name; face: a colour, an emoji, a drawing or a photo; its
  runtime, shown; model and account from its runtime's lists; brief; permission: Ask, Edit or
  Auto), each saved with `agent.update` the moment it is settled, only what differs; its
  conversations, a line a turn from `agent.events`, opened in place; Reset and Delete at the
  foot, asked first. The narrator cannot be deleted.
- **A drawn face** is white strokes on the face's colour; a photo is cut square and made 96 px.
  Both are kept as `face.svg` (`face-drawing.ts`).
- **New agent**: the same rows with the runtime to choose; `agent.create`.
- **Accounts**: each with how it pays and the faces of the agents that use it; add one by a name
  and an API key or the folder of another Claude Code login; remove one, asked first.

## Settings (spec 3.13)

`settings.read`, and `settings.update { set }` the moment a setting is changed; the agents' folders
and the places change one entry at a time (`sandbox.update`, `filesystem.update`). Each change answers
the settings with their `version`, and the app draws only an answer newer than what it shows. Sections in a
list: General (theme: Light, Dark, As the Mac; language, English only; the deck's folder, to copy;
sync, off; the three shortcuts reached for first; screen reader support), Deck and sync (name,
folder, the sync switch that cannot be turned on, the server field), Shortcuts (the whole list, to
read, from docs/EDITOR.md and the shell's own keys), Agents (the sandbox), Accessibility.

## Documents (spec 3.18, D.11)

- A document is always Documents opened on its file (`#app/documents?open=<URL>`, a file in the
  deck's assets or a `file:///` URL). Opened on nothing it is the list of files: the deck's
  assets and the places added in Settings. A file picked there opens in its place (`openHere` in
  `shared/app.ts`, as Preview's library does): the window or the canvas item becomes Documents
  opened on it, with `side: "open"` set on the instance first so the list stays beside it. A file
  dropped on a canvas or followed from a link opens with the list folded.
- The page is CodeMirror 6 written as it reads (`editor/`); there is no Save. The text is one Loro
  history shared with the core and every other window (`shared-text.ts`, `document.sync`); a
  write from outside lands as edits to review (`outside.ts`). D.11 has the rules.
- One sidebar with three tabs: the files, the outline and the versions (`panel.ts`); find and
  replace is a bar in the kit (`find.ts`). Renaming the open file opens the page again on its new
  name; moving it to the trash goes back to the list.
- Word and Google Docs are not built.

## Preview (spec 3.19, D.13)

A PDF opened where it is (in the deck's assets or by a `file:///` URL), one window per PDF: an
instance (`#app/preview?open=%23asset/papers/contract.pdf`). Opened on nothing it is the library.
A PDF picked in the library opens in its place (`openHere` in `shared/app.ts`, as Documents' list
does): the window or the canvas item becomes Preview opened on it.
How the file is written, and what is left, is in `docs/PREVIEW.md`.

- **Reading.** pdf.js draws the PDF as it came (`pdf.open` answers its address), only the pages
  near the window; zoom fits the width or a page, or follows Control and the wheel; the page being
  read is in the top row; words select and copy; links go to their page or out to the web; the
  outline is in the side panel.
- **Marks** on words (highlight, underline, strike) and anywhere (pen, box, oval, line, arrow,
  typed words, a sticky note), picked up as on the canvas with the numbers of
  `rules/editing.json`. Every change is `pdf.change`; the core writes the file within 300 ms.
  Command Z and Shift Command Z undo and redo this page's own changes.
- **Edits.** Form fields are the page's own fields; the signature is drawn once and kept by the
  core (`signature.read`, `signature.keep`); a turn is a change, and removing, moving or adding pages rewrites the PDF with pdf-lib
  (`pdf.rebase`), asking first when the PDF is signed.
- **State (D.12).** The app's own: `tools`, each tool's colour and width. The instance's own:
  `page`, `zoom`, `side` (page and zoom written quietly). The page's memory: the tool in hand,
  what is selected.
- **Controls (D.13)**: info, text, find, marks, fields, go_to, mark_text, note, write, fill,
  remove_mark, turn, remove_pages, move_pages, add_blank_page. A mark made for an agent carries its
  name and colour (the control is told who asked).
- **Staying current.** The page hears `on("open")` when the PDF changes (another page, an agent,
  another program) and reads `pdf.open` again at once; there is no clock.
- **Pages.** Several small pictures are chosen with Shift and Command, then taken out as a PDF,
  turned, removed or moved together; another PDF's pages are added by dropping it on the small
  pictures or picking it from the library.

## Checking them

```
npx tsc --noEmit
npx vitest run src/apps
/usr/bin/lockf -t 300 /tmp/zc-build.lock npm run build:page
ZIMMO_CHECK_INSTALL=<an install with shell/ built> node --test suite/preview.test.mjs
```

Then, with a core running (`./target/debug/zimmod --deck /tmp/<deck> --port <port> --install "$PWD" --no-narrator`
and `node tools/demo-deck.mjs <port>`), each app opens in a plain tab at
`http://127.0.0.1:<port>/app/<name>/`. A subject is set first with a call, for instance
`state.set { url: "#app/inspector", key: "subject", value: "#card/pricing" }`. Controls run only
while the shell (`/`) is open in another tab with the card on screen.

## Each app's manifest

Every app here has an `app.json` beside its `index.html`: its title, `kind` ("static"), its `icon`
(a lucide icon's name), its `color` (a hex) and its window's first size. The build copies it to
`shell/apps/<name>/app.json`, and the core lists the built-in apps from what it finds there: there
is no table of them in the core. To change an app's default window size, change its app.json.
