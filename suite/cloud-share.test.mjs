// A shared canvas in a browser (spec B.10, C.9): a share's link opens the same viewer a person's
// own deck opens in, at the cloud's one address, and it stands in one of two states. Not trusted,
// nothing of it runs: each card is its picture and its still page. Trusted, its cards run in the
// page. There is no frame around anything and no second address.
// Needs both programs built (cargo build -p zimmod -p zimmo-cloud), the page (npm run build:page)
// and the viewer (npm run build:viewer).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect, openPage, startCloud, startCore, until } from "./lib.mjs";

// a card whose script changes what it shows: 12 as written, 42 once it runs
const CARD = `<div style="padding:16px;font:600 20px system-ui">Seats: <span id="n">12</span></div>
<script type="module">export default function (zimmo) { zimmo.root.getElementById("n").textContent = String(6 * 7); }</script>`;

let cloud;
let core;
let me;
let cookie;
let machine;
let web;
let link;
const errors = [];

/** The words of a card's page as it stands in the viewer: its shadow root's text. */
const inCard = (page, selector) => page.evaluate((selector) => document.querySelector(selector)?.shadowRoot?.querySelector(".card-body")?.textContent?.replace(/\s+/g, " ").trim() ?? null, selector);

before(async () => {
	cloud = await startCloud({ viewer: true });
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Launch plan" });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", id: "title", content: "Ship before the holidays", x: 80, y: 80, fontSize: 28 } });
	await me.call("card.create", { title: "Seats", name: "seats", html: CARD, size: { width: 360, height: 160 } });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "card", id: "seats-card", url: "#card/seats", x: 80, y: 180, width: 360, height: 160 } });
	await me.call("desktop.show", { canvas: "launch-plan" });
	// the machine's own page draws the card once, so the copy has its picture
	machine = await openPage(core.address);
	await machine.page.waitForSelector(".z-desktop-name");
	cookie = await cloud.account("ada@example.com");
	const started = await me.call("sync.signin", { cloud: cloud.address, name: "Mac" });
	await cloud.approve(cookie, started.code.code);
	await until(async () => (await me.call("sync.status")).state === "in-sync", 30_000, "the machine in sync");
	await until(async () => !JSON.stringify((await me.call("share.preview", { canvas: "launch-plan" })).left ?? {}).includes("no picture"), 30_000, "the card's picture drawn");
	link = (await me.call("share.create", { canvas: "launch-plan", live: true, licence: "CC BY 4.0" })).address;
});
after(async () => {
	await web?.close();
	await machine?.close();
	me?.close();
	await core?.stop();
	await cloud?.stop();
});

test("a share's link opens the viewer at the cloud's one address, for someone not signed in (B.10, C.9)", async () => {
	assert.match(link, new RegExp(`^${cloud.address}/s/[a-z0-9]{22}$`), "the link is at the cloud's own address");
	web = await openPage(link, { width: 1200, height: 760 });
	const page = web.page;
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
	// the canvas is drawn by the engine, with its title and whose it is
	await page.locator(".z-zoom-level").waitFor({ timeout: 20_000 });
	await page.locator(".z-desktop-name:has-text('Launch plan')").waitFor();
	await page.locator(".zc-shared-by:has-text('Shared by Ada')").waitFor();
	await page.locator(".zc-state-still:has-text('Runs no code')").waitFor();
	await page.locator(".zc-licence:has-text('CC BY 4.0')").waitFor();
	await page.locator(".zc-sign-in:has-text('Sign in')").waitFor();
	assert.equal(await page.locator(".z-stage-failed").count(), 0);
	// looked at, not changed: no tools, no mode to switch
	assert.equal(await page.locator(".z-tools, .z-mode").count(), 0);
	// nothing is in a frame, and no deck was opened for it
	assert.equal(await page.locator("iframe").count(), 0, "no frame on the page");
	assert.equal(page.frames().length, 1);
	// its words are the engine's to find
	await page.keyboard.press("Meta+f");
	await page.locator(".z-find input").fill("holidays");
	assert.match((await page.locator(".z-find-count").textContent()).trim(), /^1/);
	await page.keyboard.press("Escape");
});

test("not trusted, a card is its picture and its still page, and none of its code is loaded (B.10)", async () => {
	const page = web.page;
	const asked = [];
	page.on("request", (request) => asked.push(new URL(request.url()).pathname));
	const card = page.locator(".zimmo-host[data-kind='card'] .zimmo-still");
	await card.waitFor({ timeout: 20_000 });
	const picture = card.locator("img.zimmo-still-picture");
	await until(async () => (await picture.evaluate((img) => img.complete && img.naturalWidth > 0)) === true, 15_000, "the card's picture shown");
	assert.match(await picture.getAttribute("src"), /^\/s\/[a-z0-9]{22}\/files\/[0-9a-f]+\.webp$/);
	assert.equal(await page.locator(".zimmo-card").count(), 0, "no card runs");
	// Look inside: the page as it was written, in this page, with nothing that runs
	await card.hover();
	await card.locator("button:has-text('Look inside')").click();
	await until(async () => (await inCard(page, ".zimmo-still-page")) !== null, 10_000, "the still page placed");
	assert.equal(await inCard(page, ".zimmo-still-page"), "Seats: 12", "as written: its script never ran");
	assert.equal(await page.locator("iframe").count(), 0);
	await card.locator("button:has-text('Picture')").click();
	assert.equal(await page.locator(".zimmo-still-page").count(), 0);
	assert.ok(!asked.some((path) => path.includes("/live/")), `nothing of its code was asked for: ${asked.join(" ")}`);
	// the still page is never a page of the cloud's: opened alone it is words
	const still = await fetch(`${link}/${asked.find((path) => path.includes("/still/")).split("/").slice(3).join("/")}`);
	assert.match(still.headers.get("content-type"), /^text\/plain/);
	assert.ok(!/sandbox/.test(still.headers.get("content-security-policy") ?? ""));
});

test("trusted by the person, its cards run in the page; trust taken back, they are pictures again (B.10)", async () => {
	const page = web.page;
	await page.locator(".zc-act:has-text('Trust this canvas')").click();
	const sheet = page.locator(".zc-sheet");
	await sheet.locator("text=Trust this canvas?").waitFor();
	await sheet.locator("text=/One of its cards carries code written by Ada/").waitFor();
	// saying no changes nothing
	await sheet.locator("button:has-text('Not now')").click();
	await until(async () => (await page.locator(".zc-sheet").count()) === 0, 4000, "the sheet closing");
	await page.locator(".zc-state-still").waitFor();
	await page.locator(".zc-act:has-text('Trust this canvas')").click();
	await page.locator(".zc-sheet button:has-text('Trust and run its cards')").click();
	await page.locator(".zc-state-trusted:has-text('Trusted, its cards run')").waitFor();
	// the card runs: its script wrote 42, in a shadow root of this page and in no frame
	await until(async () => (await inCard(page, ".zimmo-host[data-kind='card'] .zimmo-card-host")) === "Seats: 42", 20_000, "the card running");
	assert.equal(await page.locator("iframe").count(), 0);
	assert.equal(page.frames().length, 1);
	assert.equal(await page.locator(".zimmo-still").count(), 0);
	// trust is kept for this version: the page opened again runs it without asking
	await page.reload();
	await page.locator(".zc-state-trusted").waitFor({ timeout: 20_000 });
	await until(async () => (await inCard(page, ".zimmo-host[data-kind='card'] .zimmo-card-host")) === "Seats: 42", 20_000, "the card running after a reload");
	// and taken back from the top row
	await page.locator(".zc-state-trusted").click();
	await page.locator(".zc-state-still").waitFor();
	await page.locator(".zimmo-host[data-kind='card'] .zimmo-still").waitFor({ timeout: 15_000 });
	assert.equal(await page.locator(".zimmo-card").count(), 0);
});

test("Fork says how to make it one's own, and a link that opens nothing says so (B.10)", async () => {
	const page = web.page;
	await page.locator(".zc-act:has-text('Fork')").click();
	const sheet = page.locator(".zc-sheet");
	await sheet.locator("text=Make it your own").waitFor();
	assert.equal(await sheet.locator("input").inputValue(), link);
	await sheet.locator("button:has-text('Done')").click();
	assert.equal(await page.locator("a[title='Report this canvas']").getAttribute("href"), `/report/${link.split("/").pop()}`);
	const gone = await fetch(`${cloud.address}/s/nosuchshare0000000000a`);
	assert.equal(gone.status, 404);
	assert.ok((await gone.text()).includes("Nothing is shared here"));
});

test("the page said nothing went wrong", () => {
	assert.deepEqual(errors, []);
});
