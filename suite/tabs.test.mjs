// Several browser tabs on one deck (spec 3.1, C.4): each keeps its own canvas in front and its own
// open chats, and what an agent shows lands in the tab used last.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect, openPage, startCore } from "./lib.mjs";

let core, me, browser, one, two, ada, bob;
const title = (page, words) => page.waitForFunction((words) => document.querySelector(".z-desktop-front .z-desktop-name")?.textContent?.includes(words), words, { timeout: 10_000 });
const shows = (page) => page.evaluate(() => document.querySelector(".z-desktop-front .z-desktop-name")?.textContent);
const chats = (page) => page.frameLocator(".z-layer[data-app='agents'] iframe").locator(".l-chat").evaluateAll((all) => all.map((chat) => chat.dataset.agent).sort());
const face = (page, agent) => page.frameLocator(".z-layer[data-app='agents'] iframe").locator(`.l-face[data-agent='${agent.id}']`);
/** Turns to a tab, as a person does: headless pages all think they have the focus, so it is said. */
const turnTo = async (page) => {
	for (const other of [one, two]) await other.evaluate((mine) => { document.hasFocus = () => mine; if (mine) window.dispatchEvent(new Event("focus")); }, other === page);
	const shown = await page.evaluate(() => location.hash);
	await until(inFront, shown);
};
const until = async (what, wanted) => {
	const end = Date.now() + 8000;
	let now;
	while (Date.now() < end) {
		if (JSON.stringify((now = await what())) === JSON.stringify(wanted)) return;
		await new Promise((done) => setTimeout(done, 60));
	}
	assert.deepEqual(now, wanted);
};
const inFront = async () => (await me.call("workspace.read")).desktop;

before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	for (const name of ["Interviews", "Game", "Third"]) await me.call("canvas.create", { title: name });
	for (const name of ["left", "right", "extra"]) await me.call("card.create", { title: name, name, html: `<title>${name}</title><p>${name}</p>` });
	ada = await me.call("agent.create", { name: "Ada", runtime: "echo" });
	bob = await me.call("agent.create", { name: "Bob", runtime: "echo" });
	browser = await openPage(`${core.address}/#canvas/interviews`);
	one = browser.page;
	await title(one, "Interviews");
	two = await one.context().newPage();
	await two.goto(`${core.address}/#canvas/game`);
	await title(two, "Game");
	await turnTo(one);
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
});

test("each tab shows the canvas its address names, and is named after it", async () => {
	assert.match(await shows(one), /Interviews/);
	assert.match(await shows(two), /Game/);
	assert.match(await one.title(), /^Interviews/);
	assert.match(await two.title(), /^Game/);
	await until(inFront, "#canvas/interviews");
});

test("switching canvas in one tab leaves the other, and a reload stays", async () => {
	await turnTo(two);
	// the core follows the tab in use
	await until(inFront, "#canvas/game");
	await two.evaluate(() => (location.hash = "#canvas/third"));
	await title(two, "Third");
	await one.waitForTimeout(500);
	assert.match(await shows(one), /Interviews/);
	await two.reload();
	await title(two, "Third");
	await two.evaluate(() => (location.hash = "#canvas/game"));
	await title(two, "Game");
	assert.match(await shows(one), /Interviews/);
});

test("a window opens on the canvas of the tab in use, and shows only there", async () => {
	await turnTo(one);
	await me.call("window.open", { url: "#card/left" });
	await one.waitForSelector(".z-window");
	await turnTo(two);
	assert.equal(await two.locator(".z-window").count(), 0);
	await me.call("window.open", { url: "#card/right" });
	await two.waitForSelector(".z-window");
	await one.waitForTimeout(300);
	assert.equal(await one.locator(".z-window").count(), 1);
	assert.deepEqual((await me.call("window.list", { desktop: "#canvas/interviews" })).map((w) => w.url), ["#card/left"]);
	assert.deepEqual((await me.call("window.list", { desktop: "#canvas/game" })).map((w) => w.url), ["#card/right"]);
});

test("each tab has its own open chats, which a reload brings back", async () => {
	await turnTo(one);
	await face(one, ada).click();
	await until(() => chats(one), [ada.id]);
	await two.waitForTimeout(600);
	assert.deepEqual(await chats(two), []);
	await turnTo(two);
	await face(two, bob).click();
	await until(() => chats(two), [bob.id]);
	await one.waitForTimeout(600);
	assert.deepEqual(await chats(one), [ada.id]);
	await turnTo(one);
	await one.waitForTimeout(600);
	assert.deepEqual([await chats(one), await chats(two)], [[ada.id], [bob.id]]);
	assert.deepEqual((await me.call("workspace.read")).composer.shown, [`#agent/${ada.id}`]);
	await one.reload();
	await title(one, "Interviews");
	await until(() => chats(one), [ada.id]);
	assert.deepEqual(await chats(two), [bob.id]);
});

test("turned between quickly, neither tab moves, and the last one turned to stands", async () => {
	const [first, second] = [await shows(one), await shows(two)];
	for (let turn = 0; turn < 12; turn++) {
		const mine = turn % 2 ? one : two;
		await mine.evaluate(() => window.dispatchEvent(new Event("focus")));
		await one.waitForTimeout(turn * 4);
	}
	await one.waitForTimeout(700);
	assert.deepEqual([await shows(one), await shows(two)], [first, second]);
	await until(inFront, await one.evaluate(() => location.hash));
	assert.deepEqual([await chats(one), await chats(two)], [[ada.id], [bob.id]]);
});

test("a canvas shown by an agent comes up in the tab used last alone", async () => {
	await turnTo(two);
	await me.call("desktop.show", { canvas: "third" });
	await title(two, "Third");
	await one.waitForTimeout(400);
	assert.match(await shows(one), /Interviews/);
});

test("a canvas opens in a new browser tab from its tile on Home", async () => {
	await turnTo(one);
	await one.evaluate(() => (location.hash = "#canvas/home"));
	await title(one, "Home");
	const menu = one.locator(".z-home-tile-menu");
	const { width, height } = one.viewportSize();
	// the tiles are drawn by the engine: a right press over one opens its menu
	for (let y = 120; y < height - 100 && !(await menu.isVisible()); y += 60)
		for (let x = 80; x < width - 80 && !(await menu.isVisible()); x += 90) await one.mouse.click(x, y, { button: "right" });
	const [made] = await Promise.all([one.context().waitForEvent("page"), menu.getByText("Open in a new browser tab").click()]);
	await made.waitForFunction(() => /^#canvas\/(interviews|game|third)$/.test(location.hash) && !document.title.startsWith("Home"));
	assert.match(await shows(one), /Home/);
	await made.close();
});
