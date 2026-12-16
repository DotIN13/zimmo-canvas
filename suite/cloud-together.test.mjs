// Edit together (spec C.9): the second kind of share. A person names others on one canvas of
// their deck, from the viewer; each of them opens its link in a browser, signed in, and the
// canvas is the same one for all: what one changes the others have at once, and each sees who
// else is here. The people named reach that canvas and nothing else of the deck, and are let go
// when its owner stops sharing.
// Needs both programs built (cargo build -p zimmod -p zimmo-cloud), the page (npm run build:page)
// and the viewer (npm run build:viewer).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { askedFrom, connect, foundIn as found, openPage, startCloud, startCore, until } from "./lib.mjs";

let cloud;
let core;
let me;
let ada;
let bo;
let cy;
let hers;
let his;
let link;

const words = async () => (await me.call("canvas.read", { canvas: "launch-plan" })).children.map((one) => one.content).filter(Boolean);

before(async () => {
	cloud = await startCloud({ viewer: true });
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Launch plan" });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", id: "title", content: "Ship before the holidays", x: 80, y: 120, fontSize: 28 } });
	await me.call("canvas.create", { title: "Ideas" });
	await me.call("canvas.insert", { canvas: "ideas", item: { type: "text", id: "secret", content: "Not for anyone else", x: 80, y: 120 } });
	ada = await cloud.account("ada@example.com", "Ada");
	bo = await cloud.account("bo@example.com", "Bo");
	cy = await cloud.account("cy@example.com", "Cy");
	const started = await me.call("sync.signin", { cloud: cloud.address, name: "Mac" });
	await cloud.approve(ada, started.code.code);
	await until(async () => (await me.call("sync.status")).state === "in-sync", 30_000, "the machine in sync");
});
after(async () => {
	await hers?.close();
	await his?.close();
	me?.close();
	await core?.stop();
	await cloud?.stop();
});

test("a canvas's owner names the people who edit it with them, and is told what they are sent (C.9)", async () => {
	hers = await openPage(`${cloud.address}/#canvas/launch-plan`, { cookie: ada, width: 1200, height: 760 });
	const page = hers.page;
	await page.locator(".z-zoom-level").waitFor({ timeout: 20_000 });
	await page.locator(".zc-canvas-more").click();
	await page.locator(".z-menu-item:has-text('Edit together')").click();
	const sheet = page.locator(".zc-sheet");
	await sheet.locator("input.z-input").first().waitFor();
	const said = await sheet.textContent();
	assert.match(said, /whole history/, "the sheet says an editor is sent the canvas's history");
	assert.match(said, /Nothing else of your deck/);
	assert.doesNotMatch(said, /[–—·]/, "no dashes or middle dots");
	// nobody named: nothing is shared
	await sheet.locator("button:has-text('Share to edit together')").click();
	await page.locator(".z-notice:has-text('Name at least one person')").waitFor();
	await sheet.locator("input.z-input").first().fill("bo@example.com");
	await sheet.locator("button:has-text('Share to edit together')").click();
	const field = sheet.locator(".zc-link input");
	await field.waitFor();
	link = await field.inputValue();
	assert.match(link, new RegExp(`^${cloud.address}/s/[a-z0-9]{8,64}$`), "the link is at the cloud's one address");
	await sheet.locator("button:has-text('Save who may edit')").waitFor();
	await sheet.locator("button:has-text('Close')").click();
	await sheet.waitFor({ state: "detached" });
	// opened again, the sheet finds the share it made
	await page.locator(".zc-canvas-more").click();
	await page.locator(".z-menu-item:has-text('Edit together')").click();
	await page.locator(".zc-sheet .zc-link input").waitFor();
	assert.equal(await page.locator(".zc-sheet input.z-input").first().inputValue(), "bo@example.com");
	if (process.env.ZIMMO_SHOTS) {
		await page.waitForTimeout(400);
		await page.screenshot({ path: `${process.env.ZIMMO_SHOTS}/together-sheet.png` });
	}
	await page.keyboard.press("Escape");
	await page.locator(".zc-sheet").waitFor({ state: "detached" });
	await page.locator(".zc-canvas-menu").waitFor({ state: "detached" });
	if (process.env.ZIMMO_SHOTS) await page.screenshot({ path: `${process.env.ZIMMO_SHOTS}/together-owner.png` });
});

test("someone named opens the link and edits the same canvas, and both see who is here (C.9)", async () => {
	his = await openPage(link, { cookie: bo, width: 1200, height: 760 });
	const page = his.page;
	await page.locator(".z-zoom-level").waitFor({ timeout: 20_000 });
	// the canvas itself, in edit mode, with whose it is; no Home, no menu to rename or trash it
	await page.locator(".z-tools").waitFor();
	assert.ok((await page.locator(".z-desktop-name").textContent()).includes("Launch plan"));
	assert.equal((await page.locator(".zc-shared-by").textContent()).trim(), "Shared by Ada");
	await page.locator(".zc-state-together").waitFor();
	assert.equal(await page.locator(".zc-canvas-more").count(), 0);
	assert.equal(await found(page, "holidays"), "1 of 1", "it holds what the owner's machine made");

	// what the guest writes is the owner's, in their browser and on their machine
	await page.mouse.dblclick(820, 560);
	await page.waitForSelector(".z-stage-field");
	await page.keyboard.type("Written by Bo");
	await page.keyboard.press("Escape");
	await until(async () => (await words()).includes("Written by Bo"), 15_000, "the guest's text on the owner's machine");
	await until(async () => (await found(hers.page, "Written by Bo")) === "1 of 1", 15_000, "and in the owner's browser");
	// and the owner's change is the guest's
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", id: "mac", content: "Added on the Mac", x: 80, y: 340 } });
	await until(async () => (await found(page, "Added on the Mac")) === "1 of 1", 15_000, "the machine's text in the guest's browser");

	// each sees the other's face in the top row
	await hers.page.mouse.move(500, 400);
	await page.mouse.move(600, 420);
	await until(async () => (await page.locator(".zc-here-face").allTextContents()).join("") === "A", 15_000, "the owner shown to the guest");
	await until(async () => (await hers.page.locator(".zc-here-face").allTextContents()).join("") === "B", 15_000, "the guest shown to the owner");
	if (process.env.ZIMMO_SHOTS) {
		await hers.page.mouse.move(520, 300);
		await page.waitForTimeout(600);
		await page.screenshot({ path: `${process.env.ZIMMO_SHOTS}/together-guest.png` });
	}
	assert.deepEqual(his.errors, [], "the guest's page said no error");
	assert.deepEqual(hers.errors, [], "the owner's page said no error");
});

test("the people named reach that canvas and nothing else of the deck; nobody else reaches it at all (C.9)", async () => {
	const id = link.split("/s/")[1];
	const list = await askedFrom(his.page, "canvas.list", {}, { share: id });
	assert.deepEqual(list.value.map((one) => one.name), ["launch-plan"], "a guest is told of one canvas");
	const other = await askedFrom(his.page, "canvas.read", { canvas: "ideas" }, { share: id });
	assert.equal(other.error?.code, "not-shared");
	const home = await askedFrom(his.page, "canvas.read", { canvas: "home" }, { share: id });
	assert.equal(home.error?.code, "not-shared");
	const made = await askedFrom(his.page, "canvas.create", { title: "Mine now" }, { share: id });
	assert.equal(made.error?.code, "not-shared");
	// someone signed in but not named: the link opens nothing, and no socket
	const stranger = await fetch(`${link}/share.json`, { headers: { cookie: cy } });
	assert.equal(stranger.status, 404);
	const anyone = await fetch(`${link}/share.json`);
	assert.ok([401, 404].includes(anyone.status), "and nothing for someone not signed in");
	const their = await openPage(`${cloud.address}/account`, { cookie: cy });
	await assert.rejects(askedFrom(their.page, "canvas.list", {}, { share: id }), /no socket/);
	await their.close();
});

test("when its owner stops sharing, the guest's page says so and changes nothing more (C.9)", async () => {
	const page = hers.page;
	await page.locator(".zc-canvas-more").click();
	await page.locator(".z-menu-item:has-text('Edit together')").click();
	await page.locator(".zc-sheet button:has-text('Stop sharing')").click();
	await page.locator(".zc-sheet button:has-text('Share to edit together')").waitFor();
	await page.keyboard.press("Escape");
	// the guest's page says where it is every few seconds: at the next word it is let go
	await his.page.mouse.move(640, 400);
	await his.page.locator(".z-stage-hint:has-text('no longer shared with you')").waitFor({ timeout: 25_000 });
	await his.page.locator(".z-tools").waitFor({ state: "detached" });
	assert.equal((await fetch(link, { headers: { cookie: bo } })).status, 404, "its link opens nothing");
	// the owner's canvas is as it was, the guest's text included
	assert.ok((await words()).includes("Written by Bo"));
	await until(async () => (await page.locator(".zc-here-face").count()) === 0, 5000, "nobody else here any more");
});
