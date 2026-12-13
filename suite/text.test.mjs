// Selecting drawn text on the canvas in browse mode (spec C.6), with the mouse, in this machine's
// Chrome against the real core and the built page: a selection starts anywhere (on the words, beside
// them, on empty canvas), at once with no rest first, runs from one text into the next in reading
// order, and two presses take a word.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

/** Two texts one under the other, and a small card off to the right whose box tells where the canvas is on the screen. Canvas units. */
const BOARD = [
	{ type: "text", id: "title", x: 100, y: 100, content: "Launch plan for spring", fontSize: 28, fill: "#16181d" },
	{ type: "text", id: "body", x: 100, y: 160, width: 420, textGrowth: "fixed-width", content: "Ship the reader on Friday and tell everyone who asked.", fontSize: 18, fill: "#16181d" },
	{ type: "card", id: "mark", name: "Mark", url: "#card/mark", x: 760, y: 100, width: 120, height: 80 },
];

let core;
let me;
let browser;
let page;
before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Words" });
	await me.call("card.create", { title: "Mark", name: "mark", html: "<title>Mark</title><div class=\"doc\">Here</div>", size: { width: 120, height: 80 } });
	for (const item of BOARD) await me.call("canvas.insert", { canvas: "words", item });
	await me.call("desktop.show", { canvas: "words" });
	browser = await openPage(core.address, { width: 1280, height: 800 });
	page = browser.page;
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Words"), null, { timeout: 20_000 });
	await page.waitForSelector(".z-desktop-front .z-stage[data-canvas='words']", { timeout: 20_000 });
	await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").waitFor({ timeout: 15_000 });
	// browse mode, where text is selected
	await page.keyboard.press("e");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await page.waitForTimeout(600);
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
});

/** Where a canvas point is on the screen, worked out from where the page draws the card (760, 100, 120 wide). */
async function screen(x, y) {
	const card = await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").boundingBox();
	const zoom = card.width / 120;
	return [card.x + (x - 760) * zoom, card.y + (y - 100) * zoom];
}
const said = () => page.evaluate(() => document.getSelection().toString().replace(/\s+/g, " ").trim());
async function drag(from, to) {
	await page.mouse.move(...(await screen(...from)));
	await page.mouse.down();
	await page.mouse.move(...(await screen(...to)), { steps: 10 });
	await page.mouse.up();
}

test("C.6 a selection starts on empty canvas, at once, and runs from one text into the next", async () => {
	// from empty canvas left of the title, with no rest first, into the middle of the body
	await drag([60, 112], [300, 170]);
	const words = await said();
	assert.match(words, /^Launch plan for spring ?Ship the reader/, words);
	assert.ok(!words.includes("everyone"), `stops where the pointer was: ${words}`);
	// what Copy takes is the document's words
	assert.ok(await page.evaluate(() => document.querySelector("[data-text] [data-item='title']") !== null), "the title's lines were made");
});

test("C.6 a press on a word and a drag selects at once, with no rest first; a press on empty canvas lets it go", async () => {
	await page.mouse.move(...(await screen(700, 400)));
	await page.mouse.down();
	await page.mouse.up();
	assert.equal(await said(), "", "a press on empty canvas lets the selection go");
	await drag([96, 112], [250, 112]);
	assert.match(await said(), /^Launch pla/);
});

test("C.6 two presses take a word, three a line", async () => {
	const [x, y] = await screen(150, 170);
	await page.mouse.click(x, y, { clickCount: 2 });
	await until(async () => /^[a-z]+$/i.test(await said()), 3000, "the word pressed");
	await page.waitForTimeout(500);
	await page.mouse.click(x, y, { clickCount: 3 });
	await until(async () => /^Ship the reader on Friday/.test(await said()) && !(await said()).includes("Launch"), 3000, "its line");
});

test("the page said nothing went wrong", () => {
	assert.deepEqual(browser.errors, []);
});
