// The core, live: the program itself on a deck of its own, reached the way a page reaches it.
// One check per group of calls (plugin/skills/api), plus what only a running core can show: the
// WebSocket's own rules (A.4), files edited by hand (B.5), a turn through an agent's runtime (E.2),
// and what it serves over HTTP.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, startCore, unframe, until } from "./lib.mjs";

let core;
let me;
before(async () => {
	core = await startCore();
	me = await connect(core.port);
});
after(async () => {
	me?.close();
	await core?.stop();
});

test("the welcome says where events stand and which page this is", () => {
	assert.equal(me.hello.apiVersion, 1);
	assert.equal(typeof me.hello.page, "number");
	assert.equal(me.hello.person, "tester");
});

test("deck: it is a folder with a name and the narrator made with it", async () => {
	const deck = await me.call("deck.read");
	assert.equal(deck.version, 1);
	assert.ok(existsSync(join(core.deck, "deck.json")));
	assert.deepEqual((await me.call("agent.list")).map((agent) => agent.id), ["narrator"]);
});

test("canvas: made, drawn on, read, changed, restored, removed", async () => {
	const made = await me.call("canvas.create", { title: "Launch plan", group: "Launch" });
	assert.equal(made.name, "launch-plan");
	assert.equal(made.group, "Launch");
	const note = await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "note", name: "First", content: "one", x: 10, y: 10 } });
	assert.equal(note.id, "first");
	await me.call("canvas.update", { canvas: "launch-plan", item: "first", set: { content: "two" } });
	const history = await me.call("canvas.history", { canvas: "launch-plan" });
	assert.equal(history[0].caller.kind, "person");
	await me.call("canvas.restore", { canvas: "launch-plan", version: history[1].version });
	assert.equal((await me.call("canvas.read", { canvas: "launch-plan", item: "first" })).content, "one");
	await assert.rejects(me.call("canvas.insert", { canvas: "launch-plan", item: { type: "widget" } }), { code: "bad-arguments" });
	await assert.rejects(me.call("canvas.read", { canvas: "nowhere" }), { code: "not-found" });
	await assert.rejects(me.call("canvas.read", {}), { code: "bad-arguments" });
	const other = await me.call("canvas.create", { title: "Scratch" });
	await me.call("canvas.rename", { canvas: other.name, title: "Scratch pad" });
	assert.equal((await me.call("canvas.list")).find((canvas) => canvas.name === other.name).title, "Scratch pad");
	await me.call("canvas.remove", { canvas: other.name });
	assert.equal((await me.call("canvas.list")).length, 1);
});

test("home: each canvas has a tile in its group", async () => {
	const home = await me.call("home.read");
	const group = home.children.find((frame) => frame.name === "Launch");
	assert.equal(group.children[0].url, "#canvas/launch-plan");
	await me.call("home.update", { item: group.children[0].id, set: { x: 80 } });
	assert.equal((await me.call("canvas.read", { canvas: "home", item: group.children[0].id })).x, 80);
});

test("a canvas is followed as binary Loro updates, and written out as canvas.pen", async () => {
	const before = me.frames.length;
	await me.watch("#canvas/launch-plan");
	await until(() => me.frames.length > before, 3000, "the canvas as one update");
	const whole = unframe(me.frames.at(-1));
	assert.deepEqual([whole.kind, whole.canvas], [1, "launch-plan"]);
	assert.ok(whole.update.length > 100);
	const count = me.frames.length;
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", content: "Shown at once" } });
	await until(() => me.frames.length > count, 3000, "the change as an update");
	const file = join(core.deck, "canvases", "launch-plan", "canvas.pen");
	await until(() => existsSync(file) && readFileSync(file, "utf8").includes("Shown at once"), 5000, "canvas.pen written out a second after the change");
	assert.ok(existsSync(join(core.deck, "canvases", "launch-plan", "canvas.loro")));
});

test("a call's id is its idempotency key: sent twice, it runs once", async () => {
	const [first, second] = await Promise.all([me.callWithId("same-id", "canvas.create", { title: "Only once" }), me.callWithId("same-id", "canvas.create", { title: "Only once" })]);
	assert.deepEqual(first, second);
	assert.equal((await me.call("canvas.list")).filter((canvas) => canvas.title === "Only once").length, 1);
	await me.call("canvas.remove", { canvas: first.name });
});

test("a canvas.pen edited by hand is taken into its history (B.5), and an invalid one is not", async () => {
	const file = join(core.deck, "canvases", "launch-plan", "canvas.pen");
	const pen = JSON.parse(readFileSync(file, "utf8"));
	pen.children.push({ type: "text", id: "by-hand", content: "Typed into the file" });
	writeFileSync(file, JSON.stringify(pen, null, "\t"));
	await until(async () => (await me.call("canvas.read", { canvas: "launch-plan" })).children.some((item) => item.id === "by-hand"), 5000, "the hand edit taken in");
	assert.equal((await me.call("canvas.history", { canvas: "launch-plan", limit: 1 }))[0].caller.kind, "file");
	const count = (await me.call("canvas.history", { canvas: "launch-plan" })).length;
	writeFileSync(file, "{ not json");
	await new Promise((wait) => setTimeout(wait, 700));
	assert.equal((await me.call("canvas.history", { canvas: "launch-plan" })).length, count, "the history stays");
});

test("card: its folder, its history of code and state, restore, and the watcher", async () => {
	const card = await me.call("card.create", { title: "Pricing", html: "<p>one</p>\n" });
	assert.equal(card.url, "#card/pricing");
	const first = (await me.call("card.read", { url: card.url })).version;
	// an agent's own tools write the file: the watcher takes it in
	writeFileSync(join(core.deck, "cards", "pricing", "index.html"), "<p>one</p>\n<p>two</p>\n");
	const changed = await me.event("card.changed", (data) => data.url === card.url && data.files.includes("index.html"));
	assert.ok(changed.version);
	await me.call("state.set", { url: card.url, key: "plan", value: "Team" });
	assert.equal((await me.event("state.changed", (data) => data.url === card.url)).state.plan, "Team");
	assert.equal(JSON.parse(readFileSync(join(core.deck, "cards", "pricing", "state.json"), "utf8")).plan, "Team");
	const history = await me.call("card.history", { url: card.url });
	assert.deepEqual(history.map((revision) => revision.kind).slice(0, 2), ["state", "code"]);
	const diff = await me.call("card.diff", { url: card.url, version: history[1].version });
	assert.match(diff.files[0].lines, /\+<p>two<\/p>/);
	await me.call("card.restore", { url: card.url, version: first, include: ["code"] });
	assert.equal(readFileSync(join(core.deck, "cards", "pricing", "index.html"), "utf8"), "<p>one</p>\n");
	assert.equal(await me.call("state.read", { url: card.url, pointer: "plan" }), "Team", "the state stays");
	await me.call("card.label", { url: card.url, version: first, label: "First draft" });
	const copy = await me.call("card.duplicate", { url: card.url });
	await me.call("card.remove", { url: copy.url });
	assert.equal((await me.call("card.list")).length, 1);
});

test("a card's parts are served, a jsx part as JavaScript, an old version from its history", async () => {
	writeFileSync(join(core.deck, "cards", "pricing", "view.jsx"), "export const view = (name) => <b class=\"x\">{name}</b>;\n");
	const jsx = await (await fetch(`${core.address}/cards/pricing/view.jsx`)).text();
	assert.match(jsx, /h\("b"/);
	assert.match(jsx, /jsx\.mjs/);
	const html = await fetch(`${core.address}/cards/pricing/index.html`);
	assert.equal(html.status, 200);
	assert.match(html.headers.get("content-type"), /text\/html/);
	writeFileSync(join(core.deck, "cards", "pricing", "index.html"), "<p>now</p><script type=\"module\">export default () => 1;</script>\n");
	await me.event("card.changed", (data) => data.url === "#card/pricing" && data.files.includes("index.html") && me.events.filter((event) => event.name === "card.changed").length >= 2);
	assert.match(await (await fetch(`${core.address}/cards/pricing/index.html.m0.js`)).text(), /export default/);
	const old = (await me.call("card.history", { url: "#card/pricing", kind: "code" })).at(-1).version;
	assert.equal(await (await fetch(`${core.address}/cards/pricing/index.html?version=${encodeURIComponent(old)}`)).text(), "<p>one</p>\n");
	assert.equal((await fetch(`${core.address}/cards/pricing/../../deck.json`)).status, 404);
});

test("exposure and control: a page reports, anyone reads, the control runs in that page", async () => {
	await me.call("exposure.report", { url: "#card/pricing", exposure: { title: "Pricing", computed: { total: 240 }, controls: { setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team"] } } } } } });
	const exposure = await me.call("exposure.read", { url: "#card/pricing" });
	assert.equal(exposure.computed.total, 240);
	assert.equal(exposure.state.plan, "Team");
	const running = me.call("control.run", { url: "#card/pricing", control: "setPlan", args: { plan: "Solo" } });
	const request = await me.event("control.request", (data) => data.control === "setPlan");
	assert.equal(request.page, me.hello.page);
	await me.call("control.report", { request: request.request, fraction: 0.5, message: "halfway" });
	assert.equal((await me.event("control.progress")).fraction, 0.5);
	await me.call("control.done", { request: request.request, ok: true, value: "set" });
	assert.equal((await running).value, "set");
	await assert.rejects(me.call("control.run", { url: "#card/pricing", control: "nope" }), { code: "not-found" });
});

test("link and search: what a URL points at, what points at it, and open anything", async () => {
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "card", name: "Pricing card", url: "#card/pricing", x: 300, y: 0, width: 400, height: 250 } });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "note", name: "See it", content: "numbers", links: [{ href: "#card/pricing/state/plan", label: "plan", show: "chip" }] } });
	assert.equal((await me.call("link.resolve", { url: "#card/pricing/state/plan" })).value, "Team");
	assert.equal((await me.call("link.resolve", { url: "#card/pricing/state/missing" })).reason, "missing-key");
	assert.equal((await me.call("link.resolve", { url: "#item/launch-plan/pricing-card" })).box.width, 400);
	const incoming = await me.call("link.incoming", { url: "#card/pricing" });
	assert.deepEqual(incoming.map((link) => link.show).sort(), ["chip", "placed"]);
	assert.equal((await me.call("link.outgoing", { item: "#item/launch-plan/see-it" })).length, 1);
	await me.call("link.repair", { item: "#item/launch-plan/see-it", href: "#card/pricing/state/plan", newHref: "#canvas/launch-plan" });
	const found = await me.call("search.find", { query: "pric" });
	assert.ok(found.some((row) => row.kind === "card") && found.some((row) => row.kind === "item"));
});

test("workspace, desktop and window: each desktop keeps its own windows", async () => {
	await me.call("desktop.show", { canvas: "launch-plan" });
	const opened = await me.call("window.open", { url: "#card/pricing" });
	assert.equal(opened.desktop, "#canvas/launch-plan");
	assert.equal((await me.call("window.open", { url: "#card/pricing" })).window, opened.window, "once, then it comes forward");
	await me.call("window.move", { window: opened.window, x: 120, y: 90, width: 500, height: 400 });
	await me.call("window.mode", { window: opened.window, mode: "full" });
	await me.call("window.focus", { window: opened.window });
	assert.equal((await me.call("window.list"))[0].mode, "full");
	await me.call("workspace.update", { set: { desktops: { "#canvas/launch-plan": { camera: { x: 1, y: 2, zoom: 0.5 } } }, composer: { open: true } } });
	const workspace = await me.call("workspace.read");
	assert.equal(workspace.desktops["#canvas/launch-plan"].camera.zoom, 0.5);
	assert.equal(workspace.desktops["#canvas/launch-plan"].focus, opened.window);
	await me.call("window.close", { window: opened.window });
	assert.equal((await me.call("window.list")).length, 0);
	await until(() => existsSync(join(core.deck, ".zc", "people", "tester", "workspace.json")), 3000, "the workspace written half a second after it changed");
	await assert.rejects(me.call("window.open", { url: "#canvas/launch-plan" }), { code: "bad-arguments" });
});

test("file and asset: text files of the deck, and what is saved into assets", async () => {
	const saved = await me.call("asset.put", { project: "launch", name: "notes.md", base64: Buffer.from("# Notes\n").toString("base64") });
	assert.equal(saved.url, "#asset/launch/notes.md");
	assert.equal((await me.call("file.read", { url: saved.url })).content, "# Notes\n");
	await me.call("file.write", { url: "assets/launch/notes.md", content: "# Notes\n\nMore.\n" });
	assert.ok((await me.call("file.list", { path: "assets/launch" })).some((entry) => entry.name === "notes.md"));
	assert.equal(await (await fetch(`${core.address}/assets/launch/notes.md`)).text(), "# Notes\n\nMore.\n");
	// a moved asset still resolves by its old URL (A.1), and a removed one waits in the trash
	const moved = await me.call("file.move", { url: saved.url, to: "#asset/launch/notes-2.md" });
	assert.equal(moved.url, "#asset/launch/notes-2.md");
	assert.deepEqual([(await me.call("link.resolve", { url: saved.url })).movedTo, (await me.call("file.list", { path: "assets/launch" }))[0].changed > 0], ["#asset/launch/notes-2.md", true]);
	await me.call("file.move", { url: moved.url, to: saved.url });
	await me.call("file.write", { url: "assets/launch/old.md", content: "x" });
	await me.call("file.remove", { url: "#asset/launch/old.md" });
	assert.equal((await me.call("link.resolve", { url: "#asset/launch/old.md" })).exists, false);
	await assert.rejects(me.call("file.read", { url: ".zc/core.sqlite" }), { code: "refused" });
	await assert.rejects(me.call("file.write", { url: "../outside.txt", content: "x" }), { code: "refused" });
	// a card's part written through the API is in its history under the caller, at once
	await me.call("file.write", { url: "/cards/pricing/index.html", content: "<p>by the API</p>\n" });
	assert.equal((await me.call("card.history", { url: "#card/pricing", kind: "code", limit: 1 }))[0].caller.kind, "person");
});

test("settings and accounts", async () => {
	await me.call("settings.update", { set: { theme: "dark", screenReader: true } });
	const settings = await me.call("settings.read");
	assert.deepEqual([settings.theme, settings.screenReader, settings.deck.folder], ["dark", true, core.deck]);
	await assert.rejects(me.call("settings.update", { set: { theme: "purple" } }), { code: "bad-arguments" });
	const account = await me.call("account.add", { title: "Work key", key: "sk-test-not-real" });
	assert.equal(account.kind, "api");
	const listed = await me.call("account.list");
	assert.deepEqual(listed.map((one) => one.id), ["machine", account.id]);
	assert.ok(!JSON.stringify(listed).includes("sk-test"), "a key is never answered");
	await me.call("account.remove", { account: account.id });
	// a Claude login's folder is the core's to make: one of the person's choosing is not taken
	await assert.rejects(me.call("account.add", { title: "Mine", folder: "/tmp" }), (error) => ["refused", "bad-arguments"].includes(error.code));
});

test("app: the built-in ones are listed, a static one is served, a server one starts on its first request", async () => {
	const apps = await me.call("app.list");
	assert.deepEqual(apps.filter((app) => app.builtin).map((app) => app.name).sort(), ["agents", "code", "documents", "history", "inspector", "pictures", "preview", "progress", "settings"]);
	await me.call("file.write", { url: "apps/hello/index.html", content: "<h1>Hello</h1>" });
	assert.match(await (await fetch(`${core.address}/app/hello/`)).text(), /Hello/);
	await me.call("file.write", { url: "apps/echo/app.json", content: JSON.stringify({ title: "Echo", kind: "server", start: "node server.mjs", idleMinutes: 1 }) });
	await me.call("file.write", { url: "apps/echo/server.mjs", content: "import http from 'node:http'; http.createServer((q, s) => s.end(JSON.stringify({ path: q.url, key: !!process.env.ZIMMO_KEY, ws: process.env.ZIMMO_WS }))).listen(process.env.PORT, '127.0.0.1'); console.log('listening');" });
	const answer = await (await fetch(`${core.address}/app/echo/some/path?x=1`)).json();
	assert.equal(answer.path, "/some/path?x=1");
	assert.equal(answer.key, true);
	assert.match(answer.ws, /^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
	assert.equal((await me.call("app.list")).find((app) => app.name === "echo").status, "running");
	assert.match((await me.call("app.logs", { app: "echo" })).text, /listening/);
	// its own WebSocket passes through the core, both ways
	await me.call("file.write", { url: "apps/chat/app.json", content: JSON.stringify({ title: "Chat", kind: "server", start: "node server.mjs" }) });
	await me.call("file.write", { url: "apps/chat/server.mjs", content: "import http from 'node:http'; import { createHash } from 'node:crypto'; const s = http.createServer((q, r) => r.end('ok')); s.on('upgrade', (q, socket) => { const accept = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64'); socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n'); socket.write(Buffer.from([0x81, 5, ...Buffer.from('hello')])); }); s.listen(process.env.PORT, '127.0.0.1');" });
	const heard = await new Promise((resolve, reject) => { const socket = new WebSocket(`ws://127.0.0.1:${core.port}/app/chat/live`); socket.onmessage = (message) => { resolve(message.data); socket.close(); }; socket.onerror = () => reject(new Error("the app's WebSocket did not pass through")); });
	assert.equal(heard, "hello");
	await me.call("app.restart", { app: "echo" });
});

test("agent: a turn through its runtime, a question and its answer, its story, and undoing its turn", async () => {
	const ada = await me.call("agent.create", { name: "Ada", runtime: "echo", brief: "Says things back" });
	await me.watch(`#agent/${ada.id}`);
	const { turn } = await me.call("agent.send", { agent: ada.id, message: "hello", subject: "#card/pricing" });
	assert.equal(turn, "u1");
	await me.event("agent.event", (data) => data.agent === ada.id && data.event.kind === "usage");
	const events = await me.call("agent.events", { agent: ada.id });
	assert.deepEqual(events.map((event) => event.kind), ["status", "message", "tool.call", "tool.result", "message", "usage"]);
	assert.match(events[4].data.text, /You said: hello/);
	// a turn adds no task to Progress; the agent's record says what it was asked, and that it is over
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === ada.id).work?.status === "done", 3000, "the work over");
	assert.equal((await me.call("agent.list")).find((agent) => agent.id === ada.id).work.asked, "hello");
	assert.deepEqual(await me.call("progress.read", { agent: ada.id }), []);
	// a question waits for its answer
	await me.call("agent.send", { agent: ada.id, message: "ask me first" });
	const asked = await me.event("agent.event", (data) => data.agent === ada.id && data.event.kind === "ask");
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === ada.id).status === "asking", 3000, "the agent asking");
	await me.call("agent.answer", { agent: ada.id, ask: asked.event.data.ask, value: "Yes" });
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === ada.id).status === "idle", 5000, "the turn ended");
	// stopped while it asks, its question is taken back and the next turn runs
	await me.call("agent.send", { agent: ada.id, message: "ask again" });
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === ada.id).status === "asking", 3000, "the agent asking again");
	await me.call("agent.stop", { agent: ada.id });
	const after = await me.call("agent.send", { agent: ada.id, message: "and on" });
	await me.event("agent.event", (data) => data.agent === ada.id && data.event.turn === after.turn && data.event.kind === "usage");
	// the narrator's calls keep a story step by step
	const told = await me.call("progress.update", { agent: ada.id, changes: [{ setTask: "Say things back" }, { addStep: { title: "Listen" } }, { setCurrent: 1 }] });
	assert.equal(told.steps[0].status, "active");
	assert.equal(told.by, "person");
	assert.equal((await me.call("agent.list")).find((agent) => agent.id === ada.id).line, "Listen");
	await me.call("agent.update", { agent: ada.id, set: { name: "Ada L" } });
	await me.call("agent.stop", { agent: ada.id });
	await me.call("agent.reset", { agent: ada.id });
	assert.equal((await me.call("agent.events", { agent: ada.id })).length, 0);
	await me.call("agent.remove", { agent: ada.id });
	await assert.rejects(me.call("agent.remove", { agent: "narrator" }), { code: "refused" });
	const runtimes = await me.call("runtime.list");
	assert.ok(runtimes.find((runtime) => runtime.runtime === "echo").ready);
});

test("the tools endpoint gives an agent every call it may make, by its key", async () => {
	const refused = await fetch(`${core.address}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
	assert.equal(refused.status, 401);
	const schema = await (await fetch(`${core.address}/api/schema`)).json();
	assert.ok(Object.keys(schema.calls).length >= 70);
});

test("picture: a canvas is drawn by the engine itself, with no page open", async () => {
	const first = await me.call("picture.get", { url: "#canvas/launch-plan", width: 256 });
	assert.equal(first.stale, true);
	const ready = await me.event("picture.changed", (data) => data.url === "#canvas/launch-plan", 30_000);
	const picture = new Uint8Array(await (await fetch(`${core.address}${ready.picture}`)).arrayBuffer());
	assert.equal(new TextDecoder().decode(picture.subarray(8, 12)), "WEBP");
	assert.equal((await me.call("picture.get", { url: "#canvas/launch-plan", width: 256 })).stale, false);
});

test("another site's page is not answered", async () => {
	const answer = await fetch(`${core.address}/ws`, { headers: { origin: "https://example.com" } }).catch(() => ({ status: 0 }));
	assert.notEqual(answer.status, 101);
});
