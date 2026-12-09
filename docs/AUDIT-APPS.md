# The built-in apps, held against the spec and the mockups

An audit of the six apps in `src/apps` (Progress, Inspector, History, Agents, Settings, Documents)
against `docs/SPEC.md` 3.7, 3.8, 3.10, 3.12, 3.13, 3.15 and 3.17, and against the mockups (one
picture a screen, drawn by `mockups/screens.mjs`). Each finding is fixed, left with the reason, or
needs something from the core, the bridge or the shell, said exactly.

Pictures are in `/tmp/zc-audit-apps-shots/`. `before-…` is each app as it was when the audit
began; `r3-…` is each app as it is now; `r2-…` are states the plain shots do not show. Each app
was shot at its mockup's window size (less the window's own top row) and at 360 px, light and
dark: `<round>-<app>-wide-light.png`, `-wide-dark.png`, `-360-light.png`, `-360-dark.png`.

Checked with: `npx tsc --noEmit` (clean), `npx vitest run src/apps` (100 tests in 16 files), and
130 checks in headless Chrome against a core of its own with the shell open beside the apps
(every action below, the look checks, 360 px).

## 1. Look and feel, across all six

What the person asked for first: animations, button sizes and styling, hover effects, alignments,
the fonts of keystroke hints, icons, a colour and an icon for each app, no robot icon.

| # | Finding | Now |
|---|---|---|
| L1 | No app had a colour of its own: all six used the shell's blue. | **Fixed.** `shared/accent.ts` takes the app's colour (from `app.list`, and known before it answers) and works out four shades, each tested to read in light and dark: the fill of a primary button, the words on it, the ground of a chosen row, the colour as words. Used for the chosen row, the primary button, a bar that fills, a link. A colour too light for white words (History's amber, Progress's green) gets dark words. Before `before-history-wide-light.png`, after `r3-history-wide-light.png`, `r3-history-wide-dark.png`. |
| L2 | An agent must be its face, never an icon. | **Met, and checked.** Agents are `z-face` circles everywhere (lists, History's who, the Inspector's last change and its Send to agent menu, accounts' users). No robot icon is imported anywhere in `src/apps`. The person is a dark circle with Y. |
| L3 | Buttons were two heights in one row (38 and 31 px), icon buttons 30 px, inputs taller than buttons. | **Fixed.** One scale in `shared/shared.css`: 36 px, 32 px for the small size, 40 px for both below 480 px wide; inputs, selects, icon buttons, chips that are pressed and the choice control follow it. Checked in the browser for every app at 900 and 360 px: nothing pressed is under 32 px (40 at 360), and buttons in one row are one height. |
| L4 | Hover: list rows had it, chips and steps did not. | **Fixed.** Rows, chips that are pressed, steps, conversations, crumbs, links, swatches and icon buttons all answer the pointer, with the same pressed, focus and disabled manner. |
| L5 | Alignment and spacing were by eye: 9, 10, 14, 18 and 22 px mixed. | **Fixed.** Paddings and gaps are multiples of 4 px (checked in the browser on the frame's parts of every app). Icons sit in boxes their line's height; a face and its name share a centre; labels are one column (156 px) with values on one left edge. |
| L6 | Keystroke hints were written as words ("Command K") in the kit's `kbd`, each box as wide as its words. | **Fixed.** `keys()` writes one hint a way to do it (⌘K, ⇧⌘G, esc; Ctrl K off a Mac), 22 px high, the interface's font at 12 px, centred, the signs sized to sit with the letters. Checked: every hint in Settings is one height, one font, one size. `r2-settings-shortcuts.png`. |
| L7 | Icons were 13, 14, 15, 16 and 20 px by whim. | **Fixed.** `ICON` in `shared/controls.ts`: 16 in a button and a row, 14 in a small button, one stroke (2) everywhere. Each app's own icon (the one the core lists) marks its empty state on a tile of its colour. |
| L8 | Lists were drawn whole at every change: the highlight jumped, new rows flickered, a switch was replaced instead of sliding. | **Fixed.** `shared/rows.ts` keeps rows by key (a row that says the same stays the element it was) and moves one highlight element with a transform, so it glides. The choice control has a thumb that slides. Settings is made once and its controls are set in place, so a switch slides. What arrives rises (`z-rise`), what opens pops (`z-pop`); 120 to 260 ms, transform and opacity only; all of it is 0 ms under reduced motion (checked). |
| L9 | The mockups' choice control (a paper thumb on a raised ground) is not in the kit, whose `z-seg` is the ink pill of Browse and Edit. | **Fixed, in the kit.** `.z-choice` added to `src/look/kit.css` under one comment naming the apps. Add only: nothing renamed or removed. |
| L10 | Side lists were on paper; in the mockups they are on the raised ground, 230 to 240 px wide. | **Fixed.** `.a-side` is 240 px on `--z-raised` (History's list is on paper and its version pane raised, as its mockup has it). |

## 2. History (3.12, mockup 3-12): the worst gap

| # | Finding | Now |
|---|---|---|
| H1 | **Missing: "Preview any earlier version over the current one."** | **Fixed for a card.** The card as it was runs in place, in the pane beside the list, with the state it had then: `history/preview.ts` mounts it with the card host of `src/bridge/card.ts`, given `card.read` at the version and the parts the core serves at `?version=`. It can be tried (its buttons work), and nothing is kept: its own state changes stay on the page, every other changing call is refused, and it never touches the browser's store of waiting state. `r3-history-wide-light.png`. |
| H2 | A canvas as it was cannot be looked at. | **Needs the core.** `canvas.read` and `picture.get` take no version. Either `picture.get { url: "#canvas/<name>", version }` (a picture is enough to look at) or `canvas.read { canvas, version }`. Until then the pane says so and shows the canvas as it is now (`picture.get`), `r3-history-canvas.png`. |
| H3 | One column of boxes; the mockup is a list of changes with the version beside it. | **Fixed.** Two panes; below 600 px they take turns, with a way back. `before-history-wide-light.png`, `r3-history-wide-light.png`, `r2-history-420-version.png`. |
| H4 | Rows said "seats set" and "You, 1 min ago", with chips. | **Fixed.** Who as a face, what in words ("Set seats from 12 to 15", from `card.diff`, asked once a version), a line under it ("2 lines added, 1 removed", "State"), the time at the right, a version's name in the app's colour. |
| H5 | No subject shown by its title, no Code, State, Both. | **Fixed.** The subject's title on a chip; the choice filters a card's changes. |
| H6 | Undo this turn sat inside the open change. | **Fixed.** "Undo Ada's whole turn" at the foot of the list, for a change an agent made in a turn; asked first; what it reached and what clashed is said. |
| H7 | Restore brought back the version *after* the chosen change. The mockup looks at the card "as it was before 14:06" and restores that. | **Fixed.** Choosing a change shows and restores what was before it. Restore the code, the state, or both (primary), asked first. A canvas: "Restore the canvas to before this". |
| H8 | Met already: who, when, what; a card's code and state together; nothing erased. | **Met.** |
| H9 | Naming a version names the one looked at; the version as it is now cannot be named from here. | **Left.** It is the newest row's "after"; naming it needs a row for "now", which the mockup does not have. |
| H10 | History opens 420 px wide (`app.list`), where the two panes take turns. | **Needs the core.** The mockup's window is 900 by 640; `history`'s `window` in the core's list should say so. |

## 3. Progress (3.7, mockup 3-7)

| # | Finding | Now |
|---|---|---|
| P1 | Who told a story could not be said. | **Fixed.** The story's `by`: "Told by the narrator", "The agent's own plan", "Told by you", "Inferred from its message", with how fresh. |
| P2 | The list named agents; the mockup lists the work: the task, and under it where it stands. "How agents' work connects" was only inside a story. | **Fixed.** "Every agent's work": each row is the agent's face, the task, and a line: "Waits on Ada" (from `relations`), "Asks a question", "Stuck", "Step 3 of 5", "Done 1 h ago". The story also has "How it connects". `r3-progress-wide-light.png`, `r2-progress-question.png`. |
| P3 | Every step was open, with a coloured edge. | **Fixed.** A mark a step (done, in hand, to do, did not hold), the step in hand open with Goal, How and So far in a column of labels; any other step opens on a press, so each still has its goal, how and result. |
| P4 | Actions sat mid page. | **Fixed.** At the foot: Place on canvas, Talk, Conversation, and Stop at the right while the agent is at work. |
| P5 | The question was a large block. | **Fixed.** One row, "Bo asks: …", with its choices as buttons and "Answer in words". |
| P6 | "2 of 5 steps done". | **Fixed.** "Step 3 of 5", one piece of the bar a step. |
| P7 | The progress card's log was a list of raw events. Spec: "each log line with what it was for, how far it got, and its pictures or links". | **Fixed in part.** What was done and what came of it are one line ("Did … Came to: …", or "Still running"); the deck URLs and web addresses a line names are buttons that open them; pictures it names are shown. Steps on one side, the log on the other. `progress/log.ts`, tested, and written into the card as its own text. |
| P8 | "What it was for": which step a log line belongs to. | **Needs the core.** Events do not say which step was in hand. `AgentEvent.step` (the story's current step id when the event was written) would do. |
| P9 | The mockup's story never names the agent. | **Left, on purpose.** In a narrow window, where the list is a rail of faces, the story's head names the agent and where it stands. |

## 4. Inspector (3.8, mockup 3-8)

| # | Finding | Now |
|---|---|---|
| I1 | State was a boxed table with a kind beside each name. | **Fixed.** A name in the code's face, "worked out" beside a computed one, the value in bold at the right, a link to copy its URL. `before-inspector-wide-light.png`, `r3-inspector-wide-light.png`. |
| I2 | Every control was a form in a box. | **Fixed.** A row a control: a control whose only argument is a choice among a few words is those words (the one that holds now is marked; a press runs it); one with nothing to fill is Run; any other has its fields under it (number with min, max and step, text, switch, a file's URL) and says what is wrong in its own words. |
| I3 | "You changed plan, seats, just now." | **Fixed.** "Ada set plan from Solo to Team, 2 min ago", with the face of who did it. |
| I4 | Four actions of other names. | **Fixed.** Export (Copy as JSON, Save beside the card), Send to agent (the agents, by face), Copy URL. |
| I5 | A running control's progress. | **Needs the bridge.** An app hears only its own view and state. `control.progress` needs a way to hear an event: `zimmo.on("event", name, fn)`, or `control.run` answering progress. Until then it says "Running" and then the answer. |
| I6 | Met: values live, each copyable as a URL, one line when it exposes nothing. | **Met.** |

## 5. Agents and accounts (3.10, mockup 3-10)

| # | Finding | Now |
|---|---|---|
| A1 | **Missing: a face as a picture or a drawing.** | **Fixed.** Draw opens a round pad (white strokes on the face's colour); Photo takes a picture, cut square and made 96 px; both are kept as `face.svg`, and Letter takes them away. `agents/face-drawing.ts`, tested. `r2-agents-drawn-face.png`. |
| A2 | Accounts was a row at the foot of the list. | **Fixed.** Agents and Accounts are a choice at the top, as in the mockup's window. `r2-agents-accounts.png`. |
| A3 | An agent's page had tabs, a form and a Save button. | **Fixed.** One page: a 56 px face, the name, what it is doing, Talk; its settings as rows (name, face, runtime, model, paid by, brief, permission), each saved the moment it is settled; Reset and Delete at the foot. `before-agents-wide-light.png`, `r3-agents-wide-light.png`. |
| A4 | "Its conversations" was one stream of events. | **Fixed.** A line a turn (what was asked, and when: "Today, 14:02"), opened in place. |
| A5 | New agent was a primary button above the list. | **Fixed.** At the foot of the list, as in the mockup; the narrator stays apart above it. |
| A6 | "Sign in and out; keys for apps." | **Needs the core.** There is no call to sign in to a login, and none for an app's keys. Accounts adds an API key or a login's folder and removes one, and says the rest is not built. |
| A7 | Agents opens 760 by 600. | **Needs the core.** The mockup is 860 by 640. |

## 6. Settings (3.13, mockup 3-13)

| # | Finding | Now |
|---|---|---|
| S1 | One long page of boxes. | **Fixed.** Sections in a list (General, Deck and sync, Shortcuts, Agents, Accessibility), the chosen one beside it as rows of a label and a control; below 600 px every section follows the last. `before-settings-wide-light.png`, `r3-settings-wide-light.png`. |
| S2 | "System". | **Fixed.** "As the Mac", in the choice control. |
| S3 | The mockup's General has the three shortcuts a person reaches for first. | **Fixed.** Open anything, Edit mode, Find on this canvas are on General; the whole list is under Shortcuts. |
| S4 | The deck folder's "Change" button. | **Needs the core.** The folder is chosen when the core starts. The row shows the path and copies it. |
| S5 | Sync. | **Not built, and says so.** The switch is off and cannot be turned on; the server field is kept. |
| S6 | Shortcuts cannot be changed. | **Left.** The shell and the editor do not read `settings.shortcuts` yet; the list shows a person's own keys where the settings name any. |

## 7. Documents (3.17)

There is no mockup of Documents itself (3-17 is the launcher listing it).

| # | Finding | Now |
|---|---|---|
| D1 | **Missing: rename and delete.** | **Fixed.** A menu on the open document: Rename (`file.move`, asked in the app's own panel) and Move to the trash (`file.remove`, asked first). `r2-documents-menu.png`. |
| D2 | A file said only its size. | **Fixed.** When it last changed, and its size (`file.list`'s `changed`). |
| D3 | Met: markdown written with a preview beside it; an edit on disk shown as a line diff to accept or reject. | **Met.** `r2-documents-changed.png`. |
| D4 | Word and Google Docs. | **Not built, and says so** in one line. Needs the core to read and write those files. |
| D5 | Folders cannot be made, and a file cannot be moved to another folder. | **Left.** `file.move` would do it; nothing in the spec asks for it yet. |

## 8. The phone (3.15)

Each app reads at 360 px wide, light and dark (`r3-<app>-360-light.png`, `-360-dark.png`): a list
and its page take turns with a way back; Progress keeps a rail of faces; Settings is one page;
everything pressed is 40 px or more; nothing is wider than the window (checked). Opening the
Inspector and Progress as sheets from the bottom is the shell's.

## What is needed from others

- **Core**: a version for a canvas's picture or read (H2); which step an event belongs to (P8);
  sign in and keys for apps (A6); window sizes in `app.list` to match the mockups: history
  900 by 640, agents 860 by 640, settings 720 by 590, inspector 372 wide (H10, A7).
- **Bridge**: a way for an app to hear an event, for a control's progress (I5). It would also let
  the apps stop reading on a clock.
- **Shell**: read `settings.shortcuts` (S6).
