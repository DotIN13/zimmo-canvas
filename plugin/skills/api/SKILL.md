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
| `card.create` | Make a card: its folder, its manifest and a first index.html. | `title`, `name?`, `html?`, `size?`, `grow?` | person, agent, card, app | deck |
| `card.read` | A card's manifest, parts and state, now or at an earlier version. | `url`, `version?` | person, agent, card, app | none |
| `card.history` | A card's changes to its code and its state, newest first. | `url`, `kind?`, `limit?` | person, agent, card, app | none |
| `card.diff` | What differs between two versions of a card. | `url`, `version`, `base?` | person, agent, card, app | none |
| `card.restore` | Bring a card's code, its state or both back to an earlier version, as a new change on top. | `url`, `version`, `include` | person, agent, card, app | deck |
| `card.label` | Name a version, so it is kept for good. | `url`, `version`, `label` | person, agent, card, app | deck |
| `card.duplicate` | A separate copy of a card, with a history of its own. | `url`, `title?` | person, agent, card, app | deck |
| `card.remove` | Move a card to the trash. | `url` | person, agent, card, app | deck |
| `card.started` | The page says whether a card started with its newest code. | `url`, `version?`, `ok`, `error?` | person | none |
| `card.measured` | The page says how tall a card's contents are at a width. A placement that grows with them is made as tall: the item named, or with a url every one of that width. | `url?`, `canvas?`, `item?`, `width`, `height`, `across?`, `follows?` | person | deck |

## state

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `state.read` | A card's or app's state, with its computed values; or, with at, its own state as it stood then. With since (and until), the deltas between two points instead. Nothing is pushed to an agent unless it subscribes (state.subscribe): reading is how an agent catches up to a point in time. | `url`, `pointer?`, `at?`, `since?`, `until?` | person, agent, card, app | none |
| `state.set` | Set one key of a card's or app's state, or of one instance's (D.12): the URL says whose. | `url`, `key`, `value`, `quiet?` | person, agent, card, app | deck |
| `state.subscribe` | Follow a card's or app's state: the person's changes to it are told to you as deltas as they come (each changed key, before and after; never the whole state), one message for everything changed within three seconds, until state.unsubscribe. Answers the version the deltas follow from, and the whole state too with full. No agent is told of a state it does not follow. | `url`, `full?` | agent | none |
| `state.unsubscribe` | Stop following a card's or app's state. | `url` | agent | none |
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
| `workspace.read` | The person's workspace: the desktop in front, each canvas's camera and windows, and which agent's chat is open. | none | person, agent, card, app | none |
| `workspace.update` | Change part of the workspace: a camera, or which agent's chat is open. | `set` | person, agent, card, app | none |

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
| `runtime.install` | Installs a runtime ZimmoCanvas keeps for itself (its Descriptor's install.managed), or brings it up to date, into ZimmoCanvas's own folder; the person never installs one. Done on a runtime's first use and once a day unless Settings, Agents, turns updates off. Agents of a runtime that changed start anew between turns. | `runtime` | person, app | none |

## agent

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `agent.list` | Every agent. | none | person, agent, card, app | none |
| `agent.create` | Make an agent. | `name`, `runtime?`, `model?`, `account?`, `brief?`, `face?`, `namesItself?`, `permission?`, `effort?`, `skills?`, `mcp?`, `assistant?`, `folders?` | person, agent, card, app | deck |
| `agent.update` | Change an agent's name, face, model, account, brief or permission; model, thinking level and permission apply at once when the runtime can, else at its next start. An agent may change its own name and face, and is told to at its first start when it was made with namesItself. | `agent`, `set` | person, agent, card, app | deck |
| `agent.reset` | Forget an agent's conversations and its runtime's session; keep the agent. | `agent` | person, agent, card, app | deck |
| `agent.remove` | Delete an agent. | `agent` | person, agent, card, app | deck |
| `agent.send` | Send an agent a message. During a turn it is added to the turn when the runtime can be steered and `when` is not "after"; else it queues behind the turn. From a card or an app it queues unless `when` says "now" outright, as a composer does for words the person typed in it. A message that starts with one of ZimmoCanvas's commands (/status, /usage, /model, /help) is answered by the core. | `agent`, `message`, `subject?`, `selection?`, `attachments?`, `when?` | person, agent, card, app | none |
| `agent.queue` | An agent's queue: list it, edit or remove one message, move one, send one now (added to the turn when the runtime can be steered), or let a held queue go on. | `agent`, `action?`, `turn?`, `message?`, `to?` | person, agent, card, app | none |
| `agent.recall` | Take back words added to an agent's running turn that it has not read yet (Agent.steers): its runtime drops them, and they were never said. Answers the words, for the field they go back to. Refused as a conflict once the agent has read them. | `agent`, `steer` | person, agent, card, app | none |
| `agent.commands` | The slash commands an agent takes: ZimmoCanvas's own and its runtime's. | `agent` | person, agent, card, app | none |

## skill

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `skill.read` | A ZimmoCanvas skill's text (how to draw, make a card or an app, every canvas item, what cards are handed, every call, how to narrate or assist): read the one the job needs. With no name, each skill's name and what it is for. | `name?` | agent, person | none |

## agent

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `agent.wake` | Start an agent's runtime with no turn, as the person switches to it, so its own commands (/compact) and how full its conversation is show before the first message. Answers once the runtime is ready and has listed its commands, having asked what fills its window when the runtime can say. Nothing is sent to the model. | `agent` | person, app | none |
| `agent.rewind` | Take an agent's conversation back to before one of its turns. With undo, the changes its turns made from there on are taken back too. | `agent`, `turn`, `undo?` | person, agent, card, app | none |
| `agent.fork` | Start a second agent from one of an agent's turns: the same record, a copy of the conversation up to that turn. | `agent`, `turn`, `name?` | person, app | none |
| `agent.export` | An agent's conversation as Markdown. | `agent` | person, agent, card, app | none |
| `agent.context` | What fills an agent's context window, part by part, as its runtime says it: the system prompt, built-in tools, ZimmoCanvas and MCP tools, skills, memory files, helper agents, the conversation, what is kept for compacting and what is free, each with its tokens and, for the larger ones, what is inside. The runtime is started for it when it is not running. Only a runtime whose can.context is true answers. | `agent` | person, agent, card, app | none |

## usage

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `usage.read` | What agents' turns used: tokens and cost, by agent, by day and by the account that paid, and each account's plan limits as last known. | `agent?`, `days?`, `offset?` | person, agent, card, app | none |
| `usage.limits` | Ask each account's runtime how far its plan is used, with no turn and no cost, and answer what is then known. Takes a second or two. | none | person, app | none |

## models

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `models.list` | The models an account can use, as its runtime last listed them, else the runtime's own list. | `runtime?`, `account?` | person, agent, card, app | none |

## agent

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `agent.stop` | Stop an agent's turn. | `agent` | person, agent, card, app | none |
| `agent.answer` | Answer a question an agent's runtime asked. | `agent`, `ask`, `value` | person, card, app | none |
| `agent.events` | The events of an agent's conversation, in a range. | `agent`, `range?`, `brief?` | person, agent, card, app | none |

## progress

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `progress.read` | Tasks and their reports, newest first: one task, an agent's tasks, or all of them. | `task?`, `agent?`, `limit?` | person, agent, card, app | none |
| `progress.plan` | An agent says what it is about to do on its task, before it starts: the task and its steps with goal and expectation. | `task`, `steps` | agent | none |
| `progress.update` | Change a task's report step by step; the narrator's call. | `task?`, `agent?`, `new?`, `changes` | person, agent, card, app | none |
| `progress.templates` | The templates a task's picture may start from: free HTML with the page's t- classes, each with what it is for. | none | person, agent, card, app | none |

## presence

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `presence.set` | An agent says where it is working on a canvas. On Zimmo Cloud, the person at a page says it, for the others editing the canvas with them (C.9). | `canvas`, `items?`, `position?`, `status?` | agent | none |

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
| `file.read` | Read a text file of the deck, or anywhere on the server by a file:/// URL (D.10). A picture (png, jpg, gif, webp, up to 5 MB) is handed to an agent to look at, answered as { picture, type, bytes }; a PDF is read with pdf.extract. | `url` | person, agent, card, app | none |
| `file.write` | Write a text file of the deck. A card's part written this way is taken into its history. | `url`, `content` | person, agent, card, app | deck |
| `file.list` | The files in a folder of the deck, or on the server by a file:/// URL. | `path` | person, agent, card, app | none |
| `file.places` | Where a folder chooser starts (3.23): the person's own folders on the server (Home, Desktop, Documents, Downloads and the like) and its disks (C:, D: on Windows; / and mounted disks on macOS and Linux), each with its path and file:/// URL. | none | person, app | none |
| `file.folder` | Makes a folder on the server by its file:/// URL: a folder chooser's New folder. | `url` | person, app | deck |
| `file.move` | Move or rename a file of the deck. A moved asset leaves a line in .zc/moves.json, so URLs written before still resolve. | `url`, `to` | person, agent, card, app | deck |
| `file.remove` | Move a file of the deck to the trash, where it waits 30 days. | `url` | person, agent, card, app | deck |

## asset

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `asset.put` | Save a picture or another file into assets/, under a project: its bytes as base64, whole (up to 64 MB) or in parts (more, upload; up to 2 GB), or a file of the deck or the server copied in by its address (from; up to 64 MB). Answers its #asset/ address, which cards, apps and reports load. | `project?`, `name?`, `base64?`, `from?`, `more?`, `upload?`, `stop?` | person, agent, card, app | deck |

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
| `picture.get` | A picture of a canvas, an item of one or a card at a size, kept current. Until a newer one is drawn the last is answered with stale true, and picture.changed says when it is ready; with wait, the answer waits for it. An agent is given the picture itself, to look at what it made. | `url`, `width`, `wait?`, `height?`, `size?`, `theme?` | person, agent, card, app | none |

## app

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `app.list` | Every app, built in and the person's own. | none | person, agent, card, app | none |
| `app.openers` | The apps that open a file, the one chosen for its kind first (D.10): "Open with". | `url` | person, agent, card, app | none |
| `app.restart` | Stop and start a server app. | `app` | person, agent, card, app | none |
| `app.build` | Build an app now with the command its app.json names (D.14), or once more after a build that runs; answers how it ended. | `app` | person, agent, card, app | none |
| `app.logs` | The last lines a server app wrote. | `app`, `lines?` | person, agent, card, app | none |

## settings

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `settings.read` | The person's settings: theme, accent colour, quiet hours, language, shortcuts, sync, screen reader support. | none | person, agent, card, app | none |
| `settings.update` | Change settings, and answer them as they now are, with their version (one more with each change). What agents may reach (agents.sandbox: { on, folders: [{ path, access: read | write | block }] }) and the folders apps may open files from (filesystem) are the person's to change, by hand or through an app such as Settings; an agent or a card is refused. A list is better changed one entry at a time, with sandbox.update and filesystem.update. | `set` | person, agent, card, app | none |

## sandbox

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `sandbox.update` | Change the agents' sandbox (agents.sandbox.folders in the settings): add a folder agents may use when the sandbox is on, change its access (read only, read and write, or blocked), or take it out (no access), on the list as it is now (3.23). The deck is always open and is never listed. Answers the settings, with their version. The person's alone: an agent or a card is refused. | `path`, `access?` | person, agent, card, app | none |

## filesystem

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `filesystem.update` | Change what apps may open on the server's filesystem (filesystem in the settings): add a folder Documents and Preview may open files from (a place), or take it out (remove), on the list as it is now (3.13). It gives agents no access. Answers the settings, with their version. The person's alone: an agent or a card is refused. | `url`, `remove?` | person, agent, card, app | none |

## account

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `account.list` | The accounts agents can be paid by, per runtime. | none | person, agent, card, app | none |
| `account.add` | Add an API key for agents to be paid by. A Claude subscription or Console account is signed in with account.signin instead, into a folder ZimmoCanvas makes and keeps. | `title`, `runtime?`, `key?` | person, card, app | none |
| `account.signin` | Signs in to an account of an agent runtime, the way the runtime's own CLI does, into a folder of its own: start answers the sign-in page to open (and, for a device code, the code to enter there); code hands the runtime the code the browser shows at the end and answers the account; status says where it is (a sign-in can finish in the browser alone, as a device code always does); cancel stops it. One at a time. ZimmoCanvas keeps no tokens: the runtime writes its credentials into the account's folder. | `action`, `runtime?`, `method?`, `code?` | person, card, app | none |
| `account.remove` | Remove an account. Agents it paid for go back to the server's Claude login. | `account` | person, card, app | none |

## notify

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `notify.send` | Send the person a notification (spec B.9): a question, something to review, or something to know. Sent again with the same key, the one already sent is changed. | `key?`, `kind`, `title`, `text?`, `picture?`, `where`, `answers?`, `task?`, `expires?` | agent, card, app | none |
| `notify.update` | Change a notification you sent, by its id or your key. | `id?`, `key?`, `title?`, `text?`, `picture?`, `where?`, `answers?`, `state?` | agent, card, app | none |
| `notify.withdraw` | Take back a notification you sent that is not needed any more. | `id?`, `key?` | agent, card, app | none |
| `notify.list` | Notifications, newest first: every one for the person, a sender's own for anyone else. | `state?`, `since?`, `limit?` | person, agent, card, app | none |
| `notify.answer` | The person answers a notification with one of its answers. | `id`, `answer`, `on?` | person | none |
| `notify.seen` | The person has seen these notifications. | `ids` | person | none |
| `notify.dismiss` | The person sets these aside: settled ones leave the center, and one that waited stops waiting. | `ids` | person | none |

## agent

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `agent.roster` | Every agent a personal assistant may send work to (not the narrator, not an assistant): what it is for, its model and how costly it is, what it is doing now, how much waits for it, whether it can take words into a running turn, and its recent tasks. | none | person, agent | none |

## assistant

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `assistant.ask` | An assistant asks a worker a short question that starts no work: added to its running turn when it can be, else answered in a short turn. At most three out at once. The answer comes back to the assistant as a message. | `agent`, `question`, `about?` | agent | none |
| `assistant.plan` | An assistant's routing card: one row for each separate task the person asked for, never parts of one task. Each goes whole to one agent (to: its id), or to a new agent it proposes (to: { new: { name, brief, model, effort } }). Shown in the conversation for the person to send, unless the assistant's rule lets it go at once (always; or sure, with every row sure). A new agent always waits for the person. | `tasks`, `learned?` | agent | none |
| `assistant.send` | Sends a waiting plan: each task not dropped goes whole to its agent, a new agent is made first. The person sends from the card, with changes, in the page or in an app that shows the card; the assistant itself only a plan its rule lets go alone. | `plan`, `changes?` | person, agent, app | none |
| `assistant.drop` | Drops a waiting plan: nothing is sent. The person drops it from the card, in the page or in an app that shows the card. | `plan` | person, agent, app | none |
| `assistant.move` | Hands a task an assistant sent to another worker: taken off the first (out of its queue, or its turn stopped), and sent to the other with where it stands. A task added to a running turn cannot be moved alone. | `agent`, `turn`, `to` | person, agent | none |
| `assistant.stop` | Stops a task an assistant sent: out of its worker's queue, or its turn stopped. | `agent`, `turn` | person, agent | none |
| `assistant.reply` | An assistant answers a worker's question for the person, on a task it sent, and says where the answer comes from. Never a permission: those are the person's. The person can change the answer. | `id`, `answer`, `from` | agent | none |
| `assistant.overrule` | The person changes an answer an assistant gave a worker; the worker is told. | `id`, `answer` | person | none |
| `assistant.plans` | An assistant's plans, newest first. | `agent?` | person, agent | none |

## sync

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `sync.status` | How sync between this machine and the cloud stands (spec B.7): whether it is on, the account and machine, what is still waiting to be sent, and what needs the person. | none | person, agent, card, app | none |
| `sync.signin` | Sign this machine in to an account on the cloud. Answers a short code and an address: the person opens the address on any device, signs in there and types the code, and this machine is then a machine of that account. The password never reaches this machine. The person's alone. | `cloud?`, `name?` | person, app | none |
| `sync.signout` | Sign this machine out: its key is thrown away and the account forgets it. The deck stays as it is on this machine. The person's alone. | none | person, app | none |
| `sync.set` | Pause sync or take it up again on this machine, or set the size over which a file waits to be asked for. Sync is on from signing in, and there is no deck to choose: an account has one. The person's alone. | `on?`, `large?` | person, app | none |
| `sync.machines` | The account, its machines and its one deck, as the cloud lists them: what Zimmo Cloud's own page shows. | none | person, app | none |
| `sync.remove` | Remove a machine from the account: its key stops working at once. The person's alone. | `machine` | person, app | none |
| `sync.fetch` | Bring a file here that waited to be asked for because it is large: its bytes are asked of the machine that has them, and it arrives when that machine is next on the line. | `url` | person, agent, card, app | none |

## app

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `app.versions` | An app's versions, newest first: the commits of its repository (D.15), one for each agent's turn that changed it and for the person's own edits. | `app`, `limit?` | person, agent, card, app | none |
| `app.restore` | Put an earlier version of an app back: a new commit that makes its files what they were at that one, so nothing after it is lost (D.15). | `app`, `commit` | person, agent | deck |
| `app.publish` | Keep an app in a repository the person's other machines can fetch it from (D.15): what it holds is sent there, and the deck's pin names the repository from then on. The files about to leave are looked through for keys and passwords first. | `app`, `repo?`, `private?` | person | deck |
| `app.add` | Add an app from a repository, at a commit (D.15). It is someone else's unless mine is true, and someone else's runs no command until the person allows exactly the commands it names. | `repo`, `commit?`, `name?`, `mine?` | person | deck |
| `app.update` | Move an app to a newer commit of its repository: the one given, or the newest of the branch it follows (D.15). For someone else's app this is how an update is taken; it is never taken by itself. | `app`, `commit?` | person | deck |

## share

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `share.preview` | Make the copy of a canvas that sharing it would send (B.10), and say what is in it: every file with its size, and what was left out and how much of it. Nothing leaves the machine. The copy holds no script, no history and nothing of who made what. | `canvas`, `frame?`, `live?` | person, agent, card, app | none |
| `share.export` | Write the shared copy of a canvas (B.10) as a folder on this machine: the pen file, the pictures, the still pages. The person's own act: no agent, card or app may share. | `canvas`, `frame?`, `live?`, `folder` | person | none |
| `share.create` | Share a canvas through the cloud (B.10): the copy share.preview shows is sent, and the answer is the link. The copy holds no script, no history, no prompts and nothing of who made what. The person's own act: no agent, card or app may share. | `canvas`, `frame?`, `who?`, `fork?`, `live?`, `follows?`, `licence?` | person | deck |
| `share.update` | Send a shared canvas as it is now, as the share's next version (B.10). Nothing is sent when the copy would show nothing new. Only on the machine that made the share. | `share` | person | deck |
| `share.set` | Change how a share stands (B.10): who may look, whether it may be forked, whether cards' own files go along, how it follows its canvas. | `share`, `who?`, `fork?`, `live?`, `follows?`, `licence?` | person | deck |
| `share.revoke` | Take a share away (B.10): its link opens nothing from then on, at any version. Forks already made stay with whoever made them. | `share` | person | deck |
| `share.list` | The shares of the account this machine is signed in to (B.10), newest first, each with its link, who may look and how often it was looked at. | `canvas?` | person, agent, app | none |

## canvas

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `canvas.fork` | Make a canvas of this deck from someone's shared canvas (B.10). Its items and pictures arrive as they are; each card arrives as its picture, with its still page to look inside, and runs nothing until the canvas is trusted. What arrives is checked file by file and taken in by the same allowlist a copy is made from. The fork is the forker's own from then on. | `address`, `title?`, `group?`, `trust?` | person | deck |
| `canvas.origin` | Where a forked canvas came from (B.10): the share, its owner, the version the fork holds, and what is trusted. | `canvas`, `check?` | person, agent, card, app | none |
| `canvas.take` | Bring the owner's newer version into a fork (B.10). Item by item and field by field: what the owner changed is taken where the forker left it alone, and what the forker changed stays. Cards that were trusted keep running the code that was trusted. | `canvas` | person | document |
| `canvas.trust` | Trust a forked canvas (B.10): its cards become cards of this deck and run their own code, with everything a card may do. Given to the version the fork holds; a newer version taken later runs nothing new until it is trusted too. The person's alone to give. | `canvas` | person | deck |
| `canvas.untrust` | Take back the trust given to a forked canvas (B.10): its cards go back to pictures, and their code is put in the trash. | `canvas` | person | deck |

## sync

| Call | What it does | Arguments | Who | Changes |
|---|---|---|---|---|
| `sync.check` | Compare what this machine holds with what the cloud holds, now and not at the hour (B.7). For each history both have the same changes of, a short name of its state is compared; one held differently is damaged on one side: this machine's copy goes to the trash, the cloud's takes its place, and a notification says so. The answer comes in sync.status as checked. | none | person, agent, app | none |

## Events

| Event | What it says | Heard by |
|---|---|---|
| `deck.changed` | The list of canvases, cards or apps changed. | everyone |
| `canvas.changed` | A canvas changed. | everyone |
| `card.changed` | A card's code changed; the page refreshes or restyles it. | everyone |
| `asset.changed` | A file in assets/ was written or removed; a card that loads it starts again. | everyone |
| `state.changed` | A card's or app's state changed; the card hears it. | everyone |
| `exposure.changed` | What a card or app exposes changed. | everyone |
| `control.request` | The core asks the page to run a control on a card or app it has open. | the person |
| `control.progress` | A running control says how far it has got. | everyone |
| `window.changed` | A window opened, closed, moved, came forward or changed mode. | the person |
| `desktop.changed` | The desktop in front changed. | the person |
| `workspace.changed` | The workspace changed on another device. | the person |
| `agent.changed` | An agent was made, changed or removed, or its status changed. | everyone |
| `agent.event` | One more event of an agent's conversation. | watchers |
| `agent.delta` | Words of an agent's reply as they are written (E.2 delta): only the new words, not kept; the closing message holds them whole. | watchers |
| `agent.presence` | Where an agent is working on a canvas. | everyone |
| `person.presence` | Where another person is working on a canvas edited together on Zimmo Cloud (C.9). Said to the other pages that follow the canvas; a time that has passed takes the mark away. | everyone |
| `progress.changed` | A task or its report changed. | everyone |
| `link.broken` | A link's target is gone. | everyone |
| `app.changed` | A server app's state changed, or an app's build started, ended or failed. | everyone |
| `settings.changed` | Settings changed: the settings as they now are, with their version. | the person |
| `picture.changed` | A newer picture of a canvas, a card or a frame is ready. | everyone |
| `outline.changed` | A canvas's outline was remade, at most every 500 ms for one canvas: the canvas changed, or the colour of a card on it did. | everyone |
| `pdf.changed` | What is put on a PDF changed, or the PDF was rewritten; pages showing it hear it. | everyone |
| `open.changed` | A file an app or card is opened on changed (D.10): written by a page, an agent or another program. Every page showing an instance on it hears on("open"). | everyone |
| `notify.changed` | A notification was sent, changed, answered or settled. | everyone |
| `notify.answered` | The person answered a notification; for its sender. | everyone |
| `queue.changed` | An agent's queue changed. | watchers |
| `agent.usage` | An agent's runtime told its usage. | watchers |
| `assistant.planned` | An assistant's plan was made or changed. | watchers |
| `assistant.sent` | An assistant's plan was sent. | watchers |
| `assistant.answered` | A worker answered an assistant's question. | watchers |
| `runtime.changed` | A runtime ZimmoCanvas keeps for itself was installed or brought up to date. | everyone |
| `sync.changed` | Sync's state changed: it went on or off line, something was sent or taken, or something needs the person. | everyone |
