# ZimmoCanvas: the spec

Version 0.62, 2026-12-14. The program is built and runs from a repository of its own, github.com/DotIN13/zimmo-canvas; section 13 says, design by design, what is built and what is not. This document is the design; change it when a decision changes, and log the decision at the end (section 16).

## 1. What it is

ZimmoCanvas is a canvas-centric workspace for one person and their agents, laid out like the desktops of a Mac. Each canvas is a desktop: it fills the screen as the background, and apps open on it as windows you can drag, resize and stack. Switching canvases is switching desktops, each with its own windows. Whatever window is in front, or the canvas when none is, is what you and your agents talk about. There is no sidebar: the screen is the canvas, with a few floating controls.

What it is for:

- **Thinking on canvases.** Drawings, designs, diagrams and HTML cards together on one infinite surface, drawn by a Rust engine compiled to wasm.
- **Talking to agents over what you see.** Pick any agent, ask about the window in front, or the canvas and your selection on it; the agent sees the same thing.
- **Watching agents work without reading transcripts.** Agents float over the workspace; one narrator agent on Haiku turns every agent's work into short progress stories you can open with a click.

## 2. Principles

1. **One page.** The whole app is one web page. Canvases and cards are drawn in it; only apps run in iframes.
2. **No sandbox, unless the person asks for one.** Everything is written by the person or their agents. Cards run in the page with full access; apps run in same-origin iframes with full access. Safety comes from history: every change is attributed and can be undone (sections 3.12 and 12). The person may switch on a sandbox for agents, which keeps them to the deck and the folders the person lists (3.23). A canvas that came from someone else brings no script that runs until the person trusts that canvas (B.10).
3. **A canvas is a desktop.** One canvas fills the screen as the background; apps open on it as windows, as on a Mac, and each canvas keeps its own windows. Cards and apps can also sit on a canvas itself.
4. **Minimal chrome.** No sidebar, no permanent panels. Controls float, appear when needed, and get out of the way.
5. **One engine.** One set of Rust crates owns the document, layout, text, picking and the editor. It runs in every page as wasm, where each frame and gesture is handled, and again inside the core, natively, for work no page is part of.
6. **Everything is linkable.** Every item, card, app, state value and control has a URL, so links, agents and the composer can point at it.
7. **Its own tools are apps.** Progress, Shadowheart, Documents and the rest are apps on the same bridge as anyone's (3.17).
8. **A whiteboard first.** A canvas opens ready to change: what the pointer is over lights up, a press selects it and the same press drags it, while cards and apps stay live. Browse mode, where nothing moves, is one key away.
9. **One owner, changes not copies.** Each canvas, with its file, and the settings has one owner that handles what comes to it one step at a time, each step whole: a page's edit, a file changed on disk, a save. What travels is a change and what it was made from, never a whole copy: a file edited outside is merged from the version it was read at, a list in the settings is changed one entry at a time. Every copy that is read carries its version, and one older than a copy already seen is never put back. So two changes close together both stay, whatever order they land in.

## 3. Screens

What each screen must hold and do. How they look is left to the designer: the only fixed rules are no sidebar, no permanent panels, and controls that float over the content and get out of the way (principle 4). Each screen has a first mockup above it on the canvas, drawn as pen frames to react to and change by hand; they are a starting point, not the final look. "Always there" below means visible whenever that screen is in front; everything else appears on demand.

### 3.1 The frame around every desktop

Always there, on every screen:

- **The desktop's canvas**: a way to Home (3.16) and its name, which opens the menu of canvases: a field that finds one by its title and makes one of that title, Home, the five opened last, New canvas, and for the canvas in front Rename, Share, History and Move to trash. The arrows and Enter work it from the field. On a phone Home is in the menu alone. A canvas an agent is changing shows that agent's colour.
- **Windows** (3.3) of this desktop, over the canvas.
- **Browse or edit**: which mode the canvas is in, and the control that switches it (3.2).
- **Open anything** (3.4) and its key (⌘K).
- **Light and dark**, and **the person's menu** (accounts, settings, sign out).
- **The agents** (3.6): a face for each, floating over the canvas, and the chat that opens beside one (3.5). The bottom edge holds no composer: it is the canvas's.
- **What draws over what**, bottom to top: the canvas (with the bars on its selection), apps (the windows), apps' layers (D.16: the agents' faces and their peek), then the floating controls (the canvas's name, browse or edit, the tools, open anything, light and dark, the person's button, zoom and new canvas) and the menus they open. The launcher, find, an item's menu and notices come above them all. A layer takes a press only where it is solid, so the canvas and the windows under the rest of it are worked on as if it were not there. A window filling the screen (full screen, or any window but a sheet on a phone) hides the floating controls and the layers while it is open, as full screen on a Mac hides the menu bar, so its own top row is never under them. A layer showing a sheet on a small screen is in front of the floating controls for as long as the sheet is open.
- The frame's words and controls are interface, never text to select, and a pinch over them zooms nothing: the browser's page itself never zooms, only the canvas does.

### 3.2 The desktop: a canvas in the background

- The canvas edge to edge: drawings, HTML cards, apps, notes, links, panned and zoomed freely.
- **Edit, by default**: a canvas opens as a whiteboard, with nothing to switch on first. Its tools: select, hand, frame, text, note, shape, arrow, link, card (place an HTML card), insert (picture, file, app, document; files are saved in assets/). The current tool is clear.
- **Hover**: what a press would take lights up before the press: an item's own outline (round on a round item, along the line of an arrow), a handle under the pointer, a region's name. What lights up is what the press takes, and the cursor says what the press will do.
- **Press and drag**: a press selects on the way down, drawn in that same frame, and the same press, moved, drags: nothing is pressed once to select and again to move. Shift adds an item or takes it out. A drag from empty canvas draws a marquee that takes what it touches. A drag near the edge of the screen pans the canvas along. An item in a row or a column follows the pointer like any other, and glides into the place it takes.
- **What a press takes**: what the pointer touches, the topmost item drawn there, however deep it sits in groups and frames: a shape inside a group, the label on a button, a frame's own fill where nothing is on it. Hover lights the same item, so nothing is selected outside-in and nothing has to be gone into first; no key changes it, and Command held through a drag moves the touched item with snapping off. A double press types into words. A frame with no fill that lays out nothing is a **region**, an outline round things: its ground is the canvas's own (a marquee starts there), and the region is picked up by its name or its edge.
- **Cards and apps, live when asked**: in browse mode their buttons, inputs, links and text work at once. In edit mode a card or an app is an object like any other: a press selects it, a drag inside it or on its tab (its name, above its top left corner, shown while it is hovered or selected) moves it, and its corners and sides resize it. A double click on it makes it active, and does nothing more: from the next click its content takes the pointer and the keyboard, until Escape or a press on the canvas. A secondary press on it opens the canvas's menu for it. A card longer than its box scrolls inside it; a swipe it cannot take (past its end, or across a card that scrolls only up and down) pans the canvas.
- **Arrows**: an arrow is an item of its own (7.3). A press on its line selects it, with a handle on each end and one in the middle. Dragging an end joins it to the item it is dropped on (to the side it is dropped near, or to whichever side faces the other end when dropped in the middle) or leaves it free on the canvas; dragging the middle bends the line; a double press types its label. A selected item shows a link handle outside each of its four sides; a drag from one draws an arrow out of that side, or, let go on nothing, asks what to link to. An arrow follows the items it joins as they move.
- **The selection**: a 1.5 px outline in the accent colour with four small square handles on its corners and four link handles outside the middle of its sides; its sides resize too, and a drag from just outside a corner turns it. Its size shows only while it is resized. Several items have an outline each and one box round them all. A small bar floats by the selection with what can be done to it; for an arrow: straight, curved or elbow, its heads, dashed, flip, its label. No glow and no shadow. Agents' edits in progress show in their colour with their cursor and name, in both modes.
- **Typing**: a double press on a text, a note or a frame holding only words types in it, as Enter does with one selected; a double press on empty canvas starts a text there.
- **Browse, when asked**: one control or the E key switches the canvas to browse mode and back, and each canvas remembers which it was in. In browse mode it reads like a page: text in drawings can be selected and copied, link chips and text links follow with one press, nothing moves when pressed, and there are no outlines or handles.
- **On a card or app**: a way into its inspector (3.8) and to open it in a window, in both modes.
- **On an item with links**: chips for links that leave the canvas, a count of links coming in (3.9).
- **Zoom**: the zoom level, zoom to fit, zoom to selection, and a way back to where you were after following a link. Zooming into a canvas from Home, or out of it to Home, folds the composer.
- **Find**: a bar on ⌘F that searches this canvas's text and its cards', marks the matches and flies to each.
- **Layers**: the drawing at the bottom, cards and apps over it, the engine's outlines and handles over those, the floating controls and windows on top. Something drawn after a card that lies over it shows over the live card, and the card still works under it.
- States: empty canvas (a short hint of what to do first), loading, a canvas changed by someone else while open (their changes appear live, attributed).

### 3.3 Windows

- Apps open as windows on the desktop in front: a title bar with the app's name and icon, close, minimize and full-screen controls; drag to move, edges to resize; pressing a window, its title bar or anything in it, brings it to the front. A window being dragged goes only where the pointer takes it: nothing that comes from elsewhere moves it meanwhile.
- A card opened whole opens in a window too, at its own size, with the canvas it lives on one press away.
- **A window for each thing opened**: an app can be opened on something, as Documents is on a file or the Inspector on a card. Each thing has a window of its own, named for it, and opening it again brings that window forward.
- Each desktop keeps its own windows, as on a Mac: switching canvases shows that canvas's windows. A window can be moved to another desktop, or set to show on every desktop.
- Minimized windows, chats (3.5) among them, tuck into a tray, a row at the bottom edge that shows when the pointer nears it; ⌘` cycles the windows of this desktop; double-pressing a title bar fills the screen.
- A new window opens at its app's or card's own size at a set place (250 across and 64 down, each next one 36 and 30 further, starting over after six); one closed on a desktop opens again where it was.
- Agents' windows open on top but never take the person's focus.
- An app's window shows restart, reload and, for a server app, its server's state (running, starting, stopped, failed with the error).
- States: an app that failed to load (the error and a restart), an app still starting.

### 3.4 Open anything (the launcher)

- One search field over canvases, cards, apps, agents, items on any canvas by name, files, and commands (new canvas, new card, new agent, toggle theme, show history).
- Results grouped by kind, each with where it lives; recent ones first when the field is empty.
- Enter opens it: a canvas becomes the desktop, a card or app opens in a window, an item on this canvas is flown to.
- Also used to choose a link's target (3.9) and the composer's agent (3.5).

### 3.5 The chat: conversation and composer

- **A chat is of one agent, and is a window like any other** (3.3): the Agents app opened on that agent (D.10, `#app/agents?open=%23agent/<id>`), with the agent's face and name in its title bar. So it stacks with the apps' windows, is moved, sized, minimized, filled to the screen and closed as they are, and may be moved to another canvas or shown on all. Each canvas has its own chats open, as it has its own windows, so two browser tabs on two canvases show two sets.
- **It opens** on a press on the agent's face (3.6), on ⌘J or "/" (the agent spoken to last), on a link to an agent anywhere (`#agent/<id>`), and on a message found by open anything, which it scrolls to; its message field has the keys at once. The first time on a canvas it stands beside its agent's face, or where another chat has that place, clear of the chats there, as large as the last one was made; after that it opens where it was closed. A press on a face brings its chat to the front; on the face of the one in front, it closes it, as ⌘J does.
- **Pressing or typing in it** brings it to the front. The message stays about what was in front before the chat: the window, or the canvas and its selection.
- **On a phone** it is a sheet from the bottom edge, in front of the page's own controls.
- **An agent that is gone** leaves its chat's window saying so until it is closed.
- **Its menu (…)**, at the end of the tabs, has Open in Progress, Agent settings, what the app adds, and the accounts that can pay for the agent, the one that does marked, to change there as in the composer's menu (3.22), with the way to manage them.
- **Three tabs.** *Chat* is the conversation. *Feed* is the agent's work as it goes, newest first (below). *Progress* is the agent's task now, told by the narrator: its title, its finding and the picture that shows it, its last steps with their pictures and the one at work, and what it made; the tab counts the steps done while it works. Where the narrator has told nothing of what was asked, it says so, with the words asked. Beside the tabs, **Open in Progress** opens the Progress app on that task (3.7).
- **The feed** is made from the conversation itself, so it is there for every agent and every runtime, with or without the narrator. Each thing the agent says it is doing starts an entry: its time, its first sentence as the headline and the rest under it. Under its words come the pictures it made or looked at, shown at once: one in its own shape, more as a grid three across, and past nine a count of the rest. The cards and canvases it made show too. The files it changed or opened are folded to one line, with how many lines were added and taken away; open, it shows the lines of the file changed most, the words that differ marked, and the others a press away. The steps are folded to one line as well, and each opens to what was run and what it answered; a helper's steps are inside its own. An entry the agent said nothing for is named by what was done. What I asked is an entry too, and so are its questions, with my answers, and a turn's result. Edits, Pictures and Files show only those. While it works the top entry is marked Live, and news that comes while I read further down waits behind "2 new updates".
  - *Changes are read from what was run*, not only from the edit tools: a file written by the shell, `sed` in place, a short script that puts one text in place of another. A change known only by the file's name says so.
  - *A picture is what its file holds now.* By when the file last changed it says Made, Updated, Opened or Changed since; one that is gone is counted, not shown.
  - *A press on a picture or a file* opens it beside the chat: a picture in Pictures (3.25), a file in Code with the changed lines marked (3.26), a PDF in Preview. **Add to chat** on each puts it with the message being written; a picture from outside the assets is copied into them, as the agent is shown only those.
- **The conversation**: messages, replies, tool calls folded to one line each with what they changed, a helper as one live row, a personal assistant's plan as a card (3.21), what that turn made, questions answerable in place, and earlier turns. My own message carries the way to rewind or fork from it (3.22).
- **What was made is a list to open.** A turn's reply ends with what that turn made and nothing older; the task's whole list is on the Progress tab, newest first. Each is a row: a small picture of it, or the icon of its kind, then its name, and what and where it is ("Frame on Launch plan", "PDF"). Only what stands by itself is listed: a part drawn in a frame is the frame, and a card put on a canvas is the card. Three or more pictures of one folder are one row that opens to all of them, a long list shows its first four, and a thing that is gone says so and opens nothing. A press opens it as a link on a canvas does (section 4).
- **One button sends and stops.** Nothing stands between the conversation and the composer, and nothing under it. While the agent works and nothing is written, the composer's button is **Stop**; with words written it sends them, into the turn or behind it. What the agent is doing is read in the conversation, and the field's own placeholder says where words written now will go.
- **Work under way turns.** A tool call shows a spinner in place of its icon until it answers, and a helper for as long as it works. While the agent works with nothing else to show, no call running and no words arriving, the conversation ends in one quiet line, a spinner and "Thinking", where its next row will come.
- **The composer**: what the message is about (the window in front, or the canvas and the selection, and for a card or app "state and controls"), each removable, with a plus that finds anything in the deck by name; the message field; attachments, dictation, the model and thinking level, how full the conversation is, and send. What it does while the agent works is 3.22.
- **Which chats are open is in the workspace** (C.4), as every window is: the person's other screens on that canvas show the same, and a reload brings them back.
- **What is said is drawn as markdown**, the agent's words and the person's: headings, lists and tasks, tables, quotes, code with a button to copy it, emphasis, and links to the deck and the web. A line break stays one. HTML in a message is shown as the words it is and never runs; a picture shows when it is the deck's own and is a link when it is on the web, so that reading a message tells no other server. The status line says the newest line without the signs.
- **One agent, one conversation, many composers.** The apps ZimmoCanvas brings hold no chat: an agent is spoken to in its own, and works with whatever app is in front through what that app shares, its state, its worked out values and its controls (D.6). An app of the person's own may still be a composer, made of the same parts (D.17); words said there are in the agent's one conversation, and its chat marks them with where they were said ("From Notes").
- **Asks**: when an agent's runtime asks a question or wants a choice, it shows in the conversation, in the agent's peek (3.6) and in the notification center (3.20), answerable from each.
- **With the agents' layer switched off** (3.13) there are no faces: the chats open as before, from the same keys and links.

### 3.6 Floating agents

- **One face per agent**, floating over the canvas, in a row down the right edge under a plus, with no bar, border or shadow round them. A face is a small disc, always in its agent's full colour; at rest it is smaller than with a task.
- **A thin line round the face says how the task stands**: planning (a short piece that goes round), working (as much of the circle as steps are done). **A dot on its edge says the rest**, the face opening a little to make room for it: amber asks, and sends out a ripple; green is finished, and stays until the agent's chat is opened and what it did is read; red and open is failed. A stopped one keeps its line where it got to, faint. An agent that asks also steps out of the row.
- **It moves as one light thing.** The faces near the pointer swell and make room, lean into their own speed when they go somewhere, and come to rest on a spring. A new agent's face buds from the plus and stands first under it. Whatever is pressed there goes in under the pointer by a few pixels and springs back: a face, the plus and its words, the beads, a line a face says, the buttons of a chat and of the list. Nothing is drawn again while nothing moves, and for a person whose system asks for less motion everything is simply in its place.
- **A face says its own news** in one line beside it, for a few seconds: what it asks (going to the line opens its peek, with the answers), what it finished, that it stopped. One at a time, the others after it. It takes the place of the banner at the top right (3.20).
- **Going over a face shows its one line** at once: its name and what it does now, in front of any open chat, its own too. **Resting on it, or reaching it with the keys, opens the peek** in the same bubble and opens nothing else: the agent's name and state with how long the task has taken, the task's title with the latest picture of the work, its steps as a bar with the one at work, and what the agent does now. An agent that asks shows its question there at once with its answers, answered in place. It has the way into the Progress app on that task, and it leaves a moment after the pointer does.
- **A press opens the agent's chat** (3.5) beside the face. The right button opens its menu: Chat, Task progress, Open in Progress, Agent settings.
- **Dragged, a face stays where it is let go**, on every canvas and every screen of the person's (kept from the right and top edges, so it holds its place when the screen changes size); Reset position, in its menu, lets it go again. Faces never lie on one another: one dropped on another pushes it aside.
- **At work on the canvas in front**, an agent's face glides beside the item it is changing and follows it as the canvas moves, then floats home when the work there is over (E.5). Its open chat keeps it home. The agent's cursor on the canvas stays as it was.
- **The plus** over the row makes a new agent: it asks which runtime, in a small menu under it, and opens the chat of the agent it made (3.10). Going over it stretches it open on a spring, its words standing still and uncovered from the plus outward, to three more: **Progress**, which opens the Progress app on every task; **Find**, the list of every agent; and **Tuck**, which puts the faces away (so does holding the plus), leaving a few small ones in the plus's place, those that need the person first, which bring the row back. On a touch screen the first press opens it. On a phone the faces start tucked, with Progress beside them.
- **Many agents** (made for a hundred): the row has eight seats, fewer on a short screen. While there is a seat for everyone, everyone has a face. Past that, seats go first to an agent that needs the person (it asks, or failed), then to those kept on screen and the one spoken to last, then to those at work, then to those with something finished to read; an agent at rest has none. Among equals, one already there keeps its seat, so the row does not shuffle as others come and go. An agent at work on the canvas in front still shows beside its item without a seat, eight of them at most.
- **The rest are three small beads** at the row's end. One turns amber when an agent out of sight needs the person, green when one has something finished to read, and going over them says how many there are and how they are ("92 more, 2 need you"). They open **the list of every agent**, as Find does: a field that finds one by name, by what it is for or by its task; the groups Needs you, Working, Finished and At rest with their counts, each pressed to show it alone; and a row for each with its face and ring, what it asks, does, found or did last, and how far or how long ago. Enter or a press opens its chat in the list's place, the arrows move, Escape takes back what was typed and then closes. **Pin to screen**, the pin on a row and in a face's menu, gives an agent a seat whatever it does.
- **By the keys**: Tab reaches the faces, the arrows move from one to the next in the order they stand and on to the beads at the end, Enter opens the chat, Escape closes it and gives the keys back to the face.
- The faces and the peek are the Agents app's layer (D.16), made of the agent kit's parts (D.17); the person switches it off in Settings (3.13).

### 3.7 Progress

Progress follows tasks, not agents. A task is what the person asked for; it can pass from one agent to another, and its report shows the work, with few words. **Only the narrator adds tasks**: it decides which of what the person says is work with something to tell, and small talk, a thank you or a short question never shows here.

- The **Progress** app (3.17) lists every task, grouped: **Needs you** (a task whose agent asks something, or that is stuck), **Working**, and **Done** (finished or dropped). Each row is the task's title (what was asked until the narrator names it), a line of where it stands, and the faces of the agents on it. Opened from the agents' plus (3.6) it lists them all; from an agent's peek, chat or menu, it shows that agent's task now; opened from a finished task's notification (3.20), that task.
- **A task's report is looked at before it is read.** At its head: the title, which names what the task is for (its goal or subject in at most six words and 40 characters, never where it stands), the finding under it (one short sentence, with its number when there is one), and one large picture that shows it: what was made, or the number that answers. Then what the work made, as a strip of pictures that open the things themselves. Then the steps as a storyboard: tiles in order, each a picture with the step's title and at most one line of result; goal, method and expectation are one press away, for the few steps that have them. Of a long report the last steps show, and the earlier ones are one press away. Beside these: what was asked, who worked on it ("Ada, then Bo"), where it stands and how long it took, who told the report and how fresh it is, and the question it waits on, answered in place.
- **The pictures are of the work itself**, and the core finds them (E.4): an item or a card as it looked when the step was done, a before and after where it changed, several things as a gallery, a screenshot the agent looked at, a video or a sound to play, else the files changed or the pages read. The narrator sets another where it says more: a chart, large numbers, what was checked, a small diagram. A step with nothing to show is its words on a plain tile.
- **Few words, held to by the core**: a step title is at most 60 characters, each detail 160, the words in an HTML picture 90, a report twelve steps. They are plain words that someone who knows little of the task understands; a technical name that matters for the person's choices is explained in a few words ("pptxgenjs, which writes PowerPoint files"), and the rest are left out.
- Actions: place the lead agent's progress card on the canvas in front, chat (opens the chat with the agent on the task now, 3.5), stop it, or drop the task.
- The app and the card are updated in place as the report changes, so nothing in them blinks while an agent works.
- **Progress card** (placed from the app): the agent's task now, kept on a canvas and updated live while the work runs; the latest pictures of the work across its top, under them the last steps on one side and the log on the other, each log line with what it was for, how far it got, and its pictures or links, never a command as it was run; a narrow card leaves the log out.

### 3.8 Inspector (state and controls)

- The **Inspector** app (3.17), in a window of its own: opened from a card or app on a canvas (3.2), or from ⓘ in its window's title bar.
- **State**: each value with its name and current value, updated live; each copyable as a URL for links and agents.
- **Controls**: each with its label and its arguments as the right kind of input (choice, number, text, switch), and a way to run it.
- **Last change**: who changed what, and when (the person, an agent, the card itself).
- Actions: export the state (save as JSON beside the card, copy), send it to an agent, copy the card's URL.
- If the card or app exposes nothing, says so in one line.

### 3.9 Links

- **A link or an arrow**: an arrow joins two items on this canvas and is an item itself, drawn and changed on the canvas (3.2, 7.3). A link points from an item at anything else: another canvas, a card, an app, a state value, a file.
- **Drawing a link**: the link tool, pressed on an item, opens the launcher to choose its target; dragged from one item to another it draws an arrow instead.
- **Choosing a target**: search across this canvas, other canvases' items, cards, apps, exposed state values, files; a label for the link (optional) and how it shows (chip, hidden).
- **A link's details** (on selecting its item): its label, its target, follow, change target, remove.
- **Links in**: on any item, the list of what points at it, arrows that end on it among them, each one followable.
- **Broken links**: marked as broken where they are drawn, with the target's last known name and a way to point them elsewhere.

### 3.10 Agents and accounts

- **New agent** asks one thing, which runtime, and makes an agent ready to talk to: named after its runtime ("Codex", then "Codex 2"), with a colour of its own, on the runtime's own model, with the permission Auto. It is paid by the account the newest agent of that runtime uses; the first one by the server's own login, or where the runtime has none, by the first account there is. Its chat opens with the keys in its field, and its model, thinking level and account are changed there (3.22); its name, face, brief and permission on its page. **It names itself.** The runtime's name is only what it is called for now (`namesItself`): at its first start it is told, in what every agent is told about the deck (E.2), to give itself one short name no other agent has, and a face, a colour with an emoji or a small drawing of its own, with agent.update before anything else in its next turn. Once it has, or the person has set a name or a face, it is told no more. An agent the person or an assistant named is never told. A face is checked wherever it is set: a colour as #rrggbb, an emoji, a drawing that starts with <svg. The question stands under the plus of the faces (3.6) wherever it was asked from: the plus, the launcher, the person's menu, or ⌘J with no agent yet. The Agents app asks the same in its window. A runtime that cannot run is listed and says why.
- **An agent's page** (from its face's menu, its chat's menu or the launcher): its conversations, its current work, its settings (model, account, brief), reset, delete. Beside Paid by, "Manage accounts" opens Settings on its Accounts page; the app's top row has the same way there.
- **Accounts** are a page of Settings (3.13), not of the Agents app: who pays is the person's own matter, set once, and an agent only chooses among what is there. The page lists the person's Claude and other accounts, which agents use which, sign in and out; keys for apps. A row whose runtime has told its plan's limits (3.22) shows the one used most as a bar with its percent; the whole of it is on Settings' Usage page. Grouped by runtime under its name (Claude, Codex, Antigravity…), so one runtime's sign-ins never sit among another's; each row says its way in the runtime's own words ("ChatGPT subscription", "OpenAI API key") and carries a one-word tag for how it pays, as Decks's model picker does: its plan ("Max", "Plus"), "Subscription" when the plan is not known, or "API". Each runtime's own login on the server is a row of its group (Claude's always; another's once signed in from here), counting that runtime's agents with no account of their own; an agent's account choice starts with "Server's <runtime> login".
- **Add account**, on Settings' Accounts page, is a modal wizard, as in Decks. First the kind, two words each: "<provider> subscription" for each sign-in a runtime's Descriptor lists (`auth.login`, E.2), and "<provider> API" for its key, the provider named by the key's title (`auth.keyTitle`, "OpenAI API key" is OpenAI), runtime by runtime with Claude's first: Claude subscription, Claude API, ChatGPT subscription, OpenAI API, Google AI subscription, Gemini API, OpenCode Zen API, Any provider API (Pi). An API choice asks for a name and the key; a sign-in billed by use (`api: true`, Claude's Anthropic Console) is offered inside it as "No key? Sign in with Anthropic Console" rather than as a choice of its own. A login's folder is always the core's to make and keep: the person never names one. A sign-in runs the runtime's own CLI (the sidecar's `login <runtime> <method> <folder>` mode) into a new folder of its own, `.zc/logins/<id>/`, after installing the runtime if ZimmoCanvas has not yet. Two shapes: a page to open and a code it shows at the end to paste back (Claude: `claude auth login`; Antigravity: its own ACP terminal sign-in, asked for at initialize (`terminal-login`, which names `--login` after the agent's own arguments); each ends on a page of the provider's own that shows the code, so the browser can be on a phone; the wizard has the link to copy and a code field), or a device code (Codex: `codex login --device-auth`): the wizard shows the code large with Copy, and the page to open on any device, and waits, since nothing comes back to paste (`account.signin`: start, code, status, cancel; start answers `{ url, code?, paste }`). A sign-in finished in the browser alone is noticed, since the folder is new. The sign-in folders and the API keys are never reachable by an agent's commands while the sandbox is on, though the deck is open: every account's folder but the one paying for that agent is blocked (3.23). It ends with who signed in and their plan ("Claude Max"), or the runtime's own words and Try again; closing it mid-way stops the sign-in and leaves no folder. Signing in again as the same person the same way takes the old account's place, so the agents it pays for stay with it. ZimmoCanvas keeps no tokens: the runtime writes its credentials into the folder (Codex is told to keep them in a file there, never the keychain), and an agent paid by the account runs with the runtime's folder variables (`auth.folderEnv`) pointing at it. Codex then reads that folder's settings, not the server's own `~/.codex`. Antigravity is the exception: Google's Antigravity terms (section 6) allow wrapping the unmodified harness through its supported interfaces such as ACP, and suspend Antigravity access for using its credentials in other software, modifying or bypassing it, or sharing one person's entitlement. So ZimmoCanvas never moves or reads its sign-in and sets none of its internal switches: its Google sign-in (`auth.login` `shared`) signs in the server's one Antigravity login, which Antigravity keeps itself and the person's own `agy` shares; no folder is kept, only a note of who signed in (`server-<runtime>`), listed under Antigravity; agents with no account of their own use it.
- Opens as a window, the Agents app (3.17); never a permanent panel. Its state `view` "new" asks which runtime a new agent runs on, which is also where New agent leads with the agents' layer switched off; "chat" opens the chat of the agent its state `agent` names, in its window; "accounts", which named its Accounts page before 0.62, opens Settings there instead. Talk, on an agent's page, opens its chat: beside its face, or in the window where there are no faces.

### 3.11 Arranging windows

- Drag a window to a screen edge to fill that half or quarter; windows keep their places on their desktop.
- A window is always within reach. One left where this screen does not reach, because it was placed on a wider screen or the browser's window has been made smaller, is drawn within the screen; the place it was left at is kept until the person moves it (C.5).
- What a chat's message is about (3.5) follows the window last pressed, or the canvas when the person presses it.

### 3.12 History

- For the canvas, card or app in front: its changes over time, newest first, each with who made it (the person, which agent), when, and what changed (items added, moved, edited, removed).
- Preview any earlier version over the current one; restore it, or undo one agent's turn without touching other work.
- A card's history holds its code and its state together: look at an old version running in place, then restore the code, the state or both. Undoing an agent's turn takes back its canvas, code and state changes at once.

### 3.13 Settings

- Theme (light, dark, follow the system), the accent colour, quiet hours (when no banner comes in, 3.20), language, the deck's folder, sync, keyboard shortcuts, screen reader support, which app opens each kind of file, the filesystem (folders on the server that apps may open files from), the agents' sandbox with its folder list (3.23), the accounts agents are paid by (3.10), what agents used with their plans' limits (3.22), and which apps may draw on the canvas. The window opens on the page its state `view` names ("accounts", "usage", "agents"…).
- **Accent colour**: the colour every app uses for what is chosen or primary (the chosen row, the primary button, a bar that fills), chosen from a row of swatches beside the theme: each app's own (the default), eight colours, or any colour picked. Chosen, it replaces each app's own colour in every app at once, and the page's own accent (the shell's chosen controls) follows it. A card's accent is its own: the colour its card.json names to suit its content (`"accent": "#rrggbb"`), the chosen colour when it says `"accent": "app"`, and the theme's own blue, with ink as the second colour, when it says nothing (D.3). Every card is also told the chosen colour in its view (`view.accent`, D.1); set back to each app's own, every app has its own colour again. Each app's icon keeps its own colour, so apps can still be told apart. Shades are worked out from the one colour so that words on it and in it read in light and in dark. Kept as `accent` in the settings, "#rrggbb" or null; anything else is refused. The canvas's selection outline, drawn by the engine, keeps its own blue for now.
- **Filesystem**: folders on the server that Documents and Preview can open, listed beside the deck's own files (`filesystem` in the settings, changed by `filesystem.update`; the section was Places and the key `places` before 0.54, converted when the core starts), added with the folder chooser (3.23), where a path can also be typed the server's way (/Users/me/Notes, or C:\Notes on Windows), and taken out with a press. A file there is opened where it is and written back there. It gives agents no access: that is the agents' sandbox (3.23).
- **Lists change one entry at a time.** The agents' folders and the places are changed by commands that add, change or take out one entry (`sandbox.update` for a folder in the agents' sandbox, `filesystem.update` for a folder apps may open files from), applied by the core to the list as it is then; a page never sends a whole list it read earlier. Every change answers the settings with their `version`, a number that goes up with each change, and the page draws only an answer newer than what it shows (principle 9). Two quick presses, two Settings windows and an agent at once all keep their change.
- **On the canvas**: the apps that have a layer (D.16), each with a switch. An app of ZimmoCanvas's own starts on (the Agents app's faces, 3.6); any other app starts off, and draws over the canvas only once the person switches it on here. Switched off, the layer leaves the page at once and the app's window works as before. Kept as `layers` in the settings, a switch by the app's name.
- **Experimental**: features still being tried, each off until the person switches it on (`experimental` in the settings). For now one: zoom into and out of canvases (C.7).
- An app like any other, opening as a window (3.17).

### 3.14 First run and empty states

- First run: open or make a deck, sign in to an agent account, make a first canvas, make a personal assistant (3.21); one screen each, skippable.
- Each screen's empty state says what goes there and the one action that starts it.

### 3.15 Phone and tablet

- The same screens on touch: desktops as a switcher, one window at a time filling the screen, tools in reach of the thumb, agents tucked to a count by default and a chat as a sheet from the bottom, the Inspector and Progress apps as sheets from the bottom. On a canvas a tap selects, a drag on the selection moves it, a long press picks up what is under the finger, and any other drag pans; every handle reaches twice as far for a finger.

### 3.16 Home: every canvas, by zoom level

The first screen, and the place zooming out always leads back to. Home is itself a canvas whose items are the person's canvases, so moving around it is the same pan and zoom as anywhere else, and zooming into a canvas goes into it.

- **Far out**: groups of canvases (a project, a client, a year) as labelled regions, each with how many canvases it holds and where work happened lately; agents at work show as their faces over the group.
- **Middle**: each canvas as a tile: its title, coloured boxes standing for what is on it, when it was last changed and by whom, the agents working in it, and its links to other canvases drawn between the tiles. A box sits where its item sits and keeps the item's own hue, muted; an item with no colour of its own is a grey box. No picture of a canvas is made for Home.
- **Close**: the tile and the canvas share one space, so zooming in changes who draws and never what is seen. The boxes grow with the tile; once it covers half the screen the canvas starts up unseen, and at four fifths it fades in exactly over its boxes and becomes the desktop in front: its tools appear, with its own windows. Nothing moves and no frame is empty. Zooming out until the canvas covers under two fifths of the screen, or one key, comes back to Home at the same place, the canvas shrinking into its tile (C.7). Going in and out by zooming alone is an experimental setting, off by default (3.13): with it off, a press on a tile, open anything, a link or the Home button still flies in and out, and zooming stays on the side it began.
- **Arranging**: drag tiles and groups where you want them; new canvas by drawing or double-pressing empty space; sort a group by recent or by name; pin a canvas to the top of its group.
- **Making, renaming and trashing a canvas**:
  - *Make*: the New canvas place at the end of each group, a double press on empty space, New canvas in the person's menu and in open anything. The canvas made comes in front with its title field open in the top row, "Untitled canvas" selected, so its name is typed at once; Enter keeps it, Escape keeps "Untitled canvas". One made with a title already (first run, open anything with words typed) is not asked.
  - *Rename*: Rename in the menu under the canvas's name, or Rename canvas in the person's menu, opens the same field in the top row. On Home, each tile has a menu, from its ⋯ button (in the tile's top right corner with its pin to the left, both shown while the tile is hovered or its menu is open) or a secondary press on it: Open, Rename, Move to trash. Rename there types over the title in a field just above the tile, and Home stays in front. A canvas's name and every URL to it stay; only its title changes.
  - *Trash*: Move to trash in the menu under the canvas's name, Move canvas to trash in the person's menu, or Move to trash in its tile's menu. Nothing is asked first: the canvas waits in the trash 30 days, and a notice says so with Undo for ten seconds, which brings it back with its history and its tile where it stood (in New when its group is gone). From inside the canvas, Home comes forward; a canvas trashed on another screen while it is in front here does the same. Home itself cannot be trashed.
- **Finding**: open anything (3.4), a press on a tile and a link all fly the same way in: Home's camera to the canvas's tile, and on to the view last left there, so the person sees where it lives.
- Cards and apps not placed on any canvas sit on a shelf region of their own.
- States: first run (one empty group and a hint to make a canvas), a canvas being changed by an agent (its boxes change as it happens), a canvas still starting up when it is reached (its boxes hold the screen until it has drawn).


### 3.17 Built-in apps

ZimmoCanvas's own tools are apps, built on the same bridge as anyone's, so they can be changed or replaced like any other. They open as windows, and live in apps/ beside the person's own. An app may also draw over the canvas, as a layer (D.16): the Agents app does.

- **Progress**: every agent's story, kept by the narrator (3.7).
- **Shadowheart**: the voice companion, talking aloud with the person about the deck and its agents' work.
- **Documents**: opens markdown files, from the deck or anywhere on the server, each in a window of its own, written as they will read, with agents' edits shown to accept or reject (3.18).
- **Preview**: opens PDFs, from the deck or anywhere on the server, each in a window of its own, to read, mark up, fill in and rearrange (3.19).
- **Pictures**: a picture, a video or a sound looked at closely, and a copy of a picture drawn on (3.25).
- **Code**: files read as in a code editor, with their project as a tree (3.26).
- **Inspector**: a card's or app's state and controls (3.8), opened on the one it shows.
- **Agents**: the agents' faces over the canvas, with their peek (3.6), as its layer; agents' pages (3.10) as its window; and opened on an agent, that agent's chat (3.5). Their accounts are in Settings.
- **History** (3.12) and **Settings** (3.13).

### 3.18 Documents

A built-in app for writing. It opens real files where they are: a markdown file in the deck's assets, or anywhere on the server. A document is always Documents opened on its file, `#app/documents?open=<URL>`, a window or a canvas item of its own (D.10); the app opened on nothing is the list of files. A file picked in the list opens where the list is: that window, or that item on a canvas, becomes Documents opened on the file, the list kept open beside it, the same way Preview's library opens a PDF (3.19, D.10). Markdown is the one kind for now; Word and Google Docs come later through the same door (section 9).

- **The files** (the sidebar's first tab): the places documents live, the deck's assets and each folder on the server added in Settings, under Places (3.13), as small tabs over the list; the folder shown, step by step back up; its markdown files, newest change and size beside each; and a field to start a new document by its title. Recent documents and search by name are designed and not built.
- **A document's top row**: the sidebar button, its name and where it lives, read only when it is, and how saving stands (a quiet word with a dot: saved, saving, not saved with why); then formatted or plain markdown, find, and a menu to rename it or move it to the trash. Nothing else at rest.
- **One sidebar**: the files, the outline (the headings, a press goes to one) and the versions, as three tabs at its top, the one shown kept in the app's state. A sidebar button at the start of the document's top row, or `⌘\`, slides it closed so the page has the whole window, and slides it back, quickly (120 ms). With no document open the files always show, and the outline and versions say there is no document; in a narrow window the sidebar and the page take turns instead, with a way back.
- **The sidebar as wide as it is dragged**: a divider at its edge sets its width (180 to 480 px); at its narrowest its three tabs still fit, and nothing in it scrolls sideways. A divider is a hairline that takes no room, lit in the accent under the pointer; a double press puts its width back, and the arrow keys move it. The width is the app's own state, so every Documents window has it. In a narrow window there is no divider.
- **Written as it reads**: one pane, typed into directly, showing the document formatted. The markdown marks of the piece the caret is in show while it is there (the `**` round bold words, the `#` of a heading) and fold away when it leaves. Headings, lists, tasks that tick, quotes, code in its colours, tables, pictures, links, footnotes and maths are drawn in place. A switch shows the whole file as plain markdown.
- **Nothing jumps when a piece turns editable**: putting the caret in a piece takes away nothing that was drawn and moves nothing down the page. Short marks show in place on the caret's own line, and a heading's `#` hangs in the margin, so its words stay put. A picture, an equation and a footnote stay drawn, and their markdown shows in a strip that floats just under them, with the caret in it, while what is drawn follows the typing. A link's words are typed in place and its address in the strip. A table is edited as a table, cell by cell. One press on any of these opens it, and so does walking the caret into it with the arrow keys.
- **A press only places the caret**: a press between two lines, beside a line or under the last one puts the caret at the nearest place the text already has. It never makes a new line or an empty paragraph, as Decks's documents did. A line is made by typing, with Enter, and by nothing else.
- **The file is the truth, and there is no save**: what is typed goes into the document's text, which the core shares with every window and item of that document as one Loro history (D.11); it reaches the core within a moment, and the core writes the file from it. Two windows typing at once merge, each seeing the other's words come in. The app never rewrites markdown the person did not touch, so the file stays as its writers wrote it.
- **Agents' edits**: an agent edits the file with its own tools (or document.write), and its edit lands at once, in every window open on the document. The words it put in are tinted in its colour, the words it took out stay, struck through, and a mark in the margin shows whose edit it is; a chip on the edit under the pointer or caret says its name, with accept and reject. A bar over the page counts the edits waiting and from whom, steps through them, and takes or refuses them all. Accepting keeps the words and clears the marks; rejecting puts the old words back; typing inside an edit accepts it. The agent is told what was accepted and what was refused.
- **Other writers**: a change to the file by another program (an editor, git) arrives the same way, as an edit to review, said to be from another program.
- **Talking about it**: with a document's window in front, a chat's message is about it and says so ("plan.md in Documents"), and its agent is given what Documents exposes (D.6): the file's title and path, its outline, the words selected, the edits waiting, whether it is read only and how many words it has. The agent can go to a heading or find in it, and changes the file itself. Documents holds no chat of its own, and neither does any other app ZimmoCanvas brings (3.5).
- **Versions** in the sidebar: one kept when typing pauses for a second and on both sides of every write from outside, each with who and why; any can be looked at and put back.
- **Find and replace** on ⌘F, in this document, in a bar at the top of the page drawn in the app's own kit: the words to find with how many matches and which one is selected (the first from the caret on is selected as they are typed), the way through them (Enter, Shift Enter), match case, a pattern and whole words as three small switches, and a second row opened on demand to replace one or all. Escape closes it.
- **On a canvas**: a markdown file dropped or inserted on a canvas becomes Documents opened on it there (`#app/documents?open=…`), live, at the size given, scrolling inside its box, its sidebar folded. Documents placed from edit mode is the list, and a file picked there turns that item into Documents opened on it. Renaming the open file moves the window or item to the new name; trashing it goes back to the list.
- States: a new empty document (a hint to start typing), a file that is gone (a bar says so, and offers to write it again where it was), a file that cannot be written (read only, said in the top row; nothing is saved), a file too large (over 8 MB) or not text (not opened, with why), a file changed while it was closed (the first window to open it shows the change as edits to review).

### 3.19 Preview

A built-in app for PDFs, carried from ZimmoOS's Preview: a reader, and the place to mark a PDF up, fill it in, sign it and rearrange its pages. It opens the real file where it is, in the deck's assets or anywhere on the server, and each PDF has a window of its own (section 9).

- **The library** (the app opened on nothing): the same places Documents lists (the deck's assets and the folders on the server added in Settings, under Places, 3.13), showing their PDFs, and recent ones. Pressing a PDF opens it where the library is, as Documents does: that window, or that item on a canvas (Preview placed from edit mode), becomes Preview opened on the PDF. Open another PDF, in its ⋯ menu, goes back to the library in the same place.
- **A PDF's window**: its pages in a column, scrolled and zoomed (fit the width, fit a page, a pinch); its name, the page being read and the tools in a row of the app's own, under the window's title bar. Words select and copy, links work, and the PDF's own outline is one press away. A selection starts anywhere: a drag from a page's margin, from between lines or from between pages selects from the words nearest where it started, and above a page's words counts as their start, below them as their end; the highlighter, underline and strike take words the same way.
- **Marks on words**: highlight, underline and strike through, by selecting words and pressing the mark, or by picking the mark and dragging over words.
- **Marks anywhere**: a pen, a box, an oval, a line, an arrow, typed words, and a sticky note that holds a comment. Each tool keeps the colour and width it was last used with.
- **A mark is an object**: what a press would take lights up, a press selects it and the same press moves it, with handles to resize, as on a canvas (3.2). Selected, it can be recoloured, given a comment, or removed. A mark the PDF came with can be picked up and changed the same way.
- **Basic edits**: fill in a form's fields; write words anywhere on a page; sign, with a signature drawn once and kept; turn pages; remove them; move them by dragging their small pictures; add a blank page; add the pages of another PDF; take pages out as a PDF of their own.
- **The file is the truth**: there is no save. Every mark is written into the file as a real PDF annotation, so any other reader shows it, and the PDF itself is kept as it came: a signature it carries stays valid. Changing its pages is the one thing that rewrites it; Preview asks first when the PDF is signed.
- **A side panel**, on demand: the pages as small pictures, the outline, and every mark with who made it and its comment; pressing one goes to it. The PDF's versions are there too, and any can be put back. Its button starts the top row, before the PDF's name, as Documents' sidebar button does, drawn in ink while the panel is open.
- **Agents**: an agent reads a PDF's words, the page being read and the words selected on it, finds in it and lists its marks, and can mark a passage by quoting it, leave a note, write on a page, fill a field and change pages. Its marks carry its name and colour, and one press removes all of one agent's. Only the person signs.
- **Find** on ⌘F, across the whole PDF.
- **On a canvas**: a PDF dropped or inserted on a canvas becomes Preview opened on it there (`#app/preview?open=…`), live, a page tall, as an item to move and resize; its window is one press away (Open in window).
- States: a PDF that asks for a password (asked once, then remembered on the server), a file that is gone, a file that cannot be written (read only: marks are kept beside it and said to be), a PDF that cannot be read (says why), a very large PDF (pages are drawn as they come near).
- Left out: rewriting the PDF's own words, blacking words out for good, signing with a certificate, and reading words out of a scan.

### 3.20 Notification center

One place for what agents and apps need from the person, and what finished while they were away. It is opened from a bell in the top bar, beside the person's button; the bell counts what needs the person, and nothing else.

- **What goes in**: questions an agent asks and permissions it wants (answered in place), edits to review, an agent that stopped, a task finished (its title, with its finding and its picture, E.4), and what an app or a card asks or tells. Not progress: how far a task has got is in its report, the bubbles and the composer (3.5 to 3.7).
- **The center**: a panel over the right of the desktop, at the floating controls' level (3.1), in two groups: **Needs you** (questions, permissions, reviews, an agent that stopped, newest first, each answerable where it is) and **Done** (finished tasks and what was only said). Each item names who sent it, its task, its canvas and how long ago, and has its answers as buttons. Filters: All, Needs you, Done. In All, past four, Needs you shows three and "N more need you", and Done folds into one row.
- **Going there**: pressing an item, or its arrow, takes the person to its place: the canvas becomes the desktop and the camera flies to the item, which is outlined in the sender's colour for a few seconds (E.6); an app or a document opens at the place inside it (a heading, an edit to review, a page, a mark); an agent's question opens its conversation at the question. The center stays open until the person closes it or presses elsewhere.
- **Banners**: when something new needs the person and they are not already looking at its place, a banner comes in at the top right for 5 seconds, with its answers, then settles into the center. One at a time; others wait their turn or fold into "and 2 more". None while the person is typing, presenting or in quiet hours (3.13), when the bell alone counts. **What an agent asks or finished is said by its own face** (3.6) in place of a banner, and answered there; the banner comes when no face can say it: the faces are tucked or switched off, the agent has no face on the screen, its chat is open, another chat or the list lies where its words would be, a window fills the screen, or it is edits to review.
- **Answering anywhere**: an answer given in a banner, the center, the conversation or the app itself is the same answer; the others follow at once, on every device the deck syncs to (B.7).
- **On a phone**: the center is a sheet from the top; the bell is in the head bar (3.15).
- Detailed design: B.9 Notifications (appendix).

### 3.21 Personal assistants

An agent of the person's own that looks after the rest, without running their work for them. A personal assistant takes what the person asks, finds out what it needs, chooses who does it, sends it or asks first, answers the workers' questions for the person when it knows the answer, follows the work and reports back. It does no canvas work itself: it talks to the person and to the other agents.

- **Made at first run**: the first-run screens (3.14) end with "Your assistant": its name, its face (a colour with an emoji, a drawing or a photo, as any agent's), its model and thinking level, and whether it sends work on its own. Each has a ready value (Assistant, a violet face, Opus 5.5 at Medium, the level it runs at by default, sending when sure), so Continue alone makes one; Skip makes none.
- **As many as the person wants**: an assistant is an agent like any other, made with New agent and the Assistant switch on its page, or at first run. One switched on with no model of its own starts on the model above. Each may have a brief of its own ("quick fixes, cheap models", "my writing work"). The composer talks to whichever one is chosen; naming a worker with `@` still talks to that worker directly.
- **Asking before guessing**: when it is not sure what the person means, it asks the person; when it is not sure about a worker (how far it has got, whether it can take more, what it found), it asks that worker. A question to a worker is short and does not start work: a busy worker gets it added to its running turn, a free one answers in a short turn. The answers come back to the assistant, and the card it shows the person says what it learned and from whom ("Ada: the slides are half done").
- **One agent per task, never an orchestrator**: each task goes whole to one agent, which plans it and divides it however it likes (its runtime's subagents, which stay inside its report, 3.22). The assistant never splits a task into parts for several agents, never makes one agent wait on another, and never hands results between them. It sends to several agents only when the person asked for distinct, separate tasks in one message ("add a pricing slide, and fix the typo in the handout"); each then is a task of its own.
- **Queue or steer**: a worker already at work is not interrupted blindly. When the new work is about what it is doing now (the same task, canvas or file: a correction, an addition), the assistant adds it to the running turn (steering, 3.22); otherwise the work waits in the worker's queue for its turn to end, and the card says how many are ahead. A worker whose runtime cannot be steered is always queued.
- **Send or ask**: each assistant has a rule: ask me first, send when sure, or always send. Sure means the best worker is a clear choice (E.7). When it asks, its answer is a routing card in the conversation, a row for each separate task: the task in a few plain words, the worker with their face, how it goes to them (starts now, added to its current work, or waits behind 2), why in a few words ("made the last slides", "free now", "already on this canvas"), and how sure it is. The person sends, changes a worker (a menu of the others, best first, each with its reason), drops a row, or says what to change in words.
- **How it chooses** (E.7): what each worker is for (its brief and skills), what it finished before that was like this, whether it is already on that canvas or file, whether it is free or how many messages wait for it, and how fast and costly its model is for the work's size. It never sends to the narrator or to another assistant.
- **A new worker when none fits**: when no worker fits the work, or every one that fits is busy for long and the work can run alongside, the assistant proposes one on the card: its name, face, brief, model and thinking level, each editable. Create and send makes it and sends the work in one press. It never makes an agent without the person, whatever its rule.
- **Answering workers for the person**: a worker's question on work the assistant sent reaches the assistant at the same moment as the person, and whoever answers first settles it, so a person who is watching never waits on the assistant. It answers when the answer is in what the person has said, on the canvases and cards the work uses, or in an earlier answer, and its reply says where it comes from ("from your message at 10:02"); the question and answer show in the notification center (3.20) as answered, and the person can change the answer. What it cannot answer, and every decision that is only the person's (a permission, money, deleting or sending outside the deck), goes on to the person as it always does. On by default; a setting turns it off.
- **While the work runs**: each task is its own task in Progress (E.4), run by its agent as if the person had sent it. The routing card in the assistant's conversation shows where each task is, and the agent's closing words once it ends.
- **Steering**: the person tells the assistant in words ("give the letter to Bo", "stop the slides", "how is the report going?"). It moves, stops or asks; moved work takes its report and what was made with it, and the new worker is told where it stands.
- **When it is over**: each task closes with its own notification (3.20); the assistant adds a short message saying what came back, once every task it sent from that message is done.
- **Its settings** (Agents app, 3.10): the same page as any agent (name, face, brief, model, thinking level, account), with two rows in place of Permissions: Send tasks (Ask first, When confident, Always) and Answer questions (on). There are no teams: an assistant may send to every agent but the narrator and other assistants. The list of agents marks each assistant.
- Detailed design: E.7 Personal assistants (appendix).

### 3.22 Working with an agent

What the person can do with an agent while it works, the same for every runtime that can do it (E.8). A control shows only when the agent's runtime can do what it asks; the rest is done by the core for all of them.

- **Steering**: Enter while an agent works adds the words to its running turn, taken at its next step; the message is marked "added to the turn". With a runtime that says when it read them (`can.recall`, E.8), the words stand at the foot of the conversation marked "Not read yet" until the agent has, with a Recall button that takes them back to the field to change or drop: taken back, they were never said. Read, they are said in the conversation where the agent read them, and Recall says they are part of the turn now. Words still unread when the turn is stopped, or when the agent's runtime ends, wait first in its queue, held, and are not lost when ZimmoCanvas stops. With a runtime that cannot be steered, Enter queues and says so. Steering is for words the person typed: in the chat, and in any app's composer of the agent kit (D.17), which says so with the message (`when: "now"`). What a card, an app or an agent sends by itself queues behind the turn.
- **The queue**: Cmd+Enter queues a message for when the turn ends. Queued messages show above the field, up to 8, each one editable, removable, movable and sendable now. One is moved by dragging it (with a finger, by its grip), or with the up and down keys on its grip; the others make room as it passes. Stop holds the queue rather than dropping it, with a button to let it go on.
- **Slash commands**: typing / opens a menu of the runtime's own commands (for Claude, Claude Code's built-ins, skills and commands) and ZimmoCanvas's (/status, /usage, /model, /rewind, /context where the runtime can say it, /help), each marked by where it comes from. /compact with notes shortens a long conversation; a line marks where it was cut. Switching to an agent starts its runtime with no turn (agent.wake: nothing is sent to the model), so its own commands, /compact among them, and how full its conversation is show before the first message; a runtime that can say what fills its window is asked once; for one that says it only during a turn (Codex), the window each model was last seen with is kept, so an agent with an empty conversation starts its ring at 0 of that window.
- **Usage**: a ring on the composer shows how full the conversation is; a press on it shows what fills the window, part by part: the system prompt, built-in tools, ZimmoCanvas and MCP tools, skills, memory files, helper agents, the conversation, what is kept for compacting and what is free, each with its tokens and share in one bar, and for the larger parts what is inside (ZimmoCanvas's tools by their calls, agent.create, canvas.insert…); tools loaded only when used are listed apart. /context says the same in words. The Usage page of Settings answers, in this order, what will stop the agents, how much was used and who used it. Each account on a plan is a box: its limits as bars, one model's own among them, with a mark where an even pace would be by now, and, when the plan will not last, when it runs out at this pace (amber when that is soon, red once it is spent, saying when it resets and that other models still work when only one model's is). The limits are asked of the runtimes when the page opens and every few minutes while it is in front, with no turn and no cost, and the last answer is kept, with its age, across restarts of the core; a runtime that gives no answer says so, with what was last known, never an empty bar. An account paid by use says its bill this month. Under them one chart, 7 or 30 days, each day a column of the agents' own colours; a day pressed shows that day alone in the list of agents under it, the three most costly first. Dollars are what the turns would cost at API prices, and the page says so: no bill where a plan covers them. Near a limit a notification warns; at a limit it offers each other account, or waiting for the reset (3.20). Switching keeps the conversation.
- **Rewind and fork**: a message's menu offers Rewind to here (the person's words go back in the field, and the canvas and card changes after it can be undone with them) and Fork from here (a second agent that starts from that point).
- **Model, thinking and account** are changed in one place, the chip on the composer that says the first two: the models the agent's account can use, Default first; the thinking level (low to max); and the accounts of its runtime, each with how it pays, with a way to Settings to add one. It stays open while several are changed. Another account takes the conversation along, and a model that account does not have gives way to Default. The agent's settings have the same three. The level is always a level: one chosen, else the level its model runs at, which the agent then keeps as its own. Changes apply at once when the runtime allows, else at its next start.
- **Pictures**: a picture dropped in (PNG, JPEG, GIF or WebP, up to 5 MB as the API takes them) is sent as a picture the agent sees; a larger one, and other files, go by their address.
- **A file on its way says how far it is.** A file attached in the composer is a chip at once, with a ring that fills, how far in percent, and an X that stops it; several are sent one after the other. A message is not sent while a file is still on its way: Enter says which. Files dropped or inserted on a canvas say it in one notice for all of them, with a bar and an X that stops what is left; files small enough for one call say nothing. A file larger than half a megabyte goes to the core in parts (asset.put with `more`, then `upload`), each answered before the next, so what is shown as sent is what the core has. Parts of a file never finished are dropped after an hour, and at once when it is stopped (asset.put with `upload` and `stop`).
- **A large file is asked about first.** The deck takes a file up to 2 GB. Before one over 64 MB is sent, from the composer or onto a canvas, the person is asked once, with its name and size: Upload sends it, Cancel leaves it, and smaller files chosen with it go either way. One over 2 GB is not sent, and a notice says why. In one call, and copied in by its address (`from`), a file is still at most 64 MB: nobody is there to ask. The core keeps a file that came in parts on disk and moves it into place, so one that large is never held in memory.
- **Search and export**: deck search finds words in agents' conversations and opens the conversation at the message; a conversation can be saved as a Markdown file.
- **Skills and tools of the person's own**: per agent, the person may allow their own Claude Code skills and commands, or another runtime's equivalent, and add MCP servers.
- **Voice**: Ctrl+M dictates into the composer.
- Not planned: plan mode and more permission modes; spending limits stay as they are (the narrator's own); helper agents' work and to-do lists stay inside the narrator's report.
- Detailed design: E.8 Runtime capabilities (appendix).

### 3.23 The agents' sandbox

Off by default: an agent reaches anything on the server, as the person can (principle 2). Switched on in Settings, under Agents, every agent works only in the deck, the system's temporary folders and the folders the person lists, and never in a path the person blocked. The switch and the list are the person's alone: agents and cards are refused them; Settings, acting for the person, may change them.

- **The folder list**: the deck and the temporary folders (`$TMPDIR` and `/tmp` on macOS and Linux, `%TEMP%` on Windows) are always read and write and are not listed. **Add folder…** adds a folder, read only to start with, switched to read and write in its row; **Block path…** keeps a file or folder out even inside a listed folder. Each is taken out with a press. Paths are the server's.
- **The deck's sign-ins stay closed**: though the deck is open, an agent never reaches `.zc/keys` (the API keys) or another account's sign-in folder in `.zc/logins/`; only the folder of the account paying for it, which its runtime reads its credentials from. These are blocked paths the person does not list.
- **The folder chooser**, ZimmoOS's, chooses them, and Places too: the person's own folders (Home, Desktop, Documents, Downloads…) and the server's disks (C:, D: on Windows; the disk and mounted disks on macOS and Linux) at the side, Back and Up with the folders it goes through, a filter, the folder's list, New folder, Show hidden, a field to go to a typed path, and Choose naming what it takes. It is drawn by the app over the core's own listing, so it is the same from a phone.
- **Enforced in layers.** The core refuses a sandboxed agent any call that names a `file:///` path outside its folders (writes need a read-and-write folder). Each runtime is started with the rules: Claude's file tools refuse reads and writes outside the working directories in every permission mode; shell commands run in the system's sandbox, writing only in the read-and-write folders, reading nothing of the home folder but the listed folders, blocked paths neither way, with no way to step outside it. The agent is told its folders and asked to stay inside.
- **Per system**: macOS confines commands with its own sandbox, nothing to install; Linux needs bubblewrap and socat; Windows runs them as a separate user given the listed folders, and cannot keep them out of a path blocked inside one, which the agent is asked to keep out of instead. Settings says what this server enforces, as the runtime reports it.
- **It fails closed**: a server that cannot confine a command stops the agent's turn with a notification saying why, rather than run it unconfined; a runtime that says nothing of what it can confine is not started while the sandbox is on.
- **Beside it**: the person's own MCP servers do not run for a sandboxed agent, and a server app's commands run only once the person allowed them in the notification center, and again after they change.
- **Per agent**: an agent's settings show the listed folders as switches, so one agent can be let use fewer of them, never more. A change to the switch, the list or an agent's folders reaches each agent when it starts again, between turns.
- Detailed design: E.9 The agents' sandbox (appendix).

### 3.24 Sync, sharing and trust

- **Settings, Deck and sync**: one line saying where sync stands ("Everything is synced", "Syncing 3 changes", "Offline. 12 changes will be sent when the cloud can be reached", or what needs the person, in its own words). Signed out, a field for the cloud's address and Sign in, which shows the code to type and the address to open. Before signing in the pane says what signing in does: this machine's deck joins the account's one deck, and what it holds is merged into it (B.7). Signed in: the account with Sign out, this machine's name, the cloud, the account's deck by its name with how many canvases it holds, a switch that pauses sync on this machine (sync is on from the moment the machine is signed in), the size from which a file waits until asked for, the last comparison with the cloud with Check now, what needs a look, the files that wait with Fetch, the account's machines with a Remove each, and the canvases it shares with each one's link to copy. To build: the same state in the person's menu.
- **Joining, as the person sees it**: while a machine joins, the state line reads "Joining your deck"; when it has caught up, one notification says what the join did, in counts and names. Its title names the machine ("Studio iMac joined your deck"), its text says what was added and what was kept twice ("3 canvases it held were added. Launch plan was already in your deck, so the one it held is kept as Launch plan (from Studio iMac). 1 more was kept the same way."), and it opens the first canvas kept under a new name, or Home. A canvas is named before a card. Notifications are the person's, so it is in the center of every machine, which is why it names the machine. A join that changed nothing on either side says nothing: the account's first machine, a machine that held nothing, and an empty canvas put in the trash. Two machines already in the deck that each made a canvas or a card of one name while apart are told the same way when their changes meet: "Ideas was made on two machines. Both are kept. The one made on Laptop is now Ideas (from Laptop)."
- **Zimmo Cloud in a browser** is the person's deck on the same stage as on a machine (C.9). Signed in, the page opens on Home, drawn by the engine; going into a tile opens that canvas, and it is edited there as on a machine: the tools, the bar by the selection, arrows, undo, find. What is changed there reaches every machine, and what a machine or an agent changes shows in the page as it happens. The bar across the top holds the way Home and the canvas's title, the mode and the tools, zoom, and the account's menu: the machines with a Remove each, a machine's code to approve, the shared canvases, Sign out. There are no agents, no composer and no windows in a browser: a card runs live, and an app with a server is a tile that says it runs on a machine. Before any machine has synced: "Nothing here yet. Your deck appears when a machine has synced it." A browser that cannot draw is given the deck as a list, each canvas by its title with how many items it holds.
- **A file not here yet** shows on a canvas as its name and size, with Bring it here (B.7).
- **The share sheet**, from the person's menu and from open anything ("Share canvas"): what is sent, in a line, with what was left out and how many of each; who may look (anyone with the link, or people named by their addresses); whether it may be forked; whether the cards' code goes along; whether the share keeps itself up to date; a licence line; then Share and copy the link. Once shared the sheet shows the link, how it stands (its version, how often it was looked at, whether it was reported or taken down), Send the canvas as it is now and Stop sharing, and each switch changes the share the moment it is pressed. Without the cloud the same copy is written to a folder. On a canvas that was forked, the sheet opens with where it came from: Check for a newer version, Take version N, and Trust this canvas, which asks once more in plain words before it does, or Take back trust. To build: sharing one frame from its bar, the copy drawn as a preview, the list of every file that would leave, and the mark a shared canvas wears by its name and on its Home tile (B.10).
- **Edit together** is switched on in the cloud's viewer, from a canvas's menu beside its title: a sheet takes the email addresses of the people who may edit it, says in plain words that they can change the canvas and are sent its whole history (what was deleted, its earlier versions, who made what) and nothing else of the deck, and gives the link to send them. Opened again it shows who is named, to change, and Stop sharing. To build: the same from the share sheet on a machine.
- **Open shared canvas**, from the person's menu and from open anything: the share's link or an exported folder's path, what to call it, and a switch to trust it at once; Fork makes it a canvas of this deck and goes there. Its cards are pictures, each with a chip, Look inside, that opens its still page.
- **A shared canvas in a browser** opens in that same viewer, from its link: with no account for a link share, signed in for a share with named people. It opens not trusted: it is panned, zoomed and searched, its words are selected, its cards and apps are pictures, and a press goes into a card's still page. Its bar says who shared it and offers Fork, which gives the link and says how to make it a canvas of the person's deck on one of their machines (to build: forking in the browser), and, where its owner sent the cards' code along, Trust this canvas; trusted, its cards run live in the page. The canvas wears its state by its name: "Runs no code", or "Trusted, its cards run", which takes the trust back when pressed. There are two states and nothing between them (B.10). A canvas shared to edit together opens from its link for the people named, signed in: the canvas itself with the editing tools, whose it is, "Edited together", and the faces of who else is there; when its owner stops sharing, the page says so and changes nothing more.
- **The trust sheet** says in plain words what trusting allows, lists each card's scripts and data files and each app's repository, commit and commands, and has one button. Only the person can press it. In a browser it adds that the code will run in the signed-in page and can do there what the person can.
- **An app's versions** are its commits, listed in History like a card's versions; an app that is not on GitHub says so, with one press to put it there (D.15).

### 3.25 Pictures

A small built-in app for looking at a picture and saying something about it. It opens from an agent's feed (3.5), in one window beside the chat that shows whatever was pressed last.

- **A picture** is zoomed with the wheel or two fingers and moved by a drag; a double press goes between the whole of it and its own size. The other pictures of the same step stand in a row under it, a press or an arrow key away. A video or a sound plays.
- **Edit a copy** never touches the file: a pen, an arrow, a box, words, a crop, six colours, each undone in turn. **Save copy** keeps it in the assets of the canvas in front, beside the picture it came from.
- **Add to chat** puts the picture with the message to the agent it came from. With something drawn, that copy is saved and goes instead, so what is on the screen is what is sent.
- A picture outside the deck that cannot be shown where it is can be copied into the deck, when I ask for it.

### 3.26 Code

Files read the way a code editor shows them, opened from an agent's feed (3.5) in one window, each file a tab.

- **The project is a tree** at the side: the folder git keeps, or one that names a project, or a card's, an app's or an asset project's own folder in the deck. The open file is marked in it, and the files the agent changed in that step have a colour and a dot. Command B hides it.
- **The file** has line numbers, folding, Command F, its language's colours for some thirty languages, and the lines the agent put in it marked, the first in view. A markdown file can be read as it reads. A picture pressed in the tree opens in Pictures.
- **A file is only read.** Edit a copy types on a copy, kept in the assets of the canvas in front once saved; the copy is then a tab of its own, saved as it is typed. **Add to chat** puts the file, or the copy typed in, with the message.
- The tabs are there when it opens again. Neither app lists kinds of file as its own, so what a file opens in from anywhere else stays as it was.

## 4. Desktops and windows

- **A canvas is a desktop.** One fills the screen at a time (`#canvas/<name>`), chosen from Home (3.16) or open anything; zooming out of it goes back to Home.
- **What a window holds**: an app (`#app/<name>`), an app opened on something (`#app/documents?open=<URL>`), or a card opened whole (`#card/<name>`), with its place, size and stacking order on its desktop. How windows look and behave is in 3.3.
- Opening a link (section 7) to something on this canvas flies the camera to it; to a card or app it opens its window here, or brings it forward; to another canvas it switches to that desktop. A link to a picture shows it over the desktop, put away by Escape, its close button or a press beside it; a link to any other file opens it in the app set for its kind (D.10), or in the browser when there is none. A link pressed inside an app opens the same way: the app hands it to the page that holds it, which has the camera.
- Cards and apps can also sit on a canvas itself, as items, moving and zooming with it.
- The desktop in front, each canvas's camera and every window's place are remembered per person and restored on reload.
- **Several browser tabs**: each tab keeps its own canvas in front and its own open chats, so two pieces of work stay open side by side. The tab's address names its canvas (`/#canvas/<name>`), so a reload, a bookmark or a copied address opens on it, and the tab is titled after it. "Open in a new browser tab" is in the menu under a canvas's name and on its tile on Home. What an agent shows or opens lands in the tab used last. A canvas's windows and camera, and each app's and card's state, are shared: two tabs on one canvas show the same windows.

Detailed designs: A.1 URLs, C.4 Workspace state, C.5 Windows (appendix).

## 5. Architecture

```
 the page (one document)
   ├─ the shell: desktops and windows, tools, apps' layers, launcher                 (Solid, small)
   ├─ the engine (Rust → wasm): document, layout, text, pick, editor, overlays, tiles on WebGPU
   ├─ cards: HTML in shadow roots, laid over the engine's drawing where the engine places them
   └─ apps: same-origin iframes, placed the same way
 the core (Rust, native): deck folder, histories (Loro), one API schema, sync,
   agents' sidecars, and the same engine for work no page is part of

 Zimmo Cloud's page (one document): the same engine and the same stage, with the cloud holding the canvas
 Zimmo Cloud (Rust, native): accounts, each deck's histories merged and numbered, bytes, shares; no engine
```

- **The API schema.** One list of every call and event, with arguments and who may use it. The shell, the CLI, the SDK, the agents' MCP tools and the card and app API are generated from it.
- **The core** keeps the deck folder on disk, each canvas's history, and runs each agent runtime (Claude, Codex and others) as its own process: turns in, events out.
- **One WebSocket** (`/ws`) between page and core, carrying calls by id and events, with a limit on what may queue.
- **One stage, handed a holder.** The stage is the engine in a page: its frames, gestures, text on demand, the editing bars and the hosts for cards. It knows one thing outside itself, its holder: whoever keeps the canvas. A machine's core is a holder and Zimmo Cloud is one, over the same socket, so the cloud's page draws and edits with the very engine and stage the shell uses (C.9).
- **A core of its own.** ZimmoCanvas stands in its own repository and builds alone. Its core follows the design of ZimmoOS's (one API schema, windows, agent runtimes as sidecars), written again here with canvases, cards, links, pictures and Home; what was carried in from Decks and ZimmoOS is listed in 5.3.

### 5.1 Languages

| Language | Writes | Why this one |
|---|---|---|
| Rust, 2024 edition | The core and the engine | One language holds the document everywhere: the same engine runs in the page and inside the core |
| TypeScript 7 | The shell, the bridge, built-in apps, agent sidecars | The page's own language, and Node runs it as written |
| WGSL | The engine's shaders | The shader language of WebGPU, the browser's graphics interface |
| JSON Schema | The API schema | Plain data: the core checks every call against it, and the Rust and TypeScript types are generated from it |

Cards stay HTML, CSS, JS and JSX: what agents write best. No Python, no Go, no second server language.

### 5.2 The stack

The parts the program is built from, at the versions its Cargo.toml and package.json name. The last column says where each was used before; three were new here: notify, jsonschema and oxc; CodeMirror, Loro's JavaScript build and KaTeX come with Documents (3.18); pdf.js, pdf-lib and lopdf with Preview (3.19).

| Part | Where | Version | Its job | Used before in |
|---|---|---|---|---|
| tokio, axum, tokio-tungstenite | Core | 1, 0.8, 0.29 | Web requests, the WebSocket, the tools door for agents, a server app's own WebSocket passed through | ZimmoOS |
| loro | Core | 1.19 | Histories of canvases and cards | ZimmoOS |
| SQLite (rusqlite) | Core | 0.43 | Events, the log of calls, the link and search indexes | ZimmoOS |
| serde, reqwest | Core | 1, 0.13 | Reading and writing JSON; calls out to the web | ZimmoOS |
| notify | Core | 9 | Watching the deck's files | new here |
| jsonschema | Core | 0.65 | Checking each call against the API schema | new here |
| oxc | Core | 0.162 | Turning jsx into js when a card is served | new here |
| wgpu | Engine | 30 | Drawing on WebGPU, with WebGL 2 behind it | Decks |
| parley, swash | Engine | 0.12, 0.2 | Laying out text and shaping its letters | Decks |
| kurbo | Engine | 0.12 | Curves and geometry | Decks |
| lyon_tessellation | Engine | 1 | Turning shapes into triangles to draw | Decks |
| wasm-bindgen | Engine | 0.2.129 | The engine's face in the page | both |
| image, resvg | Engine, core | 0.25, 0.49 | Reading pictures; drawing SVG for the pictures the core makes | Decks |
| Solid | Shell | 2.0 | The shell's screens: it redraws only what changed | ZimmoOS |
| Vite, Vitest | Shell | 8, 5 | Building, and tests of single functions | ZimmoOS |
| Plain CSS kit | Shell | ZimmoOS's | One set of colours and sizes for shell, cards and apps | ZimmoOS |
| Playwright | Shell | 1.62 | Checks in a real browser, one per screen | both |
| CodeMirror | Documents, Code | 6 | The page a document is typed into and code is read in: the file's own characters, with what is drawn laid over them | new with Documents |
| loro-crdt | Documents | 1.20 | Loro's JavaScript build (its WebAssembly fetched once, beside the page): a document's text in the page, merged as the core merges it with the same Loro | new with Documents |
| KaTeX | Documents | 0.16 | Maths drawn in place, as MathML | new with Documents |
| pdf.js | Preview | 6 | Drawing a PDF's pages, its words, links and form fields | ZimmoOS |
| pdf-lib | Preview | 1 | Rewriting a PDF's pages: remove, move, add, take out | ZimmoOS |
| lopdf | Core | 0.47 | Writing marks into a PDF as an update at its end, and reading them back | ZimmoOS |
| Node sidecar | Agents | 24 | One process per agent, or one per runtime and account for Codex, OpenCode and Pi; lines of JSON in and out | ZimmoOS |
| Claude Agent SDK | Agents | 0.3 | The first agent runtime; Codex and others after | both |
| Tauri | Mac app | 2 | The Mac app: not built yet | ZimmoOS |

- **Indexes go in SQLite**: who links to what, and search, are lookups, so they are tables in `.zc/core.sqlite`, not JSON files.
- **Solid for the shell, plain TypeScript for built-in apps**: as ZimmoOS's own shell and apps are.
- **Not chosen**: React (a larger runtime that redraws more; both shells that exist are Solid); Tailwind, which Decks uses (its class names would live in the shell only, while plain CSS colours and sizes are shared with cards and apps); Electron (Tauri uses the Mac's own web view, which passed 30 of 30 trials for ZimmoOS); a Node server, as Decks has (a Rust core shares the engine with the page, and Node stays only in the agents' sidecars); esbuild for jsx (a separate program to ship and start, where oxc is a library inside the core).

### 5.3 The codebase

```
zimmo-canvas/                 one Cargo workspace, one npm package
  api/                        zimmo.api.json, every call and event; canvas.schema.json; bridge.schema.json
  crates/
    zimmo-history/            histories on Loro, for canvases, cards, files and documents' texts
    zimmo-engine/             doc, scene, text, paint, render, gpu (the drawing); edit (the editor);
                              web, its face in the page; shot, its face inside the core
    zimmo-core/               the core, as a library: a file per group of calls, canvas/, agents/
    zimmod/                   the program that starts the core
    zimmo-sync/               the line between a machine and the cloud: its messages, and what both must do alike (B.7)
    zimmo-logic/              what a machine's core and the cloud must do alike for a page: the page's socket,
                              and the deck's rules over histories (C.9). No disk, no network, no accounts
    zimmo-cloud/              Zimmo Cloud: cells, change lists, accounts, bytes, and its pages' place in a deck's
                              room; a program of its own (B.7, C.9)
  src/
    stage/                    the stage: the engine in a page, its bars, and the holder it is handed (C.9)
    canvas/                   the shell, in Solid: core, desk, chrome, agents
    cloud/                    Zimmo Cloud's viewer: the cloud's holder and the page round the stage (C.9)
    bridge/                   makeBridge and /zimmo.js, for cards and apps
    apps/<name>/              built-in apps, in plain TypeScript, each with its app.json
    sidecar/                  one agent runtime per process
  plugin/skills/              what agents are taught: three written by hand, three made from api/
  rules/                      what differs by device and browser (devices.json), how editing behaves
                              (editing.json), and what each place a canvas opens in may do (places.json);
                              tests read them
  suite/                      checks against the running program, per call and per screen
  tools/                      gen-api, build-engine, demo-deck
  docs/                       this spec, DECISIONS.md and a document per layer
```

A repository of its own, github.com/DotIN13/zimmo-canvas, standing apart from Decks and ZimmoOS.

- **Where the engine runs**: every gesture and every frame is handled by the page's own engine, never by asking the core. The core's engine does three jobs: pictures for Home when no page shows that canvas, measuring what an agent inserts, and taking in a file edited by hand.
- **What may use what**: pages reach their host only by API calls over the WebSocket and a few addresses for bytes, and the engine only through its wasm face; the core uses the engine as a Rust library; a lower layer never knows a higher one. `src/stage` imports nothing from `src/canvas` or `src/cloud`, and `src/bridge` nothing from any of the three. `zimmo-core` and `zimmo-cloud` use the shared crates and never each other (the core's tests start a real cloud, for tests only); the cloud uses none of the engine's crates. One test reads every Cargo.toml and one the imports under `src/`, and each fails on a use this list does not allow.
- **A file is one subject**: named for it, up to 1,000 lines, opening with a sentence, the main thing first. Split where the subject divides, never by a line count.
- **Call groups match file names**: `link.resolve` is in links.rs, `card.restore` in cards.rs, so the API schema is the map of the core.
- **Tests sit beside the code**: windows.rs with windows_tests.rs, bridge.ts with bridge.test.ts; the checks against the running program are in suite/.
- **Generated code is kept, never edited**: it lives in gen/ folders so a change to the API shows as a diff, and a check fails when it is stale.
- **A rule comes first**: new behaviour is a row in rules/, then a test from that row, then code. Old code is never the reference.
- **Each program builds alone**: `cargo build -p zimmod`, so one program's features never leak into another. The engine's wasm is built once, and the shell's build and the viewer's bundle the same files.

| Came from | Is now |
|---|---|
| Decks's drawing engine, packages/stage | crates/zimmo-engine: doc, scene, text, paint, render and gpu, reworked |
| ZimmoOS's zimmo-pen | zimmo-engine/edit; its own drawing code was left behind |
| Decks's card runtime, packages/card-host | src/bridge, with an adapter (old-card.ts) so Decks cards still run |
| ZimmoOS's contracts/tools.json | The model for api/zimmo.api.json |
| ZimmoOS's sidecar for Claude | src/sidecar |
| Decks's measured device rules | rules/devices.json |
| Decks's editor in TypeScript | Not carried: the engine edits |
| Decks's Node server | Not carried: the core takes its place |

### 5.4 The editor's code

Editing (3.2, C.8) is carried by the engine's edit crate, which stays pure logic: it is handed an input and a view of the canvas, and answers the edits to make. What whiteboard editing changes, file by file; a file not named stays as it is.

```
crates/zimmo-engine/
  scene/src/
    arrows.rs           the router, as it is: two ends, a route and a bend in, the line out
    connectors.rs       new. Arrow items: reads each one's metadata, finds its ends' boxes,
                        routes it, and bakes the line back into the path (B.8)
    links.rs            chips and linked words only: no arrows
    shapes.rs           new. An item's own outline as a path: a rounded box, an ellipse, a line
  edit/src/
    target.rs           new. What is under the pointer and what a press there would do, as
                        one answer. Hover, the cursor and the press all read it
    pick.rs             which item a point means: what it touches, regions seen through
    handles.rs          new, out of select.rs. The box round a selection: corners, edges,
                        turn zones, side dots
    select.rs           the selection: a press, Shift, the marquee
    arrow.rs            new. An arrow in hand: drawn by the tool or out of a side dot, an
                        end moved and joined, the middle bent
    hosts.rs            new. Cards and apps in edit mode: live, selected by a press inside,
                        held by tab and edge
    drag.rs             moving: arrows follow, free ends move along, the screen's edge pans
    link.rs             links as chips: the link tool, the link and unlink edits
    gesture.rs          the gesture machine, with two new gestures: end and bend
    overlay.rs          what to paint: hover by shape, square handles, an arrow's handles
    gen/rules.rs        generated from rules/editing.json: every number of C.8
  paint/src/overlay.rs  how each kind of the overlay looks
  web/src/              the face: hostPointer, and the cursors' names
crates/zimmo-core/src/canvas/
  arrows.rs             new. Arrows on the core's side: baking for agents' and hand edits,
                        the upgrade of old arrow links, the answer that refuses show: "arrow"
  links.rs              the index also holds each arrow that joins two items
src/canvas/
  stage/Stage.tsx       tells the engine where the pointer is inside a card, and times a
                        long press there
  stage/world.ts        cards and apps take the pointer in both modes, none during a gesture
  stage/cursors.ts      new. The cursor CSS lacks, as a small picture: turn
  chrome/ItemBar.tsx    the bar by the selection
  chrome/ArrowBar.tsx   new. An arrow's bar: route, heads, dashed, flip, label
api/canvas.schema.json  the arrow's metadata; show loses "arrow"
rules/editing.json      new. C.8 as data: each row of its table and every number
suite/editing.test.mjs  new. One check against the running program per row of the table
docs/EDITOR.md          written again from C.8
```

- **One answer under the pointer**: target.rs works out once what the pointer is over. The hover outline, the cursor and the press are all read from that one answer, so what lights up can never differ from what a press takes.
- **The rules are data**: every row of C.8's table and every number (reach, travel, sizes) is in rules/editing.json. tools/gen-rules.mjs writes them into the engine and the page as constants; the edit crate's tests and the live checks are written from the rows, one each.
- **An arrow's line has one home**: scene/connectors.rs routes and bakes. The page's editor calls it while a drag runs, and the core calls the same function for an agent's insert and for a file edited by hand.
- **The page adds no gesture logic**: it forwards the pointer inside a card and times a long press. Everything else is the engine's, as before (C.1).
- **Built in this order**: each step with its tests: the rules file and the new look; the target and regions, with edit as the default; live cards; arrows as items, with baking and the upgrade; an arrow's handles and its bar; the live checks and docs/EDITOR.md.

Detailed designs: A.2 The API schema, A.3 Who is calling, A.4 The WebSocket (appendix).

## 6. The engine and editor (Rust, wasm)

- **Owns the document** for each open canvas: a pen tree in a Loro history, applied change by change.
- **Lays out and measures** with pen's rules (flex and absolute), the same in the page and in the core.
- **Draws** with wgpu on WebGPU (WebGL 2 as fallback): tiles, crisp text at any zoom, images (PNG, JPEG, WebP, GIF and SVG) decoded off the main thread; an SVG, which a worker cannot read, is drawn by the page and handed back.
- **Picks and snaps** from its own spatial index.
- **Edits by default**: a canvas opens in edit mode (3.2). In browse mode the engine follows links on one press and paints no outlines. In browse mode cards and apps take the pointer directly; in edit mode only the one a double click made active does.
- **Text on demand**: no copy of the text sits in the page. Real see-through text is made only for the item under the pointer, so the browser does the selecting and copying; find is ZimmoCanvas's own, drawn by the engine; a reading copy for screen readers is made when asked for (C.6).
- **Runs the editor in edit mode**: hover, select, move, resize, turn, draw, join with arrows, link, group, align, undo. Gestures go straight to the engine, which works out once what is under the pointer, so the hover outline, the cursor and the press always agree. It paints its own overlays in the frame of the input that changed them: hover outlines that follow an item's shape, selection outlines, square handles, guides, an arrow's handles. The shell only reads a settled selection (C.8).
- **Routes arrows**: an arrow item is routed at every layout from what it joins, so it follows in the same frame, and the line it drew is written back into its path with the same change (B.8).
- **Places DOM**: each card's shadow root and each app's iframe gets a transform from the engine once per frame, so they move with the canvas without lag, and its corners from its item's `cornerRadius` (12 when it sets none), the same as its frame is drawn with.
- **Keeps the layers in order**: the drawing canvas, the cards and apps, then the overlays canvas. What is drawn after a card and lies over it is painted again on the overlays canvas, cut to the card's box, so it shows over the live card while the card keeps the pointer.
- **Text editing** in place uses a real text field laid over the text while it has focus, for the keyboard, IME and screen readers.
- **Going into a canvas**: on Home each canvas is a portal item, drawn by Home's own engine as coloured boxes from that canvas's outline. Home and each canvas share one space: a tile shows the canvas's whole window, so every camera on Home has an exact twin in the canvas. As the tile grows the page starts that canvas's engine unseen, lays its stage over Home at the twin camera, and fades it in; the camera then belongs to the canvas. Leaving works out Home's twin and runs the same steps backwards. The engine says where each canvas's window lies on Home, and the page works out from the two cameras how much of the view it covers; there is no zoom limit over a tile, and none below inside a canvas (C.7).
- **Runs in two places**: in every page, one engine per open canvas, for every frame and gesture; and inside the core, natively, only for pictures when no page shows a canvas, measuring what an agent inserts, and taking in a hand-edited file.
- Where it came from: Decks's stage engine, which drew pen, measured text and picked, and ZimmoOS's zimmo-pen, the editor in Rust. Joined and reworked, they are zimmo-engine: nine crates, about 27,000 lines of Rust (5.3).

Detailed designs: C.1 The engine boundary, C.2 Placing cards and apps, C.3 Pictures, C.6 Text on demand, C.7 Going into a canvas, C.8 Editing on the canvas, C.9 One stage, and the cloud's viewer (appendix).

## 7. The document: pen, with two additions

The file format is pen.dev's `.pen` (version 2.26), kept openable in pen.dev. Pen stays pen: the only additions are **the card item** and **links**, both of which pen.dev keeps in the file and ignores. An arrow needs no addition: it is a pen path that says what it joins in pen's own `metadata` (7.3). Anything richer than pen draws (tabs, charts, state, inputs, media, maths, code) is an HTML card's job.

Every item type and field the engine draws is written down in `api/canvas.schema.json`, which the canvas-items skill is generated from; the generator refuses a field the engine never reads. A note is drawn as a square sticker: one colour, nearly square corners, lifted by a shadow, as tall as it is wide unless its words need more. An `image` item is a box filled with its picture.

### 7.1 Links between objects

Any item may point at any linkable thing.

- **`links`** on any item: `[{ "href": "<URL>", "label": "depends on", "show": "chip" | "none" }]`, named like pen's own text links. `href` is a URL from section 4, including another item on this canvas (`#item/<canvas>/<id>`, or just `<id>`), an item on another canvas, a card, an app, or an app's or card's exposed state (`#app/notes/state/selected`).
- **Shown** as a small chip at the item's corner; in browse mode a press on a chip follows the link, and in edit mode it selects the item, whose bar follows it. `show: "none"` hides the chip and leaves the item itself as the way to follow. An arrow between two items is an item of its own (7.3).
- **In text**: a link inside a text item's content, as markdown `[words](#item/plan/pricing)`; pen.dev shows the words as written.
- **A `link` item**: a standalone chip pointing at a URL, for To do lists and indexes.
- **Backlinks**: the core keeps an index of who points at what, so an item can list what links to it, and a deleted target leaves its links marked broken, never silently removed. An arrow that joins two items is in the index too, as a link from the item at its start to the item at its end.
- The editor's **link tool** adds a link to the item pressed, with the launcher to choose its target; dragged to another item it draws an arrow.

### 7.2 The card item

- `{ "type": "card", "url": "#card/<name>", "x", "y", "width", "height" }`: an HTML card placed on the canvas. `url` works as on pen's own browser item: the card's URL (a relative path works too); the card itself lives in the deck's cards/ folder, shared by every canvas. The engine reserves its box and places the card's DOM over it (section 8); pen.dev sees an unknown item and keeps it.
- Optional: `cornerRadius`, `stroke`, `strokeWidth`, `effect` (its frame on the canvas, with pen's own field meanings), `links`. `cornerRadius` rounds the live card too; a card rounded in its own HTML for when it stands alone uses the same radius.
- The card's own look and behaviour live in its folder, never in the pen file.

### 7.3 Arrows are items

Pen has no connector. An arrow is a pen `path` whose `metadata` says what it is: `{ "type": "arrow", "start": End, "end": End, "route", "bend", "heads", "label" }`. An end is an item, with the side it keeps to and the place along it when it keeps to one (`{ "item": "<id>", "side": "right", "along": 0.5 }`), or a point of the canvas (`{ "x", "y" }`). The engine routes the arrow at every layout, so it follows what it joins, and writes the line it drew back into the path's own `geometry`, `x`, `y`, `width` and `height` with the change that moved it: pen.dev opens the file and shows every arrow where it is. Being an item, an arrow has an id, a place in the order and a stroke of its own, and can be selected, bent, joined again, copied and removed (3.2). One that joins two items is a link from the first to the second: it is in the backlinks with its label, so it still means something an agent can read. A link with `show: "arrow"`, as files before version 0.10 had, becomes an arrow item when the core opens its canvas (B.8).

### 7.4 Apps use pen's own `browser` item

An app on a canvas is pen's `browser` item with `url` set to the app (`apps/<name>/`), so it needs no addition. The engine places the app's iframe over the item's box. An app opened on something is placed the same way, by its whole URL: a markdown file dropped on a canvas becomes Documents opened on it (D.10).

### 7.5 Kept outside the pen file

What is not drawing stays out of the file, so the file stays pen: the canvas's history and who changed what (Loro, beside the file), comments, agents' presence and cursors, each person's camera, and the backlink index.

### 7.6 Portals for Home

Home (3.16) needs a canvas shown inside a canvas, entered by zooming. Rather than a third addition, the card item points at a canvas: `{ "type": "card", "url": "#canvas/<name>" }` draws that canvas as coloured boxes, from its outline, and zooming in enters it (B.3, C.7). Home's tiles are made this way.

Detailed designs: B.1 The pen schema, with two additions, B.2 Links, B.3 Home's layout, B.8 Arrows (appendix).

## 8. Cards

- A card lives in the deck's own `cards/<name>/` folder, not inside a canvas, so any canvas can place it. Every placement shows the same card, and a change to it shows everywhere; Duplicate makes a separate copy when one is wanted.
- Each card has a manifest, `card.json`: its title, default size, whether it grows, and the files it depends on. `index.html` holds only the card's HTML; nothing about the card's frame is written into it.
- The watcher watches only `index.html` and the files the manifest lists, so files a card writes or keeps for itself never redraw it.
- **Code refreshes, state does not**: when a code part changes (html, js, jsx, json, the manifest) the card starts again with its state as it was; a css part restyles it in place; a state change never refreshes, the card is only told which keys changed (D.9).
- **One history per card**: past versions of its code parts and of its state are kept together in `card.loro`, so either can be restored and an agent's turn undone; pictures, video, fonts and files it does not list are not kept (D.8).
- **Only parts in a card's folder**: html, css, js, jsx and json, its parts and its state. Images, video, audio, fonts, PDFs, data and shared code go in the deck's `assets/`, foldered by project (workspace), as in `#asset/pricing/hero.png`; what every project uses goes in `assets/shared/`. Files too big for the deck stay outside it, named by a `file:///` or web URL. `card.json` lists what it uses.
- **Canvas folders hold no cards and no files**: only the canvas itself (`canvas.pen`), its history and its comments. A picture or PDF dropped on a canvas is saved in `assets/` and placed by its URL.
- A card is HTML, as in Decks: one screen, its own styles, a module handed the bridge (D.1), the same object apps get.
- **Drawn in the page**, in a shadow root of its own (for style isolation only), placed by the engine. No iframe, no sandbox.
- Light at rest: heavy work waits until the card is in use (`zimmo.view.active`), and stops when it is not.
- **Built responsive**: a card works at any size, placed small or large, resized, in a window from 280 by 180 to the whole screen, on a phone. It adapts to its own size (container queries on `card`), never the screen's, and measures with `zimmo.view` or `clientWidth`, never its size on screen, which the canvas's zoom changes.
- Its words select and copy like a page's; content longer than its box scrolls inside it.
- **Opened on something**: like an app, a card can be opened on a URL (`#card/chart?open=%23asset/launch/q3.json`), and then keeps state of its own for it (D.10).

Detailed designs: D.1 The bridge, D.3 A card's folder, D.4 The card's state, D.8 Card history, D.9 Refreshing a card (appendix).

## 9. Apps

- An app is a folder with a page and, if it needs one, a server (`app.json`: static or server, start command).
- **The only iframes**: an app runs in a same-origin iframe, in a window or on a canvas, with full access to the page's API.
- A server app is started by the core on demand and stopped when idle; its data lives in its folder.
- **Built responsive**: an app works in a window from 280 by 180 to the whole screen, on a canvas, on a phone (its window fills the screen) and in a plain browser tab.
- Framed in ZimmoCanvas, a pinch over an app zooms nothing; in a tab of its own the browser may zoom it.
- **Opened on something**: an app can be opened on a URL: a file, a card, anything (`#app/documents?open=<URL>`). Each thing an app is opened on is an **instance** of it with a URL of its own, so it has its own window, can be linked to, and can sit on a canvas. Opened on nothing, the app is its plain self. An app can open itself on something else in the place it is (open here): its window, or its item on a canvas, becomes that instance.
- **Says what it opens**: `app.json` lists the kinds of file an app opens. Opening a file's URL, from a link, the launcher, a drop or an agent, opens the app set for its kind on that file. Settings keeps which app that is; until the person chooses, it is the first app that opens the kind.
- **Three places for a value**: the app's own state, one for the whole app, shared by every instance (a preference: the type size); each instance's own state, one for each thing the app is opened on, the same wherever that instance shows (a choice made for this file: formatted or plain, where it was left); and the page's own memory, for what only one open page needs (the caret as it moves), which is not saved. The first two are kept in the app's one history, keyed by the URL opened on, and are saved, exposed and undone alike, and followed by an agent that subscribes alike. Two windows on two files share only the app's own state; a window and a canvas placement of the same file share the instance's too (D.12).
- **Kept in git, shared by GitHub**: each app is a git repository with a commit for every agent's turn, so an app's code has a history, and it reaches the person's other machines and other people through its repository, never through the cloud. The deck syncs only a pin: the repository and the commit every machine runs (D.15).
- **Files anywhere on the server** are read and written through the API by their `file:///` URL, as the deck's own are by theirs. There is no sandbox (principle 2), and a file outside the deck is never copied into it.

Detailed designs: D.2 The bridge in an app, D.5 app.json, D.10 Instances, D.11 Documents, D.12 Instance state, D.13 Preview, D.14 Building an app, D.15 Apps in git (appendix).

## 10. Exposing state and controls: `zimmo.expose`

Cards and apps tell the workspace what they hold and what they can do, so the person, agents and links can read and drive them without knowing their insides.

```js
const exposure = zimmo.expose({
  title: "Pricing",
  computed: () => ({ total }),                                      // worked out from its state
  controls: {
    setPlan: { label: "Set plan", args: { plan: ["Solo", "Team", "Business"] }, run: ({ plan }) => choose(plan) },
    addSeat: { label: "Add a seat", run: () => seats.value++ },
  },
});
exposure.changed();                                                  // say a computed value changed
```

- **State** is what the card saved (section 8) plus any computed values, plain JSON, pushed whenever it changes. Each value has a URL (`#card/<name>/state/plan`) that links and agents can use. An instance's own state is exposed under the instance's URL (`#app/documents/state/mode?open=<URL>`).
- **Controls** are named actions with labelled arguments (a list of choices, a number range, text, a boolean). Agents call them through the API (`control.run`, the same for cards and apps); the person can press them from the inspector.
- **The Inspector** (3.8) shows the person a card's or app's state, runs its controls, and exports the state.
- The same object is what ZimmoOS apps already call (`zimmo.expose`), so the two share it.

Detailed designs: D.6 zimmo.expose, D.7 The controls descriptor (appendix).

## 11. Agents

### 11.1 Floating agents

What the person sees of an agent at work is in 3.6 and 3.7. Behind it:

- A face's line and dot, and the task and step its peek names, come from the report of the task that agent is on now (11.2, E.4); what it does this moment is the agent's own line.
- When an agent works on the canvas in front, its face goes beside the item it is changing (3.6), a small cursor in its colour shows that item (E.5), and every change it makes moves into place rather than appearing, so the person can follow its work without reading its log (E.6).

### 11.2 The narrator: one agent for the deck

- One narrator for the whole deck: an ordinary Claude agent, run by the same runtime adapter as any other, on Claude Haiku 5.5, with auto permission, so it never stops to ask.
- The core wakes it with a turn whenever any agent has new events, naming whose and which. It reads them, and anything else it wants (the files changed, the canvas, a card's state), through its tools, and keeps one **report** per task with the progress.update API call: what was asked, a finding once there is one, a few steps with a line of result each, the current step, and a picture wherever one says more than what the core found to show (E.4). It decides what is a task: nothing is in Progress until it has written on it.
- Because it sees every agent, it can say how their work connects: one agent waiting on another, two changing the same canvas.
- It writes only the stories, and only it does: an agent at work is neither told to plan nor given progress.plan or progress.update; the narrator writes its plan and steps from its events. Each story shows in its agent's peek, in its chat's Progress tab and in the Progress app (3.7), which can place one on a canvas as a progress card.
- It starts a fresh conversation each day, or when its context fills, carrying the open stories over, so it stays cheap.
- If it is unsure what a step means, it says what ran.

### 11.3 Talking to agents

- The chat is in 3.5: one agent's each, as many open as the person likes, opened from its face, with the agent's status on one line over the composer and its replies in the conversation above. An app's own composer may let the person change agent in place or by typing `@name` (Documents' does).
- What is sent along: the subject (the window in front, or the canvas), the selection on it, and, for a card or app, an index of what it exposes: its URL and title, its short values as they are (each up to 120 characters, 600 in all), its longer ones by name and size, and its controls by name. The agent reads the rest with state.read when it needs it; nothing large goes into a message.
- Agents act through the API: on canvases (insert, update, link), on cards and apps (their controls), and through their own tools (shell, files, web), all of Claude Code's own tools included: anywhere on the server, unless the person switched on the sandbox (3.23).
- **Skills, in one place**: what an agent knows of working here is ZimmoCanvas's own skills, in `plugin/skills/`: drawing, card-authoring and app-authoring, written by hand, and the references canvas-items, bridge and api, generated from the schemas. A Claude agent loads each when its job comes up, and gets no others; the core copies them into every deck at `.zc/skills/` for any runtime to read.
- **Seeing its work**: picture.get waits for the picture and hands an agent the picture itself, so it can look at what it drew and fix it. Inserting a frame of children that say where they go keeps them there, and words under a wrong name (`text`, `label`, `radius`) are refused with the name to use.

Detailed designs: E.1 Agent records, E.2 The runtime contract, E.3 The narrator, E.4 Tasks and their reports, E.5 Agent presence, E.6 Agent work, animated (appendix).

## 12. Data and files

- A **deck** is a folder: `canvases/<name>/` (only `canvas.pen`, written out from its history, its history and comments), `cards/` (html, css, js, jsx and json only, each card with its history), `assets/` (everything else, foldered by project), `apps/`.
- Each canvas's history (Loro) lives beside it; versions, undo across people and agents, and showing who changed what all come from it.
- Each card's history, of its code and its state, lives in its folder the same way; undoing an agent's turn takes back its canvas, code and state changes together.
- **Sync** between a person's machines goes through Zimmo Cloud, ZimmoCanvas's own program: every machine keeps a whole copy and works off line, a history travels as its own changes and a file by its fingerprint, and the cloud merges, numbers, keeps and passes on. The cloud can read what it syncs; nothing is sealed. Agents' conversations, accounts and keys never leave their machine (B.7).
- **Apps** do not go through the cloud: the deck syncs a pin of repository and commit, and each machine fetches that commit from GitHub (D.15).
- **A canvas is shared** as a copy the person's own machine writes: a plain pen file and its bytes, in which a card is its picture and, on going in, its HTML without scripts. It opens in any browser, and a fork of it is a canvas of someone's own that remembers its original. Scripts in it run only for someone who chooses: fenced, or trusted, before forking or after (B.10).
- `.zc/skills/` holds a copy of ZimmoCanvas's skills, written at each start, for agents to read.
- A file opened as a document or a PDF keeps its history in `.zc/documents/`, one folder per file, whether the file is in the deck or elsewhere on the server; the file itself is never moved (D.11, D.13).

Detailed designs: B.4 Canvas history, B.5 Changes from outside, B.6 The deck on disk, B.7 Sync, B.9 Notifications, B.10 Sharing, forking and trust (appendix).

## 13. What is built

The program runs from its own repository, and answers 159 API calls and 32 events as the API schema lists them. Each of the 49 appendix designs is marked here as built, partly built or not built, as checked on 2026-12-08, on 2026-12-12, when B.8, C.8 and D.10 to D.13 were designed and built, and B.3 finished, and on 2026-12-14, when B.7, B.10, C.9 and D.15 were built as far as their rows say and D.16 and D.17 were designed and built: 31 are built, 17 partly, 1 not (E.6). What was built on 2026-12-14 is in the repository and passes its tests, and is not yet the program that runs on port 4747, which was started before it. All of it, to version 0.39, is committed on the repository's dev and main branches (59a3b47), and runs on the program on port 4747. Where this spec was silent, what the build chose is in the repository's docs/DECISIONS.md.

| | Design | State | What is missing |
|---|---|---|---|
| A.1 | URLs | Partly | A card opened on something (D.10) |
| A.2 | The API schema | Partly | The zc command line. No call has been replaced yet, so the rule for a deprecated call is untried |
| A.3 | Who is calling | Partly | Signing in from another device: designed with the account (B.7), and the page still takes whoever opens it as the person |
| A.4 | The WebSocket | Built | |
| B.1 | The pen schema, with two additions | Built |  |
| B.2 | Links | Built |  |
| B.3 | Home's layout | Built | |
| B.4 | Canvas history | Partly | Folding history older than 90 days: histories only grow |
| B.5 | Changes from outside | Built | Since 0.54: the base, the file's own edits on top, and the check before a save |
| B.6 | The deck on disk | Partly | The upgrade from a Decks deck; emptying the trash after 30 days |
| B.7 | Sync | Partly | Built 2026-12-14: the cloud as one program (crates/zimmo-cloud), accounts and machines by a code, the line, catching up by number, files by fingerprint, the person's own histories, the apps' pin, the comparison each hour, limits, backup with its check and putting back, the sweep, Sync in Settings, one deck for an account with a joining machine's deck merged into it (the same name made apart kept twice, at the join and after it), items that came to share an id told apart, and the deck listed on the cloud's page. Missing: a card's own code and links in text following a rename made by a join; a gateway with cells and object storage (one program keeps every deck on its own disk); passkeys and a checked email address; a key per account at rest; agents' records, tasks and reports, and a document's text history (a document goes as its file); presence; the state in the person's menu, and a waiting file drawn on its canvas (Settings lists them). No cloud is run for anyone yet: Settings asks for an address |
| B.8 | Arrows | Built |  |
| B.10 | Sharing, forking and trust | Partly | Built 2026-12-14: the copy with its preview and export, shares kept by the cloud for a link or for named people, versions, a share that follows its canvas, the cloud's own check of every file, reports and taking down, the fork, taking a newer version, trust and taking it back, the Share sheet and Open shared canvas; a shared canvas in the cloud's viewer at the cloud's one address, in its two states (not trusted: pictures and still pages, no code asked for; trusted: its cards run in the page, with no frame), and Edit together for named people, with who is here. Missing: forking in the browser (the Fork sheet says how to do it on a machine); Edit together switched on from a machine's share sheet (it is switched on in the viewer); looking at someone's canvas in ZimmoCanvas without forking it; the trust sheet's list of each card's files (in a browser it says how many cards carry code); a trusted card's `#asset/` files and `.jsx` parts in a browser; still pages written from the card as drawn (they are its own page with every script taken out); apps on a shared canvas beyond their picture; the mark a shared canvas wears; a fork's origin on the forker's other machines |
| B.9 | Notifications | Built | Built 2026-12-13: the counts and lists are worked out in memory from the history, not in core.sqlite; `notify.dismiss` added for the person |
| C.1 | The engine boundary | Built | Nothing. The build added calls the design does not list yet (tool, command, resize, theme), noted in DECISIONS.md |
| C.2 | Placing cards and apps | Built |  |
| C.3 | Pictures | Partly | Pictures of apps. A card's picture needs Chrome, or a browser like it, on the server |
| C.4 | Workspace state | Built |  |
| C.5 | Windows | Built |  |
| C.6 | Text on demand | Built | |
| C.7 | Going into a canvas | Partly | The rule for a device where two engines cannot draw together. A replaced image file, or an app's changed colour, reaches its boxes only at the canvas's next change |
| C.8 | Editing on the canvas | Built |  |
| C.9 | One stage, and the cloud's viewer | Partly | Built 2026-12-14, all five steps: the stage alone under `src/stage` with a holder, the core's holder and the cloud's; the person's canvases opened and edited in a browser; the deck's rules in `zimmo-logic`, Home on the cloud, making, renaming, trashing and bringing back a canvas there; the deck's own cards running live in the page with their state; shared canvases in the same viewer; Edit together. Missing: a card part that needs building (`.jsx`, `.ts`, `.tsx`) is not served by the cloud, so such a card does not start in a browser; putting a file in from a browser, and a picture named by a path beside its canvas; cards' pictures on the cloud (a guest editing together sees a card as a titled box); an app's tile opening anything; the one set of holder checks run against both a core and a cloud (each has its own); the engine's fingerprint on the health page |
| D.1 | The bridge | Built |  |
| D.2 | The bridge in an app | Built | |
| D.3 | A card's folder | Partly | The upgrade of Decks cards; saying which outside file is missing |
| D.4 | The card's state | Built |  |
| D.5 | app.json | Partly | `zc apps add`; an app's log shown in its window |
| D.6 | zimmo.expose | Partly | A running control's progress does not reach the Inspector |
| D.7 | The controls descriptor | Built |  |
| D.8 | Card history | Partly | Folding versions older than 90 days |
| D.9 | Refreshing a card | Built | |
| D.10 | Instances | Partly | The Inspector and History opening on what they show; a card opened on something; dropping an instance's state once its file is gone; a moved file carrying its state |
| D.11 | Documents | Built | Two ways it differs from the design: a page sends its Loro updates with the document.sync call (at once after typing, and every 400 ms) rather than as binary frames on the socket, since an app's bridge has no binary channel; and edits waiting to review are not kept when every window of the document closes with them unsettled (their words stay in the text, as accepted) |
| D.12 | Instance state | Partly | Restoring one instance's state; undoing an agent's turn in it; reading an instance's state at a point or as deltas; the state written out to read |
| D.13 | Preview | Built | |
| D.14 | Building an app | Built | Built 2026-12-13: compile.rs, the served kit (/zimmo/kit.js 607 KB with every lucide icon), build and serve in app.json, app.build; Disk cleaner and Draft review use it |
| D.15 | Apps in git | Partly | Built 2026-12-14: a repository an app, a commit for each agent's turn and for the person's edits, the pin and following it, publishing to a repository's address, adding and updating someone else's app, versions and restore, the check for keys before anything is pushed, and a clash kept as a branch with a review. Missing: signing in to GitHub and making the repository there (the machine's own git and its sign-in are used); undoing a turn as a commit that reverts it; an app's versions in History; the sheet shown before someone else's app is added (its commands wait for the person's leave) |
| D.16 | Layers | Built | Built 2026-12-14: the layer page, solid boxes, cover, the desk, the keys handed on, the switch in Settings. A switch is all the asking there is: another app's layer starts off |
| D.17 | The agent kit | Built | Built 2026-12-14: served as zimmo/agents; the Agents app and its layer are made of it |
| E.1 | Agent records | Built | |
| E.2 | The runtime contract | Built | Claude, Codex, OpenCode 2, Pi and Antigravity (ACP), each installed by ZimmoCanvas itself and kept up to date, and echo for debugging alone. To build: the conformance checks as one suite run against every adapter (each has its own tests and stand-in today); a full ChatGPT and Google sign-in run through by a person (each has been checked as far as its real code or link) |
| E.3 | The narrator | Built | |
| E.4 | Tasks and their reports | Built | Tasks since 2026-12-13: one task can pass between agents, with a finding and a picture a step, free HTML from templates or data |
| E.5 | Agent presence | Built | |
| E.6 | Agent work, animated | Not built | Designed 2026-12-12 with a mockup on the canvas |
| E.7 | Personal assistants | Built | Designed 2026-12-13 as dispatchers, redesigned the same day as personal assistants, with mockups on the canvas: named at first run, they ask before guessing, route each separate task whole to one agent, never orchestrating, queue or steer busy ones, propose new workers and answer workers' questions (3.21) |
| E.8 | Runtime capabilities | Built | Built 2026-12-13: runtimes declare what they can do (Claude all of it, Echo turns only); steering, the queue, commands, usage and limits, rewind and fork, models and thinking, pictures, search and export, the person's own skills and servers, dictation (3.22) |
| E.9 | The agents' sandbox | Built | Built 2026-12-13: the folder list with read only, read and write and blocked paths, the folder chooser, the core's check, the Claude adapter's file-tool and system sandbox settings, apps asked before they run, per-agent narrowing (3.23) |

Beyond the designs:

- **The chat and the faces** (3.5, 3.6), drawn on the canvas and not built: dropping a canvas item on a face to attach it to a message, and putting a task's story on the canvas from the chat (the Progress app places its card).
- **Shadowheart** (3.17) lives in a repository of its own and is not carried in.
- **Documents** (3.18): Word and Google Docs are not designed yet; markdown is (D.11).
- **Comments**: a canvas folder may hold comments.json, but no call and no screen reads it.
- **The Mac app** (Tauri) is not built: the program is used from a browser.
- **Untried so far**: Safari, and real phones and tablets.

## 14. Not doing

- No sidebar or permanent panels.
- No sandbox, no permission prompts of its own.
- No iframes for cards, and no exception for someone else's: a canvas that is not trusted runs no code at all, and a trusted one runs in the page (B.10).
- No rung between looking and trusting, and no second web address for shares: no fenced frame, no "Run live" (B.10).
- No core in the cloud: Zimmo Cloud runs no agents, no apps and nobody's commands. It holds canvases for its pages (C.9).
- No second viewer: the cloud's page and a shared canvas are drawn by the shell's own stage (C.9).
- No sealing of decks on the cloud: a deck is kept private by who is let in, by a key per account at rest and by what never leaves a machine (B.7).
- No second, smaller sync server: whoever wants their own cloud runs the same program.
- Nothing shared with ZimmoOS: Zimmo Cloud here has accounts, code and servers of its own.
- No app code through the cloud: apps travel by git (D.15).
- No one else's script run without the person's own act of trust (B.10).
- No second renderer: GPUI or the browser's own layout do not draw canvases.
- No see-through copy of all text over the canvas, and no text selection drawn by the engine: real text is made only under the pointer.
- No other shell or server stack: React, Tailwind, Electron and a Node server are left out (5.2).
- No picture of a canvas on Home, and no canvas drawn live inside its tile: a tile is coloured boxes until its canvas is entered (C.7).
- No second way to draw an arrow: a link is never shown as an arrow, and an arrow is an item (7.3).
- No rewriting of a PDF's own words, no blacking out for good and no certificate signatures in Preview (3.19).

## 15. Open decisions

Each is the person's to decide. A question its design has since answered is no longer listed under that design in the appendix; these are the ones nobody has answered.

- Settings that differ between two placements of one card opened on the same thing. Opened on different things they are instances, each with state of its own (D.3, D.10).
- How a file reaches the program from outside the browser before the Mac app exists: Finder's Open With, and the path of a file dropped on the page (D.10).
- Whether an app may put its tools in its window's top row, beside the window's controls, as ZimmoOS's apps do. Today the shell draws that row, so Preview's tools are a second row (3.3, 3.19).
- Whether `card.json`'s `files` may hold patterns, such as `data/*.json` (D.3).
- What a refresh does when it arrives while one of the card's controls is running (D.9).
- What the person sees when a card or app throws an error after it has started (D.1).
- Which kind of GitHub sign-in gives a token good for a device code, a GitHub App or an OAuth app; to be checked against GitHub's documents when D.15 is built.
- Whether another person may change a shared canvas, live, and not only fork it (B.10).
- A public list of a person's shared canvases (B.10).
- The figures of the limits, set for now in `rules/sync.json` and `rules/share.json`: 20 GB an account, 5 versions of a share kept, 200 shares an account; bytes handed out a month are not counted yet (B.7, B.10).
- Who runs Zimmo Cloud for everyone, at what address, and so what Settings offers before an address is typed (B.7).
- The narrator's model: Claude Haiku 5.5 (`claude-haiku-5-5`) as stated, or the cheapest model the person's accounts offer.

## 16. Decisions

- 2026-12-07: ZimmoCanvas started anew on this canvas (the earlier Decks rewrite canvas cleared). Canvas-centric, tabs for canvases, cards and apps; no sidebar; one page with apps the only iframes; no sandbox; a Rust wasm renderer and editor; pen.dev extended with links between objects; cards and apps expose state and controls; floating agents with a Haiku narrator. (The person's words.)
- 2026-12-07: No mockups for now: section 3 lists the screens and what each must hold; the visual design goes to a designer later. (The person: "just tell in the spec what screens we should have and what should be in each screen.")
- 2026-12-07: A Home screen: every canvas laid out on one surface by zoom level (groups, tiles, live), zooming in goes into a canvas. (The person: "zoom in brings us to the canvases we want to go to.")
- 2026-12-07: Pen stays pen-compliant with only two additions, the card item and links; HTML cards do the heavy lifting. The survey's grid, state, data, rich text, media, input and motion extensions are dropped. Arrows are links; apps use pen's browser item. (The person: "we'll leave the html heavylifting to html cards, pen stay pen compliant, with only card and link extensions.")
- 2026-12-07: The API schema is written as TypeScript type definitions; JSON Schema, Rust types, the client, CLI, MCP tools and docs are generated from it. (The person: "why not use a type def?")
- 2026-12-07: The contract is now called the API schema, and stays plain JSON Schema (api/zimmo.api.json), with each part explained; this replaces the TypeScript decision above. (The person: "use the same json schema, just make it clearer, and don't call it contract, this is the api schema.")
- 2026-12-07: The pen additions use pen's own field names: a card item's target is `url` (as on pen's browser item), a link's is `href` (as on pen's text). Both hold a URL, which is a URL reference. (The person: "I think pen.dev use url?: string.")
- 2026-12-07: The page-to-core socket is called the WebSocket, at /ws, not "the line". (The person: "don't call line, just use ws.")
- 2026-12-07: Cards and apps share one bridge: the same object (zimmo), made by one makeBridge in the page; a card also gets its shadow root. The calls that reach them are the same too (state.read, control.run). (The person: "I want the card and app to share the same bridge.")
- 2026-12-07: The narrator is an ordinary Claude agent (Haiku 5.5) with auto permission, one per working agent, woken by the core with new events and writing the story through progress.update. (The person: "the narrator should just be another claude agent with auto permission.")
- 2026-12-07: One narrator for the whole deck, narrating every agent's work (one story per agent's task), instead of one per agent. (The person: "narrator is narrating the whole deck's agents work.")
- 2026-12-07: The bridge cleaned up to ten members: self, view, signal, root; call, expose, on, frame, file, store. open became an API call, changed moved onto what expose gives back, the four events became one view event, ready moved to /zimmo.js. (The person: "cleanup the bridge api.")
- 2026-12-07: No vague names in the APIs: arguments and fields say what they hold (url, control, item, href and newHref, range, version, caller, time, position, status, user, replacement), and messages say "type" in full. (The person: "refrain from using vague args like to of in the apis.")
- 2026-12-07: One word, URL, for everything that points at something (no separate "address"): a deck URL (#kind/...), a relative path, or a web URL; tab.open takes { url }. Names kept short as well as specific (url, range, version, user, href and newHref). (The person: "don't use too long ones... tab.open might be better to be just url.")
- 2026-12-07: Cards move out of canvases into the deck's own cards/<name>/ folder, shared by every canvas (URL #card/<name>), each with a manifest card.json: title, default size, grow, and the files it depends on, which are all the watcher watches. index.html holds only HTML. (The person: "pull cards out to be its own dir, and allow card to have its own manifest.")
- 2026-12-07: Cards and apps get a reliable store for what the person changes (forms, choices): kept per card on disk as a Loro document (store.loro, with store.json written out), shared by every placement and device, saved within 100 ms and confirmed, queued while offline, readable and writable by agents. (The person: "is there a reliable way for cards to change and persistently save state on user interaction? like user form change.")
- 2026-12-07: The card store is called state: zimmo.state (get, set, delete), state.set and state.read, state.loro. It is also what a card exposes; expose now adds only computed values and controls. (The person: "why call it store? why not call it state?")
- 2026-12-07: Both state and store. state: what matters (a form), saved with history, exposed, and told to the card's last editor (the last agent that wrote its files) in one batched message; store: quiet saved values (a folded panel, a cache), never exposed, telling no one. (The person: "we can have both state and store... store is for other non-notify stuff.")
- 2026-12-07: No store after all: a card has its state (saved, exposed, told to its last editor), and anything else it keeps is a file in its own folder, written with file.write and never watched. (The person: "remove store, other store can go in card folder.")
- 2026-12-07: A card's images, videos, code and other files live in its own folder (small, its own), in the deck's assets/ (shared, #asset/<path>), or outside the deck when too big (file:/// or web URL, never copied or synced); card.json lists them all. (The person: "images/code/videos etc can either go in assets/ and referred in card.json, or stay outside of deck if too big.")
- 2026-12-07: A card's folder holds only html, css, js and json (its parts and state); everything else goes in assets/, foldered by kind then by project or card; canvas folders hold no cards and no files, only the canvas, its history and comments. The #file URL kind goes; such files are #asset URLs. (The person: "card folder should only have html, js, json... others go to assets, and properly foldered, canvas dirs no longer host cards and files.")
- 2026-12-07: assets/ is grouped by project (workspace) first, with the same names as Home's groups, then by kind; what every project uses goes in assets/shared/. (The person: "assets grouped by project/workspace.")
- 2026-12-07: No folders by kind inside assets/: assets/<project>/ only, arranged however suits the project, and assets/shared/. (The person: "no need for images/ video/ audio/ fonts/ docs/ data/ code/.")
- 2026-12-07: No tabs: a canvas is a desktop, as on a Mac. One fills the screen; apps open on it as windows (drag, resize, minimize, full screen), each desktop with its own windows; Home switches desktops. ZimmoCanvas's own tools (Progress, Shadowheart, Documents, Inspector, Agents, History, Settings) are built-in apps. (The person: "each time user can open one canvas as the bg, then apps can open on top of them like in a macos... the progress/shadowheart/doc can all be built in apps"; "canvas is like macos desktops, then apps are like actual apps people can open on each desktops.")
- 2026-12-07: A canvas opens in browse mode: select and copy text, press buttons and links in cards at once, nothing moves. Edit mode is a step away (a control, the E key); there, hovering outlines an item and pressing selects it, with thin square outlines in the accent colour. (The person: "I want the canvas to be default to browsing mode... then edit mode is secondary, hover to highlight (I want square outlines to look sleek) and select.")
- 2026-12-07: The spec reorganized: sections hold the prose; every detailed API, protocol and data structure moved to one appendix, grouped by layer (A foundations, B documents and data, C engine and screen, D cards and apps, E agents), each with what it covers and what is still open. (The person: "clean up and reorganize the designs, with detailed apis in appendix.")
- 2026-12-07: A card keeps past versions of its code parts (html, js, jsx, css, json, its manifest) and of its state in one history, card.loro, which takes the place of state.loro. A code change refreshes the card with its state kept, a css change restyles it, a state change only tells it; pictures, video and fonts are not kept. (The person: "only save past revisions for html, js, jsx, css, etc, and state, component changes refreshes, and state changes don't refresh? design this properly.")
- 2026-12-07: No copy of the canvas's text sits in the page: real text is made only for the item under the pointer, find is ZimmoCanvas's own, and the screen reader copy is made when asked for. The engine's own text selection and the hidden copy of all text are dropped. (The person: "make it efficient, we don't want to draw all overlays.")
- 2026-12-07: Languages, stack and codebase set down (5.1 to 5.3): Rust, TypeScript, WGSL and JSON Schema; 25 parts of which 22 already run in Decks or ZimmoOS; the core is ZimmoOS's core, grown; the engine is joined from Decks's stage and ZimmoOS's zimmo-pen. This settles two open decisions: Solid for the shell with plain TypeScript for built-in apps, and agents running under the Rust core. (The person: "add designs for modern language choices and software stack, and then the codebase structure.")
- 2026-12-07: The history crate is called zimmo-history, not zimmo-doc. (The person: "don't like this name zimmo-doc, zimmo-history is better.")
- 2026-12-07: The engine runs in every page, where each frame and gesture is handled; the core runs the same crates only for work no page is part of. Said plainly in principle 5 and in sections 5 and 6. (The person: "why engine only run in core? is it better to run it in each page?")
- 2026-12-07: The four designs above folded into the spec, version 0.5: new appendix designs C.6 Text on demand, D.8 Card history, D.9 Refreshing a card, and sections 5.1 to 5.3. (The person: "okay, integrate these into spec.")
- 2026-12-07: A first mockup of each of the 17 screens drawn into its slot in section 3, as pen frames: one example desktop (Launch plan), floating controls, windows in the manner of a recent Mac, light and dark from the same colours. Made by files/mockups/run.mjs, which redraws a screen whole, so it is not run again over a mockup changed by hand. (The person: "do the mockups.")
- 2026-12-07: ZimmoCanvas is built as a repository of its own, standing apart from Decks and ZimmoOS and learning from their code; this settles where the code lives. (The person: "implement this design as a new repo, standalone from previous repos, but learn from their existing code.")
- 2026-12-08: The repository is public, at github.com/DotIN13/zimmo-canvas, under Apache 2.0. (The person: "properly gitignore, push to github public repo.")
- 2026-12-08: Every skill an agent is given lives in one place, plugin/skills/: drawing, card-authoring and app-authoring, and the references canvas-items, bridge and api generated from api/canvas.schema.json, api/bridge.schema.json and api/zimmo.api.json. (The person: "add generated api references they can read"; "call it canvas.schema, not pen"; "can you put all the skills in one place?")
- 2026-12-08: Agents at work keep every tool of their own and no progress tools: the plan and the steps are the narrator's to write. (The person: "allow all tools, don't do progress plan and progress update, that's the job of the narrator.")
- 2026-12-08: Cards and apps are built responsive, and say so in their skills. (The person: "the card and apps should both be built responsive make sure you mentioned that.")
- 2026-12-08: A card's outer corners are its item's cornerRadius, which its HTML matches when it should look rounded on its own too. (The person: "a card can use the pen's radius to customize outer radius, or match the html radius with pen radius if it's meant to also show the radius in standalone view.")
- 2026-12-08: The layers follow C.2: drawing, cards and apps, overlays, then the floating controls and windows; what is drawn over a card shows over its live page. (The person: "fix the layering according to the spec.")
- 2026-12-08: A card's text selects, and a card scrolls when its content is longer than its box, in both directions as a page does. (The person: "I should be able to interact with the card, select text etc, also the card should just scroll when content is longer than height.")
- 2026-12-08: The conversation is one line on the composer, opened to the whole thread and closed again. (The person: "redesign, just one line, minimal, like an extension to the composer, with expand and collapse.")
- 2026-12-08: A note is a square sticker of one colour. (The person: "give the note object square sticker look"; "just one color, not two.")
- 2026-12-08: Windows open where ZimmoOS opens them, and one closed reopens where it was. (The person chose "ZimmoOS spot, keep memory".)
- 2026-12-08: Zooming into or out of a canvas folds the composer; the browser's page never zooms on a pinch, and the frame's words never select. (The person: "opening or closing canvas by zooming should have the composer collapsed"; "avoid selecting ui text or trackpad zooms from zooming the page.")
- 2026-12-08: Version 0.6, the spec brought up to date with the program. Section 13 is now what is built, design by design, in place of the steps. 5.2 and 5.3 show the libraries and the tree the repository has. The open questions the appendix had already answered are gone from it, and the ones left are in section 15. Settled by the build: portals are the card item pointing at a canvas, windows snap to halves and quarters, and notify, jsonschema and oxc are in use. Sections 4, 10 and 11 point at section 3 where they repeated it. (The person: "fix the out of dates first.")
- 2026-12-09: Going into a canvas is one unbroken zoom. Home and each canvas share one space: a tile shows the canvas's whole window, so each camera on Home has an exact twin in the canvas, and going in changes who draws and never what is seen. This replaces the picture that was to become a live canvas inside its tile. Measured first on the program as built: up to 336 ms with nothing drawn, two jumps in what is shown, and no way back in by zooming. (The person: "design a seemless zoom in/out to canvases.")
- 2026-12-09: A tile on Home is coloured boxes, drawn by Home's own engine from the canvas's outline: no picture of a canvas, and no canvas live inside its tile. A box keeps its item's own hue at one lightness and one strength, muted and still vivid; an item with no colour of its own is grey. Version 0.7, with the new appendix design C.7 Going into a canvas. (The person: "I think I'm fine with colored boxes, and make them muted vibrant"; "let's go with A, put it in the spec.")
- 2026-12-10: The composer says what the agent is doing in both of its states. Folded, it reads a placeholder, or the agent's status in its place while the agent works or asks. Open, the status line is always on its top edge unless the person hides it; hidden is kept in the workspace, and stays so until the person shows the line again. Version 0.8. (The person: "when collapsed, show placeholder, or if the agent is working, show working status there; when opened, always show work status as one liner unless user hide it.")
- 2026-12-10: A window is always drawn within reach of the screen it is shown on, and the Progress app's Conversation opens the whole conversation, which is now kept in the workspace. The composer's chat icon and v are back: the chat icon shows the status line again, the v hides it. Version 0.9. (The person: "the live zimmocanvas's progress app doesn't work anymore, can you fix"; "fix both, then I want my chat icon and v icon back for the composer, not the cardio icon.")
- 2026-12-12: Editing is a whiteboard's. A canvas opens in edit mode; what a press would take lights up under the pointer; a press selects on the way down and the same press drags; cards and apps stay live and are picked up by a tab or an edge; a frame with no fill is a region, whose things are pressed directly; hover follows an item's shape and the selection has round handles. An arrow is an item of its own, a pen path that says in its metadata what it joins, with ends that join and let go, a middle that bends, a label and a bar; a link is no longer shown as an arrow. This replaces principle 8's browse first, the thin square outlines of 2026-12-07 and 7.3's arrows are links. Opening in edit mode is read from "instant selection", and is one value in rules/editing.json. Version 0.10, with the new appendix designs B.8 Arrows and C.8 Editing on the canvas, and 5.4 The editor's code. (The person: "redesign the canvas edit logic, I want a more freeform/note taking/whiteboard app selection style, hover highlighting, instant selection, dragging, selectable and adjustable arrows.")
- 2026-12-12: An app can be opened on something, and Documents is the first to be. The thing opened on is part of the URL (`#app/documents?open=<URL>`), so each document is an instance with its own window, link and place on a canvas, with no new kind of window. State has two homes: the app's own, shared by its instances, and each instance's own. An app says in app.json which kinds of file it opens, and Settings keeps which app opens each. Documents opens markdown files where they are, in the deck or anywhere on this device, is typed into as the document reads with its marks shown only round the caret, writes every keystroke to the file, and takes a write from an agent or another program in as edits to accept or reject in place, as Decks's documents do. Version 0.11, with the new screen 3.18 and the appendix designs D.10 Instances and D.11 Documents. (The person: "add a documents app that resembles decks's, allow it to be set to open any supported documents on device, md support for now, typora style editing, agent edit highlight and accept, be clear how this fit into the current app+state system to allow open different files in different app instances opened, the state system can be changed to accomodate this kind of apps as well.")
- 2026-12-12: Nine points of C.8 settled after the mockup was built and tried. A card or an app is resized by its corners only, and its edge moves it. A double press is judged by what its first press was on. Dragging an arrow's line moves its free ends and bends it only when both ends are joined. An elbow with no turn shows no middle handle. The selection's edge reaches 6 px, a double press is 400 ms and 6 px, a tab is 24 px tall and a region's name 20. A tab can be pressed before it shows. A region is joined by its edge only. Under the arrow tool an item keeps its side dots while the pointer is near them, and the selection's handles show under the select tool only. (Sketch, the agent that built the mockup: "unclear or awkward in C.8", nine points.)
- 2026-12-12: How an app's several states are kept is written out (D.12). A value lives in one of three places: the app's own state, shared by every instance; an instance's own state, kept under the URL it is opened on and the same wherever that instance shows; or the page's memory, unsaved. An instance is the app and what it is opened on, never a window or a device. Both saved homes are maps in the app's one history, reached by the app's URL or the instance's in the same calls, heard by the right pages only, shown apart in the Inspector, and dropped for an instance 90 days after it was last shown. Version 0.12. (The person: "be explicit how multiple states of an app is handled.")
- 2026-12-12: Documents is typed into on CodeMirror 6, for now. It holds the file's own characters, where Tiptap and Milkdown hold a tree and write the markdown back in their own style, which would reach the person as edits to review across a file they did not touch. (The person: "is there more modern packages than codemirror? tiptap?"; "ok let's go with codemirror for now.")
- 2026-12-12: In Documents a press only places the caret. Pressing between two lines or under the last one never makes a new line, as it did in Decks's documents; a line is made by typing. (The person: "make sure the app doesn't allow user to click between lines and create new lines like in decks, it was not a good design.")
- 2026-12-12: Preview, an app for PDFs, carried from ZimmoOS's. It opens a PDF where it is, one window per PDF like any app opened on something; marks words (highlight, underline, strike), draws (pen, box, oval, line, arrow), types, leaves notes, fills forms, signs, and turns, removes, moves, adds and takes out pages. The PDF is kept as it came and every mark is written into the file as a real annotation in one update at its end, so other readers show it. Marks are objects picked up as on a canvas. Agents read and mark by quoting a passage; only the person signs. The places apps list files from become a setting, shared by Documents and Preview. Version 0.13, with the new screen 3.19 and the appendix design D.13 Preview. (The person: "design another preview app like in zimmoOS, to open pdfs, allow user markups and basic edits.")
- 2026-12-12: Seven points of Documents and its state settled after the mockup was built and tried. An app opened on nothing has no instance, so its URL names one state. Recent documents are read from the instances, not kept as state. Where a document was left is written quietly, told to no agent. Putting a version back drops the waiting edits it does not hold, as rejected. Typing accepts an edit only inside its added words. Punctuation counts as a word when a write from outside is compared. The agent is told once all its edits in a file are settled. Command Enter accepts, Command Backspace rejects, Option ] and [ step. (Inkwell, the agent that built the mockup: "unclear or awkward in 3.18, D.10, D.11 and D.12", seven points.)
- 2026-12-12: In Documents nothing jumps when a piece turns editable. A picture, an equation, a link's address and a footnote stay drawn and show their markdown in a strip floating under them; a table is edited as a table; a heading's marks hang in the margin; only the caret's own paragraph may wrap again, by a line at most. One press, or the arrow keys, opens any of them. In the mockup a press took the picture and the equation away for their source and a table lost 50 px. Version 0.14. (The person: "image line edit doesn't work well"; "when turning markdown to editable, I want minimal ui shift, otherwise it'll be hard to navigate"; "equation also doesn't enter edit easily, redesign this.")
- 2026-12-12: Eleven points settled after the Documents mockup was fixed and the Preview mockup built. Documents: a link's words are typed in place and only its address is in the strip; the strip goes above a piece when there is no room under it; left and right walk into any piece, up and down into one with a line to itself; in a table a typed pipe is written escaped, Enter on the last row leaves the table and Command Enter adds a row. Preview: controls count pages as they now stand; a mark on words is not moved or resized; changing pages is the one thing that rewrites the PDF and breaks a signature it carries, so Preview asks first; recolouring a mark is not a use of its tool; after a shape, words or a note the tool is select again, while the pen stays in hand; form values are written with NeedAppearances. Version 0.15. (Inkwell and Folio, the agents that built the mockups; the person: "you decide and let it know.")
- 2026-12-12: Whiteboard editing (B.8, C.8) and Preview with instances and instance state (D.10, D.12, D.13) are built in the repository's working tree, by Sketch and Folio, not committed and not on the running program; section 13 says what each still lacks. Settled from their reports: Home opens in browse mode; on a small box the corners give way so its edges can be taken; cards and apps are live under the select tool only, so a drawing tool can draw over one. A control's run is told who asked, and a control's argument may be a list. A mark's place is counted in the page's points from the corner of its crop box. An agent's page change to a signed PDF puts the question to the person. The signature is kept by the core, in the app's own folder under .zc. Whether an app's tools may share the window's top row is open (15). Version 0.16. (The person: "ask folio to implement it, match the style of the app built in apps"; "I'll ask sketch to implement.")
- 2026-12-12: A page showing an instance hears when what it is opened on changes (the bridge's on("open")), and Preview keeps no copy of a PDF's history in the page: it sends each change to the core and reads again when it hears. This replaces the shared history D.13 first described, and the clock Preview was built with. The improvements to Preview go ahead: adding another PDF's pages, taking several pages out at once, the signature kept by the core, a list as a control's argument, and character maps for Chinese, Japanese and Korean. (The person: "go ahead with your plan for the improvements.")
- 2026-12-12: The selection's handles go back to small squares, 8 px, as they were before the whiteboard, and there are eight again: a corner each and the middle of each edge (none on an edge under 32 px on the screen; a card or an app keeps its four corners). A joined arrow end is the square stood on its corner. A drag from a side dot let go on nothing asks what to link to, as the link handle did. Also settled for the build: an arrow's label is drawn on its line, and a region with no stroke shows a faint outline in edit mode. The side dots are four link handles, as the link handle looked (the accent at 55%, 20 px out), always all four. Version 0.18. (The person: "add: 8 resize handles for objects; feature: give me back the link to feature on outreach handles; fix: I want the original square handle styles"; "implement all on the card".)
- 2026-12-12: Back to four corner handles, with the four link handles and the sides resizing, a card's too. In edit mode a card or an app is pressed and dragged as an item; only a click (a press let go in place) makes it active, its content then taking that click, the pointer and the keyboard; a secondary press on it opens the canvas's menu. Version 0.19. (The person: "let's go back to 4 corner handles, 4 link handles, then in edit mode, drag on card/item moves it, only click on card activates and interact with its content, right click on card show right click menu"; "then four sides are used to resize as well, not drag".)
- 2026-12-12: The spec brought up to what is built of Documents and Preview: 3.18's window, files, saving through the shared Loro text, agents' edits and what an agent reads; D.11's history, review, versions, telling agents, exposure and controls, state and code, with what was designed and not built said as such; Preview's places and its place on a canvas (3.19, D.13). (The person: "make sure the spec is updated for our documents updates including loro and agent controls, and also preview updates".)
- 2026-12-13: The notification center (3.20, B.9) and tasks in Progress (3.7, E.4) built, hand in hand. Notifications: the core's own history per person, every call, the core sending agents' questions and permissions, stopped turns and finished tasks by itself, answers going back to the agent or running a control on the app that sent them, folding past a sender's share, expiry and keeping; the page's bell, center and banners in the kit, with quiet hours in Settings. Tasks: one task can pass between agents, the narrator writes a finding and one picture a step, and the Progress app lists tasks by what needs the person with an illustrated report; a finished task's notification opens its report. Two differences from the design: the counts and lists are worked out in memory rather than in core.sqlite, and notify.dismiss was added for setting one aside. Version 0.43. (The person: "sounds good, implement this based on our design, make sure visual styles match the zimmocanvas style use ui kit, and code should be production grade"; "implement both notification and the progress app, they should go hand in hand".)
- 2026-12-13: A task has a title of its own that names what it is for, its goal or subject in at most six words (the core cuts it at 40 characters on a word), set by the narrator with setTitle; the finding is one short sentence under it. The list, the report and a finished task's notification are headed by the title. (The person: "task title way shorter"; "the title should tell the task's main content or goal, these ones you had are procedural"; "it should be in plain language, self explaining, someone who know little about the task should still be able to understand"; "rewrite and instruct the step titles and details following the same guidelines as the task titles"; "mention critical technical details, like naming the ppt builder lib you used"; "include crucial ones in there that helps user make decisions whether to keep them or not or look for alternatives, or help user plan ahead".)
- 2026-12-13: Dispatchers designed (3.21, E.7): an agent the person talks to that splits what they ask into parts and routes each to the worker best placed for it, shows a routing card with its reasons before sending, follows the parts as lanes of one task, takes steering in words, and closes with one summary and one notification. It does no canvas work itself; the core checks only who may be sent what. Not built. Version 0.45. (The person: "I want to be able to talk to dispatcher agents that can smartly route tasks to worker agents, show me designs and mockups".)
- 2026-12-13: What agents can do beyond a turn is designed for every runtime (3.22, E.8): a runtime declares what it can do when it starts (steering, its own commands and compacting, usage and limits, rewind and fork, models and thinking level, pictures, the person's own skills and tools), the core does the rest for all runtimes (the queue, ZimmoCanvas's commands, usage by day, the switch at a limit, search and export, undo with rewind), and the page shows only what the runtime declares. Plan mode, more permission modes, spending limits and showing helper agents' work are left as they are. Not built. Version 0.46. (The person, on the comparison with Decks: "for all other gaps make a list in a card, design how to implement"; "add all runtime capability designs into spec, abstract it to make way for more runtimes".)
- 2026-12-13: The runtime capabilities (3.22, E.8) built. Three choices made while building: a queue kept across a restart of the core comes back held, so nothing starts by itself; the thinking level is the agent's (a chip on the composer sets it), not one message's; pictures go as pictures up to the API's 5 MB rather than being shrunk. A runtime's `cost` is its session's running total, and a turn costs what it added, since the Claude SDK reports a running total. Version 0.47. (The person: "go ahead and implement"; "make sure ui follows app and may use exsiting ui kits, also make sure code is production grade".)
- 2026-12-13: Claude agents compact where the SDK tunes it (400k tokens by default) rather than at the 1M the adapter had set since the first build: long turns cost less and answer sooner, at the price of compacting sooner. Version 0.48. (The person: "claude sdk has lowered the auto compact to 400k, did we follow that?"; then, of following the SDK: yes.)
- 2026-12-13: A thinking level is always a level, never "Default": the runtime says the level a session runs at, an agent with none keeps it as its own, and the level is remembered for the model so a new agent's form starts on it. Until a model has run once, a new agent's level is set by its first turn. Version 0.49. (The person: "could you simply apply the default level, so we don't have to have an ambiguous default thinking level".)
- 2026-12-13: Dispatchers become personal assistants (3.21, E.7): one is made at first run with its own name, face, model and thinking level, and the person may have several. It asks the person when their meaning is unclear and asks workers (assistant.ask) when it lacks a detail, before it plans. It is never a multi-agent orchestrator: each task goes whole to one agent, which divides its own work; it sends to several agents only when the person asked for distinct, separate tasks, and keeps no parts, dependencies or hand-overs between them. A busy worker is steered when the work is about what it is doing now, else queued. Each assistant asks first, sends when sure, or always sends; it proposes a new worker with a model and thinking level when none fits, and never makes one without the person. It answers workers' questions for the person by default, naming where the answer comes from, and passes on what it cannot answer and every decision only the person can make. Its settings are an agent's page with an Assistant group; teams are gone. A new assistant starts on Opus 5.5 at Medium, its default thinking level (the person: "default to opus 5.5"; "thinking is default which is medium"; "never let personal assistant to be multi-agent work orchestrator, let agents handle it themselves, so only dispatch to multiple agents when for distinct separate tasks"). Version 0.50. (The person: "during onboarding let user customize name avatar etc for the dispatch agent; user can have multiple dispatch agents ... it is preferred to have one agent to do work and ask themselves to divide work in subagents unless it is obviously splittable among existing workers ... no teams setup, just models etc."; then: "allow it to answer questions for the workers, and when it's unsure, it dispatch questions to them to get more details. actually, it should feel more like the Personal Assistant, not Dispatch".)
- 2026-12-13: Personal assistants built (3.21, E.7): the agent record's `assistant`, ten calls and three events in the core (agents/assistants.rs), the assistant's guide and bare tools in the Claude adapter, the Assistant group in the Agents app, "Your assistant" at first run, the routing card and relayed messages in the conversation, and answers given for the person in the notification center. Two things settled while building: a task an assistant sends starts a task of its own in Progress (a message from another agent used to pull the worker onto that agent's task, which is orchestration by another name), and a worker's question reaches the assistant and the person at once rather than the assistant first, so a person who is watching never waits on it. Pausing an agent and per-place permissions do not exist yet, so the core checks neither. (The person: "ok, implement this".)
- 2026-12-13: Settings and the Agents app carry no description lines: the hints trailing a field (what each permission does, what a setting is for, "Not built yet", an On or Off echoing a switch) are gone, and the few section notes left are one short sentence in product language ("When on, agents can only access files in the deck folder."). Labels say the setting plainly: Permissions, Send tasks (Ask first, When confident, Always), Answer questions, Your skills. (The person: "remove busy description texts from settings and agents config, especially ones that trails behind a field as a long line, for the remaining, reword it into professional language you see in openai/gemini apps".)
- 2026-12-13: Claude accounts are added with a modal wizard, as Decks does it: a Claude subscription or Anthropic Console account is signed in with Claude Code's own `claude auth login` into a folder of the account's own, run by the sidecar for the core, with the browser's code handed back; an API key is the wizard's third kind. The inline form on the Accounts page is gone. (The person: "use a modal wizard like decks to add claude accounts".)
- 2026-12-13: A Claude login's folder is managed by ZimmoCanvas alone: the wizard no longer offers another Claude Code login's folder, and account.add refuses a folder; signing in makes one in `.zc/logins/`. An account with a folder from before still runs and can be removed. (The person: "you should not allow user to use customized claude login dir, it should be automatically managed".)
- 2026-12-13: The interface names the machine ZimmoCanvas runs on as the server, never "this Mac" or "this device", since the page may be open on another device and the server may run Windows, macOS or Linux: the default account is the "Server's Claude login", Places are folders on the server, Theme follows "System". The code that assumed macOS or Linux works on all three: an app's commands run through `cmd /C` on Windows and `sh -c` elsewhere, the browser opens with `start` on Windows, card pictures find Chrome, Edge, Chromium or Brave where each system installs them or on the PATH, `file:///C:/…` URLs and Windows paths typed in Places are read as Windows paths, the default deck folder comes from USERPROFILE when there is no HOME, and Claude Code is found as `claude.cmd` too. (The person: "some settings mention on this mac, this mac, actually the app is designed to run cross platform, so reword to server, and also see if any function is not cross platform, make them cross platform".)
- 2026-12-13: The agents' sandbox built (3.23, E.9): off by default; on, agents keep to the deck, the temporary folders and the folders the person adds (read only, or read and write) and never reach a blocked path. Enforced by the core for its own calls, by Claude Code for its file tools, by the system's sandbox for shell commands (Seatbelt on macOS, bubblewrap on Linux, a separate user on Windows), and by telling the agent, which is what keeps Windows commands out of a blocked path inside a listed folder. It fails closed. The person's MCP servers are off for sandboxed agents; a server app's commands wait for the person's yes. Folders are chosen with ZimmoOS's folder chooser, which Places uses too; an agent's own settings can narrow the list. (The person: "design how it can be built?", "can we configure what the agent have access to for these 3 platforms", "like give it a folder list", "temp dirs are always allowed by default", "also add zimmoOS style dir picker", "use Block path", "you can always add it to system prompt asking model to stay in, this will likely be useful for windows", "good, implement this, make sure ui is consistent with the app, use ui kit when necessary, production grade code", "and add this to spec".)
- 2026-12-13: The context window broken down (3.22, E.8): a press on the composer's ring opens a panel of what fills it, from Claude Code's own count (getContextUsage), asked of the runtime through the core (agent.context) and answered even while a turn runs; a runtime declares it with can.context. With a real agent: 40k of a 1M window in use, 4k system prompt, 17k built-in tools, 15k ZimmoCanvas tools, 0.5k skills, 3k conversation, 33k kept for compacting. (The person: "can you also add a context breakdown, show how much each component take for the agent".)
- 2026-12-13: The runtime spec refined into one contract (E.2) and a capability catalogue (E.8), so a runtime is added by writing one adapter module and passing its checks: where an adapter lives and the two things it exports, the three modes the sidecar is run in (list, one agent, login), the lifecycle, every line each way with when it is required, what the core provides (the deck's tools over MCP with the agent's key, the account's environment, the working folder and skills, the sandbox's rules, the person in the loop), errors, eight conformance checks, and the steps to add one. It now matches the code: commands go as a turn's words, rewind and fork name turns with the runtime's own marks, and session, mark, forked, withdrawn, limit, effort and context are written down. To build for it: a Descriptor's `accounts` (the key's variable and login methods, now fixed to Claude's), and the conformance checks as one suite run against each adapter. (The person: "refine the agent runtime spec, better prepare the abstraction needed to add more agent runtimes".)
- 2026-12-13: Five runtimes added beside Claude, by four subagents working at once, each in its own module: Codex (app-server), OpenCode 2 (its server), Pi (its SDK), and Antigravity and Gemini CLI through one generic ACP client. ZimmoCanvas installs every runtime for itself, on first use, into a folder of its own, and keeps them up to date daily unless Settings turns that off; the person never installs one on the server. Each runtime names the variable its API key goes in (`auth`), and the Add account wizard asks which runtime a key is for. Checked through the real core: Pi, OpenCode and Antigravity installed on first use and answered; Codex installed and asked to be signed in, as this server has no OpenAI login. (The person: "use subagents to add pi, opencode 2, antigravity acp (search for latest acp integrations), codex, one caveat, it should ask me to go and install these on server, zimmo should install them for itself and auto update (allow turn off)".)
- 2026-12-13: Signing in to Codex and Google from ZimmoCanvas. A runtime's sign-ins are part of its Descriptor (`auth.login`, and `auth.folderEnv` for where its home goes), the sidecar's login mode names the runtime, and the module runs the runtime's own CLI. Codex signs in to ChatGPT by a device code (`codex login --device-auth` with `CODEX_HOME` the account's folder, kept in a file there); the wizard shows the code and waits. Antigravity and Gemini CLI sign in to Google with a code pasted back from Google's own page: Gemini CLI into the account's folder, Antigravity only through its own ACP terminal sign-in, into the server's one Antigravity login, so ZimmoCanvas stays within Google's Antigravity terms. Checked through the live core: all three reached their real sign-in page, and cancelling left no CLI running and no folder. account.signin takes the runtime and checks the method; an account remembers its runtime. With the sandbox on, `.zc/keys` and every other account's sign-in folder are blocked for an agent, since its commands could otherwise read their tokens. (The person: "build it: Signing in to Codex or Google from inside ZimmoCanvas.")
- 2026-12-13: Antigravity's sign-in goes only through Antigravity's own ACP: the agent is asked at initialize for its auth method of type "terminal" and run with the arguments it names, and nothing else. The undocumented token-storage switch and the per-account `--gemini-dir` are gone, since Google's Antigravity terms permit wrapping the unmodified harness over ACP but suspend access for using its credentials elsewhere or modifying or bypassing it; the sign-in is the server's one Antigravity login and keeps no account. (The person: "make sure the antigravity login method is gone through antigravity acp and doesn't break google use agreements, bans has been reported".)
- 2026-12-13: Gemini CLI removed as a runtime. Google stopped serving it for personal Google accounts (free, AI Pro, AI Ultra) on 2026-06-18 and moved them to Antigravity CLI, which ZimmoCanvas runs and which also takes a Gemini API key. With it went the pseudo-terminal sign-in and per-account folders for ACP agents; an ACP agent signs in only through its own ACP terminal sign-in. Its installed copy in ZimmoCanvas's runtimes folder is left on disk. (The person: "I thought gemini cli is deprecated?", then chose to remove it.)
- 2026-12-13: Codex, OpenCode and Pi run their agents in one process per runtime and account (`process: "shared"`, `--shared`, lines naming their agent with `for`), sharing one Codex app-server, one OpenCode server or one loaded Pi SDK, each agent keeping its own session and tools key. The core groups agents by runtime, account and sandbox rules, and ends a process by closing its input before killing it. (The person: "I think opencode 2 and pi has moved to one server multiple agent setup? codex also? please confirm and modify ours accordingly to save resources".)
- 2026-12-13: Add account's choices read "<provider> subscription" or "<provider> API" (Claude subscription, Claude API, ChatGPT subscription, OpenAI API, Google AI subscription, Gemini API, OpenCode Zen API, Any provider API); the generic API key choice and its For list are gone, and the Anthropic Console sign-in moved inside Claude API. (The person: "cleanup the account choices, xxx subscription, xxx API, not the current ones too confusing".)
- 2026-12-13: Claude is installed and kept up to date by ZimmoCanvas like every other runtime, no longer bundled in its package: its Agent SDK (with its Claude Code program) goes into the runtimes folder, installed at core start when missing, with Update now in Settings; its agents share one sidecar. Echo is for debugging alone, hidden from the page unless ZIMMO_DEBUG. (The person: "does claude sdk allow similar? also, claude should be handled like the others, install, update etc; then echo should be debug only and shouldn't be shown in ui.")
- 2026-12-13: Helpers (`can.helpers`): a runtime reports the helper agents it starts (start, steps, questions, end) and a turn it begins itself when a helper's result comes back; the core tracks them past the turn's end and the page shows each helper as a live row. Built for OpenCode, Claude and Codex. (The person: "the helper keeps working after the agent's turn has ended. I think it's fine, it's great if you can track and visualize helper's work after agent".)
- 2026-12-13: A Claude agent's Auto permission is Claude Code's Auto mode (a safety classifier) rather than skipping every permission: routine steps run, risky ones are stopped and told, unclear ones ask. Checked on this server's login: Claude Code started in Auto mode. Plan mode left out. (The person: "only do the auto mode upgrade, plan mode is unnecessary".)
- 2026-12-14: Four additions to the contract for the runtime work after the audit: `todo` events (the agent's to-do list), `delta` events (streamed words, not kept), `rewind` with `files: true` (`can.rewindFiles`), and `can.fork: "latest"` (Antigravity, whose ACP fork copies the whole session). (The person: "continue to do the other add nexts".)
- 2026-12-13: Light and dark fade as one: every surface's colours ease to the new theme over the kit's calm time (260 ms), the canvas's ground included, since the engine now leaves its drawing canvas clear and the ground is the page's background; what is drawn on the canvas changes at once. With reduced motion everything switches at once. A view transition of the whole screen was tried first and dropped: the engine throws its painted tiles away on a change of theme, so the canvas showed bare for a moment whatever faded over it. (The person: "make sure light dark change is consistent across ui"; "I want to keep the fade everywhere including canvas"; "I'm okay with stuff on canvas snaps change, but canvas bg should fade".)
- 2026-12-13: A task's pictures are free HTML, as Decks's cards are, begun from templates the core lists (progress.templates: numbers, compare, shot, checklist, timeline, table, diagram, brief) and shown in a shadow root in the kit's look with scripts and outside addresses taken out; the eight data kinds stay for quick steps. The four tasks on the deck were written again this way. Version 0.44. (The person: "I hope the schema would be free form html with some template to choose like the current decks"; "design it as spec, implement and redo".)
- 2026-12-13: Cards keep the theme's own blue. The accent the person chooses no longer reaches a card's tokens, so a card brought over from Decks reads in blue and ink whatever colour the apps wear; the colour still reaches every card as view.accent, and following it is the card author's choice (the card-authoring skill says how). Version 0.51. (The person: "for cards still use blue and black as main accent color, more lively", "or canonical accent colors based on theme", "don't block it, it would be a choice for the author agents".)
- 2026-12-13: A card chooses its accent in card.json: a hex colour that suits its content, "app" to follow the person's colour, or nothing for the theme's blue. Shades for light and dark are worked out from the one colour as for apps. A hex accent also colours the card's box on Home when it names no color. Version 0.52. (The person: "cards accent color can be based on the content theme, falls back to blue accent, and can use app accent as a choice".)
- 2026-12-13: Apps build in three ways (D.14): as written; compiled when served, so an app (and a card) can be TypeScript or JSX with no step to run; or by a build command app.json names, whose output is served and rebuilt when its sources change. Every app page gets an import map, and the built-in apps' kit is served to every app as zimmo/kit, so a deck app wears the kit without copying it. A server app's page files may be served by the core itself (serve). The compiler is compile.rs, which grows from jsx.rs. Version 0.53. (The person: "design how to add build steps to zimmocanvas apps", "compile/jscompile might be better names", "build this whole design and update the two new apps".)
- 2026-12-13: An audit after the runtimes and the app builds went into dev, 29 bugs fixed. A sandboxed agent no longer reaches the core's own files in `.zc` (its settings, the apps allowed to run, the accounts; only the skills, the references and its own sign-in are left open), a path through a link is judged where it leads, and a runtime that has not said what it confines does not start with the sandbox on (3.23). Notifications that ask the person for the core (an app's commands, a question, a limit) are changed by the core alone. A shared runtime that cannot start ends each turn with why; Codex never runs a thread opened under the person's own sandbox. Progress pictures drop CSS that could load outside the deck, and keep only web links. The agents' instructions are written once for every runtime.
- 2026-12-12: A notification center designed (3.20, B.9): a bell in the top bar counts what needs the person; the center holds questions, permissions, reviews, stopped agents and finished tasks, each answered in place and each taking the person to its exact place. Notifications are the person's own, kept by the core as one Loro document in .zc/people/<person>/ (synced to their devices, answers merging), indexed in core.sqlite, kept 30 days once settled. The core sends agents' questions, failures, reviews and finished tasks by itself; agents send only what they want looked at, apps and cards send with notify.send, and an answer can run a control on the app that sent it. Not built; a mockup on the canvas. Version 0.42. (The person: "also design a notification center for zimmocanvas, so that agent's work and needs me can go there, and I can easily open it and let it take me to where the relevant stuff are"; "detail how these notifications are persisted, and how can agents and apps properly use the notification system".)
- 2026-12-12: Agent work, animated, designed (E.6): every change an agent makes on the canvas in front moves into place (made things grow or draw in, moved things glide, removed things fade leaving an outline a moment), its cursor travels between them, what it works on breathes in its colour, many changes follow one another in reading order, and the turn ends with a glow on what changed. The core says who made each canvas update so the engine can tell an agent's change from the person's. Reduced motion fades in place. Not built; a mockup on the canvas plays each moment. Version 0.41. (The person: "design: agent work on canvas should be visualized in animations, show me spec and mockup".)
- 2026-12-12: The codebase audited and cleaned: unused imports and exports removed and TypeScript's unused-code checks turned on, the unused generated rules.ts no longer written, two dated audit documents removed (section 13 holds what is built), the documents' version notes brought up to date, clippy's fixes applied and the Rust formatted to its rustfmt.toml, generated Rust left as its tools write it. Everything was then committed and pushed to dev and main. Version 0.40. (The person: "do audit and cleanup for the codebase"; "verify and merge and push to main"; "when you're done, push to dev and main".)
- 2026-12-12: The checks were gone through: overlapping ones merged (the card's bars, the top row, the person's menu, a canvas's mode, an edge and its middle handle, a card's drag and tab, a PDF placed on a canvas, picking in place in Preview and Documents, the two socket test files), ones that only repeated others removed, and ones for finished, steady features made smaller (a race checked three times, not ten; a long PDF of 60 pages, not 150; going into a canvas by zooming once, not twice). The composer's fold no longer reads animations mid-flight, which was not steady. 127 live checks became 115. One real race was found and fixed on the way: a control could reach a page that had loaded but not yet offered its controls (D.6). Version 0.39. (The person: "merge similar tests and checks, remove unused or duplicates, reduce ones that are not actively changing or stable".)
- 2026-12-12: Selecting drawn text on the canvas in browse mode is smooth and starts anywhere: with a mouse, a press on words, beside them or on empty canvas, with no rest first, and a drag make the lines of what the drag sweeps at once, and select from the words nearest the press to the words nearest the pointer; two presses take a word, three a line (C.6). A finger keeps the browser's own. Version 0.38. (The person: "canvas text selection on vector items is not smooth enough, it should also allow starting anywhere".)
- 2026-12-12: In Preview a selection of words starts anywhere, not only on a word: a drag from a margin, between lines or between pages selects from the nearest words (src/apps/preview/textpick.ts follows it, since only the words themselves are selectable to the browser). The marks on words take it too; a press on a link or a field still does what it does. Version 0.37. (The person: "text selections should be able to start anywhere in preview".)
- 2026-12-12: A card or an app is told how large it is shown (`view.scale`, D.1): 1 in a window, the canvas's zoom on a canvas, told when the canvas comes to rest. Preview draws its pages at that scale, so a PDF on a canvas zoomed in stays sharp rather than a stretched picture. Version 0.36. (The person: "pdf doesn't always stay crispy, do we need to expose viewport/zoom change for apps in bridge?")
- 2026-12-12: Preview's side panel button moved to the start of its top row, as in Documents, and drawn the same way while open. Documents' sidebar no longer shows two sideways scrollbars when dragged narrow: its tabs fit 180 px, and neither it nor its lists scroll sideways. Version 0.35. (The person: "move sidebar toggle to left on preview app, just like in document app"; "I got double horizontal scrollbars in the sidebar of documents app when I set it to a low width, please fix".)
- 2026-12-12: What draws over what is fixed, bottom to top: canvas, apps, composer, the agents' indicators, then the floating controls and their menus, so the person's menu is never under an agent's bubble or a window. A window filling the screen hides the controls and the indicators while it is open. Version 0.34. (The person: "the user dropdown menu in canvas view top right should draw on top of the agent indicators. it should be canvas -> apps -> composer -> indicator -> floating ui controls (and their dropdowns)".)
- 2026-12-12: An accent colour in Settings, beside the theme: each app's own (the default), eight colours or any colour picked. Chosen, every app uses it for what is chosen or primary instead of its own colour, and the page's accent and cards follow; app icons keep their own colours. It reaches each app in its view (`view.accent`, D.1), like the theme, so a change shows at once. Kept as settings.accent, "#rrggbb" or null. Version 0.33. (The person: "allow setting an accent color so all apps use that".)
- 2026-12-12: Preview and Documents open what is picked in their lists in place, one way for both (open here, D.10): the window or the canvas item becomes the app opened on that file, with no new window. Preview placed from edit mode no longer opens a window for each PDF chosen in its library. Documents' own window is now the list only: a document is always Documents opened on its file, and the app no longer keeps which file its window shows. Version 0.32. (The person: "I added the preview from edit mode, then it shows file browser, then I click and it opens in window, I actually want it to open in place like documents do"; "reuse this open file procedure for both document and preview app".)
- 2026-12-12: A file an app opens, dropped or inserted on a canvas, becomes that app opened on it there, live, rather than a link chip: a PDF Preview, markdown Documents (which now says in app.json that it opens .md and .markdown). Several files dropped at once stand side by side. A file no app opens is a link chip as before. Version 0.30. (The person: "the preview doesn't open pdfs on canvas, but only in window?")
- 2026-12-12: A document's text is one Loro history the core shares with every window of it (zimmo_history::TextHistory, text.loro): a window sends what it types as Loro updates with the new call document.sync, at once and every 400 ms, and gets back what it is missing as pieces in order, so two windows typing at once merge and the core writes the file from the merged text. A write from outside is taken into the history marked with its writer, and shown as edits to review by the windows open when it came, or by the first to open after a change made while closed. An agent reads the open document's title, path, outline, selection, waiting edits and word count, and can go to a heading or find (zimmo.expose, D.6). Version 0.29. (The person: "the shared Loro text history ... Also not built is what an agent can read of an open document, fix these as well".)
- 2026-12-12: Documents polished: the list of files and the outline and versions panel are one sidebar with three tabs, and find and replace is a bar drawn in the app's own kit rather than CodeMirror's, with a count of matches, switches for case, patterns and whole words, and replace on demand; the edit chips and how saving stands match the kit too. Version 0.28. (The person: "polish the ui, merge the side panels into one, and make sure the panel and find replace follow the app ui style".)
- 2026-12-12: The rest of Documents built (3.18, D.11) but the shared Loro history: places of this device listed beside the deck's files (added in Settings, under Places), the outline and versions in a side panel with any version put back, find on Command F, a write from outside named for the agent whose runtime wrote it or for another program, the agent told what the person settled, a file changed while closed opened with that change to review, and the read only, gone, too large and not text states. New calls document.open, write, read, history, restore and settle; the versions are text files beside the PDFs'. Version 0.27. (The person: "continue to finish all not built you listed".)
- 2026-12-12: Documents redone as designed (3.18): one page written as it reads, on CodeMirror 6 with the marks, strip and tables carried from the mockup the person tried, and a switch to plain markdown; it saves itself a tenth of a second after the last key and has no Save button; a write from outside lands on the page as edits to review in place, cut to whole words, accepted or rejected one at a time or all at once. The beside-the-words preview and its divider are gone with it. Version 0.26. (The person: "redesign the documents app, I need the wysiwyg markdown editor as we had in zimmo os and decks, and auto save".)
- 2026-12-12: In Documents every column is as wide as the person drags it: the list of files and the split between the words and their preview, each by a divider, kept in the app's state; the list folds in 120 ms instead of 260. Version 0.25. (The person: "for the documents app, make all columns and sidebars adjustable width, and speed up the sidebar animations".)
- 2026-12-12: Making, renaming and trashing a canvas designed and built (3.16). A canvas made opens with its title field ready to type its name. Each tile on Home has a menu (its ⋯ button, or a secondary press): Open, Rename in place, Move to the trash. Trashing asks nothing and offers Undo, which brings the canvas back with its history and its tile where it stood, by a new call, canvas.untrash. This replaces the broken tile with a restore button B.3 had planned. Version 0.24. (The person: "design canvas add delete and rename, add to spec and implement".)
- 2026-12-12: Documents' list of files folds away and back, by a sidebar button at the start of the document's top row or `⌘\`, kept in the app's state for every window; it always shows with no document open. Version 0.23. (The person: "documents app should have collapsable sidebar, add spec and implement".)
- 2026-12-12: Zooming alone no longer goes into a canvas or back out to Home unless the person switches it on, under a new Experimental section of Settings (`experimental.zoomCrossing`, off by default); a press on a tile, open anything, a link and the way Home still fly in and out. Version 0.22. (The person: "can you disable the zoom in enter and zoom out exit for now?"; "add it to experimental settings".)
- 2026-12-12: Hover and press take what they touch, however deep, not the top-level item first (no nested, outside-in selection): a press on a shape inside a group or a frame takes that shape, a press on a filled frame's bare fill takes the frame. Command or Control no longer changes what a press takes; held through a drag it turns snapping off, so a child is dragged exactly. Nothing is gone into: the double press that went in now only types into words, and Escape no longer steps out of a frame. A marquee takes top-level items. Version 0.21. (The person: "in the editor, it should hover and click to select based on contact, not figma style nested selection"; "don't do command->move frame, instead, drag a child with snapping off by holding Command".)
- 2026-12-12: A card or an app in edit mode is made active by a double click, not a click: one click selects it, as any item. Over items and cards the cursor is the default one, and the closed hand while dragging. The double click only activates: no click reaches the card until the next one. Version 0.20. (The person: "double click to activate"; "cursor default to default cursor, single click select the card and other items alike, cursor still default, when drag use drag hand cursor, then double click activates and allow interacting with card".)
- 2026-12-13: One owner, changes not copies (principle 9). Each canvas and the settings handle one step at a time, each whole. A canvas keeps a base, the file it last wrote or took in and the version it holds; a file changed outside is merged from that base onto everything since, and a save takes in a changed file first, so an outside edit is never written over and never undoes changes made meanwhile (B.5). Settings' lists change by one entry (sandbox.update for the agents' sandbox, filesystem.update for the folders apps may open files from), and the settings are named as the calls are: agents.sandbox = { on, folders } (once a switch agents.sandbox beside agents.folders) and filesystem (once places), converted when the core starts) and every answer carries a version (3.13, E.9). This replaces the two narrower fixes, a locked reread of the canvas file and the Settings app keeping its own copy of the lists. Version 0.54. (The person: "how to fundamentally avoid these races", "add this design to the spec, implement this, supercede the two fixes", "can you give them more understandable names?", "like one is agent sandbox the other is filesystem access, use more obvious names", "convert them", "can you unify the names? agents.sandbox, sandbox.update, filesystem, filesystem.update".)
- 2026-12-13: A card's or app's state is pushed to no agent by default, not even its maker (card.json's notify is gone). An agent follows a state when it chooses (state.subscribe, state.unsubscribe) and then hears the person's changes as deltas, never the whole state; it is answered the version they follow from, and the whole state only with full. Reading chooses either: the whole state now or as it stood at a version or a time (state.read with at), or the deltas between two points (since, until). Version 0.55. (The person: "state change should by default not passed to the agents automatically, agent can choose to subscribe the stream or read until a point in time"; "make sure agents will be able to subscribe to delta states, not full states, and read can also choose to read delta stream events or a full state".)
- 2026-12-13: Minimal context for agents: an index, never anything large. Tools went from 108 (about 12,000 tokens with every request) to the everyday dozen plus zimmo_call, which makes any other call by name, the api skill listing them; a message about a card or app carries an index of what it exposes (short values, longer ones by name and size, controls by name) in place of up to 4,000 characters of its state; the narrator's and an assistant's long rules became the skills narrating and assisting, read with the new skill.read. Version 0.56. (The person: "what are zimmocanvas putting into the agent's context? I want minimal guides and index of references instead of directly injecting anything large"; "build all three".)
- 2026-12-13: Sync goes through Zimmo Cloud, ZimmoCanvas's own program, and B.7 is rewritten for it: every machine keeps the whole deck and works off line; a history travels as its own Loro updates and is its own outbox; the cell merges, writes, numbers the deck's changes and only then answers and passes them on; a machine that was away catches up by number; files go by fingerprint in parts, and large ones wait to be asked for. This answers "through which server decks sync" and "signing in from another device" (an account on the cloud, a key per machine). Version 0.57. (The person: "design zimmo cloud, how to save and sync data across zimmo canvases through zimmo cloud production grade".)
- 2026-12-13: Zimmo Cloud for ZimmoCanvas shares nothing with ZimmoOS: accounts, code and servers of its own. (The person: "canvas should have nothing to do with OS".)
- 2026-12-13: Agents' conversations, accounts and keys stay on the machine that ran them; their records, tasks and reports sync. (The person: "keeps them on the machine that ran them and syncs only reports sounds good".)
- 2026-12-13: Nothing is sealed against the cloud: it reads the decks it syncs, keeps them under a key per account at rest, and says so. (The person: "I actually want the canvases to be sharable (no code) & forkable in the end, so I guess we won't need sealing". The shared copy turned out to be written by the owner's machine, so sharing does not itself need the cloud to read a deck; the choice stands because the cloud merges histories and serves a deck to a new device.)
- 2026-12-13: No second, smaller sync server to run oneself: whoever wants their own cloud runs the same program. (The person: "why do we need a relay?")
- 2026-12-13: Apps are versioned and travel by git, not through the cloud (D.15): each app a repository with a commit an agent's turn, the deck syncing only a pin of repository and commit that every machine fetches, builds and runs; an app's data named in app.json and kept out of git. This answers whether an app's source keeps a history. (The person: "can we add github integration so that user apps will be versioned and shared that way (maybe through a manifest? so a new canvas instance will just follow the commit/version and retrieve it) instead of through cloud?")
- 2026-12-13: A canvas is shared without its code and may be forked (B.10): the owner's machine writes a plain copy from an allowlist, the viewer is the engine in a looking mode at an address of its own, and a fork is a canvas of the forker's own that remembers its original and takes its later changes as a change from outside (B.5). (The person: "Canvases are to be shared without code and forked in the end actually, I want this designed here too in this batch".)
- 2026-12-13: In a shared canvas a card is its picture, and on going in its HTML with no script. Read as holding for apps too. (The person: "card go as no js html"; "or both, as pictures shown by default, and user can choose to go in and look at html without code".)
- 2026-12-13: Someone looking at another's canvas may trust it and switch everything on, before forking or after; in between, its cards may run fenced. Trust is the person's own act, for one version, asked again when a script changes, carried into a fork and taken back in one press; scripts leave the owner's machine only where the owner switched live cards on for that share. Principle 2 and "No iframes for cards" (section 14) say the exception. (The person: "and also allow them to totally trust a canvas and enable everything"; "trust can happen both before forking and after forking".)
- 2026-12-13: Chosen by the agent that wrote the design and taken with the rest, each open to change: the cell numbers changes one list a deck; 8 MB parts and 50 MB as the size over which a file waits; one private repository an app, made and pushed without asking after the first; a clash in an app kept as a branch with a review; a share follows what is published, by link first; the fenced rung between the still page and trust; the order of building under B.7, B.10 and D.15. (The person: "great, consolidate design into one card, and update spec, then start implementation".)
- 2026-12-14: Sync, sharing and apps in git built as far as section 13 says (0.58), and the spec brought up to them. Chosen while building, where the design was silent: the cloud is one program for now, with no gateway, cells or object storage; a copy is checked a second time by the cloud, file by file, so a machine that was tampered with cannot share a script; what arrives in a fork passes the same allowlist the copy was made from; a share's page is answered under a policy that runs nothing, and can be served from an address apart from the accounts'; looks are counted by day and never by person; a share can be reported and taken down; trust is given to one version, and code already trusted keeps running when a newer version is taken until that one is trusted too; the hourly comparison replaces this machine's copy with the cloud's and tells the person, since a history both sides hold the same changes of can differ only by damage; a file is swept only when every deck of its account could be read; the copy holds one picture of the whole canvas only when it shows the canvas as it is now. A fault in how a canvas merges was found by the test of five machines editing at random and mended: an item one machine took off while another moved it could stay on the canvas and no longer be changed (B.4). (The person: "great, consolidate design into one card, and update spec, then start implementation"; "and build until finish".)
- 2026-12-14: One deck for an account (0.59). An account keeps exactly one deck, every machine signed in holds it, and sync is on from signing in; `sync.set` takes no deck and the cloud's figure for decks is gone. A machine that joins with a deck of its own has it merged into the account's: what only it held is added, what both held under one name and made apart is kept twice (the newcomer's under the next free name, titled with its machine's name, its canvases' references following), an empty canvas of a taken name goes to the trash untold, and the account's Home stands with a tile for each canvas brought. The cloud's account page lists the deck and its canvases once a machine has synced it. Chosen here: keeping both rather than laying one canvas's items over another's, since two canvases made apart share no item and would only pile up; the cloud deciding which deck is the account's, asked before the line is joined, so two first machines cannot make two decks. (The person: "each user should only have one deck, synced across all devices, and shown on their cloud after it gets synced"; "new zimmo canvases added should be able to get their canvases merged to existing ones"; "please write the specs to ensure the merging syncing and displays work".)
- 2026-12-14: One engine and one stage, and the cloud draws and edits canvases by holding them (0.60, C.9). The stage is cut loose from the shell and handed a holder, whoever keeps the canvas: a machine's core is one and Zimmo Cloud is one, over the same socket, so the cloud's page is the person's deck drawn and edited by the engine, and a shared canvas opens in that same viewer. What both sides must do alike for a page moves out of the core into one shared crate, `zimmo-logic`; the cloud's crate keeps its name; neither core uses the other, and the cloud runs no agents, no apps and no engine. Trust has two states and nothing between: trusted runs live in the page with no frame, not trusted runs no code. The fenced rung, "Run live" and the shares' second address are taken out, and a still page is mounted by the viewer instead of being answered as a page of its own. A second kind of share, Edit together, lets named people edit the live canvas. Ruled out: a core in the cloud for each account, which would run a person's code there, and a second viewer written beside the shell's stage, which would drift from it. (The person: "cloud should run the same engine, and allow user to view/edit own canvases and shared ones"; "I want no second addresses and frames, if I trust it, it runs without frames, if I don't trust it, run it without code, that's it"; "call it zimmo-logic"; "keep zimmo-cloud instead of zimmo-host"; "a share should use the same cloud viewer, and trust/non-trust states apply".) Chosen by the agent and open to change: the account's page becomes Home drawn by the engine, with the list kept for a browser that cannot draw.
- 2026-12-14: One stage and the cloud's viewer built, all five steps (0.61, C.9, B.10); what is missing is in their rows of section 13. Chosen in the building and open to change: Edit together is switched on in the viewer, from the canvas's menu, since that is where it is used; a guest's page is refused at its next word after the share stops, rather than cut off at once; trust in a browser is kept in that browser, for one share and one version; who is here is passed between pages only; the account's page moved to `/account`. The details are in docs/DECISIONS.md.
- 2026-12-14: Agents float on the canvas, each a face in a ring, and the chat opens beside the face (0.62, 3.5, 3.6). The composer along the bottom edge and the bubbles with their one line are gone: resting the pointer on a face shows what the agent does, a press opens its chat, and the chat has a tab that tells its task step by step, with the way into the Progress app from the bar, the peek, the chat and the face's menu. (The person: "I want agents to float on canvas, each avatar and circle shows its working progress, hover to inspect current working status, click to enter the chat composer for that agent, with a tab to see its task progress narrated"; "it should have an easy way to open progress app".)
- 2026-12-14: Accounts are a page of Settings, and the agents and their composer are a built-in app of their own, the Agents app, not part of the shell (0.62, 3.10, 3.13, 3.17). To float over the canvas an app has a layer (D.16): a see-through page cut to the boxes the app calls solid, open to any app behind the person's switch. (The person: "accounts should go to app settings, then agents and composer should be its own built in app".)
- 2026-12-14: One agent kit, `zimmo/agents`, for the Agents app and for any other app's composer (0.62, D.17): what is known of agents kept live, what is done to them, and the parts the chat is made of. Documents has the first composer of another app. (The person: "so the agents built in app and other composer apps can use the same agent kit to use the agents".)
- 2026-12-14: The person's words keep their weight when the composer is an app's (0.62, 3.22, D.17). Steering a running turn was the person's alone, with cards, apps and agents queueing behind it; now a composer says `when: "now"` for words the person typed and they steer, while what an app sends by itself still queues. A plan's card is sent or dropped, and an agent forked, from an app as from the page. Found in the building: with the chat moved into the Agents app, those three were refused and steering was lost.
- 2026-12-14: Chosen in the building of 0.62, and open to change: faces stand at places on the screen and drift beside the item their agent changes, rather than living on the canvas; which chat is open is the workspace's, where the faces stand is the Agents app's state; the agent's cursor on the canvas stays beside the drifting face; another app's layer starts switched off, with no prompt of its own; Usage stays its own page of Settings; with the layer off the chat is in the Agents app's window; the Progress app has one Chat button where it had Talk and Conversation.
- 2026-12-15: The floating agents made for a hundred (3.6). The row has eight seats, given to those that need the person, are kept on screen, work, or finished something; the rest are behind one button that opens the list of every agent, found by name and grouped by how they are. It replaces the chip that gathered the idle ones past eight, which still let every busy agent have a face. What is said in a chat is drawn as markdown (3.5), built as elements from the parser Documents uses, so nothing in a message runs. (The person: "the floating agents should consider I can have 100 agents, revise the ui presentation", "also add markdown rendering support for chat history".)
- 2026-12-15: Only the narrator adds tasks (3.7, E.4). The core used to keep a plain, inferred one for every message, so most of Progress was "yes" and "thanks". It now keeps a note of what each agent was asked, which its face, peek and chat use and Progress never lists; the narrator's first report makes it a task. The narrator is told which agents have no task yet, and leaves small talk out. (The person: "fix the default inferred tasks in progress, only narrator add tasks".)
- 2026-12-15: Reports show the work instead of telling it (3.7, E.4). In 999 turns the narrator had never looked at a picture, and most steps were four lines of words, while the agents' own events held hundreds of kept pictures. The core now finds what was made and looked at in each step and shows it (an item as it was then, a before and after, a gallery, a screenshot, a video, the files, the pages); the narrator is handed the same, and is held to few words and twelve steps. The page is a storyboard, and the chat's Progress tab, the peek and the progress card carry the pictures too. Reports from before get theirs once. (The person: "the narrated tasks only had steps, it should be a lot richer modality, not text heavy".)
- 2026-12-15: Codex on an organisation's account follows its rules (E.2). An agent on Auto asked for full access with no approvals, which such an account refuses, so every turn failed before it began ("invalid thread settings override"). The adapter now reads the rules first and takes the nearest stricter setting they allow. (The person: "fix the invalid thread settings override I got from codex using my enterprise account".)
- 2026-12-15: No chat in Documents, or in any other app ZimmoCanvas brings (3.5, 3.18). The panel of 2026-12-14 is gone: an agent's own chat is already about the window in front, and the agent reads and works the app through its state and controls (D.6). Preview shares the words selected too, as Documents does. The agent kit stays, for the Agents app and for apps of the person's own. (The person: "I don't want chat integrated into documents app or other built in apps, any agents should already be able to interact with any apps through states".)
- 2026-12-15: What an agent made is a list that opens (3.5, section 4). The chat put the whole task's list under the newest message, twenty chips with one icon, of which two opened: an app could only ask the core to open a link, and the core has no camera and shows no files. An app now hands a link to the page that holds it, so it opens as it would from a canvas; a picture is shown over the desktop; the chat lists what each turn made and the Progress tab the whole, each with its picture or its kind's icon. `link.resolve` says which frame an item is inside, so parts are listed as the whole. (The person: "Investigate the links here? many not openable, are they all relevant? better presentation? icon types".)
- 2026-12-15: The chat is moved, sized and minimized (3.5). There is one place and one size for whichever agent's chat is open, kept as the Agents app's state, not one for each agent: pressing another face changes who is spoken to, not where the person looks. Minimized it goes to the windows' tray, and as with windows several can wait there. (The person: "I want the chat interfaces to be minimizable, movable and resizable"; "when I say minimize I mean minimize like an app in the tray".)
- 2026-12-15: The floating agents are light (3.6, 3.20). The bar, the thick rings, the badges with an icon in them and the "+92" button are gone: a face is a small disc with a thin line and a dot, the row moves on springs under the pointer, the plus stretches open to Progress, Find and Tuck, three beads stand for the rest, and a face says its own news where the banner used to. (The person: "the floating agents, their notification dot, and + button looks very heavy, not 灵动, please redesign", and of the drawing, "go ahead and build this".)
- 2026-12-15: Each agent's chat is a window of its own (3.5, C.4). One chat was open at a time, in one place, and pressing another face swapped it; now several stand side by side, each with its own place and size, and the workspace holds the list of them (`shown`). Tucking the faces away no longer closes a chat. (The person: "allow multiple agents to have their individual windows open".)
- 2026-12-15: Faces keep their full colour at rest and stopped, and what is pressed on the agents' layer goes in and springs back (3.6). Pale faces read as grey. (The person: "I don't want shown agents to be gray, also I want click push in effects".)
- 2026-12-15: A new agent needs only its runtime (3.6, 3.10, 3.22). The form with its dozen rows is gone: the plus asks which runtime, the agent is made with defaults and its chat opens, and the Agents app stays closed. The account joins the model and the thinking level in the composer's picker, so all three are set where the person writes. Chosen in the building and open to change: the new agent is paid as the newest one of its runtime is. Its permission is Auto, as the person's other agents have; agents made by a call that names none still start on Edit. (The person: "make agent add easy, it just ask for what runtime we want, then create one default for that runtime, don't open agents app anymore, then I can adjust model, thinking and account in the composer picker myself in one place".)
- 2026-12-15: Usage in Settings made anew (3.22, E.2, E.8). Claude's bar was always empty: after a turn it names the limit that applies but not how much of it is used, until it is nearly spent. It is now asked, as Codex is, without a turn; a limit named with no figure no longer wipes the figure known. Limits are kept in the index (they were in memory, so a restart forgot them) under the account that pays, so a Codex agent on the server's own login no longer writes over Claude's. Each turn notes the account that paid. Tokens left the page: their count took in the cache from 13 December, so days before and after do not compare. (The person: "redesign the usage panel in settings, currently claude doesn't work, and the interface is quite messy, design on canvas first"; then "looks good, go ahead".)
- 2026-12-15: A card too small to read is its picture, and cards leave the page sooner (C.2, C.3). A canvas of 93 cards ran 43 of them at once when seen whole, and one of 68 screenshots held each twice at full size, so a canvas could take gigabytes. Cards now run from 0.4 of their size, within half a screen of the view, and go past one screen; images are kept at the size they are drawn; a still canvas gives back what only movement needs. What is given up: what a card holds in variables alone, such as an open tab, is gone after zooming far out. (The person: "my canvas is taking 2.7G when I open, say, [a large canvas], can we use placeholder pics like home does when zoomed out and unmount htmls? and also unmount when cards go out of view?")
- 2026-12-16: A card is as tall as its contents by default, and its contents fit its width (D.3, C.3). Agents guess a height before they have seen the card, and on one copied deck 44 of 301 placed cards scrolled. The height now comes from the card itself, measured on the page or by the browser that takes its picture. Cards made before this keep the height they have until asked to follow. Ruled out: asking agents to measure and set the height themselves, which is one more step to forget and is wrong again as soon as the card changes. (The person: "cards should fit width"; "by default agent made card should display its contents without scrolling, unless really needed".)
- 2026-12-18: The chat has one button to send and to stop, and no line above or under its composer (3.5, D.17). The status line said what the conversation already shows, and the hint under the field said what its placeholder says; Stop sat apart from Send though only one of the two ever applies. The composer's button now stops the agent while it works and nothing is written, and sends once there are words. Go on, which the line carried after a stop, is gone: the person writes it. With the line gone the conversation itself shows the work turning: a spinner on each tool call until it answers, and a line that says Thinking while the agent works with nothing else to show ("running tools or thinking should show spinners"). A composer whose app keeps a Stop of its own (`stop: false`) has a button that only sends. (The person: "remove the bar above the composer, merge the stop button into send button, also remove the line of text under the composer".)
- 2026-12-18: A card's picture is of the card in the box it is placed in (C.3, C.2). A picture was always of the card at card.json's size, and under one shorter than its box the engine drew its last row on down to the foot: where that row cut through words or a chart, the foot of the card was streaks. On one deck 20 of 306 placed cards had a box of another shape than their picture, 12 of them taller. picture.get takes the box (`size`), and the canvas asks for each card in its own; under a picture that is still short, the box is one plain colour. Ruled out: stretching the picture to the box, which bends every word in it, and bare paper under it, which shows a white strip under a dark card. (The person: "sometimes I get bad bottoms on card images".)
- 2026-12-18: A file being uploaded says how far it is (3.22, 3.2, B.6). A file went to the core whole, as one call, and nothing showed until it was saved: a large one looked like nothing had happened. asset.put now takes a file in parts, and the composer's chip and a notice on the canvas show how much of it the core has, each with a way to stop. Ruled out: a bar that only moves with time, which says nothing true, and an upload over HTTP of its own, which cards and apps on the bridge could not use. (The person: "file uploads should have progress".)
- 2026-12-18: A file may be up to 2 GB, and one over 64 MB is asked about first (3.22, 3.2, B.6). The limit was 64 MB for every file. A file in parts is now kept on disk and moved into place, where it was read whole into memory, and its parts go at once when the upload is stopped. Ruled out: letting an agent copy in more than 64 MB by an address, where nobody is asked. (The person: "limit to 2GB, ask for user confirmation for bigger than 64MB".)
- 2026-12-18: A new agent gives itself a name and a face at its first start (3.10, E.2). One made with only its runtime chosen stayed "Claude 2" with a plain colour until the person opened its page. It is now told once to choose both, with the names that are taken, and does it in its first turn; the echo runtime does the same, so it can be tried with nothing signed in. Ruled out: a turn of its own right after it is made, which would spend the person's account, and start a runtime that may not be signed in, before they said a word. (The person: "instruct agents to give itself name and avatar on start".)
- 2026-12-18: A setting that needs a new start no longer ends the turn it was changed in (E.8). A runtime marked for a new start was started anew by the next thing it was told, even in the middle of a turn: the new program knew nothing of that turn, which then never ended. Found when a real agent named itself in its first turn and its tool call was never answered. It now starts anew only with the line that begins a turn, or when no turn runs.
- 2026-12-18: Words added to a running turn can be recalled until the agent has read them (3.22, E.2, E.8, D.17). The person asked: "when a steer isn't processed allow recalling". Added words were said in the conversation at once and could not be taken back, though the agent often reads them only when its running step ends. A runtime that can say when it read them (`can.recall`: Claude, where its SDK can drop a message it has not read) now gets each under an id; the core keeps them with the agent (`Agent.steers`) and out of the conversation until the runtime says `steered`, and `agent.recall` asks the runtime to give them back (`unsteer`, `unsteered`) and answers the words, which the chat puts back in the field. Unread words go to the front of the queue, held, when the turn is stopped or the runtime ends, become the next turn when Claude Code stops by itself, and are kept across a restart of the core. Codex, Pi and OpenCode steer as before, their words said at once: Codex and OpenCode have no way to take words back, and Pi can only clear its whole queue, which recall does not use yet.
- 2026-12-19: Recall for Pi and OpenCode too; Codex has no way (E.2, E.8). The person asked: "build it for pi codex and opencode too if possible". OpenCode keeps added words in its session's inbox until a run takes them, says so, and cancels one by its id; Pi tells its queue whole and clears it whole, so taking one message back clears the queue and hands the others over again. Both now declare `can.recall`. Words neither read when the turn ends are given back by the runtime (`unsteered` unasked, `held` after Stop) and are the next turn, where OpenCode kept them unseen for its next run. Words a runtime did not take (the turn had just ended) are given back the same way. Codex's app-server says when it read added words (the `userMessage` item carries the client's id) but has no call that takes them back once sent, short of interrupting the turn, so its words are still said at once.
- 2026-12-19: On an organisation's Codex account, Auto uses Codex's own Auto review (E.2). The person asked: "does codex have an auto approve mode? if auto is not available, use that mode instead", so that an organisation's account can work without asking every time. Such an organisation allows the approval policies on-request and untrusted, not never, so an agent on Auto asked the person before every step that went further than the deck. Codex has a reviewer of its own for such requests (`approvalsReviewer: "auto_review"`), which the same rules allow (`allowedApprovalsReviewers`). Where the rules make an agent on Auto ask and allow that reviewer, it now decides in the person's place; a step it stops is said in the conversation. Nothing the rules forbid is done: the sandbox and the approval policy stay the nearest the rules allow, ask and edit still ask the person, and under ZimmoCanvas's own sandbox the person alone is asked.

## Appendix: detailed APIs and data

Every API, protocol and data structure, grouped by layer. The sections above say what ZimmoCanvas does; these say exactly how. 11 APIs, 14 protocols, 15 data structures.

| | Design | Kind | Section |
|---|---|---|---|
| A.1 | URLs | Data | 4 |
| A.2 | The API schema | API | 5 |
| A.3 | Who is calling | Protocol | 5 |
| A.4 | The WebSocket | Protocol | 5 |
| B.1 | The pen schema, with two additions | Data | 7 |
| B.2 | Links | API | 7 |
| B.3 | Home's layout | Data | 7 |
| B.4 | Canvas history | Data | 12 |
| B.5 | Changes from outside | Protocol | 12 |
| B.6 | The deck on disk | Data | 12 |
| B.7 | Sync | Protocol | 12 |
| B.8 | Arrows | Data | 7 |
| B.9 | Notifications | Data and API | 12 |
| B.10 | Sharing, forking and trust | Protocol | 12 |
| C.1 | The engine boundary | API | 6 |
| C.2 | Placing cards and apps | Protocol | 6 |
| C.3 | Pictures | API | 6 |
| C.4 | Workspace state | Data | 4 |
| C.5 | Windows | API | 4 |
| C.6 | Text on demand | Protocol | 6 |
| C.7 | Going into a canvas | Protocol | 6 |
| C.8 | Editing on the canvas | Protocol | 6 |
| C.9 | One stage, and the cloud's viewer | Protocol | 5, 12 |
| D.1 | The bridge | API | 8 |
| D.2 | The bridge in an app | Protocol | 9 |
| D.3 | A card's folder | Data | 8 |
| D.4 | The card's state | Data | 8 |
| D.5 | app.json | Data | 9 |
| D.6 | zimmo.expose | API | 10 |
| D.7 | The controls descriptor | Data | 10 |
| D.8 | Card history | API | 8 |
| D.9 | Refreshing a card | Protocol | 8 |
| D.10 | Instances | Data | 9 |
| D.11 | Documents | API | 9 |
| D.12 | Instance state | Data | 9 |
| D.13 | Preview | API | 9 |
| D.14 | Building an app | API | 9 |
| D.15 | Apps in git | Protocol | 9 |
| E.1 | Agent records | Data | 11 |
| E.2 | The runtime contract | Protocol | 11 |
| E.3 | The narrator | API | 11 |
| E.4 | Tasks and their reports | Data | 11 |
| E.5 | Agent presence | Protocol | 11 |
| E.6 | Agent work, animated | Protocol | 11 |
| E.7 | Personal assistants | Protocol | 11 |
| E.8 | Runtime capabilities | Protocol | 11 |
| E.9 | The agents' sandbox | Protocol | 5, 11 |

### A. Foundations

#### A.1 URLs

*Data, section 4.* One way to point at anything: a deck URL (#canvas/<name>, #card/<name>, #asset/<project>/<path>, #app/<name>, #item/<canvas>/<id>, with /state/<key> and /control/<name> under a card or app, and ?open=<URL> after one opened on something), a path relative to the file, or a web URL.

```
url      = deck-url | relative path | web url
deck-url = "#" kind "/" path ["/" part "/" key] ["?open=" url]
kind     = canvas | card | app | item | asset | agent
#canvas/launch-plan
#item/launch-plan/pricing-card            an item on a canvas
#card/pricing                             a card, in the deck's cards/ folder
#app/notes
#asset/launch/logo.png                    a file in the deck's assets/, under its project
#asset/launch/brief.pdf                   a PDF drawn on a canvas lives in assets/ too
file:///Volumes/Media/launch-cut.mp4      a file outside the deck, too big to keep in it
#agent/7f3c…                              by id, never by name
#card/pricing/state/seats     a value a card exposes (a JSON pointer)
#app/notes/control/addNote                a control an app exposes
#app/documents?open=file:///Users/me/todo.md   an app opened on a file: an instance (D.10)
chart.js                                  relative to the file it is written in
https://example.com/report                a web page
```

- One word, URL, for everything that points at something: pen's url and href fields, links, windows, the API's arguments. There is no separate kind of address.
- A deck URL (#kind/...) names anything in the deck; a relative path works inside a .pen file or a card; a web URL opens in the browser.
- A canvas name is its folder and never changes; the title the person sees is separate.
- Item ids are pen ids: kept when an item moves, copied items get new ones; ids never hold "/".
- Segments are percent-encoded; state keys are JSON pointers.
- A moved card or renamed folder leaves a line in .zc/moves.json, so old URLs still resolve.
- A broken URL resolves to { exists: false, lastTitle } and is drawn as broken, never dropped.
- An app or a card opened on something says so at the end, ?open=<URL>, with #, ?, & and % in that URL written as %XX. It is a URL like any other: a window, a link or a canvas can hold it (D.10).

#### A.2 The API schema

*API, section 5.* The one list of calls and events, as JSON Schema: name, description, arguments and answer, who may call (person, agent, card, app), whether it changes the document. Generated from it: the shell's client, the CLI, the SDK, MCP tools, the card and app API, docs.

```
// api/zimmo.api.json
{
  "version": 1,
  "types": {
    "Url": {
      "description": "Points at anything: a deck URL (#canvas/<name>, #card/<name>, …),
                      a path relative to the file it is written in, or a web URL.",
      "type": "string" },
    "Item": { "description": "A pen item, as in the pen schema.", "type": "object" }
  },
  "calls": {
    "canvas.insert": {
      "description": "Add an item to a canvas.",
      "args": {
        "type": "object", "required": ["canvas", "item"],
        "properties": {
          "canvas": { "type": "string", "description": "The canvas's name." },
          "item":   { "$ref": "#/types/Item" },
          "parent": { "type": "string", "description": "A frame to put it in." },
          "index":  { "type": "integer", "description": "Its place among the frame's children." } } },
      "answer":  { "$ref": "#/types/Item" },
      "who":     ["person", "agent", "card", "app"],
      "changes": "document",
      "since":   1 }
  },
  "events": {
    "canvas.changed": {
      "description": "A canvas changed; sent to whoever watches it.",
      "data": { "type": "object", "properties": {
        "canvas": { "type": "string" }, "version": { "type": "string" }, "caller": { "$ref": "#/types/Caller" } } },
      "audience": "watchers" }
  }
}
```

What each part means:
- version: the API's version. A call never changes meaning within it.
- types: shapes used in more than one place, referred to as { "$ref": "#/types/Name" }.
- calls: one entry per action, named noun.verb. description becomes the tool's description and the CLI's help; args and answer are JSON Schema; who lists who may call it; changes says what it changes (document, deck or none); since is the version it arrived in.
- events: what the core tells watchers; data is JSON Schema; audience says who hears it (watchers, the person, everyone).
Rules:
- Plain JSON Schema, so the Rust core checks every call against it at runtime and MCP tools use it as they are.
- Made from it: the Rust types and dispatch the core implements, the TypeScript client and types for the shell, cards and apps, the zc CLI, MCP tools, the reference document.
- New arguments are optional; a replaced call gets "deprecated": { "since": 3, "replacement": "canvas.add" } and stays two versions.
- who is for attribution and sanity, not a sandbox.

#### A.3 Who is calling

*Protocol, section 5.* No sandbox, but every call says who made it, for history and attribution: the person's session, an agent's key, a card or app by its path.

```
type Caller =
  | { kind: "person", id: string, device: string }
  | { kind: "agent",  id: string, turn: string }
  | { kind: "card",   url: string, user: Caller }   // run inside the page
  | { kind: "app",    url: string, user: Caller }
  | { kind: "file",   path: string }                   // a hand edit (12)
  | { kind: "core" }
```

- The person signs in once per device (a session cookie); agents get a key in their runtime's environment; their MCP calls carry it. With sync on, the person is an account on the cloud and each core a machine of it with a key of its own (B.7); the page on another device asks the account, not the machine.
- A card's or app's calls go through its own bridge (section 8), made for it when it mounts, so they are stamped with its URL.
- Every change in history carries its Caller; nothing is refused for who it is, except agents answering asks and changing accounts.

#### A.4 The WebSocket

*Protocol, section 5.* The one WebSocket between page and core: an envelope with type and id, calls answered by id, events, subscriptions (watch a canvas, an agent, a card's state), a limit on what may queue, reconnect and resume from the last version seen.

```
WebSocket /ws
→ { "type": "hello", "version": 1, "session": "…", "lastSeq": 4120 }
← { "type": "welcome", "seq": 4120, "apiVersion": 1 }
→ { "type": "call", "id": "c17", "name": "canvas.insert", "args": { … } }
← { "type": "answer", "id": "c17", "ok": true, "value": { … } }
← { "type": "answer", "id": "c18", "ok": false, "error": { "code": "not-found", "message": "…" } }
→ { "type": "watch", "id": "w3", "url": "#canvas/launch-plan", "version": "<version>" }
← { "type": "event", "seq": 4121, "name": "agent.progress", "data": { … } }
← binary: [1 byte kind][2 bytes length][canvas name][Loro update bytes]
← binary: [kind 2][2 bytes length][canvas name][1 byte length][who made it][Loro update bytes]   (E.6)
```

- Document changes travel as binary Loro updates; everything else is JSON.
- Calls are answered by id; a call's id is its idempotency key, and the core keeps answers 60 s, so a client resends unanswered calls after reconnecting.
- The core keeps the last 2 minutes of events; resume past that, and watches refetch from their version.
- More than 8 MB unread on a socket: the core closes it and the page reconnects.
- Ping every 15 s.
- Zimmo Cloud speaks the same socket to its own pages, with the same envelope and frames (C.9). What both must do alike for a page (the frames, the words, an answer kept by its id) is one code, `crates/zimmo-logic`.

### B. Documents and data

#### B.1 The pen schema, with two additions

*Data, section 7.* pen.dev 2.26 plus the card item and links, as a JSON Schema the engine, the core and agents all check against. An arrow is a pen path with metadata (B.8).

```
// api/canvas.schema.json = pen.dev 2.26 items, as the engine reads them, + these
Entity.links?: Link[]
Link     = { href: string, label?: string, show?: "chip" | "none" }
// an arrow is not a link: it is a pen path with metadata (B.8)
CardItem = { type: "card", id, url?: string, x, y, width, height,
             cornerRadius?, stroke?, strokeWidth?, effect?, links? }
             // url: "#card/<name>", or "#canvas/<name>" (a portal)
LinkItem = { type: "link", id, href?: string, label?: string, x, y }
```

In plain words:
- CardItem: the entry in a .pen file that puts an HTML card on the canvas: which card (its url), where, how big. The card's own content stays in its folder.
- Link: a chip attached to any item, pointing somewhere else. An arrow between two items is a path of pen's own, with metadata (B.8).
- LinkItem: a link standing on its own, a small chip on the canvas that goes somewhere when pressed (a bookmark), for To do lists and indexes.
- Named as pen names them: url, like pen's browser item; href, like pen's text links. Both hold a URL, which is a URL reference (section 4): a path relative to the .pen file, or #kind/... for anything in the deck. The core checks it, resolves it, follows moves and finds broken ones the same way for all of them.
- Every write is checked against the schema in the core; agents get the same schema in their tools.
- What the engine draws is written down in api/canvas.schema.json: every item type and field, fills, strokes, effects, links, with an example. The canvas-items skill is generated from it, and the generator fails on a field the engine never reads.
- A call's words under a wrong name (text, label or title on words and shapes, radius) are refused with the name pen reads; a frame inserted with children that have x and y gets layout none, so they stay where they were put.
- A note is a square sticker (as tall as wide unless its words need more); an image item is a box filled with its picture.
- Pen items the engine does not draw (script, shaders) are kept and shown as a labelled box.
- The schema is written by hand from what the engine reads, and a check fails when the two differ; at each pen.dev release its new fields are read and added the same way.

#### B.2 Links

*API, section 7.* Resolve a URL to what it points at; list links out of and into an item, arrows that join two items among them; mark and repair broken links; draw them as chips.

```
call link.resolve  { url }                → { exists, kind, title, canvas?, box?, inside?, value? }
call link.outgoing { item: Url }              → Link[]
call link.incoming { url }                    → { item: Url, label?, show }[]
call link.repair   { item, href, newHref }
event link.broken  { item, href, lastTitle }
// the index, kept in .zc/core.sqlite (never a file to edit)
table links ( source, href, label, show, arrow )   // arrow: the arrow item's id, if one draws it
  indexed on href, so "who points here" is one lookup
```

- The index is updated from each history change and rebuilt whole when its version is behind.
- A link into a card's state resolves by asking the card's expose (10); a missing key is broken with reason "missing-key".
- Chips sit at the item's top-right corner.
- An arrow that joins two items is indexed as a link from the item at its start to the item at its end, with show "arrow" and the arrow's own id (B.8); link.outgoing and link.incoming list it like any other.

#### B.3 Home's layout

*Data, section 7.* Home is a pen document: groups as frames, each canvas a portal (7.6) at its place.

```
// home.pen at the deck's root, plain pen + card items
{ "version": "2.26", "children": [
  { "type": "frame", "id": "launch", "name": "Launch", "layout": "none", "children": [
    { "type": "card", "id": "p-launch-plan", "url": "#canvas/launch-plan",
      "x": 0, "y": 0, "width": 640, "height": 400 } ] },
  { "type": "frame", "id": "new", "name": "New" },
  { "type": "frame", "id": "shelf", "name": "Shelf" } ] }
```

- A group is a frame; a canvas tile is a portal (a card item pointing at #canvas/…).
- A canvas made anywhere else gets a portal in "New". A trashed one takes its tile with it, and notes where it stood inside its folder (home-tile.json), so canvas.untrash puts it back there; a tile whose canvas is gone some other way says so.
- "Shelf" holds cards and apps on no canvas, kept by the core.

#### B.4 Canvas history

*Data, section 12.* How a pen tree maps onto Loro: one container per item, ordering of children, ids; each change stamped with who, which turn, when.

```
LoroDoc per canvas
  "doc"   : LoroMap   { version, variables, themes }
  "tree"  : LoroTree  one node per item, children in order (fractional index)
            node.data : LoroMap of the item's fields, without children
  "ids"   : LoroMap   pen id → tree node id
commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000 }
```

- Moves are tree moves, so concurrent moves never duplicate an item.
- canvas.pen is written 1 s after changes settle and on close.
- Undo for the person follows their own commits; "undo this turn" reverts the commits of one agent turn on top of everything since.
- turn.undo { agent, turn } takes back one turn everywhere it reached: the canvases and the cards it changed (D.8).
- History older than 90 days is folded into a snapshot, keeping named versions.

#### B.5 Changes from outside

*Protocol, section 12.* An agent or a person edits canvas.pen or a card's file by hand: the core notices, works out the change, and takes it into the history with who made it if it can tell.

```
each open canvas keeps its base: canvas.pen as last written or taken in (its hash and its canvas)
every step below runs whole, one at a time, under the canvas's owner (principle 9)

on a change to canvas.pen (watcher, file.write, or found before a save):
  same hash as the base: the core's own write, nothing to do
  parse it, check it against the schema
  edits = diff by id from the base to the file: added, removed, moved, fields changed
  keep the edits that still apply to the canvas as it is now, commit them as one change by:
    { kind: "agent", id } if that agent's runtime reported file.changed for this path in the last 2 s
    { kind: "file", path } otherwise
  the base becomes the file; the canvas is written out again

saving a canvas (1 s after changes settle, and on close):
  canvas.pen differs from the base: take it in first (above), then write
  canvas.pen is not valid: leave it, write only the history; it is taken in once valid
```

- The file's edits go on top of everything since the base, field by field: the file wins for the fields it changed, and a change made meanwhile to anything else stays. An item the file changed that was removed meanwhile stays removed; an item the file added goes where the file put it among the items it knew. The change is the newest in the history, so undoing a turn works on it as on any other.
- The core never writes over a canvas.pen it has not read.
- A card's part changed by hand or by an agent's own tools: the core works out which lines differ, adds them to the card's history (D.8) under that agent's turn if it can tell, and every placement refreshes or restyles (D.9); no canvas's history changes.
- An invalid file is not taken; the person and the agent are told why, and the history stays.
- On open, a file changed while ZimmoCanvas was closed is taken in the same way.

#### B.6 The deck on disk

*Data, section 12.* Folders and files: canvases (only the canvas, its history and comments), cards (html, css, js, jsx and json only, with their history), assets (everything else, by project), apps, agents, Home, and .zc for what ZimmoCanvas makes. A deck.json with its version.

```
deck/
  deck.json               { "version": 1, "id": "…", "name": "Work" }
  home.pen
  cards/<name>/           card.json, index.html, css, js, jsx, json; shared by canvases
                          card.loro, the card's history (D.8)
  assets/                 everything that is not a card's html, css, js or json
    <project>/            one folder per project, named like Home's groups
    shared/               what every project uses
  canvases/<name>/
    canvas.pen            written out from the history
    canvas.loro           the history (do not edit)
    comments.json         a canvas folder holds nothing else
  apps/<name>/…           each a git repository (D.15)
  apps.json               the pin of each app: its repository and commit (D.15)
  agents/<id>/…
  .zc/                    made by ZimmoCanvas: pictures, core.sqlite, moves.json,
                          people/, logs/, trash/, documents/ (D.11), sync/ (B.7),
                          shared/ for other people's canvases looked at or trusted (B.10)
```

- A canvas folder holds only canvas.pen, canvas.loro and comments.json; cards live in cards/, everything else in assets/.
- assets/ is foldered by project (workspace), using the same names as Home's groups; inside a project, files are arranged however suits it; what every project uses goes in assets/shared/.
- Decks decks: an upgrade moves canvases/<canvas>/files/ into assets/<canvas>/, each canvas becoming a project, and rewrites the URLs that point at them.
- Safe to edit by hand: everything except .loro files and .zc/.
- deck.json's version picks numbered upgrades, run once when a deck opens.
- Deleting moves to .zc/trash/ for 30 days.
- .zc/documents/ holds the history of each file opened as a document, in the deck or anywhere on this device; the file itself stays where it is.

#### B.7 Sync

*Protocol, section 12.* How a deck is kept the same on a person's machines through Zimmo Cloud: what goes, what stays, how a change travels, what the cloud keeps, and who is let in. Sharing a canvas with other people is B.10; apps travel by git (D.15).

```
// the parts
a machine     the core, with the whole deck on its own disk; works with no line at all
the cloud     Zimmo Cloud, ZimmoCanvas's own program (crates/zimmo-cloud): a gateway that knows accounts,
              and cells, each holding some accounts' decks; object storage for bytes; a backup of both
the line      one WebSocket from each machine to its deck's cell (crates/zimmo-sync holds its messages)

// what a deck is made of, and how each part goes
a history     canvas/<name>, home, card/<name> (its code and its state), document/<id>, state/<app or instance>,
              notifications/<person>, workspace/<person>, settings          Loro updates, merged
a file        assets/<project>/…, a canvas's pen file's pictures, a PDF     by fingerprint (SHA-256), in parts
a record      agents' records, tasks and their reports                      inside the deck's histories
a pin         apps.json                                                     a history; the code comes by git (D.15)
never         agents' conversations, accounts and keys; .zc/core.sqlite, pictures, logins, the browser's data;
              node_modules and builds; files outside the deck

// a change's way
machine -> cell   push    { history, update, base }       update: the Loro updates the cell lacks, as bytes
cell              merges into its own copy of that history (the same zimmo-history), writes it to disk,
                  gives it the deck's next number, then
cell -> machine   pushed  { history, number, version }    version: the cell's version vector after merging
cell -> others    change  { number, history, update }
machine -> cell   pull    { after: number }               -> the changes after that number, in order, then live
cell -> machine   reset   { generation }                  the deck was put back from a backup: begin again

// what a machine keeps about the line, .zc/sync/
state.json        { on, cloud, account, machine, deck, name, joining?, large }   deck, name: the account's deck as the cloud said; joining: what a join under way has done
                  // joining: what this machine held when it began to join, kept until the join is settled
confirmed/…       per history, the version vector the cell last confirmed
key               this machine's key, readable by the person only

// the calls
call sync.status   {}                        → { on, state, cloud?, account?, machine?, deck?, name?, number, waiting, problems,
                                                 code?, large, files, checked }
                                                 // state: off | signed-out | waiting | joining | in-sync | sending | offline | problem
call sync.signin   { cloud?, name? }         → the status, with code: { code, address, until }   // the person finishes in a browser
call sync.signout  {}
call sync.set      { on?, large? }                                         // on: false pauses sync here; large: bytes from which a file waits
call sync.machines {}                        → { account, machines: [{ id, name, made, seen, here }], deck }
                                                 // deck: null, or { id, name, made, changed, canvases: [{ name, title, items }], cards, files: { count, bytes } }
call sync.remove   { machine }                                              // its key stops working
call sync.fetch    { url }                                                  // bring a waiting file here
call sync.check    {}                                                       // compare with the cloud now, not at the hour
event sync.changed the status

// which deck: asked by a machine with its key before it joins the line
POST /api/deck     { id, name }              → { id, name, first }   // the account's deck; the one offered only when it had none
GET  /api/me                                 → { account, machines, deck }   // deck as sync.machines answers it

// the cloud, one program: zimmo-cloud --data <folder> [--port] [--listen] [--address] [--viewer <folder>] [--backup <folder>]
zimmo-cloud check --data <backup>      opens a backup and reads every deck, file and share in it; says what is wrong
zimmo-cloud restored --data <folder>   run once on data put back from a backup: every deck takes a new generation
zimmo-cloud reports | takedown <share> | putback <share>, each with --data <folder>   // B.10
```

- **Off until the person signs in, and everything works without it.** A machine keeps the whole deck and never waits for the cloud to do anything the person asked. A deck syncs with one cloud; the person's devices and their agents' machines are its machines.
- **One deck for an account.** An account keeps exactly one deck, and every machine signed in to the account holds that deck. There is no deck to choose and no second deck to make: signing a machine in is joining the account's deck, and sync is on from that moment. (The person: "each user should only have one deck, synced across all devices".)
  - The first machine to sync gives the account its deck: the cloud takes that machine's deck, by its id and its name, and from then on that is the account's deck.
  - Before a machine joins the line it asks the cloud which deck is the account's, offering its own (`POST /api/deck`). The cloud answers the account's deck, which is the one offered only when the account had none. Two machines asking at once get the same answer: one offer makes the deck and the other machine is given it.
  - The line refuses a Hello that names any deck but the account's. A machine so refused asks which deck is the account's and joins that one, at once; it does not wait for the person. A machine also asks whenever it is signed in, since the account may be another one. When the answer is not the deck its ledger was kept for, the ledger starts empty and the machine joins as a newcomer, merging what it holds.
  - The switch in Settings pauses sync on this machine and starts it again. Nothing else about which deck is a choice, and `sync.set` takes no deck.
  - Signing out leaves the deck on the machine whole and working. Signing in to another account later joins that account's deck the same way.
- **A machine that joins brings its deck with it.** A machine may hold canvases, cards and files made before it signed in. Joining merges the two decks. Nothing made on either side is lost, nothing is asked of the person first, and every machine of the account ends holding the same deck. (The person: "new zimmo canvases added should be able to get their canvases merged to existing ones".)

  ```
  this machine holds                        the account's deck holds     after the join, on every machine
  a canvas, a card, a project, an app's     nothing by that name         it is there, under its name
    state
  nothing by a name                         one                          it arrives here
  a canvas made apart, the same name        one                          both. The account's keeps the name. This machine's is kept under
                                                                         the next free name (launch-plan-2), its title ending
                                                                         "(from <this machine's name>)", its history whole
  a card made apart, the same name          one                          both. This machine's is kept under the next free name, and the
                                                                         canvases this machine brought show it under that name still
  a canvas with no item on it, the same     one                          the account's. The empty one goes to the trash, and nobody is told
    name
  Home                                      one                          the account's Home. Each canvas this machine brought gets a tile on
                                                                         it, in a group named as the group it stood in here (made when
                                                                         there is none), after the tiles already there
  a project's files                         the project                  one list. A path both hold with different bytes keeps the
                                                                         account's bytes; this machine's file is kept beside it as
                                                                         "<name> (from <machine>).<ext>"
  an app's state made apart                 one                          the account's; this machine's goes to the trash, told when it held
                                                                         anything
  settings and workspace                    them                         the account's, laid over this machine's
  notifications                             them                         both sets
  ```

  - **Made apart** means the two histories share no beginning: neither grew from the other. It is asked once for each history, the first time the cloud's copy of that name reaches the machine, and never of a history the cloud has already confirmed from this machine. Two machines that both started from the same history (a deck copied by hand) merge change by change like any others.
  - **What this machine brought** is never listed: it is every canvas and card the cloud has confirmed nothing of, which the ledger already says. Changes arrive in the deck's order and the ledger learns of each as it is taken, so at any moment of the join what is still unknown to it is this machine's own. Only those canvases have their references changed when a card or canvas of theirs is kept under a new name; a canvas that arrived from the account is never rewritten.
  - **The next free name** is the name with `-2`, then `-3`: free of this machine's folders, of every name the cloud has confirmed, and, for a canvas, of every tile on the account's Home. A name taken there that the machine has not heard of yet is found when it arrives, and what was kept under it is kept again under the next, still one notification and one "(from <machine>)" in its title. A card keeps its title; its new name is what tells the two apart.
  - **What the join has done** is written into `state.json` as `joining` at each step: whether the account's deck held anything, what was kept under which new name, and the group each canvas's tile stood in on this machine's Home when that Home gave way. A join cut short by a restart or a lost line goes on from it and ends the same way.
  - **A reference follows the rename**: in the canvases this machine brought, an item that names the renamed card or canvas (the URL itself, or one under it such as `#card/<name>/state/<key>` or `#item/<canvas>/<id>`) in its `url`, its `href` or one of its `links` is set to the new name, as one change by the core named "Kept beside the account's". Links written in text, and references inside a card's own code, are not changed.
  - **The join is settled** when the machine has caught up. Tiles are placed then and not before: Home arrives change by change, and a tile placed for a name while the account's own tile of that name was still on its way would stand twice. Every canvas this machine brought that has no tile on the account's Home gets one, the notification of 3.24 is sent, and `joining` is dropped. From there it is a machine like any other.
  - **Made apart after the join.** Two machines already in the deck that each make a canvas or a card of one name while apart are settled by the same rule when their changes meet: the one the cloud took first keeps the name, the other machine's is kept beside it, and that machine is the one that finds out and does it. Each had put a tile on the deck's Home; one tile follows the canvas to its new name and the other stays, so each canvas has one.
  - **Two items under one id.** Two machines that each add an item under the same id while apart (the two tiles above, two notes named the same) leave two items sharing an id once their changes meet, and an edit by that id could mean either. When changes arrive from the line, every such item after the first, in the canvas's own order, is given the next free id (`first-2`), as one change by the core. The order is the history's, which every machine that holds both items agrees on, so two machines that mend the same canvas make the same change.
  - **What the other machines see**: the brought canvases and cards arrive like any made elsewhere, with their tiles on Home. Nothing of theirs is renamed or put aside. The one notification is in their center too, naming the machine that joined.
  - **A page showing a canvas that was replaced.** When a canvas of this machine gives way to one from the line (Home at the join, a canvas kept beside, one put aside), a page that had it open still holds a copy of the history that left, and would draw that and could write it into the canvas that arrived. So the core lets the canvas out before it changes it: every page following it is sent `{ "type": "replaced", "canvas": name }` on its socket and is no longer following it, and the core takes no update for a canvas from a page that is not following it (it answers `refused` with code `replaced`). The page starts again by itself on either word, shortly after, and then holds the canvas that is there now. What the page had sent before is in the history that was kept beside or put aside; an edit made in the moment between the word and the page starting again is not taken.
  - **Checked by**, each a test that fails when its rule is broken. In `crates/zimmo-cloud` (`accounts`, `web_tests`): one deck for an account, the first offer making it, a second offer given it, a Hello for another deck refused, and `/api/me` listing the deck with its canvases, or null before a machine has signed in. In `crates/zimmo-core/src/sync/join_tests.rs`, with real cores and a real cloud in one process: a second machine with canvases of its own joining, both machines and the cloud ending with every canvas and each tile in its group, told once; the account's first machine bringing its deck and told nothing; a canvas and a card of taken names kept beside with title, history, state and every kind of reference following, on both machines; an empty canvas of a taken name going to the trash untold; a join cut by a restart finishing with the tile where it stood; the same name made on two machines while apart keeping both with one tile each; a machine naming another deck being refused and rejoining by itself; a page that showed a replaced canvas being told, and its update for it refused and not written; what a join has done written to `state.json` and read back whole. In `src/bridge/socket.test.ts`: both words from the core reaching the page as `canvas.replaced`. In `crates/zimmo-history` (`canvas_tests`): two items added apart under one id told apart the same way by every holder. In `suite/sharing.test.mjs`, in a browser: the cloud's page saying nothing is there before a sync and showing the deck without a reload after one, Settings naming the deck, and a second machine joining with the page listing every canvas by title and item count, its own open page starting again by itself and showing the account's Home.
- **The cloud is ZimmoCanvas's own**, with accounts, code and servers of its own: nothing is shared with ZimmoOS or any other product. There is one program. Whoever would rather keep their own runs the same program and gives its address in Settings; there is no second, smaller server to keep in step with the first.
- **The history is its own outbox.** A machine keeps no list of changes to send. For each history it keeps the version the cell last confirmed, and what it must send is whatever its history holds past that, asked of Loro when the line is up. A push sent twice merges to nothing the second time, so a lost answer costs only a resend. Histories are pushed 300 ms after their last change, one push a history at a time.
- **The cell answers only after it has written.** It merges the update into its own copy with the same zimmo-history the machine uses, appends it to the deck's change list on disk and syncs the file, and only then answers `pushed` and passes the change on. The change list numbers every change of the deck from 1 in the order the cell took them; a machine that has been away asks for the changes after the last number it holds and is given them in order. A list grown long is folded: each history's whole state, then the tail.
- **A history that clashes merges**, as two windows of one machine already do (B.4, D.8, D.11): a canvas item moved here and coloured there keeps both; text typed in two places keeps both. One case tells the person: a card's code changed on two machines while apart merges as text, and the card may not run as either meant, so the person gets a notification to review (B.9), where the card is, with both versions in its history to put back.
- **Files go by fingerprint.** Each project has a manifest, a history of path to fingerprint, size and time. A machine sends a file's bytes in parts of 8 MB straight to object storage, each part named by its own fingerprint so a part sent once is never sent again, then says the file is whole; the cell checks the sizes and the fingerprints before the manifest may name it. Two paths with the same bytes are kept once. A file over the size the person sets (50 MB at first, a figure per machine) stays where it was made until another machine asks for it: there it shows as its name and size with Bring it here. A file is dropped from storage 30 days after no manifest and no version names it.
- **Presence** (where each machine's person and agents are, their selection) is passed on live and never stored or numbered.
- **What never leaves a machine**: an agent's conversation with its runtime, and the accounts and keys the runtime uses; the core's own database of sessions, the pictures it keeps, sign-ins, the browser's data; anything a build makes. An agent's record, its tasks and their reports are part of the deck and do sync, so another machine shows what was done and by whom, and says of the conversation that it is on the machine that ran it. (The person: "keeps them on the machine that ran them and syncs only reports sounds good".)
- **The cloud can read a deck**, and says so. Nothing is sealed against it: it merges histories, so it must read them, and a deck opened from a browser on a new device is served by it. What keeps a deck private is who is let in, a key per account under everything at rest, and what never leaves a machine. An agent in the cloud is not part of this design.
- **Accounts and machines.** The person makes an account on the cloud with an email address and a passkey or a password. `sync.signin` gives a short code and an address; the person opens the address on any device, signs in and types the code, and the machine is then a machine of the account with a key of its own, kept in `.zc/sync/key`. A machine removed in Settings stops being let in at once. An account has one deck, and the deck belongs to that account alone; other people see only what is shared (B.10).
- **Put back.** The cloud backs up each cell's change lists as they are written and the object storage's own listing; a deck put back from a backup takes a new generation, and every machine told `reset` sends what it holds that the cell lacks, so nothing made off line is lost by the cloud going back. As built: every 15 minutes the program writes a backup to the folder `--backup` names, the accounts as one consistent copy, each deck copied while nothing is written to it, each file's bytes once, and the shares; `check` opens such a folder and reads everything in it, which is the test that it can be put back; `restored` gives every deck its new generation.
- **Kept honest.** Each hour, and when the person presses Check now, a machine sends the cell, for every history both hold the same changes of, a short name of its state: its content written one way (keys in order, empty parts left out) and summed. The cell answers the ones it holds differently and logs them as an alarm. A copy that differs is damaged on one side: the machine puts its own in the trash, asks for the cell's whole, and tells the person with a notification to review. The first comparison is an hour after joining; `sync.status` says when the last was, how many histories it compared and which differed. A queue between the cell and a slow machine is bounded: past the bound the machine is dropped and catches up by number.
- **Limits**, per account, answered as plain errors: bytes kept (20 GB, files and shares together), the size of one push (16 MB), pushes a minute (600 a line), machines (20). An account has one deck, so there is no figure for decks. The figures are in `rules/sync.json`, which the machine, the cell and their tests all read.
- **Swept.** Each hour the cloud drops the files no manifest of the account's deck has named for 30 days. A deck that cannot be read stops the sweep for its account: a file is never dropped on a guess.
- **The deck in a browser.** The cloud holds every history of a deck, so its page is handed the canvases themselves: Home and each canvas are drawn and edited there by the engine, in the page (3.24, C.9). The cloud's server still draws nothing and has no engine. For a browser that cannot draw, the cloud reads the deck it keeps into a list (the names of its histories give the counts, each canvas's history its title and how many items it holds), worked out when asked and kept until the deck's next change.
- **Where each part is in the code**: the messages and what both sides must do alike on the line, `crates/zimmo-sync`; what both must do alike for a page, `crates/zimmo-logic`; the cell, the change list, accounts and bytes, `crates/zimmo-cloud`; the machine's side, `crates/zimmo-core/src/sync/`.

Built in this order, each with its tests: 1 the messages, a cell with a numbered change list, and several copies kept the same through it in one process; 2 accounts, the line and the `sync.*` calls; 3 files by fingerprint; 4 the person's own histories (notifications, workspace, settings) and the review of a card merged from two machines; 5 the cloud in production (cells behind a gateway, backup, the hourly check, limits).

As built on 2026-12-14, steps 1 to 4 and, of step 5, backup, the check, limits and the sweep. The cloud is one program that keeps accounts in SQLite and every deck, file and share as files under its data folder; there is no gateway, no cells and no object storage yet, so one machine's disk is what it can hold. An account is an email address and a password (hashed, with a wait after wrong tries); passkeys and a letter to check the address are to build, as is a key per account under what is kept. What syncs: canvases and Home, cards with their code and state, apps' state, the person's settings, workspace and notifications, the apps' pin, and each project's files, an app's data among them. To build: agents' records, tasks and their reports; a document's text history, which today reaches other machines as the document's file; presence.

#### B.8 Arrows

*Data, section 7.* An arrow as an item: a pen path whose metadata says what each end joins (an item, a side of it, or a point), how the line runs and bends, its heads and its label. Plus how its line is kept current in the file, and how it counts as a link.

```
// a pen path: pen keeps metadata as written, and draws the geometry it finds
{ "type": "path", "id": "a1", "x": 420, "y": 96, "width": 180, "height": 12,
  "geometry": "M0 6 L180 6 M172 1 L180 6 L172 11",      // baked by the engine
  "stroke": "#64748b", "strokeWidth": 1.5, "strokeDash"?: "dashed",
  "metadata": { "type": "arrow", "start": End, "end": End,
    "route"?: "straight" | "curved" | "elbow",          // straight when left out
    "bend"?:  [dx, dy] | number,    // curved: its middle pulled, in canvas units
                                    // elbow: where it turns, 0 to 1 of the way
    "heads"?: "end" | "both" | "none",                  // end when left out
    "label"?: string } }
End = { "item": id, "side"?: "top" | "right" | "bottom" | "left", "along"?: number }
    | { "x": number, "y": number }                      // free: a point of the canvas
```

- The ends are the truth. The engine routes every arrow at each layout from its ends' boxes (scene/arrows.rs), so an arrow follows what it joins in the same frame.
- An end with an item and no side leaves whichever side faces the other end. With a side it leaves that side's middle, or the place along it, from 0 at the side's top or left to 1.
- Baking: geometry, x, y, width and height are what the engine last drew, written with the same change that moved an end, an item the arrow joins, or its style. One function does it (scene/connectors.rs), for the page's editor and for the core: an agent's insert or move, a file edited by hand. They are never read back.
- An agent inserts { type: "path", metadata: { type: "arrow", start, end } } and nothing more; the core bakes the rest.
- When an end's item is removed the end stays where it was, as a point. Nothing removes an arrow but removing it.
- An arrow with an item at both ends is a link from the first to the second: it is in the index (B.2) with its label, so links in and out list it, and an agent can read what joins what.
- Its label is drawn on the middle of the line, on the ground's colour. Its colour, width and dashes are the path's own stroke fields.
- Copied with the items it joins, an arrow joins the copies; copied alone, its joined ends become points.
- links[].show: "arrow" is gone. A call that writes it is refused, with the arrow item's shape in the answer. A file that still has one, or a link with no show to an item of its own canvas (which used to draw as an arrow), is upgraded when the core opens the canvas: each becomes an arrow item just above its source, in one change named "arrows become items".


#### B.9 Notifications

*Data and API, sections 11 and 12.* What a notification is, where it is kept, who sends which, how an answer gets back, and how agents, apps and cards should use it. The screen is 3.20.

```
// one notification, as the core keeps it
{ "id": "n_8f2c41",                       // the core's
  "key": "ask/#agent/7f3c/a12",           // the sender's: sent again with the same key, it is changed, never repeated
  "kind": "ask",                          // ask | approval | review | stopped | done | info
  "from": { "kind": "agent", "id": "7f3c" },   // an agent, an app, a card, or the core
  "task": "t_41",                         // the task it belongs to (E.4), when it has one
  "title": "Hero picture for pricing?",   // one line, up to 80 characters: the question, or the finding
  "text": "The page is laid out; this is the last thing it waits on.",   // up to 200
  "picture": "#asset/launch/hero-pick.png",   // optional: a small picture, a deck URL
  "where": "#item/launch-plan/pricing-card",  // what Go there opens: any deck URL; &at=<place> for a place inside an app
  "answers": [ { "id": "warm", "label": "Warm", "main": true },
               { "id": "cool", "label": "Cool" } ],   // up to three; for an app or a card, each may name a control
  "state": "waiting",                     // waiting | answered | done | withdrawn | expired
  "answer": null,                         // { "id": "warm", "by": "#person/tiger", "at": …, "on": "center" }
  "seen": false, "created": 1765150312000, "updated": 1765150312000, "expires": null }

// kept, per person
.zc/people/<person>/notifications.loro    one Loro document: a map of notifications by id
(in memory)                               the counts and lists, worked out from it once it is read

// the calls (designed, not built)
call notify.send     { key?, kind, title, text?, picture?, where, answers?, task?, expires? }   → { id }
call notify.update   { id | key, title?, text?, picture?, where?, answers?, state? }            // the sender's own
call notify.withdraw { id | key }                // not needed any more: it leaves the center
call notify.list     { state?, kind?, since?, limit? }    → newest first; a sender sees only its own
call notify.answer   { id, answer }              // the person only
call notify.seen     { ids }                     // the person only
call notify.dismiss  { ids }                     // the person sets them aside; one that waited stops waiting
event notify.changed  { notification }           // to the person's pages, and to its sender
event notify.answered { id, key, answer }        // to its sender
```

- **Kept by the core, one history per person.** Notifications are the person's, not the deck's drawing: they live in `.zc/people/<person>/`, beside the workspace and the settings, as a Loro document, so an answer given on two devices merges and sync (B.7) carries the center to the person's other devices. The bell's count and the lists are worked out in memory from the document, read once; each change is appended to its file as it is made, and the file is written afresh from what remains once it grows past half a megabyte. Nothing about a notification is written into a canvas, a card or a file.
- **How long.** Waiting ones stay until answered, withdrawn or past `expires`. Answered, done, withdrawn and expired ones stay 30 days, then are dropped from the document (its history keeps a count per day). A notification survives a restart of the core, of the page and of the sender: an agent's question asked before a restart is still answerable after it, and the answer reaches the agent's next turn if its turn has ended (below).
- **The count** on the bell is the waiting ones of kind ask, approval, review and stopped. **Seen** is set when one shows in the open center or its place is opened; seen changes nothing else.
- **What the core sends by itself**, so agents never need to: an agent's question or permission request (E.2), as an `ask` or an `approval` keyed by the question, and answered with `agent.answer`; an agent's turn that failed or a runtime that stopped, as `stopped`, where its conversation is; edits from outside waiting to be reviewed in a document no window has open (D.11), as `review`, where the first edit is; a task the narrator closes (E.4), as `done`, headed by the task's title with its finding under it, and its hero picture. When the agent's question is answered elsewhere (in its conversation), withdrawn because the turn moved on, or the document's edits are settled in a window, the core changes or withdraws the notification to match.
- **An agent may send** `info` or `review` with `notify.send` when it wants the person to look at something it made and is not asking anything: "The press list is ready to read", where = the card. At most one a turn, and three an hour; past that its sends are folded into one ("Ada sent 4 more"). It never sends progress, and never a question by notify.send: a question is asked through its runtime, so its answer comes back into the turn.
- **An app or a card** sends with `zimmo.call("notify.send", …)` as itself; `where` is its own URL or an instance of it (with `&at=` for a place inside it), or a canvas item. An answer may name a control and its arguments: pressing it runs that control on the sender (D.6, control.run), opening its page behind the others if none is open, as a control for a PDF with no window does (D.13). A sender that gives no controls hears the answer as `notify.answered`. Its sends are folded like an agent's past ten an hour.
- **Going there** opens `where` as open anything does (3.4), on the desktop the item is on: a canvas item is flown to and outlined in the sender's colour for 3 s; an app or a document is opened, or brought forward, at its instance, and `at` is handed to it as part of its instance's URL, which it reads to go to the place (Documents: a heading or an edit; Preview: a page or a mark). A `where` that no longer points at anything says so in the item, and the item stays answerable.
- **Answering**: the person answers with a button in the center, a banner or the place itself; `notify.answer` records it once, whichever came first, and the rest show it answered. An answer to an agent's question goes to it as the question's answer; to an `info` or `review`, an answer is only a press of Go there or Dismiss, and nothing is sent.
- **Using it well**, for agents and apps alike (the agents' skill and the app guide say it): send only what needs the person or what they would want to know when they come back; one notification per thing, kept current under its key rather than sent again; a title that is the question or the finding, a line of why, at most three answers with the one most likely first; `where` the exact place, never just the canvas; withdraw it as soon as it is not needed. A notification is not a log.
#### B.10 Sharing, forking and trust

*Protocol, section 12.* How a canvas is shown to other people without its code, how someone makes it their own, and how far its scripts may go for someone who did not write them. The screens are 3.24.

```
// a shared copy, written by the owner's machine
<share>/canvas.pen            the canvas (or one frame of it) as a plain pen file: what is there now, nothing else
<share>/share.json            { id, title, owner, version, made, of: "canvas" | "frame", follows: "published" | "current",
                                fork: true, live: false, licence?, picture?, items, cards: { <item>: { title, picture, still, live } },
                                left: { <what>: <how many> }, files: { <path>: { fingerprint, size } } }
<share>/files/<fingerprint>.<ending>   the pictures the items show, each card's and app's picture, the canvas's own
<share>/still/<card>/         a card as a still page: index.html and the pictures it shows, no script
<share>/live/<card>/          only when live is on: the card's own files, as they are

// the two states, for someone looking at a canvas that is not theirs
not trusted      no code runs. Every card and app is its picture; on going in, a card is its still page: its HTML and
                 styles as they stood, every script taken out. How every shared canvas opens.
trusted          "Trust this canvas": everything runs live in the page, with no frame round it, as if the person had made it

// the calls
call share.preview { canvas, frame?, live? }                → { title, folder, items, cards, files, bytes, left }   // agents may make this one
call share.export  { canvas, frame?, live?, folder }        → { folder, files, bytes, left }   // the same copy, as a folder
call share.create  { canvas, frame?, who?, follows?, fork?, live?, licence? }   → the share: { id, address, title, canvas, here, who,
                                                               fork, live, follows, licence, version, versions, made, updated,
                                                               seen: { count, days }, down, reports, sent? }
call share.update  { share }                                → the share, with changed: false when nothing new was there to send
call share.set     { share, who?, follows?, fork?, live?, licence? }   → the share
call share.revoke  { share }
call share.list    { canvas? }                              → { shares }
call canvas.fork   { address, title?, group?, trust? }      → { canvas, title, owner, version, items, cards, live, trusted }
call canvas.origin { canvas, check? }                       → { address, owner, title, version, licence, forked, taken, live,
                                                               trusted, latest?, gone? } | null
call canvas.take   { canvas }                               → { version, changed, added, updated, removed, kept }
call canvas.trust  { canvas }                               → { version, cards: [{ item, card, title }] }   // the person only
call canvas.untrust { canvas }                              → { cards }

// what the cloud answers for a share
GET  /s/<id>                  the cloud's viewer, opened on that share (C.9); a plain page of pictures where it cannot draw
GET  /s/<id>/<path>           a file of the version shown, never as a page: a still page's HTML is answered as plain text;
                              a script only from live/; canvas.update, the canvas as the one update an engine takes in;
                              /s/<id>/v/<n>/<path>  of a version still kept (the last 5)
                              for a share with named people, to those people signed in: "Sign in to look" for anyone else
GET  /report/<id>             a form to say what is wrong with it
```

- **The owner's machine writes the copy**, and the copy is all that leaves: the cloud is handed finished files, and the viewer never touches the deck. What goes in is an allowlist, not what is left after removing: the items as they are now with the fields the engine draws; the bytes they show; a card's and an app's picture. Left out because never put in: the history and every earlier version, deleted items, who made what and when, comments and prompts, agents and their work, paths on the machine, a picture's EXIF, state, and every script.
- **A link to something not shared** (another canvas, an asset outside the copy, an app) stays as a chip that says "not shared"; it never opens anything. A link to another canvas that is shared as well opens that share.
- **The preview is the copy.** Before anything is sent the share sheet draws the very files that will go, with a count of what was left out and why. An agent may ask for a preview and may not share: sharing is the person's own act.
- **A card or an app goes as both a picture and a still page.** On the canvas it is its picture, drawn at the sizes a zoom needs. Pressed, the viewer goes in: the still page is the card's document as it stood when shared, its HTML and computed styles written out, every script, handler and outward link taken out, mounted by the viewer as any card is, with nothing in it to run. One still page is open at a time. A document or a PDF goes as its picture and its file. (The person: "card go as no js html"; "or both, as pictures shown by default, and user can choose to go in and look at html without code".)
- **The viewer** is the stage itself (C.9), in the one viewer the cloud has: a shared canvas opens where the person's own deck opens, at the cloud's one address, and what differs is its state of trust and what may be done there (`rules/places.json`). It needs no account for a link share. Shares are kept apart from the cells that sync decks, as plain files behind a CDN; a share can be opened while its owner's machine is off. (The person: "a share should use the same cloud viewer, and trust/non-trust states apply".)
- **Who may look**: anyone with the link (unlisted, long enough not to be guessed), or named accounts. **How it follows**: as published, where the owner sends each new version by hand (the default), or current, where the owner's machine sends the copy afresh a moment after the canvas rests. Revoking removes the files. The last few versions are kept so a fork can ask what changed.
- **Exported**, the same copy is a folder: the pen file, the files and the still pages. ZimmoCanvas opens it by its path, and the cloud's viewer opens it to look at.
- **A fork** is a new canvas in the forker's own deck, made from the copy: theirs to change, with no tie but a note of where it came from (the share and the version). When the original has a newer version the canvas's bar says so, and `canvas.take` brings the changes in as a change from outside is taken (B.5): by item id, from the version forked, and where both changed one thing the forker's stays. The owner may switch forking off; the licence line travels with the copy.
- **Trust needs the scripts**, so it can be given only where the owner switched live cards on for that share, with every file that would leave listed first. Off, the canvas stays not trusted for everyone.
- **No frames, one address.** Code is kept from running by three rules, none of them a frame or a second site. The cloud never answers a deck's or a share's HTML as a page: it goes as plain text, which a browser shows as words and only the viewer mounts. A still page has no script in it: the owner's machine takes them out and the cloud checks again. And the viewer's own page runs script files only, never words written into a page: a script inside HTML and a handler on an element do not run there at all, and a trusted card's scripts are loaded as files, which the cloud hands out only for a canvas whose owner sent its code. (The person: "I want no second addresses and frames, if I trust it, it runs without frames, if I don't trust it, run it without code, that's it".)
- **Trusted**: everything on the canvas runs as if the person had made it. In a browser the cards' scripts run in the signed-in page with no frame, and can do there what the person can: read and change their deck. That is what trusting is, on a machine too, and the sheet says it in those words. In ZimmoCanvas before forking, the shared link opens as a desktop of the owner's that is read only, its cards run by the core with their whole reach, kept in `.zc/shared/` apart from the deck. In a fork, the cards are written into `cards/` as cards of the deck, and the apps are added from their repositories (D.15), which asks as adding any app does. (The person: "and also allow them to totally trust a canvas and enable everything"; "trust can happen both before forking and after forking".)
- **Trust is the person's alone.** No agent, card or app can give it; the call answers only the person's page. It is given to one version: the sheet lists every card's scripts and data files and every app's repository, commit and commands, and when a later version changes any of them the canvas falls back to not trusted and asks again, showing what changed. Trust given before forking carries into the fork. It is taken back in one press, which stops what runs and, in a fork, leaves the cards in place and switched off.
- **Edit together** is a second kind of share, for people named: they open the live canvas in the viewer and edit it with its owner, each seeing who else is there. It is not a copy: an editor's page is sent the canvas's whole history, so what was deleted, the earlier versions and who made what go too, and the sheet says so before it is switched on. A share to look stays a copy. The share's record says `edit: true`, names its canvas and its people (never "anyone with the link"), and holds no files; how the page is served is C.9. (Chosen by the person, 14 December.)
- **Where each part is in the code**: writing the copy and the still pages, `crates/zimmo-core/src/share/`; the viewer, `src/cloud` on `src/stage`; keeping and handing out shares, `crates/zimmo-cloud`.

- **The cloud checks every file again** before a version is shown, whoever made the copy: only pictures that are pictures by their first bytes, and pages that hold no script, no frame, no form, no handler, no address that runs or reaches out; `live/` files only for a share whose owner switched them on. A copy over what the account may keep is refused. A file under `/s/` is answered as bytes of its kind and never as a page: HTML is plain text, and a file opened in a tab of its own runs nothing.
- **Looked at, reported, taken down.** The cloud counts how often a share's page was opened, by day, and keeps nothing of who. Its page links to a form where anyone can say what is wrong with it; whoever runs the cloud reads the reports and can take a share down, after which nobody is shown it and its owner's sheet says so.
- **What arrives is checked as what leaves was made.** A fork is built from the copy by the same allowlist: item types and fields the engine draws, links only to the web or to the copy's own items, pictures that are pictures, still pages cleaned once more. A card arrives as a picture with a chip to its still page; its code, when it came along, waits in `.zc/shared/` and runs nowhere until the canvas is trusted.

Built in this order: 1 the copy, its preview and the export as a folder; 2 the viewer and the link; 3 opening in ZimmoCanvas, the fork and taking changes; 4 live cards and trust; 5 edit together.

As built on 2026-12-14: all five steps, each but for what is said here. A share's link opens the cloud's viewer at the cloud's one address, for a link share with no account. Not trusted, each card is its picture with Look inside, which shows its still page cleaned once more by the page and mounted in a shadow root; nothing under `live/` is asked for. Trust is offered only where the copy holds cards' code, is asked for in a sheet that says the code runs in the page with no fence and can do what the person can, is kept in that browser for that share and that version, and is taken back from the top row. There is no frame, no second address and no `sandbox` in any policy; a share for named people is reached with the account's own sign-in. Where the viewer is not installed, or a browser has no script, the link is a plain page of the canvas's picture and its cards' pictures. Fork in the browser is a sheet that gives the link and says how to fork on a machine. Edit together is switched on in the viewer, not yet from a machine's share sheet. Looking at someone's canvas in ZimmoCanvas without forking it is not built. Trust in a fork is given to the version the fork holds, at the fork ("Trust it at once") or later; a newer version taken afterwards keeps running the code that was trusted until the person trusts that version too. Trust and a fork's origin are kept on the machine that forked (`.zc/shared/`), so taking a newer version and trusting work there and not yet on the forker's other machines. A still page is the card's own page with every script, handler and outward link taken out, so what a script would have drawn is missing from it; the card's picture shows it as drawn. A trusted card in a browser gets its own files and its state kept in the page; files it names by `#asset/` and parts that need building do not come. An item the owner moved into another frame is not moved by `canvas.take`. Apps on a shared canvas go as their pictures only. Checked in a browser by `suite/cloud-share.test.mjs` and `suite/cloud-together.test.mjs`.

### C. Engine and screen

#### C.1 The engine boundary

*API, section 6.* What crosses between the shell (TypeScript) and the engine (wasm): document changes in and out, camera, input events, selection, picking, overlay state, pictures, text handed over on demand, and the list of DOM hosts to place.

```
// wasm-bindgen, one Engine per open canvas
class Engine {
  constructor(canvas: string, fonts: Uint8Array[], theme: "light" | "dark")
  apply(update: Uint8Array): void           // changes from the core
  takeChanges(): Uint8Array | null          // the editor's own, to send
  input(e: InputEvent): boolean             // pointer, wheel, key; true = taken
  frame(now: number): FrameOut              // once per animation frame
  events(): EngineEvent[]                   // drained after frame()
  hosts(): Float32Array                     // a view on wasm memory, no copy
  setCamera(c: Camera); camera(): Camera
  setMode(mode: "browse" | "edit"): void    // edit is the default
  hostPointer(item: string | null, pressed: boolean): void   // inside a card (C.8)
  setText(id: string, text: string)         // after editing in a text field
  textAt(x: number, y: number): string | null   // the text item under a point
  textLines(item: string): TextLines            // its lines, made as real text (C.6)
  textBetween(startPoint: Point, endPoint: Point): string[]   // a drag's items
  textRange(item: string, offset: number, length: number): string   // for Copy
  find(query: string): Match[]                  // drawn as highlights by the engine
  readingCopy(): ReadingNode[]                  // with screen reader support on
  picture(url: string, width: number, height: number): Promise<ImageBitmap> }
type EngineEvent = { selection: string[] } | { follow: Url }
  | { editText: { id, box, style, text } } | { cursor: string } | { open: Url }
  | { textReady: string } | { textGone: string } | { mode: "browse" | "edit" }
type TextLines = { matrix: number[], font: string,
                   lines: { text, offset, x, y, width, height }[] }
type Match = { item: string, offset: number, length: number, box: Box }
```

- One frame() call per animation frame; input goes in as it arrives.
- Host placements are read from shared memory every frame without copying.
- Text is measured and shaped inside the engine from the fonts it was given; the shell never measures.
- The engine draws its own overlays; the shell only reads the settled selection.
- Edit mode, the default: input goes to hover, selection and tools, as C.8 lays out. Browse mode: to links, cards and the real text made on demand (C.6); the engine draws no text selection of its own, and no outlines.
- A card's or an app's own page has the pointer inside its box in both modes. The page says where it is with hostPointer, so the engine can light and select the card without taking the press.
- The engine runs in every page, one per open canvas, where each frame and gesture is handled. The core runs the same crates natively only for work no page is part of: pictures, measuring what an agent inserts, taking in a hand-edited file.

#### C.2 Placing cards and apps

*Protocol, section 6.* Each frame the engine gives every card's shadow root and every app's iframe a box and a transform, so they move with the canvas. Plus the life of each: mount, wake, sleep, unmount, as it nears or leaves the screen.

```
hosts(): Float32Array, 12 numbers per host
[ id, state, a, b, c, d, tx, ty, width, height, zIndex, _ ]
state: 0 far      no DOM, the engine draws the picture: away from the screen, or a card too small to read
       1 near     mounted, asleep (zimmo.view.awake = false), hidden behind its picture
       2 shown    awake and visible
       3 active   selected or opened (zimmo.view.active = true)
```

- The shell keeps one layer over the engine's canvas; each host is a div with a shadow root (card) or an iframe (app), moved by a CSS matrix every frame.
- Mount within half a screen of the view, unmount beyond one; at most 40 cards and 6 apps mounted, least recently seen first out. These figures and the next are in rules/devices.json.
- A card drawn under 0.3 of its own size shows as its picture and has no page element; from 0.4 up it is live, and between the two it stays as it was. Selecting it changes nothing; going into it (C.8) makes it live at any size. A card with no picture yet stays live.
- An app with a still picture (`still.jpg`) is not started while it is drawn under 0.4 of its size, unless it is selected. One that runs is never stopped for being small, since what is going on in it would be lost. An app with no still picture runs at any size.
- A card or app the person types in, or that plays a sound they hear, stays until they are done, however far or small it is. What a card should keep when it is taken down belongs in its state.
- A control asked of a card that shows as its picture starts the card out of sight, runs, and leaves it running a minute for the next one.
- When the canvas has been still for 4 s the engine gives back what only movement needs: the screen-sized surfaces it draws on, spare tiles, and the tiles beyond the window or at other zooms. The next movement makes them again. A canvas that was left gives all this back after a second, with its canvas elements' own pictures, and so does every canvas of a browser tab that has been away for 20 s.
- Cards and apps take the pointer directly in both modes. In edit mode a press inside one also selects it, and it is moved by its tab or its edge (C.8).
- While a pan, a drag or any other gesture is in hand, no card or app takes pointer events.
- A card holding focus owns the keyboard (engine.input answers false) until Escape or a click on the canvas.
- hostInfo() gives each host its radii: its item's cornerRadius, 12 when it sets none; the page rounds the live card or app by them, in canvas units, as its frame is drawn.
- Layers, bottom to top: the drawing canvas, the hosts' layer, the overlays canvas, the text field. The stage is a stacking context of its own, so zIndex orders hosts only among themselves.
- An item drawn after a host that overlaps it is painted again on the overlays canvas, cut to the live host's box, and over its picture on the drawing canvas; the host stays live under it. Hosts, groups and frames with no fill or outline do not cover.
- A wheel over a card scrolls it when it can scroll the way the gesture mostly goes, else pans the canvas; a pinch always zooms the canvas.

#### C.3 Pictures

*API, section 6.* A picture of a canvas, a card or a frame at a given size, kept current as things change: for cards that are not running, the launcher, links, and agents looking at what they made. Home's tiles ask for none (C.7).

```
call   picture.get { url: Url, width: number, height?: number, size?: { width, height }, theme, wait?: boolean }
answer { url: "/pictures/<hash>.webp", version, stale: boolean }
key    hash(URL and the box it is laid out in, contentVersion, sizeBucket, theme)
cache  .zc/pictures/<hash>.webp, size buckets 128, 256, 512, 1024, 2048 px
```

- Canvases and pen frames are drawn by the engine in a worker; HTML cards and apps by a headless browser in the core.
- contentVersion is the canvas history's version, or a hash of a card's index.html and the files its manifest lists.
- A card is pictured laid out at its own size, or in the box it is placed in when that is another (`size`): a canvas asks for the picture of each card in its box there, once the box has kept its size for 0.6 s, so the picture has the shape of the box and shows what the running card would. A card placed twice at two sizes on one canvas has the picture of the place that shows it largest. Where a picture is still shorter than its box (the right one is not drawn yet, or the copy is a shared one), the box under it is the one colour of the picture's lower left corner, the page's ground, down to its foot.
- After a change a picture is remade at most every 2 s; until then the old one is served with stale: true.
- Least used pictures are removed past 2 GB.
- With wait (an agent's default), the answer waits up to 20 s for the picture of what is there now. Through the tools endpoint an agent is given the picture itself, to look at what it made.
- PNG, JPEG, WebP, GIF and SVG fills are drawn; SVG by resvg in the core, and in the page by the main thread, since a worker cannot read it.
- A card's picture is laid out at its card.json size; width only scales it.
- The picture of a card is taken once its page has finished drawing, and measures it at the same time: the answer has `contents`, the width and height of what is in it, and a `note` for an agent when that does not fit (D.3).
- On a canvas every card has a small picture (128 px) at all times, so none is ever blank. The ones within a screen of the view have one as sharp as the zoom calls for, and go back to the small one when left behind. A card whose code or state changed gets a new one where its picture is what shows.
- An image on a canvas is kept once, at about the size it is drawn, not at the size of its file: 96 MB for all of them, the ones unseen longest let go first.

#### C.4 Workspace state

*Data, section 4.* Per person: the desktop in front, each canvas's camera, the mode it was left in (edit or browse) and its windows (place, size, order, minimized or full screen), windows shown on every desktop, Home's camera, the composer (folded or open, its status line shown or hidden, the whole conversation open or not), tucked agents.

```
// .zc/people/<person>/workspace.json
{ "version": 2,
  "desktop": "#canvas/launch-plan",                       // the desktop in front
  "desktops": {
    "#canvas/launch-plan": {
      "camera": { "x": 120, "y": -40, "zoom": 0.8 },
      "mode": "edit",                                     // edit | browse, as it was left
      "windows": [ { "id": "w1", "url": "#app/progress", "x": 880, "y": 90,
                     "width": 420, "height": 560, "z": 2, "mode": "open" } ],   // open | minimized | full
      "focus": "w1" } },
  "everywhere": [ { "id": "w9", "url": "#app/shadowheart", "x": 24, "y": 600,
                    "width": 320, "height": 240, "z": 9, "mode": "open" } ],
  "home": { "camera": { "x": 0, "y": 0, "zoom": 0.1 } },
  "composer": { "open": true, "agent": "#agent/a19e…",        // the chat in front: 3.5
                "shown": ["#agent/0b52…", "#agent/a19e…"],    // every open chat, the one in front last
                "minimized": ["#agent/7f3c…"] } }             // the chats in the tray
```

- One file per person, written 500 ms after a change; the last writer wins across devices.
- Windows belong to the desktop they were opened on; those in everywhere show on every desktop.
- A window whose URL no longer resolves stays, marked broken, until closed; a moved one follows .zc/moves.json.
- A canvas opened for the first time has no windows, its camera fits its contents, and it is in edit mode; mode keeps the one it was left in (3.2).
- composer names the agent spoken to last (3.5), `agent`. A chat is a window and is kept with the windows; `workspace.update { set: { composer: { agent, open: true } } }` from a card, an app or an agent asks for that agent's chat, which the page in use opens on the canvas in front, and then sets `open` back to false.
- `desktop` and `composer` are those of the browser tab used last, which `composer.tab` names; each tab keeps its own (src/canvas/core/tab.ts), and only the one used last follows desktop.show or a chat asked for from outside it.
- workspace.update { set: { camera: { canvas, x, y, zoom } } } sets that desktop's camera; a page showing it follows a camera an agent, a card or an app sets, never one from the person's other screens.

#### C.5 Windows

*API, section 4.* The API calls that switch desktops and open, move, stack and close windows, for the person, agents and links alike.

```
// API calls for desktops and windows
desktop.show { canvas: Url }                                   // switch to that canvas's desktop
window.open  { url, x?, y?, width?, height?, desktop? }   → { window, url }   // this desktop unless said
window.close { window }
window.move  { window, x?, y?, width?, height?, desktop?, everywhere? }
window.focus { window }
window.mode  { window, mode: "open" | "minimized" | "full" }
window.list  { desktop? }   → { window, url, title, x, y, width, height, mode }[]
event window.changed  { window, desktop, change: "opened" | "closed" | "moved" | "focused" | "mode" }
event desktop.changed { canvas }
```

- A card or app opened from a link, the launcher or an agent opens with window.open; one already open on this desktop comes forward instead of opening twice. The URL is the whole of it: an app opened on two files is two URLs and two windows (D.10).
- window.open with a file's URL (an #asset/ or a file:/// one) opens the app set for that kind of file on it, and answers the instance's URL with the window (D.10).
- Agents may open, move and close windows; a window an agent opens appears on top without taking the person's focus.
- A window's first size comes from the app's app.json or the card's card.json, then from its last place on that desktop.
- A window is drawn where it was left when at least 80 px of its top row is on the screen. Else the page draws it moved in, each way only as far as it must, until it is wholly on the screen (8 px from the edges, 62 px from the top). The kept place changes only when the person moves the window.
- Its first place is 250 across and 64 down, each next window on the desktop 36 and 30 further, starting over after six; one closed opens again where it was on that desktop.
- desktop.show is what Home and links use; zooming out of a canvas goes back to Home.

#### C.6 Text on demand

*Protocol, section 6.* Selecting, finding and reading drawn text without a copy of it in the page: real see-through text is made only for the item under the pointer, find is ZimmoCanvas's own, and a reading copy for screen readers is made when asked for.

```
at rest          no text elements in the page
pointer rests on a text item, or a finger touches it
                 engine.textAt(x, y) → the item
                 engine.textLines(item) → its lines, from the engine's own layout
                 the page makes one see-through element per line, in the cards'
                 layer, stretched to the engine's width
press and drag   with a mouse, anywhere a link or a portal does not take it (on
                 words, beside them, on empty canvas), at once with no rest:
                 engine.textBetween(startPoint, endPoint) → the items the drag
                 sweeps, made at once in reading order; the selection runs from
                 the place in their words nearest the press to the one nearest
                 the pointer. Two presses take a word, three a line
                 with a finger, the browser's own: a long press, the handles, the menu
copy             engine.textRange(item, offset, length): words from the document
pointer leaves   removed after 2 s, when nothing in them is selected
find, on ⌘F      engine.find(query) → matches the engine draws and flies to;
                 cards' text is marked with the CSS highlight API
screen readers   off until asked for (a hidden first Tab stop, or Settings):
                 engine.readingCopy() for the frames in view

measured in headless Chromium: browser work per moved frame,
60 frames of panning and zooming, 3 lines per item
  a copy of all text    8,000 items: 10.9 ms    300 items: 1.7 ms
                        117 ms to build it, as 55,800 elements
  text on demand        0.1 ms, the same as no text at all
                        one item made in under 0.1 ms, forty in 0.5 ms
```

- Nothing is made at rest, so panning and zooming cost what they cost with no text at all.
- With a mouse the selecting is the page's own (src/stage/text.ts): the browser would start a selection only on lines already made, so a quick press on a text, or one beside it, selected nothing. A press on empty canvas lets a selection go.
- The elements live in the cards' layer and move by its one transform; nothing is written per frame.
- Copy takes the words from the document, so a wrapped line is not a line break.
- At most 400 lines are made at once; past that, and for Select all, the engine draws the highlight as plain boxes, as it does for find, and Copy still works.
- Text under 6 px on screen is not made.
- A selection stays inside the drawing or inside one card.
- The browser's own find does not see drawn text: ⌘F opens ZimmoCanvas's find while the canvas has focus.
- The reading copy covers the frames in view (role, text, link, box) and is rebuilt when the view rests; the browser translates it.
- The figures come from software drawing: read them against each other, not as what a Mac's GPU gives.

#### C.7 Going into a canvas

*Protocol, section 6.* One unbroken zoom between Home and a canvas. Crossing by zooming alone is behind the experimental setting `experimental.zoomCrossing`, off by default (3.13); the flights (a press on a tile, open anything, a link, the way Home) run either way. The two share one space: the window a tile shows, the twin cameras, the outline Home draws a tile from as coloured boxes, the stages by how much of the view the tile covers, and the colour of a box.

```
// one space: a tile shows the canvas's whole window, scaled
window = everything drawn on the canvas plus 5%, at least 1,600 by 1,000, shaped 16:10
s      = tile width / window width           // the tile's picture area (B.3)
o      = where the window's corner lies on Home (the window sits centred in the tile)
canvas camera = { zoom: home.zoom * s,
                  x: window.x + (home.x - o.x) / s,  y: window.y + (home.y - o.y) / s }
home camera   = the same turned round, worked out when the canvas is left

// the outline: what Home draws a tile from, kept in .zc/core.sqlite (never a file)
Outline    = { canvas, version, window: Box, boxes: OutlineBox[] }
OutlineBox = [x, y, width, height, kind, hue]        // 12 bytes packed
  x, y, width, height   0 to 65,535 across the window
  kind                  card | app | note | text | image | shape | frame | line
  hue                   0 to 359, or -1 for none
call  home.outlines {}            → Outline[]        // every canvas, when Home opens
event outline.changed { canvas, version, window, boxes }   // at most every 500 ms

// the stages, by how much of the view the tile covers
under 50%    boxes, drawn by Home's engine
50%          the page starts the canvas's stage unseen: engine, document, twin camera
80%          once that stage has drawn a frame: it fades in over 120 ms and takes the
             camera and the input; desktop.show; Home's stage sleeps
coming out   zooming out, once its size alone would cover under 40%: Home wakes at its
             twin camera and the canvas fades to its boxes; its stage is kept 30 s, and
             at most three stages are kept in all

// the colour of a box, in oklch: lightness, strength, hue
with a hue    light 0.77 0.12 hue      dark 0.62 0.12 hue
with none     light 0.90 0.012 260     dark 0.36 0.012 260      (a quiet grey)
card stripe   along its top: light 0.66 0.15 hue, dark 0.50 0.15 hue
text          a grey bar; a line stays thin and grey
```

- A tile shows the canvas's whole window, so a point of the canvas has one place on Home, and every camera on Home has an exact twin in the canvas: the same pixels. Going in changes who draws, never what is seen.
- The window is never smaller than a screen at 100%, so a canvas holding one small note is not entered at several hundred percent.
- The outline is a box per item, two levels deep. The core works it out natively from the layout it already does, and sends it with each change to the canvas: about 12 bytes a box.
- A box's hue is its item's own: its fill's, a note's colour, the main colour of an image (worked out once for each asset), a card's color from card.json (D.3), or else the main colour of the picture kept for the card while it sleeps (C.3). An item with no colour of its own has no hue and its box is grey, so colour on a tile always means something.
- Every box with a hue has one lightness and one strength, so a tile reads as one palette, muted and still vivid. Only the hue varies.
- Home's engine draws every tile from its outline, in the same pass as the rest of Home. No picture of a canvas is asked for, and Home needs no hidden browser.
- The boxes hold the screen until the canvas has drawn its first frame at the twin camera, however fast the zoom, so no frame is empty. Starting a canvas took up to 336 ms when measured.
- While a canvas is in front, Home's camera is not kept moving: its twin is worked out when the canvas is left. workspace.json keeps each canvas's own camera as before (C.4).
- The engine says where each canvas's window lies on Home (portalPlace, the function its painter places the boxes with); the page works out from the two cameras how much of the view the window covers, and decides the stages. There is no zoom limit over a tile, and none below inside a canvas: zooming out always ends on Home.
- Pressing a tile, open anything and a link fly the same road in about 450 ms: Home's camera to the tile, then through the twin to the view last left in that canvas. The canvas's name, or one key, flies back out.
- Cards and apps on a canvas wake only once it is entered (C.2).
- It passes when no frame is empty, a point on the canvas moves under 1 px at the handover, no frame takes over 33 ms during it, and Home shows every tile without asking for a picture.
- On a device where two engines cannot draw together for the fade (rules/devices.json), the canvas's first frame takes the boxes' place at once.

#### C.8 Editing on the canvas

*Protocol, section 6.* What the pointer does in edit mode: what lights up under it, what a press there takes, what a drag does, and the handles of a selection and of an arrow, with every size and distance. The same rules are data in rules/editing.json.

```
// edit mode, the select tool. The first row that fits is the answer: handles before
// items, the selection's own before anything under it
a handle is under it     shows             a drag from it
a corner handle          the handle fills  resizes
an edge of the selection a resize cursor   resizes that side
just outside a corner    a turn cursor     turns
a link handle            the handle fills  draws an arrow out of that side, or
                                           a link when let go on nothing
an arrow's end handle    the handle fills  moves the end: it joins, or goes free
an arrow's middle handle the handle fills  bends the line; a double press straightens

the pointer is over   lights up       a press         a drag           a double press
an item, however deep its outline     selects it      moves it         types in its words
a region's name, edge its outline     selects it      moves it, and    renames it
                                                      what is on it
a region's ground,    nothing         clears the      a marquee        a text starts
  or empty canvas                     selection                        there
an arrow's line       the line        selects it      moves free ends, types its label
                                                      or bends it
inside a card or app  outline and tab selects it      moves it         makes it active
inside the active one nothing more    the card's own  the card's own   the card's own
a card's tab          outline and tab selects it      moves it         opens a window
a link chip           its outline     selects it      moves it         follows it
```

- One answer: the engine works out once what the pointer is over, and the hover outline, the cursor and the press all read that answer. What lights up is what a press takes.
- By contact: hover and press take the topmost item drawn under the pointer, however deep it sits in groups and frames. A filled frame is taken by its fill where nothing is drawn on it; the gap between a group's children is no item; a region's ground is no item (a region is a frame with no fill and layout none). A copy of a component is one item: a press on any part of it takes the copy. No key changes what is taken: Command or Control held through a drag only turns snapping off, so a child is dragged exactly. Nothing is gone into, so a double press on an item only types into its words (a text, a note, or a frame or group that holds only words).
- A press selects at pointer down, and its outline is painted in the frame that handled it. Until the pointer has travelled 3 px (8 for a finger) it is a press; after that, a drag. Shift adds an item or takes it out. A press on one of several selected items narrows to it on release, unless it moved.
- A marquee takes the top-level items it touches, and an arrow when it crosses its line; a region, or a frame with things in it, only when it lies wholly inside, and what is on a region on its own. Shift adds to what was selected.
- Over an item, a card, a chip or a line the cursor is the default one, and a press there selects it alike; while something is dragged it is the closed hand. A handle shows the cursor of what it does (resize, turn, a crosshair to draw).
- Moving snaps edges and centres within 6 px and shows a guide; Shift keeps to one axis, Option carries a copy, Command turns snapping off. Within 32 px of the screen's edge the canvas pans, up to 18 px a frame, faster nearer the edge. Dropped on a region or on a frame that takes drops, the items become its children.
- The look, in screen pixels: hover is 2 px at 60% of the accent and follows the item's shape; the selection is 1.5 px, square to its box; of several, 1 px each and 1.5 px round them all. Handles are small squares, 8 across, the ground's colour inside a 1 px accent line, and filled with the accent under the pointer: one at each corner, and none on the sides, which resize when taken (6 px reach) as a card's do. An arrow's free end is the square, its joined end the square stood on its corner. Link handles are four squares 8 across, the accent at 55%, 20 outside the middle of each side, always all four, for one selected item that is not an arrow, and for the item under the arrow tool, which keeps them while the pointer is within reach of one; the one under the pointer is the whole accent and grows to 12. The selection's handles are painted under the select tool only. The size tag shows only during a resize. No glow, no shadow.
- On a box under 32 px on a side the corners' reach shrinks to a quarter of that side, 3 px at least, so its edges can still be taken.
- A drag from a link handle let go on another item draws an arrow to it, as above. Let go on nothing, it asks what to link to (the launcher, as the link handle did): an item of this canvas chosen there gets an arrow, anything else becomes a link chip on the item; nothing chosen, nothing is made.
- In edit mode a card or an app takes the pointer only once a double click has made it active, and under the select tool only: with any other tool in hand the hand pans across one and a drawing tool draws over one. A secondary press on a card or an app, active or not, selects it and opens the canvas's menu for it.
- Home opens in browse mode, where a press on a tile goes in; E switches it to edit mode to arrange its tiles.
- Reach: a handle 8 px, an arrow's line 6, the selection's edge 6, a region's edge 6, turning from 8 to 22 px outside a corner. A finger reaches twice as far.
- A double press is two presses within 400 ms and 6 px, and is judged by what the first press was on. The first press on an arrow's line selects it and may bring its middle handle up under the pointer: the second still types the label.
- An arrow's end, dropped within 12 px of an item's edge, joins that side at the place along it, snapping to the side's middle within 10 px; dropped deeper inside the item it joins with no side, and leaves whichever side faces the other end. Dropped anywhere else, or with Command held, it is a free point. While an end is dragged the item under it is outlined and the middles of its four sides are marked. A joined end's handle is a square stood on its corner, a free one's a square. A region is joined only within 12 px of its edge, since its inside is ground; a turned item is joined by the upright box round it.
- An arrow's middle handle curves a straight arrow (bend [dx, dy]) or slides an elbow's turn (bend 0 to 1); a double press on it takes the bend away. An elbow with no turn to slide (its ends meet in one corner, or line up) shows no middle handle. Dragging the line itself moves the arrow as far as its ends allow: a free end goes with the pointer, a joined end stays. With both ends joined, the drag bends it.
- An arrow moved with a selection moves as far as its ends allow: a free end goes along, a joined end stays with its item. An item removed leaves each arrow it joined a free end where it was.
- A card or an app is pressed as an item: the press selects it and a drag moves it; a double press, its second press let go where it began (within 3 px), makes it active and nothing more: the page gives it the pointer, and its content takes the clicks after. The active card has the keyboard and the pointer until Escape or a press on the canvas; the page reports where the pointer is inside it (hostPointer). While a gesture is in hand no card or app takes the pointer. A card or an app is resized by its corners and its sides, and does not turn. Its tab, 24 px tall and 4 px above its top left corner, can be pressed whether or not it shows: reaching it shows it.
- Escape steps out of one thing at a time: the gesture in hand, the card that has the keyboard, the text typed in, the tool, the selection. It never leaves edit mode: E and the control do (3.2).
- A finger: a tap selects, a drag on the selection moves it, a long press of 500 ms picks up what is under it, a card too; any other drag pans, and two fingers pan and pinch.
- A region's name is 14 px type in a row 20 px tall, 4 px above its top left corner.
- Browse mode has none of this and paints no overlay.
- rules/editing.json holds every row and number here. Each row is a test of the edit crate and a check against the running program (5.4).

#### C.9 One stage, and the cloud's viewer

*Protocol, sections 5 and 12.* How one engine and one stage draw and edit a canvas on a machine and in Zimmo Cloud's page. The stage is handed a holder, whoever keeps the canvas: a machine's core is one and the cloud is one. The screens are 3.24, sync is B.7, trust is B.10.

```
// src/stage/holder.ts: all a stage knows outside itself
interface Holder {
  watch(canvas, take)       the canvas whole first, then each change, as Loro updates; the answer stops it
  send(canvas, bytes)       the engine's own changes
  on(what, hear)            "replaced" (another history took the canvas's name), "changed" (it changed, from anyone),
                            "links" (what is broken may have changed), and what a card or app is told by its host
  may(canvas)               what this place allows there, a row of rules/places.json:
                            { edit, makeCanvases, cards: "live" | "still", share, fork }
  who()                     the caller the engine writes into the history
  theme, settings           light or dark; screen reader support, the accent: read each time, as signals
  canvases()                each canvas's name, title and how many items it holds
  broken(canvas, hrefs)     which of these targets are gone
  files?(canvas)            where a picture named by a path beside the canvas is fetched; left out, the deck's addresses
  open(href, from?)         a link was followed
  hosts                     what cards and apps need of the page (HostDeps, D.1); null where none may run
  mounts?                   how a card is put on the page where cards are not the deck's own: a shared canvas's card
                            is its picture and still page, and its own code once trusted (B.10)
  presence(canvas)          who else is at work there
  call(name, args)          a call to the holder's own server, for what a host is asked to do
  notice(text)              says a line to the person
  page()                    this page's number at its holder, for a control addressed to it
}

// rules/places.json: what each place a canvas opens in may do
place         edit   home and other canvases   make, rename, trash   cards                         apps       agents   share, fork
machine       yes    yes                       yes                   live                          live       yes      share, fork
cloud-own     yes    yes                       yes                   live                          a tile     no       share (later)
cloud-look    no     only one shared too       no                    still; live once trusted      pictures   no       fork
cloud-edit    yes    no                        no                    still                         pictures   no       no

// the cloud's page and what it asks for
GET  /                          the viewer on the signed-in account's deck; the sign-in page for anyone else
GET  /account                   the account's own page: machines, a machine's code, shared canvases, signing out
GET  /s/<id>                    the viewer on a share (B.10): a copy to look at, or a canvas edited together
GET  /view/<file>               the viewer's own files: its script and styles, the engine's wasm, the fonts
WS   /ws                        the page's socket, as A.4: hello and welcome, calls, watches, binary updates, refused
WS   /ws?share=<id>             the same socket for someone named on a canvas edited together: that one canvas
GET  /assets/<project>/<path>   a file of the account's deck by its path: the project's list names its fingerprint
GET  /cards/<name>/<part>       a part of one of the deck's cards, from the card's history, at the path a machine
                                serves it: HTML as plain text, a script as a script, index.html.m<n>.js the nth
                                module written in its page
GET  /api/who                   { name } of whoever is signed in, or null: asked by a share's page, for anyone
```

- **One engine, built once.** The cloud gets no engine of its own: its page loads the very wasm files the shell loads, from one build. The cloud's server never draws and uses none of the engine's crates. A release names the engine by the fingerprint of its wasm, shown in Settings and on the cloud's health page, so that two places run the same engine is something to check.
- **The stage** is everything under `src/stage`: the engine's face in the page, frames, gestures, text on demand, the hosts' places, and the editing bars (tools, zoom, the bar by a selection, an arrow's bar, the item menu, find). It imports nothing from the shell or the viewer. Each bar hides what `may` does not allow; the holder's own server refuses it whatever a page says.
- **Two holders.** The shell makes the core's holder (`src/canvas/core/holder.ts`) from the socket and the deck's store it already has; nothing a person sees on a machine changes. The viewer makes the cloud's (`src/cloud/holder.ts`) from a socket to the cloud. A test makes a third, in memory: the stage opens, edits and hands back changes with no core, no cloud and no socket.
- **A page in a deck's room.** The cloud serves its page the socket of A.4. A page is one more listener in the deck's room (B.7), sent only what it watches: watching `#canvas/<name>` answers what the page lacks of that history by the version it says, as one binary frame, and from then on each change the room takes of it follows as a frame. A page's own update is checked (who asks, may this page write this canvas, is it a canvas's name, its size), then merged, written down, numbered and passed on exactly as a machine's push is: to every machine on the line as a change, and to every other page watching. The cloud writes nothing of its own: the page is the author, with the person as the caller. A page too slow to follow is let go and catches up by version when it is back; off line it keeps editing its copy and sends what the cell lacks when the socket returns.
- **The calls the cloud answers** are the few its page needs, each marked `"cloud": true` in the API schema, with the same arguments and answers as on a machine, 14 of them: `canvas.list`, `canvas.read`, `canvas.create`, `canvas.rename`, `canvas.remove`, `canvas.untrash`, `link.resolve`, `card.read`, `card.started`, `exposure.report`, `state.read`, `state.set`, `state.delete` and `presence.set`. Any other call is refused with the code `machine-only` and the words "This needs one of your machines". The events it sends are `canvas.changed`, `deck.changed`, `card.changed`, `state.changed` and `person.presence`.
- **The deck's rules are one code.** What a canvas may be named, making, renaming and trashing one, Home's tile for it and the name beside a taken one are functions over histories in `crates/zimmo-logic`, with no disk and no events. The core calls them and then writes its folder; the cloud calls them and then numbers the change. So a canvas made in a browser and one made on a machine are made alike.
- **Home on the cloud** is the deck's own Home history, watched like any canvas. Its tiles are drawn by Home's engine from each canvas's outline (C.7), which the page works out from the canvases it is sent; nothing is drawn on the server.
- **Files.** A picture on a canvas is asked for by the path the canvas names; the cloud finds its fingerprint in the project's list and answers the bytes. Every file of a deck or a share goes out as bytes of its kind and never as a page: HTML as plain text, with a header that forbids guessing a kind, so opening one in a tab runs nothing.
- **Cards and apps.** In a place where cards are live (the person's own deck, and a shared canvas once trusted), the same card host (`src/bridge`) mounts a card in the page with the part of the bridge the cloud can serve: its size, the theme, its files, its own state. A card of the deck is read from its history in the deck's room; state it sets is written there as the card's own change and reaches every machine, and a machine's change to its state or its code reaches the page as `state.changed` and `card.changed`. A call only a machine can answer is refused in plain words. Where cards are still, the still page is mounted with nothing to run (`src/bridge/still.ts`). An app with a server is a tile with its icon and title that says it runs on a machine.
- **Edit together** (B.10). The page of someone named on such a share is a guest in the owner's deck's room: its socket (`/ws?share=<id>`) is opened only for a person the share names, signed in, and is one listener limited to that canvas's history. It is sent that history and its changes and may send its own, exactly as the owner's page does; watching or changing anything else, and any call beyond reading that canvas, its links and saying where it is, is refused with `not-shared`. Deck changes are not told to it. A guest whose share was stopped, or who is named no longer, is refused at its next word and its socket closed; the page then says the canvas is no longer shared.
- **Who is here.** Each page on a canvas says what it has selected and where its pointer is (`presence.set`, every few seconds and as they change), and the room passes that to the other pages on that canvas as `person.presence { person, name, color, canvas, items, position, expires }`; a mark lasts 30 seconds unless said again, and a page that leaves is said gone at once. The stage draws the others through the holder's `presence`, and the top row shows their faces. Machines are not told yet: someone at work on a machine is not shown in a browser, nor the other way.
- **The viewer's page runs script files only**: its policy names its own address for scripts and nothing else, so words written into a page and handlers on elements never run there (B.10).
- **Kept in step.** The engine is one build. The format's number travels in the canvas; an engine that meets a newer canvas opens it to look at and says why it cannot edit. One set of checks any holder must pass runs against a real core and a real cloud: the canvas whole first, changes in order, nothing of one's own sent back, a refusal that says why, a dropped socket that catches up. Each program builds alone; a cloud started without the viewer's folder (`--viewer`) serves the list.
- **Checked by**: the stage's own tests with a holder made in the test; the holder checks against a core and a cloud; `zimmo-logic`'s tests, that making, renaming and trashing a canvas give the same histories whoever asks; a check in a browser, that an edit in the cloud's page reaches a machine, a machine's edit reaches the page, and two browsers on one canvas end the same; and the suite as it stands, which passes unchanged with the stage cut loose.

Built in this order, each with its tests: 1 the stage stands alone, with the holder and the core's holder, and the bars beside it; 2 the person's canvases open and are edited on the cloud; 3 the deck's rules in `zimmo-logic`, Home on the cloud, and making, renaming and trashing a canvas there; 4 shared canvases in the same viewer, with the two states of trust; 5 edit together.

As built on 2026-12-14: all five steps. The viewer is `src/cloud` (built by `npm run build:viewer` into `viewer/`, handed to the cloud with `--viewer`): a small entry that opens either the deck's view or a share's, by the address. A canvas of the deck is at `/#canvas/<name>`, a share at `/s/<id>`. Not there yet: a card part that needs building (`.jsx`, `.ts`, `.tsx`) is answered 404, so a card written that way does not start in a browser; nothing can be put in from a browser (a dropped picture is refused), and a picture named by a path beside its canvas is not found; the cloud keeps no pictures of cards, so a guest editing together, for whom cards are still, sees a card as a box with its title; each request for a card's part reads the card's history again; an app's tile opens nothing; a guest's name in the history is written by the guest's own page; presence does not cross between browsers and machines; the holder checks are each side's own tests (`src/stage`, `page_tests.rs`) and not yet one set run against both; the health page does not name the engine's fingerprint. Checked in a browser by `suite/cloud.test.mjs` (the deck, a card of it), `suite/cloud-share.test.mjs` (a share, its two states) and `suite/cloud-together.test.mjs` (Edit together).

### D. Cards and apps

#### D.1 The bridge

*API, section 8.* The one object every card and app gets from the page: self, view (theme, size, active, awake), signal, root for cards; call for every API call, expose, on, frame, file, state; and instance, what it is opened on.

```
// the same object for every card and app; the page makes one for each
interface Bridge {
  readonly self: Url             // "#card/pricing" or "#app/notes"
  readonly view: View                // how it is shown right now
  readonly signal: AbortSignal       // aborted when it is taken down
  readonly root?: ShadowRoot         // cards only; an app has its own document

  call<N extends CallName>(name: N, args: Args<N>): Promise<Answer<N>>
                                     // any API call; rejects with ApiError { code, message }
  expose(what: Exposed): Exposure    // section 10; Exposure = { changed(keys?: string[]): void }
  on(event: "view", fn: (view: View, changed: (keyof View)[]) => void): () => void
  on(event: "state", fn: (keys: string[], caller: Caller) => void): () => void       // the app's
  on(event: "instance", fn: (keys: string[], caller: Caller) => void): () => void    // D.12
  on(event: "open", fn: (version: string, caller: Caller) => void): () => void  // what it is opened on changed
  on(event: "desk", fn: (desk: Desk) => void): () => void       // what is in front changed (D.16)
  hear(names: string[], fn: (name: string, data: Json) => void, about?: Url): () => void
                                     // the core's events as they happen; with about, a watched URL's too
  frame(draw: (t: number) => void): () => void      // runs only while awake
  file(name: string): string         // a URL the page can load: its own file, an #asset/, or one outside the deck
  state: State                       // saved values that matter (section 8): exposed, told to an agent
  readonly instance: Instance        // what it is opened on, with state of its own for that (D.10)
  readonly desk: Desk                // what is in front of the person now, kept current (D.16)
  readonly layer?: Layer             // an app's layer only (D.16)
}
interface View { theme: "light" | "dark"; accent: string | null; scale: number; width: number; height: number; active: boolean; awake: boolean }
interface Instance { url: Url; open: Url | null; state: State }

// a card's module:  export default function (zimmo: Bridge) { … }
// an app's page:    window.zimmo, after await zimmo.ready (from /zimmo.js)
```

- Fourteen members, each doing one thing: who it is (self), what it is opened on (instance), how it is shown (view, on), what is in front of the person (desk), when it ends (signal), its place in the page (root, cards only; layer, an app's layer only), and six things it can do (call, expose, hear, frame, file, state). Anything else a card keeps is a file in its folder, written with call("file.write").
- call is the only way to act: opening a window is call("window.open", { url }); a web URL opens in the browser, never a method of its own. CallName, Args and Answer are generated from the API schema, so a wrong call fails to compile.
- view holds everything that changes how it is shown; one "view" event says what changed. accent is the colour the person chose in Settings ("#rrggbb", 3.13), null while each app keeps its own; a built-in app takes it at once (shared/accent.ts), and an app of the deck may. scale is how large it is shown, in screen pixels per CSS pixel of its own beyond the screen's density: 1 in a window, the canvas's zoom on a canvas (worked out from the matrix that places it), told once the canvas is still and never during a pan or a zoom. A card or an app that draws pixels of its own (a canvas, a picture made to size) draws them at scale times devicePixelRatio to stay sharp; words and the rest of the page the browser keeps sharp by itself. on and frame give back a function that stops them, and both stop by themselves when signal aborts.
- hear takes the core's events by name as they happen, so nothing is asked again and again: `hear(["agent.changed"], fn)`. With `about`, it also takes what only those watching that URL are told: an agent's conversation is `hear(["agent.event", "agent.delta"], fn, "#agent/ada")`. The answer stops it, and it stops by itself when the card or app is taken down. In a page with no socket of its own it hears nothing.
- expose gives back the handle that says the state changed, so a card that exposes nothing never sees changed.
- Decks cards run through a small adapter in the page that gives them the old card object (card.root, card.on("theme"), card.active) on top of this bridge; it is not part of the bridge.
- Written down in api/bridge.schema.json with card.json and app.json; the bridge skill is generated from it, and the generator fails when its members differ from src/bridge/face.ts or a manifest field is one the core never reads.
- view.width and view.height are the card's own size, unchanged by zoom: what a card measures with, never its size on screen.

#### D.2 The bridge in an app

*Protocol, section 9.* How the bridge reaches an app in its iframe: the page sets window.zimmo, made by the same function that makes a card's.

```
// the page, when an app's iframe loads (same origin)
iframe.contentWindow.zimmo = makeBridge("#app/notes", iframeHost)
// for a card, the same function with a shadow root as host
module.default(makeBridge("#card/pricing", shadowHost))
// the app's page
<script src="/zimmo.js"></script>     // waits for the object, sets zimmo.ready
await zimmo.ready
// opened in a plain browser tab: /zimmo.js builds the same bridge over the WebSocket
```

- One makeBridge in the page makes every card's and app's bridge; only the host differs (a shadow root or an iframe).
- A direct object, no messages: same origin and no sandbox make it possible and fast.
- In a plain browser tab, /zimmo.js builds the bridge over the WebSocket, so an app runs the same outside the canvas.
- Framed in ZimmoCanvas, /zimmo.js keeps a pinch from zooming the page round the app; the app's own code still hears the wheel.

#### D.3 A card's folder

*Data, section 8.* A card's folder at the deck's root, shared by every canvas: index.html and card.json, its manifest (title, default size, grow, the files it depends on: its own html, css, js, jsx and json, its assets, or big files outside the deck).

```
cards/pricing/                  at the deck's root, shared by every canvas
  card.json                     the manifest
  index.html                    the card's HTML, nothing else
  style.css, chart.jsx, data.json  its other parts: html, css, js, jsx, ts, tsx, json only
  card.loro, state.json         its history (D.8), its state written out; not watched
  cache.json, …                 anything else it keeps: not in files, so never watched
// cards/pricing/card.json
{ "version": 1,
  "title": "Team pricing earns most at 12 seats",
  "size": { "width": 1000, "height": 625 },        // where a new placement starts
  "grow": true,                                    // its contents set its height; false: size does, and it scrolls
  "files": ["index.html", "style.css", "chart.jsx", "data.json",   // its own parts, in this folder
            "#asset/launch/logo.png", "#asset/shared/d3.js",  // in the deck's assets/
            "file:///Volumes/Media/launch-cut.mp4"],       // outside the deck
  "notify": "last-editor",           // who is told when the person changes its state
  "accent": "#0d9488",               // optional: its accent, a colour for its content, or "app" (3.13)
  "color": "#0891b2" }               // optional: the hue of its box on Home (C.7); else a hex accent
```

- Shared: every canvas places the card by its URL (#card/pricing); one folder, however many placements, and a change shows on all of them. Duplicate makes a new folder when a separate copy is wanted.
- size is only where a new placement starts; each placement can then be resized on its canvas without touching the card.
- **A card shows all of itself.** One that grows is as tall as its contents wherever it is placed, at that placement's own width, and follows them as they change; `card.create` and a manifest made by the core grow, and a manifest that does not say keeps the height it is given. The page showing a card says how tall its contents are (`card.measured`); with no page open the browser that takes its picture does, a moment after its code, its state or a placement changes. So a height guessed by an agent lasts only until the card is measured, and one measured already is placed at the right height. Between 40 and 4,000 high; past that it scrolls.
- A placement may say otherwise (`grow` on its item): dragging its top or bottom edge keeps the height it was dragged to, and Fit height to contents, in its menu, makes it follow its contents again. A card whose contents fill whatever box they get (a slide of `100cqh`) keeps the box it is given.
- **Contents fit the card's width.** Words wrap, pictures are never wider than the card, and what is still wider is drawn smaller until it fits, down to 0.6 of its size; wider than that it is cut off. An agent that looks at a card is told when its contents scroll, are drawn smaller or are cut off (`note`, C.3).
- The watcher acts only when index.html or a file matching files changes: a code part refreshes the card and a css part restyles it (D.9). files also decides what is copied when the card is duplicated or exported, what syncs, and which parts keep past versions (D.8).
- A card's folder holds only its parts and its state: html, css, js, jsx and json (the core turns jsx into js when it serves it). Everything else (images, video, audio, fonts, PDFs, large data, shared code) goes in the deck's assets/, foldered by project (workspace) (#asset/pricing/hero.png). Files too big for the deck (a long video, a dataset) stay where they are and are named by a file:/// or web URL.
- card.json's files lists its own parts, its assets and its outside files. Files in the card's folder and in assets/ are watched, copied with the card and synced; files outside the deck are read in place, never copied or synced, and a card whose outside file is missing on this machine shows what is missing.
- A card with no manifest yet (one an agent just wrote) gets one made with the defaults and files: ["index.html"]; its page says so.
- color is optional: the hue of the card's box on Home's tiles (C.7). Left out, the core takes the main colour of the card's picture; with neither, the box is grey.
- Decks cards: an upgrade moves each canvases/<canvas>/cards/<name>/ to cards/<name>/ (a clash gets the canvas's name added), moves its pictures and other files into assets/<its canvas>/, writes card.json from its <meta name="card"> and <title>, and rewrites the placements' URLs.
- A file of another kind saved into a card's folder is moved to assets/ by the core, which rewrites the card's references and says so.

#### D.4 The card's state

*Data, section 8.* What a card or app keeps when the person changes something that matters (a form, a choice): saved on disk, shared by every placement and device, and exposed. No agent is told of a change unless it chose to follow the state; any agent can read it, whole or as the deltas between two points. Anything else it keeps is a file in its folder.

```
// state: what the person changes that matters, like a form; saved, exposed, followed by agents that subscribe
const plan = zimmo.state.get("plan") ?? "Team"            // loaded before the module runs, never waits
select.onchange = () => zimmo.state.set("plan", select.value)   // shown at once, saved within 100 ms
zimmo.on("state", (keys, caller) => redraw(keys))         // changed in another placement, device, or by an agent
// opened on something (D.10): state of this instance's own, with the same four calls
zimmo.instance.state.set("mode", "plain")                 // this document's window, no other
// anything else it keeps (a folded panel, a cache) is a file in its own folder
await zimmo.call("file.write", { url: zimmo.file("cache.json"), content: JSON.stringify(cache) })

// API calls
state.set    { url: "#card/pricing", key: "plan", value: "Business" }   → { version }
state.delete { url, key }
state.read   { url, pointer? }        → its state, with any computed values (section 10)
state.read   { url, at }              → the whole state as it stood at a version or a time (ms)
state.read   { url, since, until? }   → { deltas: [{ version, time, by, key, before, after }] }, oldest first
state.subscribe   { url, full? }      → { version, state? }   // an agent follows it: deltas from this version
state.unsubscribe { url }
event state.changed { url, keys, version, caller }

// told only to agents following it, as deltas, batched over 3 s; nobody by default, not even the card's maker
"The person changed the state of Pricing (#card/pricing), which you follow: plan Team → Business, seats 12 → 15. Now at version 7f…; state.read with since gives the deltas from a point, with at the whole state."

// on disk, beside the card
cards/pricing/card.loro     every change of state and code, with who made it (D.8)
cards/pricing/state.json    the current state, written out for people and git
```

- state is for what matters (a form, a choice): saved reliably, shared by every placement and device, exposed (state.read, the inspector, links) and kept with history. A change is pushed to no agent by default: an agent chooses to follow a state (state.subscribe, for a card, an app or an instance) and then hears the person's changes as deltas, each changed key with before and after, never the whole state, until it lets go (state.unsubscribe). Or it reads when it chooses: the whole state now or at a point in time (at), or the deltas between two points (since, until). card.json has no notify any more; one written before is ignored. A quiet change (D.12) and an agent's own are never told.
- zimmo.state is shared by every instance of a card or app. What belongs to one instance (an app opened on one file) is zimmo.instance.state: a map of its own in the same history, reached by the instance's URL in state.set, state.read and state.changed (D.10).
- Anything else a card keeps (a folded panel, a scroll position, a cache) is a file in its own folder, written with file.write. Files not listed in the manifest are never watched, so writing them never redraws the card, and they tell no one.
- Told to whom: the card's last editor, the last agent that wrote any of its files, which the core keeps. card.json may say "notify": "none", or name another agent's URL. An agent's own change is never told back to it.
- How: one message per card, batched over 3 s, listing each key's old and new value. It is an ordinary message to that agent, so it wakes it.
- Reliable: set() changes the value at once, then goes out as an API call whose id makes a retry safe; the core writes it and answers. Offline, changes wait in the browser (IndexedDB) and go when the WebSocket is back.
- State is a map inside the card's one history (card.loro, D.8), so two edits at once merge key by key and undo works. Its files are never in the manifest's files. Values are JSON, up to 1 MB per card.

#### D.5 app.json

*Data, section 9.* An app's manifest: title, kind (static or server), start command, what it serves, how long it may idle, the kinds of file it opens.

```
{ "title": "Notes",
  "kind": "server",               // static | server
  "root": ".",                    // what is served for static
  "build": { "run": "npm run build", "out": "dist", "watch": ["src"] },   // optional (D.14)
  "serve": "public",              // a server app's page files, served by the core (D.14)
  "start": "node server.js",      // gets PORT, ZIMMO_WS, ZIMMO_KEY
  "install": "npm install",
  "idleMinutes": 10,
  "window": { "width": 420, "height": 560 },   // its window's first size
  "layer": "layer.html",          // a page of its own drawn over the canvas (D.16)
  "opens": [{ "kind": "markdown", "extensions": ["md", "markdown"] }],   // files it opens
  "icon": "book-open",          // a lucide icon's name
  "color": "#0891b2" }           // its own accent, until the person chooses one for every app (3.13)
```

- A server app listens on PORT on 127.0.0.1; the core proxies /app/<name>/ to it and starts it on the first request.
- Logs go to .zc/logs/apps/<name>.log, shown in the app's window.
- zc apps add <git url> clones into apps/ and runs install.
- opens lists the kinds of file the app can be opened on, each with the file endings that mean it (D.10). Left out, the app opens no files.
- A built-in app says what it is in its own app.json too; the core lists apps from what it finds, with no table of them.
- layer names one of the app's pages to show over the canvas and its windows, when the person lets it (D.16). Left out, the app has no layer.
- build and serve are D.14's: an app may be written in TypeScript and JSX with no build at all, import the kit by name, or name a build command whose output is served.

#### D.6 zimmo.expose

*API, section 10.* What a card or app declares through the bridge beyond its saved state: a title, computed values, controls with labelled arguments, and a handle whose changed() says a computed value moved. The calls that reach it, the same for cards and apps: state.read, state.set, control.run.

```
const exposure = zimmo.expose({
  title: "Pricing",
  computed: () => ({ total: seats * prices[plan] }),   // worked out from its state, read-only
  controls: {
    setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team", "Business"] } },
               run: ({ plan }) => zimmo.state.set("plan", plan) },
    rebuild: { label: "Rebuild", progress: true,
               run: async (_, report) => { report(0.5, "halfway"); … } } } })
exposure.changed(["total"])                            // a computed value moved
// the API calls that reach any card or app, by its URL
state.read  { url, pointer?: string }       → its state and computed values
state.set   { url, key, value }             (section 8)
control.run { url, control: string, args }  → { ok, value } | error "control-failed"
event state.changed    { url, keys, version, caller }
event control.progress { url, control, fraction, message }
```

- A card's state is what it saved (section 8); computed() adds values worked out from it, plain JSON, read on demand and after changed().
- A control answers when run resolves; with progress it may report as it goes. run is handed three things: the arguments, the report function, and who asked (the person, an agent, a card or an app), so what it makes can carry their name.
- Cards and apps answer the same calls, through their bridge.
- A control asked for while the page offers none yet (it has loaded, but offers its controls a moment later, as Preview does once its PDF is open) waits for them, up to 15 s; once it offers some, a name it does not offer is not there at once.

#### D.7 The controls descriptor

*Data, section 10.* How a control and its arguments are described: a choice of values, a number with a range, text, a switch, a file; required or optional; a label and a hint.

```
type Arg =
  | { type: "choice", values: string[] }
  | { type: "number", min?: number, max?: number, step?: number }
  | { type: "text", multiline?: boolean }
  | { type: "switch" }
  | { type: "file", accept?: string[] }
  | { type: "list", of: "number" | "text" }
  & { label?: string, hint?: string, required?: boolean, default?: Json }
```

- Six kinds cover the inspector's inputs (a list is typed as values with commas between); each maps to JSON Schema (choice to enum, number to minimum and maximum, file to a URL string) for the API schema and MCP.
- required is true unless said; default fills the inspector's input.

#### D.8 Card history

*API, section 8.* Past versions of a card's code parts (html, css, js, jsx, json and its manifest) and of its state, kept together in one history per card, and the calls that list, read, compare and restore them and undo one agent's turn. Pictures, video, fonts and files the card does not list are not kept.

```
cards/pricing/
  card.json  index.html  style.css  chart.jsx  data.json
                 the code: these files are the truth, agents edit them directly
  state.json     the state, written out to read
  card.loro      one history of both (do not edit)

LoroDoc per card
  "files" : LoroMap  path → LoroText     each listed part in this folder, up to 1 MB
  "state" : LoroMap  key → JSON value    section 8
commit message: { "caller": Caller, "turn": "u9", "time": 1765150300000,
                  "kind": "code" | "state" }

card.history { url, kind?: "code" | "state", limit? }         → Revision[]
card.read    { url, version }                                 → { files, state }
card.diff    { url, version, base? }       → lines per file, keys old → new
card.restore { url, version, include: ("code" | "state")[] }  → { version }
card.label   { url, version, label }       a named version, kept for good
turn.undo    { agent, turn }               canvases and cards together
event card.changed  { url, files, version, caller }   code: the card refreshes (D.9)
event state.changed { url, keys, version, caller }    state: the card hears it
Revision = { version, kind, caller, turn?, time, label?,
             files?: { path, added, removed }[], keys?, started?: "ok" | "failed" }
```

- The files stay the truth for code: an agent writes a part with its own tools, the core sees the file change (B.5), works out which lines differ and commits them under that agent's turn.
- One revision is what one agent changed in one turn, or what a person changed within 60 seconds.
- Restoring the code writes the old parts back to the files as a new change, so the card refreshes; its state stays, and the card says so if the state has keys that code never used.
- Restoring the state is an ordinary state change: the card is told, nothing refreshes.
- turn.undo takes back that turn's code, state and canvas changes together; later work by others is kept, and any clash is listed.
- Looking before restoring: the old version runs in place, straight from the history (#card/pricing?version=…); its state cannot be changed and no file is touched.
- Going back adds a change on top. No version is ever erased, so going back can itself be undone.
- Everything is kept for 90 days, then one version a day and any the person named.
- Not kept: pictures, video, fonts and other assets (a deleted one waits in .zc/trash/ for 30 days), files the card does not list, files outside the deck.
- A duplicated card starts a history of its own, noting where it came from.

#### D.9 Refreshing a card

*Protocol, section 8.* What a card does when something of its own changes: a code part refreshes it with its state as it was, a css part restyles it in place, a state change only tells it. Plus what happens while the person is using the card, and when new code fails to start.

```
what changed                        kept?      what the card does
a code part: html, js, jsx, json    kept       refreshes: starts again, state as it was
a style part: css                   kept       restyles in place; nothing starts again
its manifest, card.json             kept       refreshes
its state                           kept       no refresh: on("state") names the keys
a picture, font or video it lists   not kept   refreshes
an asset it loads, listed or not    not kept   refreshes, 600 ms after the last write
a file it neither lists nor loads   not kept   nothing

a refresh: signal aborts → the module runs again with a new bridge;
           its state is loaded before it runs
```

- State outlives every refresh, so an agent can change a card's code while the person is using it.
- Many files written at once make one refresh, 150 ms after the last write.
- While the person is typing in the card, the refresh waits and a small mark offers it; it happens once they leave the card.
- New code that fails to start: the card shows the error over its last picture, with Go back one version and Tell the agent; the revision is marked failed (D.8).
- A card that never listens for state is refreshed instead when someone else changes its state.
- Two devices changing one file are merged line by line; if the result will not start, it is the failed case above.
- A jsx part is turned into js by the core when served, kept by the hash of its text.
- A module asked for at a version imports the card's other parts at that version: the core writes it into the address of each relative import, as a page keeps a module it loaded for as long as it is open.
- What a card loads is what its HTML and CSS name and what its code asks of `zimmo.file` (a folder asked for stands for all in it); a file it only offers to download is not. A changed asset is asked for at a new address.

#### D.10 Instances

*Data, section 9.* An app or a card opened on something: the instance's URL and window, its own state beside the app's shared state, which app opens which kind of file, and how long an instance's state is kept.

```
// an instance: an app (or a card) and the URL it is opened on
#app/documents                                  opened on nothing: its list of files
#app/documents?open=%23asset/launch/brief.md    on a file of the deck
#app/documents?open=file:///Users/me/todo.md    on a file elsewhere on this device
#app/inspector?open=%23card/pricing             on a card
#app/documents/state/mode?open=file:///Users/me/todo.md     a value of its own state

// the bridge, inside any instance (D.1)
zimmo.self              "#app/documents"        the app, whatever it is opened on
zimmo.instance.url      "#app/documents?open=file:///Users/me/todo.md"
zimmo.instance.open     "file:///Users/me/todo.md"         null when opened on nothing
zimmo.state             the app's own state: every instance shares it (D.4)
zimmo.instance.state    this instance's own: get, set, delete, keys

// which app opens which kind of file
app.json                "opens": [{ "kind": "markdown", "extensions": ["md"] }]
settings                "openWith": { "markdown": "#app/documents" }
call app.openers { url }   → { app: Url, title, chosen: boolean }[]   // "Open with"
call window.open { url: "file:///Users/me/todo.md" }
  → { window, url: "#app/documents?open=file:///Users/me/todo.md" }
```

- What it is opened on is part of the URL, so everything that takes a URL takes an instance: window.open, a link, the launcher, an item on a canvas, state.read, control.run.
- One window per URL per desktop, as before (C.5). So there is one window per document, opening it again brings it forward, and two files are two URLs, two windows and two pages of the app.
- The URL after ?open= comes last, with #, ?, & and % in it written as %XX. Opened on nothing there is no ?open, and the instance is the app itself.
- State has two saved homes, the app's own and each instance's own, kept under the URL opened on. D.12 says exactly where each value lives, how it is reached and heard, and when an instance's is dropped.
- A window's title is the instance's exposed title (D.6), beside the app's name and icon.
- A page showing an instance hears on("open") when what it is opened on changes: a file written by another page, an agent or another program. It is told the new version and who made it, and reads what it needs again.
- Opening a URL that names a file (an #asset/ or a file:/// one): the core finds the file's kind by its ending from the apps' opens, takes the app Settings names for that kind, else the first app that opens it, and opens that app on the file. A kind no app opens is shown as it was before, or said to have no app.
- A card is opened on something the same way (#card/chart?open=…). Placements of it opened on different things are different instances, each with its own state; two placements opened on the same thing still share everything.
- file.read, file.write and file.list take file:/// URLs as well as the deck's own: anywhere on this device, with no sandbox (principle 2). A file outside the deck is never copied in and never synced.
- The Inspector opens on the card or app it shows, and History on what it lists, so each has a window per subject.
- Open here: an app asks to be opened on another URL, or on nothing, where it is, by an event on its iframe element (`zimmo-open-here`, with `{ open }`; shared/app.ts openHere). It bubbles to what holds the app. On a canvas, the stage sets the item's url to the new instance, one change the person can undo. In a window, the window is opened again on the new instance at the same place and size, and the old one closes. A page in a plain browser tab is held by nothing, and does what the app says instead: Preview opens a window, Documents opens the file in the page. Preview's library and Documents' list of files both open what is picked this way, and nothing else does.

#### D.11 Documents

*API, section 9.* A file opened as a document: its text in a history the page and the core share, every keystroke written to the file, a write from outside taken in as edits to review, accept and reject, versions. And the page it is typed into.

```
// calls, as built
document.open    { url }   → { url, path, title, readOnly, content, hash }   // then the file is watched
document.sync    { url, update?, version }   → { pieces: { update, by? }[], version, hash, readOnly, gone }
                           // update, version: base64 of a Loro update and of the page's version vector;
                           // each piece one change in order, by set for a write from outside (to review)
document.write   { url, content }   → { hash }       // whole words in as the caller; an agent's marked
document.read    { url, version? , hash? }   → { content, hash, by, readOnly } | { same: true }
document.history { url }   → { version, time, caller, why, added, removed }[]
document.restore { url, version }   → { version }    // person, app only
document.settle  { url, agent, accept }   → { told }  // person, app only
// designed, not built: event document.review, event document.reviewed, and the binary frames
// ← binary: [1 byte kind][2 bytes length][the file's URL][Loro update bytes]   (document.sync instead)
ReviewEdit = { id, caller, turn?, time, start, end,     // where it is, in characters
               added: string, removed: string }         // words put in, words taken out

// kept by the core for each file, in the deck
.zc/documents/<id>/doc.json    { url, path, opened, hash }     // id: a hash of the path
.zc/documents/<id>/text.loro   the text's history the pages share (zimmo_history::TextHistory)
.zc/documents/<id>/versions/<n>.md, texts.json   the versions, with when, by whom and why

// told to the agent whose edits were settled, gathered over 3 s
"The person went through your edits to todo.md: accepted 2, rejected 1."
```

- The text lives in a Loro history that the core and every page of the document hold: one LoroText, "text" (zimmo_history::TextHistory, `text.loro`). The page (CodeMirror 6 over a replica in Loro's JavaScript build, shared-text.ts) puts each change the person makes into its replica as the smallest change from what it held, and sends what the core lacks with document.sync, 40 ms after typing and every 400 ms; the core merges it and writes the file from the merged text at once. Two pages typing in one document merge. What a page lacks comes back as pieces in the order they happened: another page's typing, merged into the page quietly; a write from outside, marked with its writer and laid over the page as edits to review.
- The file is the truth, and the app never reformats it. The page edits the markdown's own characters; what is drawn is laid over them: marks folded away except round the caret, headings sized, pictures, tables and maths drawn in place.
- A write to the file that the core did not make is noticed by the watcher and taken into the history as one change with who made it: the agent whose runtime said it wrote the file (B.5), else another program. The page compares the text before and after it line by line, and each run of changed lines, narrowed to the whole words that changed (a mark of punctuation counting as a word of its own), is a ReviewEdit (outside.ts). An outside piece keeps its writer for the pages open when it came, and for the first page to get it when none was (a change made while the document was closed); a page opened later gets it as part of the text, already reviewed.
- Turning a piece editable moves nothing down the page. With the caret in a picture, an equation, a table, a heading, a list item, a quote or code, the content is exactly as tall as it was and the point pressed is still over the piece pressed. With the caret in bold, italic, code or struck words their marks show in place, so that paragraph alone may wrap again, by one line at most.
- By kind. Bold, italic, inline code, strike: the marks show in place, in a quiet colour. A heading: its # marks hang in the left margin. A list item, a task, a quote: the mark takes the slot its bullet, box or bar had. A picture, an equation (in a line or on a line of its own), a footnote: it stays drawn, and its markdown shows in a strip that floats just under it, over the text below and out of the flow, or just above it when there is no room under it in the window; what is drawn follows the typing; Escape, Enter or leaving closes the strip. A link: its words are typed in place, and the strip holds its address alone. A table stays a table: a press puts the caret in the cell pressed, Tab goes to the next cell, Enter to the row below (on the last row it leaves the table), Command Enter adds a row under the caret's, a typed pipe is written as \| so the cell stays one cell, and its pipes never show. Code: its fence lines keep their height, showing the fence or the language's name.
- Entering is one press on the piece, or the caret walked into it with the arrow keys: left and right enter any piece, up and down enter one that has a line to itself. It opens with the caret at about the place pressed (across an equation, by how far along it the press was). Nothing drawn is ever replaced by its source in formatted mode; the plain markdown switch is where the whole file shows as written.
- A press never changes the text. Between two blocks, in a margin or under the last line, it puts the caret at the nearest place the text already has; no line and no paragraph is made by pressing. Only keys, a paste, a drop of words and a tick on a task change the file.
- A ReviewEdit's place is kept in the page's editor and mapped through every change, so it stays on its words while the text round it changes. Edits still waiting when every page of the document closes are not kept: their words stay in the text, as accepted (the design kept them as cursors in the history).
- Accept forgets the edit. Reject puts the removed words back and takes the added ones out, as one ordinary change by the person. Typing inside an edit's added words accepts it; an edit that only took words out is accepted by typing at its place; typing at an edit's edge leaves it waiting. The keys: Command Enter accepts the edit the caret is in, Command Backspace rejects it, Option ] and Option [ step to the next and the one before. Only the person, or the app at the person's press, may settle: an agent cannot accept its own edits.
- The agent is told once its edits in that file have stood settled for three seconds (document.settle, gathered by agent and file); edits still waiting are not reported.
- A version is kept when typing pauses for a second, and on both sides of every write from outside or version put back, as text (`versions/<n>.md`, with when, by whom and why in `texts.json`). The sidebar's Versions tab lists them with words added and taken out, shows one, and puts it back as one change by the person; document.restore does the same for an agent or the History app. Edits still waiting that the version put back covers are rejected, and their agent is told; the rest stay waiting.
- The file is watched from its first open until the core stops, wherever it is. One changed while the core was not looking is taken in when its history is next read, as a change by whoever wrote it, which the first page to open it shows as edits to review.
- A file over 8 MB, or not text, is not opened as a document. One that cannot be written opens read only.
- Exposed (D.6), through zimmo.expose, for the composer's agent with the window in front and for any agent by exposure.read: the title, the path, the outline (each heading's level and words), the words selected (up to 4,000 characters), how many edits wait, whether it is read only, and how many words it has. Controls, by control.run: go_to { heading } goes to the first heading starting with those words and answers it; find { words } opens the find bar on the words, selects the next match and answers how many there are.
- The app's own state, shared by its windows: which of the sidebar's tabs shows, how wide it is, and formatted or plain markdown. Whether the sidebar is folded is each document's own (its instance's state): folded for a file dropped or followed from a link, open for one picked in the list, which sets it before it opens the file there. The places it lists (folders of this device the person added) are a setting, shared with every app that opens files (3.13, D.13). Designed and not built: the page's width and type size, recent documents from state.instances, and where the caret and scroll were left.
- Where the code is: crates/zimmo-history/src/text.rs (the text history); crates/zimmo-core/src/documents.rs (the calls, the versions, the watching of the files, telling agents); src/apps/documents/ is main.ts (the window), files.ts (places and paths), shared-text.ts (the page's Loro replica), outside.ts (writes from outside as edits), panel.ts (outline and versions), find.ts (find and replace), and editor/ (editor.js, marks.js for what is folded and drawn, strip.js, review.js, carried from the mockup).

#### D.12 Instance state

*Data, section 9.* Where each value of an app or card opened on several things lives: the app's own state, each instance's own, or one page's memory. How the two saved ones are kept on disk, reached by the calls, heard in the page, shown, undone, told to an agent, and dropped.

```
// three places a value can live, for an app or a card opened on things
                    shared by                   saved   in Documents, for example
zimmo.state         every instance of the app   yes     type size, places, recents
zimmo.instance      one instance: the app on    yes     formatted or plain, the
  .state              one thing, wherever shown         heading read, where it was left
the page's memory   one open page               no      the caret as it moves

// on disk: one history for each app or card, as before, now with its instances
.zc/apps/documents.loro             (for a card: cards/<name>/card.loro)
  "state"      map  key → value                           the app's own
  "instances"  map  <URL opened on> → { "state": map key → value, "used": time }
.zc/apps/documents.state.json       both, written out to read

// the calls: the URL says whose state it is
state.read      { url: "#app/documents" }                        → the app's own
state.read      { url: "#app/documents?open=file:///Users/me/todo.md" }  → that one's
state.set       { url, key, value, quiet? }   state.delete { url, key }  // either URL
state.instances { url: "#app/documents" }  → { open: Url, used: time, shown: boolean }[]
state.forget    { url: "#app/documents?open=…" }        // drops one instance's state
event state.changed { url, keys, version, caller }      // url: the app's, or one's

// in the page
zimmo.state.set("typeSize", 18)            every open page of the app hears on("state")
zimmo.instance.state.set("mode", "plain")  pages showing this one hear on("instance")
```

- An instance is the app and the URL it is opened on, and nothing else. Its window on another desktop, its placement on a canvas and the same file opened on another device are one instance, with one state. Two windows of one app on two files are two instances, and share only the app's own state.
- Which place a value belongs in: what the person set for the whole app (a preference) goes in zimmo.state; what they set for this one thing goes in zimmo.instance.state; what only this page needs while it is open stays in the page. A value never lives in two places.
- Both saved homes follow D.4: they are for what matters, shown at once, saved within 100 ms, merged key by key when two changes meet, exposed, and kept in the history. What changes all the time (the caret) is not written as it changes: the page keeps it, and writes where it was left once, when it sleeps or closes. That write is quiet (quiet: true): saved, kept in history and heard by other pages, but told to no agent, since the person chose nothing.
- A change to the app's state reaches every open page of the app, whatever each is opened on, as on("state"). A change to an instance's state reaches only the pages showing that instance, as on("instance"). The page that made the change is not told of it.
- Opened on nothing, there is no instance: zimmo.instance.open is null and zimmo.instance.state is zimmo.state itself. So #app/documents names one thing, the app's own state, and an app or card never opened on anything works as it always did.
- Exposed (D.6): each page exposes under its instance's URL, so computed values and controls belong to the instance. The Inspector opened on an instance shows two groups, this instance's state and the app's own. A value's URL says which: #app/documents/state/typeSize, or #app/documents/state/mode?open=<URL>.
- An agent asked about a window is given both: the instance's state with its computed values, and the app's own under "app". state.read of the app's URL never includes its instances; state.instances lists them, each with whether it is shown now.
- History: every set is one change in the app's history, and says the instance when it has one. The History app shows which; restore takes either URL (the app's own state, or one instance's); undoing an agent's turn takes back its sets in both homes.
- Told to the agent (D.4): a change the person makes in either home is told to the app's last editor, in one message gathered over 3 s that names the instance: "The person changed Documents on todo.md: mode formatted → plain."
- Kept and dropped: an instance's state stays when its window closes, so the thing opens as it was left. It is dropped 90 days after the instance was last shown, when state.forget is called, or 30 days after what it was opened on is found gone. A moved or renamed file carries its state to the new URL (.zc/moves.json).
- Limits: 1 MB of JSON for the app's own state, 64 KB for each instance.
- Nothing of an instance is kept per window or per device. A window's place and size are the workspace's (C.4), and are not state.

#### D.13 Preview

*API, section 9.* A PDF opened in Preview: what a mark is, where marks, form values and page turns are kept, the file as it is written for any reader, the calls, what an agent can ask of an open PDF, and how it uses instances and state.

```
// an instance like any other (D.10)
#app/preview?open=%23asset/launch/contract.pdf
app.json   "opens": [{ "kind": "pdf", "extensions": ["pdf"] }]

// what is put on a PDF
Mark = { id, page, kind, color, width?, comment?, caller, time,
         rects?,      // marks on words: the boxes of the words, in the page's points
         points?,     // a pen's strokes
         box?,        // a shape, typed words, a note, a signature
         text?, from? }           // from: the PDF's own annotation this one replaced
kind = "highlight" | "underline" | "strike" | "pen" | "box" | "oval" | "line" | "arrow"
     | "text" | "note" | "signature"

// kept by the core for each PDF, beside a document's (D.11)
.zc/documents/<id>/doc.loro    marks, fields (form values), turns (by page), gone
.zc/documents/<id>/base.pdf    the PDF as it came

// the file on disk, for any reader
<the PDF as it came>
%ZIMMO-MARKS 1 <where the original ends> <the whole file's length> <the state, packed>
<one PDF update: each mark an annotation with its picture, field values, /Rotate>

// calls
pdf.open    { url }  → { title, pages, readOnly, locked, version, base: Url }
                        // then the page watches the file's URL for its marks (A.4)
pdf.change  { url, marks?, fields?, turns?, gone? }      // what to set or take away
pdf.unlock  { url, password }
pdf.rebase  { url, bytes }     // the page rewrote the pages; the old file is a version
pdf.extract { url, pages: number[], newUrl }  → { url }
pdf.versions { url } → { version, time, caller }[]      pdf.restore { url, version }

// what an agent can ask of an open PDF: its controls (D.6), by control.run
info   text { page | from, to }   find { query }   marks   fields   go_to { page }
mark_text { page, text, kind?, color?, comment? }      note { page, text, x?, y? }
write { page, text, x, y, width?, size? }   fill { field, value }   remove_mark { id }
turn { pages, by }   remove_pages { pages }   move_pages { pages, before }
add_blank_page { before }
```

- The PDF is kept as it came. What is put on it is added as one update at the end of the file, so nothing above it changes: a signature the PDF carries stays valid, and every other reader shows the marks, since each is a real annotation with its own picture.
- The line before the update holds the exact state the file was written from. So a file written here and read again is no change, and a copy made elsewhere keeps its marks as marks. A file whose length no longer matches the line was changed by another program: it is then the PDF as it came, and what was added before is part of it.
- Marks, form values and turns live in a Loro history the core keeps for the file. The page does not hold a copy: it sends each change with pdf.change, the core merges it key by key and writes the file within 300 ms, and every page showing that PDF hears on("open") at once and reads it again. So two pages, or the person and an agent, marking one PDF see each other without waiting.
- Changing pages (remove, move, add, take out) rewrites the PDF. The page does it, with pdf-lib, and hands the core the new bytes; the old file is kept as a version first. A mark names its page by the page's own number inside the PDF, so it stays on its page when pages move. This is the one case where the PDF as it came is changed: a signature the PDF carried no longer holds, and Preview says so and asks before the first page change to a signed PDF.
- An annotation the PDF came with is drawn by pdf.js. A press on one picks it up: it is taken away and a mark like it put in its place in one change, so it can be moved, recoloured and removed as any mark.
- Marks are picked up as items on a canvas are (C.8): what a press would take lights up, a press selects and the same press moves, and the selection has the canvas's handles. A mark on words (highlight, underline, strike) is selected, recoloured, given a comment and removed, but not moved or resized: it belongs to its words. A note moves and does not resize.
- After a shape, typed words or a note is made, the tool in hand is select again and the new mark is selected. The pen and the marks on words stay in hand until Escape or another tool.
- A tool's colour and width are remembered when a mark is made with it, or when they are chosen with the tool in hand. Recolouring a mark that exists is not a use of the tool.
- Who made a mark is kept. An agent's marks show its colour in the list, one press removes all of one agent's, and undoing its turn takes them back. They are not reviewed one by one as a document's edits are: a mark changes none of the PDF's own content.
- In the controls a page is counted as the pages now stand, 1 for the first; marks answers each mark with both that and the page's own number inside the PDF.
- A form value is written into the update with NeedAppearances set, so each reader draws it in its own way.
- A mark's boxes and points, and the x and y an agent gives to write and note, are in the page's own points, counted from the top left corner of its crop box with y going down, as a screen and the canvas count. The core turns them into the PDF's own, from the bottom left, when it writes the file.
- An agent's change to the pages of a signed PDF puts the question to the person, and waits for the answer.
- An agent marks a passage by quoting its words (mark_text), never by coordinates. control.run on a PDF that has no window opens its window behind the others first, since the controls run in the page.
- The signature is the person's. The core keeps it in the app's own folder under .zc/apps/preview/, never in state, never exposed, and no control places it.
- State (D.12). The app's own: the colour and width last used with each tool. An instance's own: the page and zoom it was left at, the side panel. The page's memory: the tool in hand, what is selected. The marks are none of these: they are part of the PDF.
- A locked PDF: Preview hands the core the password that opened it. The core keeps it in .zc/, never in the file, its state or its history, and writes the update enciphered with the PDF's own key. Until a locked PDF has been opened here nothing is added to it.
- A PDF that cannot be written keeps its marks in its history and shows them here; other readers do not see them, and Preview says so.
- Typed words are written in Helvetica when they are Western, and in a font readers stand in for themselves when they are Chinese, Japanese or Korean.
- Pages are drawn by pdf.js in the app's page, only those near the window, at the zoom times how large the app is shown (view.scale, D.1) times the screen's pixel density, so a PDF on a canvas zoomed in stays sharp; no page holds more than 16 million pixels. In ZimmoOS a 43 MB PDF showed its first page in 365 ms, and a mark took 40 to 100 ms.
- On a canvas: a PDF dropped or inserted on a canvas is placed as pen's `browser` item on `#app/preview?open=<URL>`, 560 by 760, live: the page there is an instance like a window's, hears a change to the file at once (open.changed) and takes control.run like one. A file whose kind no app opens stays a link chip. Several files dropped at once stand side by side.
- The library opens a PDF picked in it where it is (open here, D.10): on a canvas its item's url becomes `#app/preview?open=<URL>`, in a window the window does; Open another PDF, in the ⋯ menu, opens it on nothing again in the same place. In a plain browser tab a PDF picked opens a window.
- The places the library lists are settings.filesystem: file:/// URLs of folders added in Settings, under Places (3.13), each checked to be readable when added, shared with Documents.
- Where the code goes: crates/zimmo-core/src/pdf.rs holds the file's form (reading the line back, writing the update, with lopdf) and the calls; documents.rs shares the history for each file and its watching; src/apps/preview/ is engine.ts, view.ts, model.ts, marks.ts, links.ts, pages.ts, adding.ts (another PDF's pages), find.ts, side.ts, controls.ts, library.ts and main.ts, carried from ZimmoOS's Preview.

#### D.14 Building an app

*API, section 9.* How an app's code reaches the browser: as written, compiled as it is served, or built by a command of its own; the kit every app may import; what app.json says; what the person and agents see while it builds.

```
// 1. compiled when served: no step to run
apps/notes/index.html            <script type="module" src="main.ts"></script>
apps/notes/main.ts               import { start, h, icon, askFirst } from "zimmo/kit";
GET /app/notes/main.ts           -> JavaScript: types taken out, JSX made calls on the kit's h

// 2. the kit, served to every app
/zimmo/kit.js                    start, h, icon, askFirst, notice, button, choice, rows, ...
/zimmo/kit.css                   tokens, the kit's z- controls, the apps' a- frame
import map in every app page     "zimmo/kit", and the cards' names (d3, three, gsap, chart.js)

// 3. a build command, for an app with its own toolchain
app.json  "build": { "run": "npm run build", "out": "dist", "watch": ["src", "package.json"] }
          "serve": "dist"        // a server app: the core serves these files itself

App.status  += "building" | "ready" | "failed"     App.built?: number   App.error?: string
app.build { app } -> { ok, error? }                // build now
```

- Compiled when served: a file ending .ts, .tsx or .jsx that the core serves, from a static app, a server app's serve folder or a card, comes back as JavaScript, compiled once per version of the file (by its hash) and kept in memory. Types are taken out and nothing is checked; JSX becomes calls on the kit's h unless the file brings its own. Imports name their files whole (./util.ts). A file that does not compile comes back as a module that throws, naming the file, the line and why, so the error shows where it loads.
- The import map: every HTML page the core serves for an app starts with one import map, so a bare name works in any module, compiled or not: zimmo/kit, and the names cards import (d3, three, three/addons/, gsap, chart.js).
- The kit: what the built-in apps share (src/apps/shared), built with the page into /zimmo/kit.js and /zimmo/kit.css. start(name) waits for the bridge, keeps data-theme in step and gives the page the app's colour or the person's accent, as a built-in app's; icon takes a lucide icon by name; askFirst asks in the app's own page. A deck app links kit.css and imports the module instead of copying either; what the kit exports is listed in the bridge schema, each with a since, and an export that changes takes a new name.
- A build command: run after install, before the app is first served or started, and again when a file under watch changes (the app's folder less out and node_modules, when watch is left out), 300 ms after the last change; one build at a time for each app, a change during a build runs it once more after. Its output goes to the app's log.
- While it builds, app.list says building; when it fails, failed with the last lines of its log, and the last good output stays served, the window showing the error over it with Build again. A server app is started after its first good build and restarted after each later one; a failed build leaves the running process alone.
- serve names a server app's folder of page files. The core serves a file that is there itself, compiling and adding the import map as for a static app; every other request (its API, its WebSocket) goes to the process, so the page shows while the process starts. Without serve, every request goes to the process, as before.
- The sandbox (3.23): a build command runs on the server like install and start, so it is part of what the person allows, and a change to it asks again.
- A failed build is told once to the agent that last wrote the app's files, as a card's failed refresh is (D.9).

#### D.15 Apps in git

*Protocol, section 9.* How an app's code is versioned and reaches the person's other machines and other people: each app is a git repository, GitHub carries it, and the deck syncs only which commit to run.

```
// the pin, apps.json at the deck's root: a history, synced like any other (B.7)
{ "notes": { "repo": "github.com/you/zimmo-notes",                       // where it is fetched from
             "commit": "9f2c41d0a7b3e85c6f1d2a4b7c9e0f3a5d6b8c1e",          // the whole 40 characters, always
             "follows": "main",                                             // the branch updates are looked for on
             "from": "mine" } }                                             // mine | theirs

// app.json gains
"data": ["data", "library.sqlite"]     // paths that are the app's data: never in git, synced as files (B.7)

// the calls
call app.add      { repo, commit?, name?, mine? }   → { app }   // the person only; someone else's unless mine
call app.publish  { app, repo, private? }    → { repo }     // push it to a repository that is there; the person only
call app.update   { app, commit? }           → { commit }   // move the pin; to the newest of follows when left out
call app.versions { app, limit? }            → [{ commit, time, by, message, pinned }]
call app.restore  { app, commit }            → { commit }   // a new commit that puts that one's files back
```

- **Each app is a repository of its own**, `apps/<name>/` with its own `.git`, made when the app is made. The core commits after every agent's turn that changed the app's files, with the turn's task as the message and the agent as the author, and once a minute for the person's own edits; undoing a turn (D.8) is a commit that reverts it. An app's code so has a history, read with `app.versions` and shown in History.
- **Not through the cloud.** Code, its history and what it depends on never go through sync. The deck syncs the pin; each machine, seeing a pin it does not hold, fetches exactly that commit, installs, builds (D.14) and only then swaps the running app for the new one, so a machine never runs half of a change. A commit that cannot be fetched or built leaves the last good one running and says so in the app's status.
- **The person's own apps** are private repositories on their GitHub account, one an app, made by `app.publish` (the first one asks; a switch in Settings makes the rest without asking). The core pushes after each commit and then moves the pin, so the pin never names a commit GitHub does not have. Before each push the files about to leave are checked for keys and passwords; one found stops the push and tells the person where.
- **What is the app's data stays out of git**: the paths `data` names in app.json are ignored by its repository and synced as files of the deck (B.7), so the person's notes or library follow them while the code follows the pin. `node_modules` and builds are in neither.
- **Changed on two machines**, an app merges as git merges: the second machine to push fetches, merges and pushes again. A merge git cannot make is kept as a branch, the pin stays on the first, and the person gets a notification to review (B.9) naming both.
- **Someone else's app** (`from: theirs`) is added by its repository and commit, from a link, a shared canvas (B.10) or `zc apps add <git url>` (D.5). Adding asks first, showing the repository, the commit and the commands it would run; it is installed at that commit and stays there. A newer commit on the branch it follows is offered, never taken by itself, and what an update would run that the last did not is shown before it is taken.
- **Signing in to GitHub** is once per machine, by a code typed at github.com, as an app limited to the repositories the person picks or the ones it makes. The token is kept with the machine's other keys and never synced. Git itself must be on the machine; an app works without GitHub, as a repository on this machine only, and says it is not on GitHub.
- **An app made before this** becomes a repository at its first change after the core is updated: one commit of what is there.

Built in this order: 1 a repository per app and a commit per turn; 2 the pin and following it; 3 GitHub: signing in, publishing, pushing; 4 other people's apps.

As built on 2026-12-14: steps 1, 2 and 4, and of step 3 the pushing. The machine's own git does the work, so whatever lets the person's git reach a repository lets the core reach it; signing in to GitHub from ZimmoCanvas and making the repository there are to build, and `app.publish` is given the address of a repository that exists. Also to build: undoing a turn as a commit that reverts it, an app's versions shown in History. Someone else's app is added by the person alone and runs no command until the person allows exactly the commands it names; the sheet that shows its repository, commit and commands before it is added is to build.

#### D.16 Layers

*API, section 9.* An app's see-through page in front of the canvas and its windows: what app.json says, what the page gives it, how it says where it is solid, what is in front, and the person's switch.

```
app.json   "layer": "layer.html"          // one of the app's own pages

// the page mounts it at /app/<name>/layer.html, as large as the screen, see-through
interface Layer {
  solid(boxes: SolidBox[]): void         // where it shows and takes the pointer
  cover(on: boolean): void               // in front of the page's floating controls too
}
interface SolidBox { x: number; y: number; width: number; height: number; radius?: number }
interface Desk {
  canvas: string                         // the canvas in front, by name; "home" on Home
  camera: { x: number; y: number; zoom: number } | null   // null where no canvas is drawn
  selection: string[]                    // ids selected on it
  window: Url | null                     // the window in front; null while the canvas is
}
zimmo.layer?.solid([...])                // only an app's layer has zimmo.layer
zimmo.desk                               // every card and app; kept current
zimmo.on("desk", (desk) => ...)          // at most once a frame

// zimmo/kit
keepSolid(zimmo, root?) -> { again(), stop() }     // every [data-solid] element is a box

settings   "layers": { "notes": true, "agents": false }     // the person's switches (3.13)
```

- **A second page of the app, not its window.** It shares the app's state and its bridge is the app's (`self` is `#app/<name>`), so the layer and the window tell each other things through state. What a layer exposes is the page's alone to run: the core goes on hearing of the app's window only.
- **Solid boxes.** The layer is kept to the boxes it names, each with its rounded corners: outside them no press is taken and nothing of it is to be drawn (any other app's layer, and every layer on a touch screen, is cut to them with a CSS clip path; ZimmoCanvas's own, under a mouse, is handed the pointer over them instead, as a cut is drawn again at every move), so the canvas and the windows under it are worked on as if it were not there. With no boxes it shows nothing. At most 64 boxes; the page rounds them to a tenth of a pixel and drops what has no size.
- **keepSolid** does the naming: every element under the root marked `data-solid` is a box, with its own corner radius, and `data-solid="16"` grows it by that many pixels for its shadow. It measures again when the page changes, scrolls, resizes or animates, and tells the page only when the boxes differ.
- **cover** puts the layer in front of the page's own floating controls for as long as it is on: for a sheet that fills a small screen, which those controls would otherwise lie across.
- **Where it draws**: over the canvas and the windows, under the floating controls and their menus (3.1). A window filling the screen hides every layer. A blur through the layer does not reach what is behind another page, so a layer's panels are drawn nearly opaque.
- **The desk** is what is in front of the person: with it a layer stands things beside canvas items (a canvas point p is on the screen at (p - camera) * zoom) and an app knows what a message would be about. It is on every bridge; in a tab of the app's own, `camera` is null.
- **Keys.** While the keys are in a layer, the few that work from anywhere still reach the page when the layer took none of them: open anything (⌘K), the chat (⌘J), Escape, and "/" outside a field.
- **Who may.** A layer shows when the person's switch for the app says so (3.13); with no switch yet, an app of ZimmoCanvas's own shows and any other does not. At most four layers show at once, ZimmoCanvas's own first. The rules are in `rules/layers.json`; the core keeps only the switches.
- **In a shared canvas** (B.10) and in the cloud's viewer (C.9) there are no apps, so there are no layers.

#### D.17 The agent kit

*API, sections 9 and 11.* `zimmo/agents`: everything an app needs to work with the deck's agents, served to every app as /zimmo/agents.js with its styles at /zimmo/agents.css, and named in every app page's import map beside zimmo/kit (D.14). ZimmoCanvas's own Agents app and its layer are made of it and of nothing else; no other app ZimmoCanvas brings holds a chat (3.5).

```
import { agentsOf, chat } from "zimmo/agents"

// what it knows, kept live
agentsOf(zimmo) -> Agents        all(), get(id), story(id), title(url), on(fn), ready
talkWith(zimmo, id, agents) -> Talk    the conversation as rows, busy(), send(), stop(), answer(), the queue,
                                       unread() and recall(steer): words added to a turn and not read yet
ringOf(agent, story, read?) -> Ring    none | planning | working | asking | stopped | failed | finished
ringWords, progressOf, statusWord, waitingAsk, canSteer, idOf, urlOf

// what it draws
agentFace(agent, ring, size)     a face with the line and the dot that say how its task stands
peek(agent, story, ring, ask, does)
composer(zimmo, agents, options) what it is about, the field, attachments, model, usage, send
aboutDesk(zimmo, agents)         what a message is about from what is in front (D.16)
conversation(zimmo, agents, talk, options)
taskStory, stepsBar, stepLine    a task told step by step
chat(zimmo, agents, options)     the whole chat: head, Chat and Progress tabs, composer
```

- **Three layers, each usable alone.** What it knows is kept live from the core's events (`zimmo.hear`, D.1), read again only as a safeguard; what it does is one call each (send with what the message is about, stop, answer, the queue); what it draws are the Agents app's own parts. An app may take the whole chat, or only a face, or only the facts and draw its own.
- **One agent has one conversation.** A composer in any app writes to it; a message carries the app it came from, and the conversation says so under words said elsewhere.
- **The person's hand.** What the person does in an app's composer counts as the person's own: words typed there steer a running turn (3.22), and the card of an assistant's plan is sent or dropped from there, and an agent forked (`assistant.send`, `assistant.drop` and `agent.fork` take an app; a card may not). A message an app sends with no person behind it leaves `when` out and queues.
- **A composer's options** say what makes it this app's: what a message is about (`about`, `selection`), words the person marked (`marked`, which show as a chip and go under the message as a quote), whether the person may change agent in place (`choose`), and where attachments are kept (`project`). `usage` and `accounts` are its ways to Settings: what agents used, and who pays. A chat given `minimize` has a button for it, and the app keeps the chat to put back as it is; `menu` adds to its menu.
- **It looks like the app it is in**: its styles use the kit's tokens, so the person's accent, light and dark, and a narrow window all hold. It brings no framework: plain elements, as the built-in apps are.
- **What it exports is listed** in api/bridge.schema.json with the version each came in, and the generator fails when the list and the module differ (as for zimmo/kit). An export that must change takes a new name, so an app written against an old one keeps working.
- The figures the faces, the ring, the peek and the chat are drawn to are in `rules/agents.json`.

### E. Agents

#### E.1 Agent records

*Data, section 11.* An agent (id, name, face, runtime, model, account, brief), its conversations, turns, and the events of a turn (messages, tool calls, results, asks, files changed).

```
agents/<id>/agent.json
{ "id": "7f3c…", "name": "Ada", "face": { "svg": "…" },
  "runtime": "claude", "model": "claude-opus-5-5", "account": "max-1",
  "brief": "Pricing and launch pages", "created": 1765150000000,
  "permission": "ask",        // ask | edit | auto
  "role": null }               // or { "narrates": "deck" } for the narrator
agents/<id>/conversations/<conversation>.jsonl, one event per line
{ "seq": 42, "turn": "u9", "time": 1765150300000,
  "kind": "message" | "tool.call" | "tool.result" | "ask" | "answer"
        | "file.changed" | "usage" | "status",
  "author": "agent" | "person", "data": { … } }
```

- A turn starts with { kind: "status", data: { turn, subject, selection } } and ends with usage.
- Kept until reset; reset deletes conversations and the runtime's session, keeps agent.json; delete removes the folder, and history keeps the name it had.

#### E.2 The runtime contract

*Protocol, section 11.* Everything a runtime (Claude, Codex, Gemini, OpenCode, the echo stand-in) must and may do to run ZimmoCanvas agents, so a new one is added by writing one adapter against this section and passing its checks, with no change to the core or the page. What the core does for every runtime, and what a runtime may add, is E.8.

**Where an adapter lives.** All runtimes share one sidecar program, `src/sidecar/main.ts`, run by Node; each runtime is a module in a folder of its own beside it (`claude/`, `codex/`, `opencode/`, `pi/`, `acp/`; the stand-in is `echo.ts`), written against `contract.ts` and listed in `runtimes.ts`:

```
export const <name>Module: RuntimeModule = {           // listed in src/sidecar/runtimes.ts
  id, title,
  install?: { npm: ["@openai/codex"], bin?: "codex" },  // ZimmoCanvas installs it for itself (below)
  selfInstall?: { installed(), install(say) },          // or installs it some other way: a signed download
  listed(): Promise<Descriptor>,                        // can it run here, its models, its can; installs nothing
  make(wire: Wire): Runtime,                            // one agent's runtime
}

interface Wire    { say(line): void; ask(turn, question, choices, detail?): { id, answer: Promise<value>, withdraw() } }
interface Runtime { start(options); turn(turn, message, context); stop();                       // required
                    steer?(turn, message, context, steer); unsteer?(steer) -> given back;       // optional, by can (E.8)
                    set?(changes); rewind?(toTurn, marks);
                    fork?(fromTurn, agent, marks); context?(ask); close() }
```

The sidecar's own code turns lines into those calls and back, keeps one line at a time in order, lets `answer`, `stop`, `steer`, `unsteer` and `context` through ahead of a running turn, and answers an optional message the runtime lacks with a refusal, so an adapter only writes what its runtime does.

**Four ways the sidecar is run**, each `node main.ts <mode>`:

- `list`: prints `[Descriptor]` for every runtime and ends. Run by the core at start and when asked (runtime.list, kept a minute). A Descriptor is `{ runtime, title, ready, why?, models: [{ id, title, effort? }], can, auth?, process?, install? }`: whether it can run on this server now (a runtime ZimmoCanvas installs for itself counts as ready before it is installed), why not in words a person can act on, the models it offers without asking an account, what it can do (E.8), how it is paid for (`auth: { key, keyTitle, login, folderEnv }`: the environment variable an API key goes in, what to call such a key, the sign-ins it offers as `[{ method, title, sub }]`, and the variables set to a signed-in account's folder), and for one ZimmoCanvas installs, `install: { managed, installed, versions }`. runtime.list adds `accounts`, the person's accounts for it.
- `limits <runtime>`: prints the `limits` line for the account in its environment and ends, asked of the runtime itself with no turn and no cost (Claude: a session never sent a prompt, asked for its usage, a question its SDK marks as experimental; Codex: its app-server's account/rateLimits/read). Only for a runtime whose module has `limits`; its Descriptor then says `limits: "asked"`.
- `models <runtime>`: prints the `models` line for the account in its environment and ends, asked of the runtime itself with no turn and no cost (Codex: its app-server's model/list; Claude: a session never sent a prompt, asked supportedModels; an ACP agent such as Antigravity: started on its own and asked for a new session, whose answer lists them, no prompt sent; Pi: its model registry, an account's key laid over its own provider; OpenCode: its server started on its own, asked GET /api/model, and ended). The core runs it with an account's variables, as for its agents, the first time models.list is asked for an account whose list it does not know, so the model menu is the account's own before any agent has run on it (a Codex subscription lists nine models where the placeholder had two). Each account's list, whether asked so or said by a session, is kept across starts and replaced when a session says it again. A runtime that cannot say (no `models` in its module) keeps its Descriptor's list.
- `install <runtime>`: installs a runtime ZimmoCanvas keeps for itself, or brings it up to date, and prints `{ type: "installing" }` then `{ type: "installed", versions }` or `{ type: "failed", message }`.
- `<runtime>`: one agent's runtime, one process per agent, speaking JSON lines on stdin and stdout until stdin closes. Started by the core at the agent's first message and after a restart; ended when the agent is deleted, reset, or its settings need a new start.
- `<runtime> --shared`: for a runtime whose Descriptor says `process: "shared"` (its module's `shared`; Claude, Codex, OpenCode, Pi, and echo, so the checks exercise it), one process runs every agent of that runtime paid by one account under one set of sandbox rules, so they share one environment and one confinement. Every line each way carries `"for": <agent>` (apart from a line's own `agent`, which `fork` and `forked` use for the new agent); a `start` adds an agent; `{ "type": "end", "for" }` ends one agent, whose tools key is revoked; the process ends when its last agent ends. The module's `make` is called once per agent in the process and shares what is costly among them: one Codex app-server for all their threads, one OpenCode server for all their sessions, one loaded Pi SDK; each agent keeps its own session, tools key, model, thinking level and permission. Measured on 2026-12-13, one agent cost OpenCode 473 MB (its server 363 MB), Pi 162 MB, Codex 86 MB before its app-server starts.
- Ending a process, either way: the core closes its input, and kills it only if it is still there after 3 s, so the runtime can stop what it started (an OpenCode server was found left running after its sidecar was killed outright).
- `login <runtime> <method> <folder>`: signs an account in, for a runtime whose `auth.login` names the method (3.10, signin.rs), into the empty folder the core made; the module's `login(method, folder)` runs the runtime's own CLI with its home there. Prints `{ type: "link", url, code?, paste? }`: a page to open, and either a code to paste back (`paste` left out or true; it then takes `{ type: "code", code }`) or a device code to enter on the page (`paste: false`; it ends by itself). Ends with `{ type: "done", email?, org?, plan?, kind? }` or `{ type: "failed", message }` in words a person can act on, and exits. Closing its input is a cancel: it stops the CLI and ends. Never prints a token. `login <method> <folder>`, Claude's from before, still works.

**The lifecycle of one agent's process**

```
core starts the process with the account's environment (below)
core → start            once, first
rt   → session          when it has a session to resume later (any time)
rt   → ready { can }    once started; again whenever what it can do changes
  core → turn  ……  rt → event*, ask*, usage*, … done        one turn at a time; the core queues the rest
  core → steer | unsteer | answer | stop | context | set     any time, also during a turn
core closes stdin       the process ends within 5 s, or is killed
```

A process that ends by itself during a turn fails that turn ("Its runtime stopped before the turn ended"); the next message starts it again, resumed from its session. One that ends within 5 s of starting, again and again, is not restarted at once: the core waits longer each time and says so.

**What the core sends** (every line has `type`)

| Line | When | Fields | Required |
|---|---|---|---|
| `start` | first | `agent`, `session` (to resume, or null), `cwd` (the deck), `permission` (ask, edit, auto), `mcp { url, key }`, `name`, `brief`, `model`, `effort`, `role`, `assistant`, `skills`, `servers` (the person's MCP servers, null when sandboxed), `marks`, `previous` (the environment of the account a session was last used on), `sandbox` (E.9, or null) | yes |
| `turn` | to start a turn | `turn` ("u9"), `message` (the words; a slash command is words like any other), `context { subject, selection, attachments, exposed }` | yes |
| `answer` | a question was answered | `ask`, `value` | yes, when the runtime asks |
| `stop` | the person stopped the turn | (none) | yes |
| `steer` | words added to the running turn | `turn`, `steer` (the core's id for these words), `message`, `context` | if `can.steer` |
| `unsteer` | words added to a turn are asked back | `steer`, `ask` | if `can.recall` |
| `set` | a setting changed, live | `model`, `effort`, `permission`: only those in `can.live` | if `can.live` |
| `rewind` | back to before a turn | `toTurn`, `marks`, `files` (true: also put back the files its own tools changed since then, when the person chose to undo changes) | if `can.rewind`; `files` if `can.rewindFiles` |
| `fork` | a second agent from a turn | `fromTurn`, `agent`, `marks` | if `can.fork` |
| `context` | what fills the window | `ask` | if `can.context` |

**What a runtime says**

| Line | Meaning | Fields | Required |
|---|---|---|---|
| `ready` | it started; what it can do | `can` (E.8) | yes |
| `event` | something happened in a turn | `turn`, `kind`: `message` { text } (its words), `tool.call` { id, name, title, input }, `tool.result` { use, content, error }, `file.changed` { path, tool }, `status` { … } | yes: at least its closing `message` |
| `done` | the turn ended | `turn`, `usage { tokens, ms, cost? }`, `session?`, `error?` (words), `stopped?` | yes: exactly one per turn, also after a stop |
| `ask` | a question for the person, waiting | `ask` (its id), `turn`, `question`, `choices`, `detail?` (`{ tool, input }` for a permission) | when it asks |
| `withdrawn` | a question no longer needs an answer | `ask` | when it took one back |
| `session` | the id to resume from | `session` | if `can.resume` |
| `mark` | where a turn starts in its own conversation | `turn`, `message` | if `can.rewind` or `can.fork` |
| `forked` | a fork's session | `agent`, `session` | if `can.fork` |
| `usage` | figures during or after a turn | `turn`, `tokens`, `cost` (its session's running total), `context { used, max }`, `limits [{ window, used, resets, status }]` | if `can.usage` |
| `limits` | how far the account's plan is used, whole: it takes the place of all that was known | `plan`, `limits [{ window, title?, used, resets, status }]` | if `can.usage` has `limits` |
| `limit` | a plan limit ran out | `window`, `resets` | if `can.usage` has `limits` |
| `commands` | its own slash commands | `commands [{ name, args, about, from }]` | if `can.commands` |
| `models` | the models its account can use | `models [{ id, title, window?, effort?, about? }]` | if `can.models` is `listed` |
| `effort` | the thinking level it runs at | `level`, `model` | if `can.effort` |
| `compacted` | it shortened its conversation | `before`, `after` | if `can.compact` |
| `context` | what fills its window | `ask`, `breakdown` (E.8) or `error` | if `can.context` |
| `event` of kind `helper` | a helper agent the runtime started began, changed or ended | `turn` (the turn that started it), `data { id, title, state: running \| done \| failed \| stopped, summary? }` | if `can.helpers` |
| any `event` or `ask` with `helper` | a step or a question of a helper | `helper` (its id), `turn` (the turn that started it, also after that turn's `done`) | if `can.helpers` |
| `steered` | it read words added to a turn: from here they are part of the conversation | `turn` (the turn it read them in), `steer` | if `can.recall` |
| `unsteered` | whether words asked back were given back; without `ask` and with `done` true, that it will never read them: they become the next turn, or with `held` wait held in the queue, as after Stop | `ask`, `steer`, `done` (false once it has read them), `held` | if `can.recall` |
| `begun` | the runtime began a turn itself (a helper's result came back and the agent goes on) | `turn` (an id it makes, `r-…`), `why` (words); then events and one `done` as for any turn | if `can.helpers` |
| `event` of kind `todo` | the agent's to-do list for the turn, whole, each time it changes | `turn`, `data { items: [{ text, state: pending \| active \| done }] }` | if `can.todo` |
| `event` of kind `delta` | words of the reply as they are written; not kept: the closing `message` holds them whole | `turn`, `data { text }` (only the new words) | if `can.stream` |

**Helpers** (`can.helpers`). A helper is an agent a runtime starts for part of a turn's work (Claude's Task tool and background tasks, Codex's sub-agents, OpenCode's subagent sessions). It may go on after the turn that started it has ended. The runtime announces it with an `event` of kind `helper` (`state: running`), tags every step and question of it with `helper: <id>` and the turn that started it, and ends it with another `helper` event (`done`, `failed` or `stopped`, with a one-line `summary`). The core keeps each step in that turn's conversation, keeps the agent's running helpers in its live state (`helpers: [{ id, title, turn }]`), and leaves the agent free for new turns meanwhile; a helper's file changes are the agent's, under the turn that started it. When a helper's result makes the agent go on by itself, the runtime says `begun` with a turn id of its own and runs it as any turn; the core takes it as the current turn (a message waiting queues behind it).

Unknown lines are ignored on both sides, so either side can be newer than the other.

**What the core provides every runtime**

- **The deck's tools**, the API as an MCP server at `mcp.url`, answering only for `mcp.key`, so each call is the agent's own, under its turn (mcp.rs). Few tools, since every one is sent with every request: the everyday calls whole (canvas list, read, insert and update, card.read, state.read, control.run, search.find, picture.get, notify.send, skill.read), the narrator's or an assistant's own calls for them (the narrator's include what it needs to show agents' work of any kind: file.list, file.read, which hands it a picture file to look at, asset.put with from, which copies a file into assets, document.read, pdf.extract, agent.list and card and canvas history; an assistant's, its reading ones: agent.list, document.read, card and canvas history, incoming links), and `zimmo_call { call, args }`, which makes any other call the agent may make, by name. The api skill lists every call; a call given wrong arguments answers with the ones it takes, and an unknown one points at the skill. What the agent is told up front is an index: a short guide naming the skills, and skill.read (or .zc/skills) for each one when the job needs it. The narrator's and an assistant's rules are skills of their own (narrating, assisting), which their guides name. A runtime must let its model call the tools. One whose SDK cannot load an MCP server is not supported until it can.
- **The account**: the process is started with the account's environment (accounts.rs): an API key in the variable its runtime's Descriptor names (`auth.key`: `OPENAI_API_KEY` for Codex, `GEMINI_API_KEY` for Antigravity; Claude's `ANTHROPIC_API_KEY` when it names none), each variable its Descriptor's `auth.folderEnv` names set to the account's folder for a login made here (`CODEX_HOME` for Codex; Claude's `CLAUDE_CONFIG_DIR` and the keychain's folder when it names none), nothing for the server's own login, which each runtime then uses as it would on its own.
- **Installing it**: the person never installs a runtime. One whose module declares `install` (npm packages) or `selfInstall` (a signed download, as Antigravity's from the ACP registry, checked against its SHA-256) is installed into a folder of ZimmoCanvas's own (Application Support on macOS, `$XDG_DATA_HOME` or `~/.local/share` on Linux, `%LOCALAPPDATA%` on Windows, or `ZIMMO_RUNTIMES`) before its first agent's first start, the agent's line saying "Installing Codex, once" meanwhile; installed ones are brought up to date once a day unless Settings, under Agents, turns updates off (`agents.updates`), and runtime.install does it on request. Agents of a runtime that changed start anew between turns. One install runs at a time; a core being checked (`ZIMMO_NO_UPDATES`) never updates.
- **The deck as its working folder** (`cwd`), ZimmoCanvas's skills in `.zc/skills/` to read, and the rules of the sandbox when it is on (E.9), for the adapter to hand its runtime's own sandbox, or to refuse to start when it has none (`can.sandbox`).
- **The person in the loop**: a permission or a question is an `ask`; the core puts it in the notification center and the conversation, and sends the `answer`. A runtime never waits on a terminal.

**Errors.** A turn that fails ends with `done { error }`, in words a person can act on ("The Claude Agent SDK is not installed. Run npm install…"). A runtime that cannot start says so in its Descriptor (`ready: false, why`) rather than failing turns. A plan limit is `limit`, not an error, so the core can offer another account (3.20). A runtime that cannot confine an agent while the sandbox is on stops the turn with an error naming what is missing, never runs unconfined.

**Checks every adapter passes** (the conformance list, run against a stand-in of the runtime's SDK where the real one costs money):

1. `list` answers within 20 s, with `ready: false` and a `why` when its SDK or sign-in is missing.
2. `start` then `ready` within 30 s; `can` declares only what the adapter handles.
3. A turn streams at least one `event` and ends with exactly one `done`, with usage.
4. A question is an `ask`; its `answer` lets the turn go on; a `stop` under it is `withdrawn`, then `done { stopped }`.
5. `stop` ends a running turn within 5 s.
6. Closing stdin ends the process; restarted with `session`, the conversation goes on.
7. Every MCP tool call carries the agent's key, and a file it writes is told as `file.changed`.
8. Each capability it declares passes its own line in E.8.

**Adding a runtime**, in order: write `<name>.ts` exporting its RuntimeModule; list it in `runtimes.ts` and the core's fallback list; declare `install` (or `selfInstall`) so ZimmoCanvas installs it; declare `can` honestly; give its key variable in `auth`; map the sandbox rules (E.9) to its own, or leave `can.sandbox` out; bridge the deck's tools if it cannot load an MCP server; add its stand-in to `src/sidecar/stand-ins/`. The page and the core need nothing more: controls show by `can`, and what it lacks the core does or leaves out (E.8).

- A Claude agent's conversation compacts where the SDK tunes it (400k tokens by default); ZimmoCanvas sets no window of its own. It keeps all of Claude Code's own tools and is given ZimmoCanvas's skills, plugin/skills/ and no others.
- The tools endpoint answers in compact JSON; an inserted or changed item comes back as its own fields and the ids inside it.
- **The runtimes**, each a module in `src/sidecar/`:
  - **Claude** (`claude/`, Anthropic's Agent SDK, installed by ZimmoCanvas into its runtimes folder like the others, with the Claude Code program it runs; installed as soon as the core starts when missing, since new agents start on it): everything in E.8. Its Auto permission is Claude Code's own Auto mode: a safety classifier approves or stops each step, a stopped step is told in words ("Auto's safety check stopped …"), and a step it cannot decide asks the person; an account without Auto mode runs every step unasked, as Auto did before, and the agent says so once. Its SDK has no server of many sessions: each session runs its own Claude Code program (about 250 MB), and a shared sidecar saves the Node process (about 98 MB) per agent after the first.
  - **Codex** (`codex/`, `@openai/codex`, one `codex app-server` per shared process over JSON-RPC, each agent its own thread with its own tools key as a per-thread header): steer, commands (`/compact`, `/review`, its skills by name), compact, usage with limits and cost (from its own usage figures, which need a Codex account), rewind, fork, resume, models, effort and model changed inside a running turn (its experimental step switching), images, MCP, helpers, its plan as a to-do list, streamed words; approvals as asks, offering only the decisions Codex allows; the person's own Codex skills only when allowed; the folder list as a Codex permission profile on macOS and Linux. An organisation may hold its accounts to rules of its own (`configRequirements/read`: which sandboxes, whether Codex may go on without asking): the agent's permission is brought to the nearest stricter setting they allow (`codex-rules.ts`), so Auto there writes inside the deck, and what goes further is decided by Codex's own Auto review where the rules allow that reviewer (`approvalsReviewer: "auto_review"`, `allowedApprovalsReviewers`), else asked of the person; the agent's first turn says which, and a step the review stops is said in words; the rules are never worked around, and what a narrator, an assistant or a sandboxed agent would then ask is refused. An API key is passed through a model provider of its own, since the app-server ignores the usual variable.
  - **OpenCode** (`opencode/`, `@opencode/cli` 2.x, one `opencode serve` per shared process behind a random password, its HTTP API; each agent its own session, its own MCP entry `zimmo_<tag>` and session rules, which its helper sessions follow): steer, recall (added words wait in the session's inbox: `session.inbox.delivered` says they were read, `DELETE …/inbox/<id>` cancels them until then), commands, compact, usage with cost (helpers' tokens included) and plan limits, what fills the window part by part, rewind (also putting files back, which OpenCode can do only in a git repository), fork, resume, models, effort, images, the person's skills and MCP servers, helpers, to-do lists, streamed words; permissions as asks; the sandbox by confining the whole server (Seatbelt on macOS, bubblewrap on Linux), started under a watchdog that ends it with its sidecar. Its database is its own, in ZimmoCanvas's runtime folder, so the person's own OpenCode is not migrated under them.
  - **Pi** (`pi/`, `@earendil-works/pi-coding-agent`, its SDK in a shared sidecar): steer, recall (added words are followed in pi's queue, which it tells whole as it changes; it gives back the whole queue or none, so the others are handed over again in order), commands (its templates, skills and extension commands), compact, usage, rewind and fork from its session tree, resume, models across providers, effort, images, the person's MCP servers through its MCP extension, streamed words; the deck's tools bridged in as pi tools; permissions by a gate in pi's tool pipeline; the sandbox by confining its commands (Seatbelt or bubblewrap, through its bash tool's spawn hook) and refusing its file tools outside the folders, with no extensions while sandboxed. An account's key goes only to its own provider.
  - **Antigravity** (`acp/`, one generic Agent Client Protocol v1 client; a row in `acp/agents.ts` adds another ACP agent): Antigravity from Google's signed builds in the ACP registry, launched as `agy acp --app-data-dir zimmocanvas --disable-telemetry`, signed in only through its own ACP terminal sign-in. Gemini CLI was removed on 2026-12-13: Google stopped serving it for personal accounts on 2026-06-18 and moved them to Antigravity. Commands, compact (when it lists /compact), usage, resume, fork from the newest message (`fork: "latest"`: ACP's fork copies the whole session), models, effort, images, MCP (the deck's tools bridged over stdio when the agent has no HTTP MCP), its plan as a to-do list, streamed words; permissions as asks; on macOS the whole agent runs under Seatbelt for the sandbox, with only its own data folder open.

#### E.3 The narrator

*API, section 11.* One ordinary Claude agent per deck, on Haiku with auto permission, narrating every agent's work: how it is woken, the API calls it uses (agent.events, progress.read, progress.update), its brief, when it starts fresh.

```
// one narrator per deck, an agent like any other: agents/narrator/agent.json
{ "id": "narrator", "name": "Narrator", "runtime": "claude",
  "model": "claude-haiku-5-5", "permission": "auto",
  "role": { "narrates": "deck" },
  "brief": "Keep a progress story for every agent's task in this deck: read their events, write with progress.update, nothing else." }
// the core wakes it with a turn, through the runtime adapter
{ "type": "turn", "turn": "n41", "message": "new events: Ada 35 to 46 (on the task t_k3m9q2), Bo 12 to 15 (no task yet)",
  "context": { "events": { "#agent/7f3c…": [35, 46], "#agent/a91e…": [12, 15] },
               "show": { "#agent/7f3c…": [ { "kind": "item", "url": "#card/pricing", "title": "Pricing card" } ] } } }   // ready to be pictures (E.4)
// the API calls it uses most (it may use any)
agent.events    { agent, range }   → the events in range [first, last], each cut to one line; the agent's own words to 600 characters
progress.read   { agent }          → the tasks that agent was on
progress.update { agent, changes: [ addStep | setStep | setCurrent | addMade | setQuestion | relate ] }
                // relate: { agent: "#agent/…", relation: "waits on" | "same canvas" | … }
```

- Made with the deck and never deleted; it shows in the launcher and the person's menu, not as a face of its own.
- Woken after 10 new events from any agents, or 8 s after the last one, at most every 5 s; each turn names only what is new, and for each agent the task it is on, or that it has none yet.
- Its first report on an agent with none adds the task; for small talk, a thank you or a short question it writes nothing. Work that goes on with an earlier task is written to that task by its id, set working again.
- A fresh conversation each day, or when its context is three quarters full, starting from the open stories.
- Auto permission: it never asks. It may read anything; by its brief it writes only the stories.
- Budget: 0.05 US dollars per working agent per hour, pooled for the deck; over it, woken at most every 60 s. A failed turn keeps the last stories, and each peek shows its agent's last tool.

#### E.4 Tasks and their reports

*Data, section 11.* A task: what was asked, the agents on it, the finding, a few steps with a picture each, what was made, the open question. A task is there once the narrator has written on it; the core adds none.

```
// .zc/tasks/<id>.json, one file a task; an agent's runtime state names the task it is on now
{ "version": 2, "id": "t_k3m9q2", "task": "Fix the flaky composer check",
  "title": "A test that fails now and then",            // what it is for: at most six words, 40 characters
  "finding": "The check failed one run in seven; it passes 20 of 20 now",
  "status": "working",                        // working | done | stuck | dropped
  "agent": "#agent/7f3c…", "agents": ["#agent/7f3c…", "#agent/b2a1…"],   // the lead now; everyone, in order
  "from": { "kind": "message" },               // message | agent | card | app
  // the task's own picture; one the core found says "auto": true, and follows the work
  "hero": { "kind": "chart", "title": "Runs passed", "unit": "of 20", "labels": ["Before", "After"], "values": [17, 20] },
  "current": 3,
  "steps": [ { "id": 3, "title": "Rewrote the check", "goal": "…", "method": "…", "expect": "…",
               "result": null, "verdict": null, "status": "active", "agent": "#agent/7f3c…",
               "since": 1765150100000, "at": null,   // when it was worked on: what was made then is its picture
               "picture": { "kind": "diff", "files": [{ "path": "suite/screens.test.mjs", "added": 9, "removed": 14 }] } } ],
  "made": [ { "url": "#card/pricing", "title": "Pricing card", "still": "/pictures/<hash>.webp" } ],
  "question": null,                          // { "text", "ask", "agent" }
  "started": 1765150000000, "updated": 1765150312000, "ended": null }

// a picture of the work itself: url opens it, still is how it looked then (a kept picture)
item { url, still?, title? }   image { url | still }   video { url }   audio { url }
compare { before, after }   gallery { items }          // of item, image or video; a gallery one to six
// data the page draws
checks { passed, runs }   diff { files: [{ path, added, removed }] }   chart { title, unit, labels, values }
sources { items: [{ title, url }] }   progress { done, of, left }   quote { text }
// free HTML, up to 24 KB and 90 words, often begun from a template (progress.templates)
html { html, template? }
// any may have a caption under it

call progress.templates {}  → [{ name, use, html }]     // the templates to start a picture from
```

- **The core finds what there is to show.** An agent's events already say what it did: the items it put on a canvas or changed, the cards it wrote, the pictures it took of them (`picture.get` keeps each, C.3), the screenshots it read, the pictures, videos and sounds it wrote into the deck's assets, the files it edited, the pages it fetched. A step is matched with what was done between its `since` and `at`, and gets the best of it: what was made before what was only looked at, the newest picture of each thing; one thing seen in two states as a `compare`, several as a `gallery` of up to four, else the files changed as a `diff`, else the pages as `sources`. A piece of a drawing stands for the whole drawing, and a card placed on a canvas for the card. The task's own picture (`hero`) is the last thing made, as it ended up, and `made` lists what was made, each with its picture.
- **A picture the core gave says `auto: true`** and goes on following the work; one the narrator set stays as it is. It is brought up to date with each report and at the end of each turn, within the task's own time (`started` to `ended`). Reports from before this get theirs once, when the core starts.
- **How it looked then**: `still` is a kept picture, so a report shows the work as it was at that step and not as it is today. Once the kept picture has gone, the page shows the item as it is now; with neither, an empty tile.
- **The core holds a report to few words** (3.7): longer ones are refused with the reason, which says to show it instead.
- **The steps' times** are the core's: from where the step before ended to when the step was said to be done. Where several steps are told in one report, `events: [first, last]` on a step says which of the agent's events it was done in.
- **A picture may be free HTML, as a Decks card is**, for what the work itself does not show: numbers side by side, a small table, an SVG diagram. The page shows it in a box of its own (a shadow root) in the kit's colours and type, light or dark, so nothing in it reaches the report around it. What may not be in it is taken out before it is shown: scripts, handlers, frames, forms, and any address outside the deck. `#asset/…` addresses load the deck's files, a `<video>` or `<audio>` of one plays with its controls and never by itself, and an `<img>` of an `#item/…` or `#card/…` address is that item's picture as it is now (C.3); a link to a deck address opens it, as anywhere else.
- **Templates to start from.** `progress.templates` lists them, each with what it is for and its HTML: numbers (two to four large figures), compare (before and after), shot (a screenshot with its caption), checklist (what was checked, each held or not), timeline (steps with times), table, diagram (boxes and arrows in SVG), brief (the words asked, quoted). Their classes (`t-…`) are styled by the page, so a template stays short and every report reads as one family. The narrator fills one in or writes its own; it says which it began from in `template`.
- **Sizes.** On a step a picture is small (about 200 px high at most), the task's own up to about 360 px, and anything taller is cut, with the report one press away.

- **The core adds no tasks.** It notes what an agent was asked, from whom, which agents were on it and whether that work is over, in `.zc/asked/<id>.json`: the fields of a task and the id it will have. `progress.read` never answers a note. The first report on it makes it the task of that id, with what was noted in it; a note never reported on goes when the agent is asked something else.
- A message from the person, a card or an app starts a new note, unless the agent's own work is still open (working or stuck), when the message goes on with it. A message from another agent brings the agent onto that agent's work, as its lead now. What was only noted is over with its turn; a task is over when its report says so, or when the turn ends with every step done. A failed turn leaves either stuck.
- A report that sets a finished task working again puts its agent back on it, and what the agent was asked since becomes part of it.
- The agent's record says what it is on or did last, task or not (`work`: the id, what was asked, its status and times), so a face can say it works or finished, and a peek what it was asked, with no report. Only a task has a way into Progress, and only a task that ends is told in the notification center.
- The narrator writes reports with progress.update, change by change, so steps keep their ids: setTask, setTitle, setFinding, setStatus, addStep, setStep, setCurrent, setPicture (a step's, or the task's own with no step; an HTML picture or data), addMade, setQuestion, relate. It names the task by its id, or an agent for the task it is on now; with `new: true` the agent's other work starts a task of its own. An agent may say its own plan first with progress.plan, which waits on the note until a report makes it a task.
- A turn ending does not close a task while another agent on it is still at its turn.
- A task that ends is put in the notification center (B.9), headed by its title with its finding under it, and its picture, and stays as its report says it.
- The same fields as Decks's progress.json (task, steps with goal, method, expect), so one progress card shows both. A deck from before is put in order once, when the core starts: an agent's story from before tasks becomes its task, and the tasks the core used to add by itself go to the trash (30 days), but for the ones agents are still on, which become notes.
- Only the narrator writes reports: an agent at work is not given progress.update.

#### E.5 Agent presence

*Protocol, section 11.* What shows an agent at work on a canvas: its cursor, the items it is changing, and where its face goes.

```
event agent.presence {
  agent: "#agent/7f3c…", canvas: "launch-plan",
  items: ["pricing-card"], position: { x: 610, y: 260 },
  status: "Comparing three price layouts", expires: 1765150317000 }
call presence.set { canvas, items?, position?, status? }     // an agent may say it itself
```

- The core sends one whenever an agent's call changes items on a canvas: those items, the middle of the last one, and the narrator's current step title.
- Marks last 5 s after the last touch.
- The Agents layer hears the event (D.16) and stands the agent's face beside `position` on the canvas in front, 10 px off the item, kept on the screen; the face follows the camera frame by frame and goes home when the mark runs out (3.6).

#### E.6 Agent work, animated

*Protocol, section 11.* What the person sees while an agent changes the canvas in front: its cursor travels between the things it touches, what it is working on glows in its colour, and every change it makes moves into place rather than appearing. The person can follow the work at a glance, and tell an agent's change from their own.

```
who made it     the core sends each canvas update with its maker (a frame of kind 2,
                A.4): "#agent/<id>", or the person's own pages; the page's engine applies
                it and compares each item it changed, before and after

arrives         the cursor (an arrow in the agent's colour, its name beside it) comes in
                from the screen's edge nearest the agent's face               400 ms
travels         to the middle of each change, on a gentle curve, never jumping;
                quicker for a short way                                       250 to 600 ms
works on        the items it is changing are outlined in its colour, breathing
                slowly while they stay marked (5 s after the last touch, E.5)  1.6 s a breath
makes           a shape or a note grows from 92 % and fades in, from the cursor   220 ms
                words are typed on                                            up to 600 ms
                an arrow draws itself along its line                          300 ms
                a card or an app rises into place                             220 ms
changes         a moved item glides from where it was                         250 ms
                a resized one grows to its new box                            250 ms
                a new colour fades in                                         200 ms
                changed words are lit in the agent's colour, then fade        1.5 s
removes         an item shrinks a little and fades, leaving its outline a moment   180 ms, 600 ms
many at once    the changes of one call follow in reading order, 30 ms apart, all
                begun within 600 ms; past 40 items, one sweep across them instead
off the screen  nothing moves where the person is not looking; a chip at the screen's
                edge, "Ada is working here", points the way, and a press flies there
turn ends       what the turn changed glows softly and fades                  3 s
                the cursor leaves                                             1.5 s later
                the peek says what changed ("Changed 4 things"); pressing it lights them again
```

- The person's camera never moves for an agent, and nothing is in the way: an agent's animation takes no pointer, and the person can press, select and drag through it.
- What is moving is drawn live over the tiles, as an item being dragged is (C.1, lifted items), and lands in the tiles when it stops; at most 60 items move at once, and past that the rest simply land.
- Only what is in view moves. A change off the screen is there when the person looks, without replaying.
- An item the person is dragging or typing in is not taken from them: the agent's change to it lands when they let go, and their own change wins where the two meet.
- Two agents on one canvas each have their own cursor and colour; two on one item each outline it, one just outside the other.
- The person's own changes, and their undo and redo, do not animate this way; an agent's turn undone does, backwards, in the agent's colour.
- Reduced motion (the system's setting): nothing travels or grows; each change fades in place in 120 ms, outlines stay still, and the cursor moves from place to place without flying.
- The mockup on the canvas plays each moment: arriving and making, changing, removing, many at once, two agents, off the screen and the turn's end, with reduced motion beside them.

#### E.7 Personal assistants

*Protocol, section 11.* How an assistant is made, reads the agents, asks the person and the workers, chooses one agent for each separate task, sends, queues or steers, proposes new workers, answers workers' questions and follows the work. Built on agent records (E.1), steering and the queue (E.8), notifications (B.9), messages between agents, and tasks that pass between them (E.4).

```
// an assistant's agent record (E.1): an agent with "assistant"; workers have none
"assistant": { "send": "ask" | "sure" | "always",    // send work without the person's yes
               "answers": true }                      // answer workers' questions for the person
// made at first run or with New agent: agent.create { name, face, model, effort, brief?, assistant: { send } }

call agent.roster {}  → [{ agent, name, brief, runtime, model, effort, status, line,
                           working: { turn, task, title } | null, waiting: 2, queue: [{ turn, from }],
                           steer: true, recent: [{ task, title, status, finding }], cost: "low" | "medium" | "high" }]
     // every agent but the narrator and the assistants

call assistant.ask { agent, question, about? }  → { asked, agent, turn, steered }
     // a short question that starts no work: steered into a running turn, else a short turn; at most
     // three out; the worker's closing words come back as a message   event assistant.answered { agent, asked, from, answer }

call assistant.plan { learned?: [{ from, said }], tasks: [{ title, brief,
                      to: "<agent id>" | { new: { name, brief, model, effort, face?, account? } },
                      how: "start" | "steer" | "queue", why, sure }] }  → { plan, sent, tasks? }
     // one row per distinct task the person asked for, never parts of one task, at most 8; shows the
     // routing card unless the rule lets it go: "always", or "sure" with every row sure; `new` always waits
call assistant.send { plan, changes?: [{ task, to?, how?, drop?, new? }] }  → { plan, sent, tasks: [{ task, agent, turn, steered }] }
     // the person from the card, or the assistant only for a plan its rule lets go; any new agent is made
     // first, as the person, then each task goes whole from the assistant: start and queue wait in the
     // agent's queue (at once when it is free), steer is added to its running turn when it can be
call assistant.drop { plan }        call assistant.plans { agent? }  → newest first
call assistant.move { agent, turn, to }      call assistant.stop { agent, turn }
     // by the assistant that sent it, or the person; a task added to a running turn is that turn's work
     // and is not moved or stopped alone
call assistant.reply { id, answer, from }          // id: the question's notification; from: "your message at 10:02"
call assistant.overrule { id, answer }             // the person changes an answer an assistant gave; the worker is told
event assistant.planned { agent, plan }    event assistant.sent { agent, plan, tasks }

// plans are kept in agents/<assistant>/plans.json (the newest 50, and every one with work out), so what
// was sent is followed again after a restart; a plan shows in the assistant's conversation as a "plan"
// event, written again each time it changes

```

- **Asking first**: before it plans, the assistant settles what it does not know. A doubt about the person's meaning is a question to the person in its conversation. A doubt about a worker (its progress, whether it can take more, what it already found) is assistant.ask to that worker, with at most three asks at a time and none to a worker it is about to send to anyway. What it learned goes in the plan's `learned` and shows on the card.
- **Choosing a worker**: for the work the assistant weighs every worker on the roster and writes down why: fit with the brief and skills (40 of 100), work like it finished well (20), already on that canvas or file (15), free now or few messages waiting (15), model speed and cost for the work's size (10). It is sure when its best worker scores 60 or more and leads the next by 15; when it is not, it asks (above) before it falls back on the person. The scores are the assistant's own judgment, written down so the card can show why; the core checks only the rules: the worker exists, and is neither the narrator nor an assistant.
- **One agent per task**: the assistant routes, it does not orchestrate. A task goes whole to one agent, which decides itself how to divide it, among its own helpers or otherwise. Several rows only when the person's message holds distinct tasks, each of which would make sense sent alone; work that needs another's result, or pieces of one result, stays one task with one agent. There are no parts, no dependencies and no hand-overs between agents.
- **Start, steer or queue**: a free worker starts a turn. A busy one gets `steer` when the work concerns its running turn (the same task, or the canvas or file it is changing now) and its runtime can be steered (`can.steer`, E.8); otherwise `queue`, behind what already waits, and the card shows the place in line. A queued task counts as waiting when the next piece of work is weighed.
- **A new worker**: proposed when no worker scores 40 or more for fit, or when every worker that does has three or more messages waiting or a turn running long and the work does not depend on theirs. The proposal fills `new`: a name and face unlike the others, a brief from the work, and a model and thinking level for its size (a fast model at a low level for small edits; a strong model at a high level for writing and design); the account is the assistant's own unless the person picks another. assistant.send with it calls agent.create as the person, who pressed it, then sends.
- **Sending**: each task reaches its agent as a message from the assistant, as its own task (E.4). The agent's closing message comes back to the assistant's next turn.
- **Answering for the person**: with `answers` on, a worker's question (B.9) on work the assistant sent is put in the notification center as always and, unless it asks to be allowed something, told to the assistant at once with the notification's id; whoever answers first settles it. It answers with assistant.reply only from what the person said in its conversations, the items the work uses, or earlier answers, and names where; the notification shows as answered by the assistant, and the person can change the answer, which the worker gets as a correction. It never answers a permission (the core refuses: only an `ask` is the assistant's), a choice about money, deleting, or sending outside the deck. The notification keeps the question's choices, so the person changes the answer with one press (assistant.overrule).
- **No loops**: a worker cannot send work to others, and an assistant never sends to another assistant; a worker's message back to its assistant is a reply or a question, never new work.
- **What an assistant is given**: agent.roster, the assistant calls, and the deck's reading calls (canvases, cards, documents, files, links, search, tasks, agents' conversations, models), and talking to the person; no other agent is given the assistant calls. It is not given tools that change canvases, cards or files, nor agent.create; its runtime starts with no tools of its own (for Claude, no files and no shell), none of the person's skills or servers, and needs no permission. It has no tasks of its own in Progress.
- **Several assistants** each keep their own conversation and plans; they share the same workers, and the roster shows what any of them queued, so two never take a busy worker for free. A worker's question goes to the assistant that sent the work.
- **Steering**: assistant.move hands a task to another worker: taken out of the first one's queue, or its turn stopped (what waited behind goes on), and the new worker's message says who had it and where it stands. assistant.stop stops it the same way.
- **Hearing back**: when a task's turn ends, the assistant is told the agent's closing words; when every task of a plan is done, failed, stopped or dropped, it is told so and asked to tell the person in a few sentences what came back. Each task closes with its own notification (B.9).
- **Settings**: the Agents app shows an assistant's page as any agent's (name, face, brief, model, thinking level, account) with an Assistant group (send work, answer workers' questions) in place of permissions; agent.update takes `assistant`. There is no team field: who it may send to is the rule above.
- The mockups on the canvas show the first-run screen, the routing card for two separate tasks with what it learned, queue and steer, a new worker proposed, a worker's question answered, and the settings page.

#### E.8 Runtime capabilities

*Protocol, section 11.* What a runtime may do beyond turns, declared in `ready.can` (and the Descriptor's `can`), the lines each uses (E.2), and what the core and the page do when a runtime lacks it. Nothing a runtime lacks is pretended: it is done by the core for every runtime, or left out of the page.

```
can = { steer: "next-step" | "none",               commands: true,      compact: "manual" | "auto" | "none",
        usage: ["tokens", "cost", "context", "limits"],                  rewind: true,   fork: true,   resume: true,
        models: "listed" | "fixed",                effort: ["low", "medium", "high", "xhigh", "max"],
        images: true,  skills: ["own", "user"],    mcp: true,           live: ["model", "effort", "permission"],
        context: true, sandbox: { files: true, commands: "all" | "folders" | "none", why? },
        recall: true }
```

| Capability | Lines | The page | Without it |
|---|---|---|---|
| `steer` | core `steer` | Enter adds to the running turn, marked "added to the turn" | Enter queues, and the field says so |
| `recall` | core `unsteer`; rt `steered`, `unsteered` | words added to a turn wait marked "Not read yet" with Recall, and are said when the agent read them | they are said at once, and cannot be taken back |
| `commands` | rt `commands`; a command is a turn's words | its commands in the / menu, by where they come from | ZimmoCanvas's own commands only |
| `compact` | rt `compacted`; /compact as words | a line where the conversation was cut | nothing shown |
| `usage` | rt `usage`, `limit` | the ring, Usage in Settings, the warning near a limit and the switch at one | what the core counts from `done.usage` |
| `rewind`, `fork` | core `rewind`, `fork`; rt `mark`, `forked` | a message's menu: Rewind to here, Fork from here | the menu offers undoing canvas changes alone |
| `resume` | rt `session` | a restart goes on where it was | a restart starts a new conversation, said in a note |
| `models` | rt `models` | the model list is what the account can use | the Descriptor's list |
| `effort` | rt `effort`; `set` | the thinking level chip | no chip |
| `live` | core `set` | a change applies at once | applied at the next start, between turns |
| `images` | pictures in `turn.context.attachments` | a dropped picture is sent as one (up to 5 MB) | sent by its address |
| `skills` | `start.skills` | the person's own skills, allowed per agent | ZimmoCanvas's own only |
| `mcp` | `start.servers` | the person's own MCP servers, per agent | none |
| `context` | core `context`; rt `context` | the ring opens what fills the window, part by part; /context | how full the window is, from `usage` |
| `sandbox` | `start.sandbox` | Settings says what the server enforces | with the sandbox on, the agent is not started |
| `helpers` | rt `event` kind `helper`, `helper` on events and asks, `begun` | each helper agent is a live row under the message that started it, opening to its steps, also while it works on after the turn; the agent's status says how many are working; a turn the runtime begins itself is shown as begun on its own | helper work is not shown |
| `todo` | rt `event` kind `todo` | the turn's to-do list as a checklist in the thread, ticking as it goes; the status says how far it is | none shown |
| `stream` | rt `event` kind `delta` | the reply appears as it is written | the reply appears when it is done |
| `rewindFiles` | core `rewind` with `files: true` | "Rewind and undo changes" also puts back the files the agent changed with its own tools since that turn | only the canvas changes ZimmoCanvas recorded are undone |
| `fork: "latest"` | core `fork` | Fork from here on the newest message only | (with `true`) from any message |

The context breakdown is `{ model, used, max, parts: [{ id, name, tokens, kind: used | free | reserve | deferred, items?: [{ name, tokens }] }] }`, parts in the order the window holds them.

```
// the API, for every runtime
agent.send     { agent, message, when?: "now" | "after" }     // now: a steer during a turn, when the runtime can
agent.recall   { agent, steer }  → { message, subject?, attachments? }   // words not read yet (Agent.steers), taken back; conflict once read
agent.queue    { agent, action: list | edit | remove | move | now | release, turn?, message?, to? }  → the queue      event queue.changed
agent.commands { agent }  → its own and ZimmoCanvas's          agent.rewind { agent, message }    agent.fork { agent, message, name }
agent.context  { agent }  → the breakdown                       usage.read { agent?, days?, offset? }  → { days, accounts }
usage.limits { }  → each account's limits, asked now of every runtime that can be asked; `failed` on one that gave no answer
models.list    { runtime?, account? }                           agent.export { agent }  → Markdown
agent record:  "effort", "skills": ["own"] | ["own", "user"], "mcp": { … }, "folders"      event agent.usage
```

- **The core does these for every runtime**, whatever it can: the queue (kept in the agent's runtime state, listed, edited, held on Stop), ZimmoCanvas's own commands (/status, /usage, /model, /rewind, /context where the runtime can, /help, answered without a turn), usage kept by agent, day and the account that paid from the turns' usage (a turn costs what it added to its session's running total; a smaller total than the last is a new session), the warning near a limit and the switch at one (a restart on the other account, resumed when the runtime can resume), search over conversations (a full-text index in core.sqlite) and export, undoing canvas and card changes with a rewind (B.5), notifications for questions and permissions, the sandbox's check on its own calls (E.9), personal assistants (E.7), progress stories (E.3, E.4), and voice (the page's own).
- **Settings the runtime cannot change live** are applied at its next start, when the agent is between turns, with the conversation resumed. A change made during a turn, as when an agent names itself, waits for the line that begins the next turn: nothing else told to the runtime in between (an answer, words added, a stop) starts it anew.
- **The Claude adapter** declares all of it: steering pushes into the SDK's open input stream, taken at the next step; each added message goes under a uuid of its own, Claude Code says it back as a replay when it reads it (`steered`), and until then the SDK's `cancelAsyncMessage` drops it (`unsteered`), so `can.recall` is true where the SDK has that call; commands from `supportedCommands()` and `commands_changed`; compacting with `/compact`; usage from each result, `getContextUsage()` and the SDK's rate-limit events; rewind and fork with `forkSession`; models from `supportedModels()`, or the models API for an API key; effort with the `effort` option and `applyFlagSettings`; pictures as image parts, up to 5 MB; the person's skills with `settingSources: ["user"]` and extra `mcpServers`; the context breakdown with `getContextUsage`; the sandbox with Claude Code's file-tool settings and its system sandbox (E.9).
- **The echo stand-in** is for debugging and the checks alone: its Descriptor says `debug: true`, and runtime.list leaves it out unless the core runs with ZIMMO_DEBUG (the live suite sets it), so the page never offers it. It declares turns and a sandbox with nothing to confine (it reaches no file and runs no command), and, as a personal assistant, routes "route <task> to <agent>" through the deck's tools. A message that starts with "draw", said about a canvas, puts a note on that canvas through the deck's tools, so the checks can watch an agent at work on a canvas (E.5).

#### E.9 The agents' sandbox

*Protocol, sections 5 and 11.* The rules, where each is enforced, and how a runtime declares what it can confine.

```
settings.agents.sandbox = { "on": true, "folders": [{ "path": "/Users/me/Research", "access": "read" | "write" | "block" }] }
settings.filesystem = ["file:///Users/me/Notes"]   // the places apps may open files from (3.13)
sandbox.update    { path, access?: "read" | "write" | "block" } → settings   // no access: out
filesystem.update { url, remove? } → settings      // a place (3.13); settings.version + 1
agent record:     "folders": ["/Users/me/Research"] | null        // the listed folders it may use; null for all

core → start { …, "sandbox": { "deck", "temp": [..], "home", "folders": [{ path, access }] } | null,
               "servers": null when sandboxed }
runtime.list →   can.sandbox = { files: true, commands: "all" | "folders" | "none", why? }
file.places {} → { home, places: [{ name, path, url, kind }], drives: [..] }     file.folder { url } → { url, path }
```

- **The core's check**, before any call runs: for an agent's call with the sandbox on, every `file:///` URL in its arguments must lie in its folders, read for a call that changes nothing, read and write for one that changes the deck; a blocked path is refused either way, and a path is judged where its links lead too. Letter case is ignored on Windows and macOS.
- **The Claude adapter** (sidecar/claude/sandbox.ts): read-and-write folders and the temporary folders become `additionalDirectories`; `permissions.blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories` are on, read-only folders are `blockReadsExemptPaths`, blocked paths `workingDirectoriesExclude`; the `sandbox` is enabled with `failIfUnavailable`, no `allowUnsandboxedCommands`, `filesystem.allowWrite` the writable folders, `denyRead` the home folder with `allowRead` every listed folder, blocked paths in `denyWrite` and as `credentials.files` denied. The words for the agent list its folders and blocked paths.
- **Checked on macOS** with a real agent: the Read tool and `head ~/.zshrc` refused by Claude Code, Python opening and writing in the home folder refused by the system ("Operation not permitted"), a write in /tmp let through.
- **Apps**: `.zc/apps/allowed.json` keeps, by app, a hash of the install and start commands the person allowed; a server app whose commands are not allowed posts an `approval` notification (Allow, Don't allow) and does not start; Allow keeps the hash and starts it.
- The design cards on the canvas show the layers, the folder list, the chooser and each system's limits.
- 2026-12-13: The narrator compiles agents' work of any kind into reports: file.read hands an agent a picture file (png, jpg, gif, webp, up to 5 MB) to look at, asset.put copies a file in by its address (from), and a report's picture may hold <video> and <audio> of the deck's assets, played only when pressed. Its reading calls (files, documents, PDFs, agents, card and canvas history) are tools of its own; an assistant's reading ones too. (The person: "narrator needs to compile multimodal files into progress"; "narrator should get necessary read tools, and I agree assistant can have some too".)
