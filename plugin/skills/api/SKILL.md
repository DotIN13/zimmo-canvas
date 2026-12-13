---
name: api
description: Every call of ZimmoCanvas, by group, with its arguments and who may make it, and every event. Read when you need a call your tools do not explain, or write code (a card, an app, a server) that makes calls; the tool canvas_insert is the call canvas.insert.
---

# The API

Generated from `api/zimmo.api.json` by `tools/gen-api.mjs`. Every call can be made by the shell, a card or app through its bridge, and an agent as a tool, unless its Who says otherwise.


## deck

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `deck.read` | The deck: its name, its folder and what it holds. | none | person, agent, card, app | none |

## canvas

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `canvas.list` | Every canvas in the deck, with its Home group and when it last changed. | none | person, agent, card, app | none |
| `canvas.create` | Make a canvas. | `title`, `group?` | person, agent, card, app | deck |
| `canvas.rename` | Change a canvas's title; its name and every URL stay. | `canvas`, `title` | person, agent, card, app | deck |
| `canvas.remove` | Move a whole canvas to the trash, where it waits 30 days (canvas.untrash brings it back). To take an item off a canvas, use canvas.delete. | `canvas` | person, agent, card, app | deck |
| `canvas.untrash` | Bring a canvas trashed with canvas.remove back out of the trash, with its history, its tile back where it stood on Home (in New when its group is gone). The last one trashed under that name comes back. | `canvas` | person, agent, card, app | deck |
| `canvas.read` | A canvas's items as a pen tree, or one item of it. | `canvas`, `item?`, `depth?` | person, agent, card, app | none |
| `canvas.insert` | Add an item to a canvas. | `canvas`, `item`, `parent?`, `index?` | person, agent, card, app | document |
| `canvas.update` | Change fields of an item. | `canvas`, `item`, `set` | person, agent, card, app | document |
| `canvas.delete` | Take an item, and what is in it, off a canvas. To trash the whole canvas, use canvas.remove. | `canvas`, `item` | person, agent, card, app | document |
| `canvas.move` | Move an item to another frame, or to another place among its siblings. | `canvas`, `item`, `parent?`, `index?` | person, agent, card, app | document |
| `canvas.history` | A canvas's changes, newest first. | `canvas`, `limit?` | person, agent, card, app | none |
| `canvas.restore` | Bring a canvas back to an earlier version, as a new change on top. | `canvas`, `version` | person, agent, card, app | document |

## turn

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `turn.undo` | Take back one agent's turn everywhere it reached: canvases, cards' code and state. | `agent`, `turn` | person, agent, card, app | document |

## home

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `home.read` | Home's layout: the groups, and where each canvas's tile sits. | none | person, agent, card, app | none |
| `home.update` | Move or regroup tiles on Home. | `item`, `set` | person, agent, card, app | deck |
| `home.outlines` | The outline of every canvas, which Home draws its tiles from: each canvas's window and a coloured box per item. outline.changed says when one was remade. | none | person, agent, card, app | none |

## card

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `card.list` | Every card in the deck. | none | person, agent, card, app | none |
| `card.create` | Make a card: its folder, its manifest and a first index.html. | `title`, `name?`, `html?`, `size?` | person, agent, card, app | deck |
| `card.read` | A card's manifest, parts and state, now or at an earlier version. | `url`, `version?` | person, agent, card, app | none |
| `card.history` | A card's changes to its code and its state, newest first. | `url`, `kind?`, `limit?` | person, agent, card, app | none |
| `card.diff` | What differs between two versions of a card. | `url`, `version`, `base?` | person, agent, card, app | none |
| `card.restore` | Bring a card's code, its state or both back to an earlier version, as a new change on top. | `url`, `version`, `include` | person, agent, card, app | deck |
| `card.label` | Name a version, so it is kept for good. | `url`, `version`, `label` | person, agent, card, app | deck |
| `card.duplicate` | A separate copy of a card, with a history of its own. | `url`, `title?` | person, agent, card, app | deck |
| `card.remove` | Move a card to the trash. | `url` | person, agent, card, app | deck |
| `card.started` | The page says whether a card started with its newest code. | `url`, `version?`, `ok`, `error?` | person | none |

## state

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `state.read` | A card's or app's state, with its computed values. | `url`, `pointer?` | person, agent, card, app | none |
| `state.set` | Set one key of a card's or app's state, or of one instance's (D.12): the URL says whose. | `url`, `key`, `value`, `quiet?` | person, agent, card, app | deck |
| `state.delete` | Remove one key of a card's or app's state. | `url`, `key` | person, agent, card, app | deck |
| `state.instances` | The instances of a card or app (D.12): each URL it was opened on, when it was last shown, and whether it shows now; newest first. | `url` | person, agent, card, app | none |
| `state.forget` | Drops one instance's own state (D.12). | `url` | person, agent, card, app | deck |

## exposure

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `exposure.read` | What a card or app exposes: its title, state, computed values and controls. | `url` | person, agent, card, app | none |
| `exposure.report` | A card or app tells the core what it exposes; sent by its bridge. | `url`, `exposure` | person, card, app | none |

## control

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `control.run` | Run a control a card or app exposes. It must be open in a page. | `url`, `control`, `args?` | person, agent, card, app | none |
| `control.done` | The page answers a control the core asked it to run. | `request`, `ok`, `value?`, `error?` | person | none |
| `control.report` | The page says how far a running control has got; everyone watching hears control.progress. | `request`, `fraction`, `message?` | person | none |

## link

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `link.resolve` | What a URL points at, and whether it still exists. | `url` | person, agent, card, app | none |
| `link.outgoing` | The links that leave an item. | `item` | person, agent, card, app | none |
| `link.incoming` | What points at a URL. | `url` | person, agent, card, app | none |
| `link.repair` | Point a broken link somewhere else. | `item`, `href`, `newHref` | person, agent, card, app | document |

## search

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `search.find` | Open anything: canvases, cards, items, apps, agents, assets and commands that match. | `query?`, `kinds?`, `limit?` | person, agent, card, app | none |

## workspace

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `workspace.read` | The person's workspace: the desktop in front, each canvas's camera and windows, the composer, the agents' bubbles. | none | person, agent, card, app | none |
| `workspace.update` | Change part of the workspace: a camera, the composer, whether agents are tucked. | `set` | person, agent, card, app | none |

## desktop

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `desktop.show` | Switch to a canvas's desktop, or to Home. | `canvas` | person, agent, card, app | none |

## window

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `window.open` | Open an app or a card in a window, or a file in the app set for its kind (D.10); one already open on that desktop comes forward instead. | `url`, `x?`, `y?`, `width?`, `height?`, `desktop?`, `behind?` | person, agent, card, app | none |
| `window.close` | Close a window. | `window` | person, agent, card, app | none |
| `window.move` | Move or resize a window, or move it to another desktop. | `window`, `x?`, `y?`, `width?`, `height?`, `desktop?`, `everywhere?` | person, agent, card, app | none |
| `window.focus` | Bring a window to the front. | `window` | person, agent, card, app | none |
| `window.mode` | Open, minimize or fill the screen. | `window`, `mode` | person, agent, card, app | none |
| `window.list` | The windows of a desktop. | `desktop?` | person, agent, card, app | none |

## runtime

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `runtime.list` | The agent runtimes this core can run, with their models and accounts. | none | person, agent, card, app | none |

## agent

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `agent.list` | Every agent. | none | person, agent, card, app | none |
| `agent.create` | Make an agent. | `name`, `runtime?`, `model?`, `account?`, `brief?`, `face?`, `permission?` | person, agent, card, app | deck |
| `agent.update` | Change an agent's name, face, model, account, brief or permission. | `agent`, `set` | person, agent, card, app | deck |
| `agent.reset` | Forget an agent's conversations and its runtime's session; keep the agent. | `agent` | person, agent, card, app | deck |
| `agent.remove` | Delete an agent. | `agent` | person, agent, card, app | deck |
| `agent.send` | Send an agent a message; it starts a turn, or queues behind the one running. | `agent`, `message`, `subject?`, `selection?`, `attachments?` | person, agent, card, app | none |
| `agent.stop` | Stop an agent's turn. | `agent` | person, agent, card, app | none |
| `agent.answer` | Answer a question an agent's runtime asked. | `agent`, `ask`, `value` | person, card, app | none |
| `agent.events` | The events of an agent's conversation, in a range. | `agent`, `range?`, `brief?` | person, agent, card, app | none |

## progress

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `progress.read` | One agent's progress story, or every agent's. | `agent?` | person, agent, card, app | none |
| `progress.plan` | An agent says what it is about to do, before it starts: the task and its steps with goal and expectation. | `task`, `steps` | agent | none |
| `progress.update` | Change a progress story step by step; the narrator's call. | `agent`, `changes` | person, agent, card, app | none |

## presence

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `presence.set` | An agent says where it is working on a canvas. | `canvas`, `items?`, `position?`, `status?` | agent | none |

## document

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `document.open` | Open a markdown file as a document (D.11): its words and where it stands. A file over 8 MB or not text is refused; one that cannot be written is readOnly. The file is watched from now on; its words are kept in a history the pages share, reached with document.sync, and a change made while the core was not looking comes in there as edits to review. | `url` | person, agent, card, app | none |
| `document.sync` | A page's typing merged into the document's shared Loro history (D.11) and written to its file, and what the page is missing answered as pieces in the order they happened: each a Loro update, with by set when it was a write the pages did not make (an agent's or another program's), to show as edits to review. Two windows typing at once merge here. | `url`, `update?`, `version?` | person, card, app | deck |
| `document.write` | Put a document's words, whole, into its shared history as the caller and write its file (made again when it was gone). An agent's write is marked with its name, so open pages show it as edits to review. A version is kept once writing has paused for a second. | `url`, `content` | person, agent, card, app | deck |
| `document.read` | A version of a document, or its file as it is now with who made it so. Given the hash already held, an unchanged file answers same. | `url`, `version?`, `hash?` | person, agent, card, app | none |
| `document.history` | The versions kept of a document, newest first: one when typing pauses for a second, and one on each side of a write from outside or a version put back. | `url` | person, agent, card, app | none |
| `document.restore` | Put a version of a document back, as one write by the caller, kept as versions on both sides. | `url`, `version` | person, app | deck |
| `document.settle` | Say that the person accepted or rejected an agent's edit to a document. The agent is told once its edits there have stood settled for three seconds: accepted so many, rejected so many. | `url`, `agent`, `accept` | person, app | none |

## file

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `file.read` | Read a text file of the deck, or anywhere on this device by a file:/// URL (D.10). | `url` | person, agent, card, app | none |
| `file.write` | Write a text file of the deck. A card's part written this way is taken into its history. | `url`, `content` | person, agent, card, app | deck |
| `file.list` | The files in a folder of the deck, or of this device by a file:/// URL. | `path` | person, agent, card, app | none |
| `file.move` | Move or rename a file of the deck. A moved asset leaves a line in .zc/moves.json, so URLs written before still resolve. | `url`, `to` | person, agent, card, app | deck |
| `file.remove` | Move a file of the deck to the trash, where it waits 30 days. | `url` | person, agent, card, app | deck |

## asset

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `asset.put` | Save a picture or another file into assets/, under a project. | `project?`, `name`, `base64` | person, agent, card, app | deck |

## pdf

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `pdf.open` | Opens a PDF for Preview (D.13): what it is, and what is put on it. The page then hears pdf.changed for its URL. | `url` | person, agent, app | none |
| `pdf.change` | Changes what is put on a PDF as one change: each key given is set, a null removes it. The core writes the file within 300 ms. | `url`, `set`, `summary?` | person, agent, app | deck |
| `pdf.unlock` | Hands the core the password that opened a locked PDF; it is kept in .zc/, never in the file, its state or its history. | `url`, `password` | person, app | none |
| `pdf.rebase` | The page rewrote the PDF's pages: these bytes are now the PDF as it came, and the old file is kept as a version. | `url`, `bytes` | person, app | deck |
| `pdf.extract` | Takes pages out as a PDF of their own, without what is put on them. | `url`, `pages`, `newUrl` | person, agent, app | deck |
| `pdf.versions` | The files a PDF was before its pages were rewritten, newest first. | `url` | person, agent, app | none |
| `pdf.restore` | Puts a kept version of a PDF back; the file as it is now is kept as a version first. | `url`, `number` | person, app | deck |

## signature

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `signature.read` | The person's signature, as Preview keeps it in .zc/apps/preview/ (D.13): never in state, never exposed. Null when none was drawn. | none | person, app | none |
| `signature.keep` | Keeps the person's signature for Preview, or forgets it with null. Only the person, or Preview at the person's press. | `signature?` | person, app | none |

## picture

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `picture.get` | A picture of a canvas, an item of one or a card at a size, kept current. Until a newer one is drawn the last is answered with stale true, and picture.changed says when it is ready; with wait, the answer waits for it. An agent is given the picture itself, to look at what it made. | `url`, `width`, `wait?`, `height?`, `theme?` | person, agent, card, app | none |

## app

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `app.list` | Every app, built in and the person's own. | none | person, agent, card, app | none |
| `app.openers` | The apps that open a file, the one chosen for its kind first (D.10): "Open with". | `url` | person, agent, card, app | none |
| `app.restart` | Stop and start a server app. | `app` | person, agent, card, app | none |
| `app.logs` | The last lines a server app wrote. | `app`, `lines?` | person, agent, card, app | none |

## settings

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `settings.read` | The person's settings: theme, accent colour, language, shortcuts, sync, screen reader support. | none | person, agent, card, app | none |
| `settings.update` | Change settings. | `set` | person, agent, card, app | none |

## account

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `account.list` | The accounts agents can be paid by, per runtime. | none | person, agent, card, app | none |
| `account.add` | Add an account for agents to be paid by: an API key, or the folder of another Claude Code login. | `title`, `runtime?`, `key?`, `folder?` | person, card, app | none |
| `account.remove` | Remove an account. Agents it paid for go back to this Mac's own login. | `account` | person, card, app | none |

## Events

| Event | What it says | Heard by |
|---|---|---|
| `deck.changed` | The list of canvases, cards or apps changed. | everyone |
| `canvas.changed` | A canvas changed. | everyone |
| `card.changed` | A card's code changed; the page refreshes or restyles it. | everyone |
| `state.changed` | A card's or app's state changed; the card hears it. | everyone |
| `exposure.changed` | What a card or app exposes changed. | everyone |
| `control.request` | The core asks the page to run a control on a card or app it has open. | the person |
| `control.progress` | A running control says how far it has got. | everyone |
| `window.changed` | A window opened, closed, moved, came forward or changed mode. | the person |
| `desktop.changed` | The desktop in front changed. | the person |
| `workspace.changed` | The workspace changed on another device. | the person |
| `agent.changed` | An agent was made, changed or removed, or its status changed. | everyone |
| `agent.event` | One more event of an agent's conversation. | watchers |
| `agent.presence` | Where an agent is working on a canvas. | everyone |
| `progress.changed` | A progress story changed. | everyone |
| `link.broken` | A link's target is gone. | everyone |
| `app.changed` | A server app's state changed. | everyone |
| `settings.changed` | Settings changed. | the person |
| `picture.changed` | A newer picture of a canvas, a card or a frame is ready. | everyone |
| `outline.changed` | A canvas's outline was remade, at most every 500 ms for one canvas: the canvas changed, or the colour of a card on it did. | everyone |
| `pdf.changed` | What is put on a PDF changed, or the PDF was rewritten; pages showing it hear it. | everyone |
| `open.changed` | A file an app or card is opened on changed (D.10): written by a page, an agent or another program. Every page showing an instance on it hears on("open"). | everyone |
