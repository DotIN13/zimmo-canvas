// The deck in a browser (spec 3.24, C.9): Zimmo Cloud serves its viewer to a signed-in person, and
// the viewer draws and edits the deck's canvases with the same stage and engine as a machine. A
// cloud with the viewer, a machine signed in to it, and two browsers on the cloud: what one changes
// the others have, and all end the same.
// Needs both programs built (cargo build -p zimmod -p zimmo-cloud), the page (npm run build:page)
// and the viewer (npm run build:viewer).

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { askedFrom, connect, foundIn as found, openPage, startCloud, startCore, until } from "./lib.mjs";

let cloud;
let core;
let me;
let cookie;
let web;
let other;

/** The words of every text on the machine's canvas. */
const words = async (canvas = "launch-plan") => (await me.call("canvas.read", { canvas })).children.map((one) => one.content).filter(Boolean);

before(async () => {
	cloud = await startCloud({ viewer: true });
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Launch plan" });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", id: "title", content: "Ship before the holidays", x: 80, y: 80, fontSize: 28 } });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "rectangle", id: "box", x: 80, y: 160, width: 220, height: 120, fill: "#d5e0ee" } });
	await me.call("canvas.create", { title: "Ideas" });
	cookie = await cloud.account("ada@example.com");
	const started = await me.call("sync.signin", { cloud: cloud.address, name: "Mac" });
	await cloud.approve(cookie, started.code.code);
	await until(async () => (await me.call("sync.status")).state === "in-sync", 30_000, "the machine in sync");
});
after(async () => {
	await web?.close();
	await other?.close();
	me?.close();
	await core?.stop();
	await cloud?.stop();
});

test("the cloud's front door is Home for a signed-in person, and the account page for anyone else (3.24)", async () => {
	web = await openPage(cloud.address, { cookie, width: 1200, height: 760 });
	const page = web.page;
	// Home is a canvas, drawn by the engine: its zoom corner, the way to make a canvas, and no list
	await page.locator(".z-desktop-home .z-zoom-level").waitFor({ timeout: 20_000 });
	await page.locator(".z-home-new:has-text('New canvas')").waitFor();
	assert.equal(await page.locator(".zc-canvas").count(), 0, "the list is for a browser that cannot draw");
	assert.equal(await page.locator(".z-stage-failed").count(), 0);
	assert.equal((await page.locator(".z-person-face").textContent()).trim(), "A", "the person's own letter");
	// each tile is drawn from its canvas's outline, worked out in this page by the engine's own rule
	const outline = (await askedFrom(page, "canvas.read", { canvas: "home" })).value;
	const tiles = outline.children.flatMap((group) => group.children ?? []).map((tile) => tile.url);
	assert.deepEqual(tiles, ["#canvas/launch-plan", "#canvas/ideas"], "Home as the cloud holds it is the machine's");
	// the page runs script files only: nothing written into a page runs there
	const policy = (await (await page.request.get(cloud.address)).headers())["content-security-policy"];
	assert.match(policy, /script-src 'self' 'wasm-unsafe-eval';/);
	assert.match(policy, /frame-ancestors 'none'/);
	// someone not signed in is given the account page, and so is the person at /account
	const anyone = await fetch(cloud.address);
	assert.ok((await anyone.text()).includes('id="email"'), "the sign-in page");
	const account = await page.context().newPage();
	await account.goto(`${cloud.address}/account`);
	await account.locator("#canvases .c-row:has-text('Launch plan')").waitFor({ timeout: 20_000 });
	await account.locator("#open-deck a:has-text('Open your deck')").waitFor();
	await account.close();
});

test("pressing a tile opens its canvas, drawn by the engine, and a change made there reaches the machine (C.9)", async () => {
	const page = web.page;
	// the first tile of the first group, where Home fitted to this window draws it
	await page.waitForTimeout(600);
	await page.mouse.click(198, 375);
	await page.waitForFunction(() => location.hash === "#canvas/launch-plan", null, { timeout: 10_000 });
	// the stage and its own bars: the zoom corner once it is ready, the tools in edit mode
	await page.locator(".z-zoom-level").waitFor({ timeout: 20_000 });
	await page.locator(".z-tools").waitFor();
	assert.ok((await page.locator(".z-desktop-name").textContent()).includes("Launch plan"));
	assert.equal(await page.locator(".z-stage-failed").count(), 0);
	assert.equal(await found(page, "holidays"), "1 of 1", "the engine holds the canvas the machine made");

	// a double press on empty ground starts a text; what is typed is the machine's a moment later
	await page.mouse.dblclick(900, 620);
	await page.waitForSelector(".z-stage-field");
	await page.keyboard.type("Written in the browser");
	await page.keyboard.press("Escape");
	await until(async () => (await words()).includes("Written in the browser"), 15_000, "the browser's text on the machine");
	assert.deepEqual(web.errors, [], "the page said no error");
});

test("a machine's change is drawn in the viewer, and two browsers end the same (C.9)", async () => {
	const page = web.page;
	// a second browser on the same account, straight to the canvas by its address
	other = await openPage(`${cloud.address}/#canvas/launch-plan`, { cookie });
	await other.page.locator(".z-zoom-level").waitFor({ timeout: 20_000 });
	assert.equal(await found(other.page, "Written in the browser"), "1 of 1", "it opens with what the first browser wrote");

	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", id: "mac", content: "Added on the Mac", x: 80, y: 340 } });
	await until(async () => (await found(page, "Added on the Mac")) === "1 of 1", 15_000, "the machine's text in the first browser");
	await until(async () => (await found(other.page, "Added on the Mac")) === "1 of 1", 15_000, "the machine's text in the second browser");

	// the second browser writes; the first has it, and so does the machine
	await other.page.mouse.dblclick(900, 420);
	await other.page.waitForSelector(".z-stage-field");
	await other.page.keyboard.type("From the second browser");
	await other.page.keyboard.press("Escape");
	await until(async () => (await found(page, "second browser")) === "1 of 1", 15_000, "the second browser's text in the first");
	await until(async () => (await words()).includes("From the second browser"), 15_000, "and on the machine");

	// all three hold the same canvas: the cloud's own copy reads as the machine's does
	const held = (await askedFrom(page, "canvas.read", { canvas: "launch-plan" })).value;
	const mine = await me.call("canvas.read", { canvas: "launch-plan" });
	assert.deepEqual(held.children.map((one) => one.content ?? one.type).sort(), mine.children.map((one) => one.content ?? one.type).sort());
	assert.equal(mine.children.length, 5);
	assert.deepEqual([...web.errors, ...other.errors], [], "neither page said an error");
});

test("a canvas is made, renamed, trashed and brought back from the browser, and the machine has each (3.24, C.9)", async () => {
	const page = web.page;
	const listed = async () => (await me.call("canvas.list")).map((canvas) => `${canvas.name}: ${canvas.title} (${canvas.group})`).sort();
	await page.locator(".z-desktop-name").click();
	await page.locator(".z-home-new").waitFor({ timeout: 15_000 });
	// made: it opens with its title ready to be typed, and the machine has it with its tile in New
	await page.locator(".z-home-new").click();
	await page.locator(".z-renaming input").waitFor({ timeout: 10_000 });
	assert.equal(new URL(page.url()).hash, "#canvas/untitled-canvas");
	await until(async () => (await listed()).includes("untitled-canvas: Untitled canvas (New)"), 15_000, "the new canvas on the machine");
	await page.keyboard.type("Made in the browser");
	await page.keyboard.press("Enter");
	await page.locator(".z-desktop-name:has-text('Made in the browser')").waitFor();
	await until(async () => (await listed()).includes("untitled-canvas: Made in the browser (New)"), 15_000, "its new title on the machine");
	// a name made on the machine meanwhile is the browser's too: the same rule names both
	const beside = await me.call("canvas.create", { title: "Untitled canvas" });
	assert.equal(beside.name, "untitled-canvas-2");

	// trashed: nothing is asked first, Home comes forward, and Undo, offered for a few seconds, brings it
	// back whole, with its tile in the group it stood in. A page that had it open loads itself again then
	// (B.7), so this one does nothing more with it
	await page.locator(".zc-canvas-more").click();
	await page.locator(".zc-canvas-menu >> text=Move to the trash").click();
	await page.locator(".z-home-new").waitFor({ timeout: 10_000 });
	await page.locator(".z-notice:has-text('Moved Made in the browser to the trash') >> text=Undo").click();
	await until(async () => (await listed()).includes("untitled-canvas: Made in the browser (New)"), 15_000, "the canvas back on the machine");
	const home = await me.call("home.read");
	const tiles = home.children.flatMap((group) => group.children ?? []).map((tile) => tile.url);
	assert.equal(tiles.filter((url) => url === "#canvas/untitled-canvas").length, 1, "one tile for it, no more");
	assert.deepEqual(web.errors, [], "the page said no error");
});

test("what only a machine can do says so, and nothing is offered that the cloud cannot do (C.9)", async () => {
	// a browser of its own: the one before may be about to load itself again
	await web.close();
	web = await openPage(`${cloud.address}/#canvas/launch-plan`, { cookie, width: 1200, height: 760 });
	const page = web.page;
	await page.locator(".z-tools").waitFor({ timeout: 20_000 });
	// no card tool, no file to put in, nobody to ask
	assert.equal(await page.locator(".z-tools [title*='card' i]").count(), 0, "no card tool where there is nothing to choose a card with");
	const refused = await askedFrom(page, "agent.list", {});
	assert.deepEqual(refused.error, { code: "machine-only", message: "This needs one of your machines" });
	// a canvas that is not there says so, and leads back to Home
	await page.goto(`${cloud.address}/#canvas/nowhere`);
	await page.locator(".z-stage-hint:has-text('This canvas is not in your deck')").waitFor({ timeout: 15_000 });
	await page.locator(".z-stage-hint >> text=Every canvas").click();
	await page.locator(".z-desktop-home .z-home-new").waitFor({ timeout: 15_000 });
});

test("a card of the deck runs in the browser as on a machine, and its state is the deck's (C.9, D.9)", async () => {
	// a card that counts presses in its state: what it shows is what the deck holds
	const html = `<button id="b" style="margin:16px;padding:8px 16px;font:600 20px system-ui">0</button>
<script type="module">export default function (zimmo) {
	const button = zimmo.root.getElementById("b");
	const show = () => (button.textContent = String(zimmo.state.get("count") ?? 0));
	show();
	zimmo.on("state", show);
	button.addEventListener("click", () => { void zimmo.state.set("count", (zimmo.state.get("count") ?? 0) + 1); show(); });
}</script>`;
	await me.call("card.create", { title: "Counter", name: "counter", html, size: { width: 320, height: 140 } });
	await me.call("canvas.create", { title: "Cards" });
	await me.call("canvas.insert", { canvas: "cards", item: { type: "card", id: "counter-card", url: "#card/counter", x: 80, y: 80, width: 320, height: 140 } });
	await me.call("state.set", { url: "#card/counter", key: "count", value: 4 });
	await until(async () => (await me.call("sync.status")).state === "in-sync", 30_000, "the card synced");

	const page = web.page;
	const asked = [];
	page.on("response", (response) => { const path = new URL(response.url()).pathname; if (path.startsWith("/cards/")) asked.push(`${path} ${(response.headers()["content-type"] ?? "").split(";")[0]}`); });
	await page.goto(`${cloud.address}/#canvas/cards`);
	const shown = () => page.evaluate(() => document.querySelector(".zimmo-host[data-kind='card'] .zimmo-card-host")?.shadowRoot?.getElementById("b")?.textContent ?? null);
	// it runs in a shadow root of the page, in no frame, with the state the machine set
	await until(async () => (await shown()) === "4", 30_000, "the card running with its state");
	assert.equal(await page.locator("iframe").count(), 0, "no frame on the page");
	// its page was read as text and its script asked for as a file: nothing was written into the page to run
	assert.ok(asked.includes("/cards/counter/index.html text/plain"), asked.join(", "));
	assert.ok(asked.includes("/cards/counter/index.html.m0.js text/javascript"), asked.join(", "));

	// pressed in the browser, in browse mode: the card sets its state, and the machine has it
	await page.locator(".z-mode button[title^='Browse']").click();
	await page.locator(".z-mode[data-mode='browse']").waitFor();
	await page.locator(".zimmo-host[data-kind='card'] #b").click();
	await until(async () => (await shown()) === "5", 10_000, "the press counted");
	await until(async () => (await me.call("state.read", { url: "#card/counter" })).count === 5, 15_000, "the count on the machine");
	// changed on the machine: the card in the browser hears it and shows it
	await me.call("state.set", { url: "#card/counter", key: "count", value: 9 });
	await until(async () => (await shown()) === "9", 15_000, "the machine's count in the browser");
	// its code changed on the machine, as an agent edits a card's file: the card in the browser starts again with it
	writeFileSync(join(core.deck, "cards", "counter", "index.html"), html.replace('String(zimmo.state.get("count") ?? 0)', '"Count " + String(zimmo.state.get("count") ?? 0)'));
	await until(async () => (await shown()) === "Count 9", 30_000, "the card's new code in the browser");
	assert.deepEqual(web.errors, [], "the page said no error");
});
