// The frame around every desktop and what is done on a canvas (spec 3.1 to 3.4, 3.9, 3.14, 3.15), in
// this machine's Chrome against the real core and the built page: each check does what a person would
// do and looks at what the page then shows.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "./lib.mjs";
import { agentNamed, browser, CARD, chat, closeWindows, core, editOff, editOn, faceOf, inCard, layer, me, onScreen, page, startScreens, stopScreens } from "./screens.mjs";

before(() => startScreens({ canvas: false }));
after(stopScreens);

test("3.1 the frame around every desktop: its name, browse or edit, open anything, theme, and the agents over it", async () => {
	assert.equal((await page.textContent(".z-desktop-name")).trim(), "Home");
	for (const part of [".z-seg", ".z-open-anything", ".z-pair", ".z-layers"]) assert.ok(await page.isVisible(part), part);
	// the agents are the Agents app's layer (D.16): a face for each, and a bar with Progress and New agent
	await layer().locator(".l-face").first().waitFor({ timeout: 15_000 });
	for (const part of [".l-bar .l-progress", ".l-bar .l-plus", ".l-bar .l-tuck"]) assert.ok(await layer().locator(part).isVisible(), part);
});

test("3.4 open anything finds a canvas and Enter makes it the desktop", async () => {
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("launch plan");
	await page.waitForSelector(".z-launcher-row.z-on strong:text('Launch plan')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan"));
	await until(async () => (await me.call("workspace.read")).desktop === "#canvas/launch-plan", 4000, "the core told which canvas is in front");
});

test("3.2 browse: a card on the canvas is live, its buttons work at once, and its state is saved", async () => {
	// a canvas opens in edit mode: browse is the control's left half
	await page.click(".z-seg button:nth-child(1)");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await inCard("#count").waitFor({ timeout: 15_000 });
	assert.equal(await inCard("#count").textContent(), "12 seats");
	await inCard("#more").click();
	await until(async () => (await inCard("#count").textContent()) === "13 seats", 3000, "the card redrawn");
	await until(async () => (await me.call("state.read", { url: "#card/seats" })).seats === 13, 3000, "the state saved in the core");
	// changed from elsewhere, the card hears it and no refresh is needed
	await me.call("state.set", { url: "#card/seats", key: "seats", value: 20 });
	await until(async () => (await inCard("#count").textContent()) === "20 seats", 3000, "the card told of the change");
});

test("D.9 a card's code changed by an agent refreshes it with its state as it was", async () => {
	await me.call("file.write", { url: "cards/seats/index.html", content: CARD.replace(" seats\"", " seats now\"") });
	await until(async () => (await inCard("#count").textContent()) === "20 seats now", 6000, "the card refreshed with its state kept");
});

test("3.2 edit: a drawn rectangle is one change at the core, typed words another, and undo takes one back", async () => {
	const count = async () => (await me.call("canvas.history", { canvas: "launch-plan", limit: 500 })).length;
	const before = await count();
	await page.click(".z-seg button:nth-child(2)");
	await page.keyboard.press("r");
	// clear of the card: a card is live under every tool and takes a press inside it (C.8)
	const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
	const left = card.x + card.width + 60;
	await page.mouse.move(left, 500);
	await page.mouse.down();
	await page.mouse.move(left + 60, 540, { steps: 5 });
	await page.mouse.move(left + 160, 600, { steps: 5 });
	await page.mouse.up();
	await until(async () => (await me.call("canvas.read", { canvas: "launch-plan" })).children.some((item) => item.type === "rectangle"), 4000, "the rectangle at the core");
	assert.equal(await count(), before + 1, "one drag is one change");
	const drawn = (await me.call("canvas.read", { canvas: "launch-plan" })).children.find((item) => item.type === "rectangle");
	assert.ok(drawn.width > 20 && drawn.height > 10, "it has the size it was dragged to, in canvas units");
	// the text tool: a field in place, and the words go back once
	await page.keyboard.press("t");
	await page.mouse.click(left, 660);
	// Home's stage lies under the canvas's, with a field of its own: the one meant is the desktop's in front
	await page.waitForSelector(".z-desktop-front .z-stage-field");
	await page.keyboard.type("Typed by the check");
	await page.keyboard.press("Escape");
	await until(async () => (await me.call("canvas.read", { canvas: "launch-plan" })).children.some((item) => item.content === "Typed by the check"), 4000, "the typed words at the core");
	assert.equal(await count(), before + 2, "typing is one change");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Meta+z");
	await until(async () => !(await me.call("canvas.read", { canvas: "launch-plan" })).children.some((item) => item.content === "Typed by the check"), 4000, "the undo at the core");
	await editOff();
});

test("3.2 find: the bar on the find key counts what is drawn", async () => {
	await page.keyboard.press("Meta+f");
	await page.waitForSelector(".z-find input");
	await page.keyboard.type("heading");
	await page.waitForFunction(() => /1 of 1/.test(document.querySelector(".z-find-count")?.textContent ?? ""));
	await page.keyboard.press("Escape");
});

test("3 what draws over what: canvas, apps, the agents' layer, then the floating controls and their menus", async () => {
	await closeWindows();
	const ada = await agentNamed("Ada");
	await faceOf(ada.id).waitFor();
	// a window under the top right, where the agents' faces and the person's menu are
	// (an app no other check opens: a window opens where it was last left)
	const opened = await me.call("window.open", { url: "#app/history", x: 700, y: 20, width: 560, height: 400 });
	await page.waitForSelector(".z-window[data-url='#app/history']");
	const topOf = (x, y) => page.evaluate(([x, y]) => {
		const el = document.elementFromPoint(x, y);
		return el?.closest(".z-person-menu") ? "menu" : el?.closest(".z-layer") ? "layer" : el?.closest(".z-window") ? "window" : el?.closest(".z-top") ? "controls" : "canvas";
	}, [x, y]);
	const middle = async (box) => [box.x + box.width / 2, box.y + box.height / 2];
	const face = await faceOf(ada.id).boundingBox();
	assert.equal(await topOf(...(await middle(face))), "layer", "the face over the window");
	// the layer is as large as the screen and takes a press only where it is solid: beside the face it is the window's
	assert.equal(await topOf(face.x - 80, face.y + face.height / 2), "window", "the window beside the face is pressed through the layer");
	assert.equal(await topOf(300, 500), "canvas", "and so is the canvas");
	await page.click(".z-person");
	await page.waitForSelector(".z-person-menu");
	const menu = await page.locator(".z-person-menu").boundingBox();
	// every corner of the menu is the menu: nothing draws over it
	for (const [x, y] of [[menu.x + 8, menu.y + 8], [menu.x + menu.width - 8, menu.y + 8], [menu.x + 8, menu.y + menu.height - 8], [menu.x + menu.width - 8, menu.y + menu.height - 8]]) assert.equal(await topOf(x, y), "menu", `the menu at ${x}, ${y}`);
	await page.keyboard.press("Escape");
	await page.locator(".z-person-menu").waitFor({ state: "detached" });
	// a window filling the screen hides the controls and the layers, as full screen on a Mac hides its menu bar
	await me.call("window.mode", { window: opened.window, mode: "full" });
	await until(() => page.evaluate(() => getComputedStyle(document.querySelector(".z-top")).visibility === "hidden"), 4000, "the controls hidden");
	assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".z-layers")).visibility), "hidden");
	await me.call("window.mode", { window: opened.window, mode: "open" });
	await until(() => page.evaluate(() => getComputedStyle(document.querySelector(".z-top")).visibility === "visible"), 4000, "the controls back");
	await closeWindows();
});

test("3.9 a link's details on selecting its item: label, both ends, how it shows, follow, remove", async () => {
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "rectangle", id: "box", name: "Box", x: 460, y: 90, width: 90, height: 60, fill: "#e3ecff", links: [{ href: "#item/launch-plan/title", label: "reads" }, { href: "#card/old-sheet", label: "Old sheet", show: "chip" }] } });
	await editOn();
	const at = await onScreen(505, 120);
	await page.mouse.click(at.x, at.y);
	await page.waitForSelector(".z-link-out");
	assert.equal(await page.locator(".z-link-out").count(), 2, "a chip in the bar for each link out");
	await page.click(".z-link-out:not(.z-link-broken)");
	await page.waitForSelector(".z-link-details");
	assert.match(await page.textContent(".z-link-ends"), /Box.*Title/s, "both ends, by name");
	assert.equal(await page.inputValue(".z-link-details input"), "reads");
	await page.fill(".z-link-details input", "explains");
	await page.keyboard.press("Enter");
	await until(async () => (await me.call("link.outgoing", { item: "#item/launch-plan/box" })).some((link) => link.label === "explains"), 4000, "the new label at the core");
	await page.click(".z-link-details .z-seg button:has-text('Hidden')");
	await until(async () => (await me.call("link.outgoing", { item: "#item/launch-plan/box" })).some((link) => link.label === "explains" && link.show === "none"), 4000, "the link hidden at the core");
	await page.click(".z-link-details button:has-text('Remove')");
	await until(async () => (await me.call("link.outgoing", { item: "#item/launch-plan/box" })).length === 1, 4000, "the link removed at the core");
});

test("3.9 a broken link says so with its target's name, and is pointed elsewhere from the canvas", async () => {
	const broken = page.locator(".z-link-broken");
	await broken.waitFor();
	assert.match(await broken.textContent(), /Old sheet is missing/);
	await broken.click();
	await page.click(".z-link-details button:has-text('Choose new target')");
	await page.waitForSelector(".z-launcher-link input");
	await page.keyboard.type("seats");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Seats')");
	await page.keyboard.press("Enter");
	await until(async () => { const links = await me.call("link.outgoing", { item: "#item/launch-plan/box" }); return links.length === 1 && links[0].href === "#card/seats" && links[0].label === "Old sheet"; }, 4000, "the link pointing at the card, its label kept");
	await page.waitForSelector(".z-link-out:not(.z-link-broken)");
	assert.equal(await page.locator(".z-link-broken").count(), 0);
	await editOff();
});

test("3.3 a window goes by its app's icon and colour, stays alive while minimized, and can show on every desktop", async () => {
	const opened = await me.call("window.open", { url: "#app/settings" });
	await page.waitForSelector(".z-window[data-url='#app/settings'] .z-window-name .z-app-icon");
	await page.frameLocator(".z-window iframe").locator("text=Theme").first().waitFor({ timeout: 15_000 });
	await page.click(".z-light-min");
	const chip = await page.waitForSelector(".z-minimized-one");
	assert.ok(await chip.$(".z-app-icon"), "the minimized row shows the app's icon too");
	assert.equal(await page.locator(".z-window.z-window-minimized iframe").count(), 1, "its page is kept, not loaded again");
	await chip.click();
	await page.waitForSelector(".z-window:not(.z-window-minimized)[data-url='#app/settings']");
	await page.click(".z-window-menu-button");
	await page.click(".z-window-menu .z-menu-item:has-text('Show on all desktops')");
	await until(async () => (await me.call("workspace.read")).everywhere.some((window) => window.id === opened.window), 4000, "the window among those shown everywhere");
	await closeWindows();
});

test("3.2 a change made elsewhere to the canvas in front is said, with who made it", async () => {
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", name: "From elsewhere", content: "Added from another screen", x: 80, y: 430, fontFamily: "Inter", fontSize: 14 } });
	await page.waitForSelector(".z-changed-by");
	assert.match(await page.textContent(".z-changed-by"), /Changed on another screen/);
});

test("3.1 the person's menu renames the canvas, and light and dark switch", async () => {
	{
		await page.click(".z-pair .z-icon-button:last-child");
		await page.click(".z-menu-item:has-text('Rename canvas')");
		await page.waitForFunction(() => document.activeElement?.matches(".z-desktop-name input"));
		await page.keyboard.type("Launch plan 2");
		await page.keyboard.press("Enter");
		await until(async () => (await me.call("canvas.list")).some((canvas) => canvas.name === "launch-plan" && canvas.title === "Launch plan 2"), 4000, "the new title at the core");
		await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan 2"));
	}
	// light and dark, and back
	{
		const before = await page.evaluate(() => document.documentElement.dataset.theme);
		await page.click(".z-pair button[title^='Switch to']");
		await page.waitForFunction((was) => document.documentElement.dataset.theme !== was, before);
		await page.click(".z-pair button[title^='Switch to']");
	}
});

test("3.15 on a phone the same screen fits: agents tucked, words folded to icons, tools by the thumb, the inspector a sheet", async () => {
	await page.setViewportSize({ width: 390, height: 800 });
	// the agents are tucked behind a chip with their count until it is pressed
	const tucked = layer().locator(".l-bar .l-tucked");
	await tucked.waitFor();
	assert.equal(await layer().locator(".l-face").count(), 0);
	assert.equal(await page.isVisible(".z-open-anything .z-words"), false);
	// nothing in the top row hangs off the screen or runs into its neighbour, once the row has taken its phone shape
	await page.waitForSelector(".z-top .z-pair .z-open-anything");
	await until(async () => {
		const [name, controls] = [await page.locator(".z-desktop-name").boundingBox(), await page.locator(".z-top .z-pair").boundingBox()];
		return name.x + name.width <= controls.x && controls.x + controls.width <= 390;
	}, 3000, "the name and the controls sharing the row");
	const chip = await tucked.boundingBox();
	assert.ok(chip.x >= 0 && chip.x + chip.width <= 390, "the agents' chip on the screen");
	// a chat is a sheet from the bottom edge, over the page's own tools
	const ada = await agentNamed("Ada");
	await tucked.click();
	await faceOf(ada.id).click();
	await chat.locator(".z-composer-field").waitFor();
	assert.ok(await page.locator(".z-window-chat.z-window-sheet").isVisible());
	await until(async () => {
		const box = await chat.boundingBox();
		return Math.abs(box.y + box.height - 800) < 2 && box.width > 380;
	}, 3000, "the chat risen as a sheet as wide as the screen, at its bottom edge");
	await chat.close();
	await chat.waitFor({ state: "hidden" });
	await page.click(".z-top .z-pair .z-icon-button:first-child");
	const tools = await (await page.waitForSelector(".z-tool-row")).boundingBox();
	assert.ok(tools.y > 600, "the tools sit low, in reach of the thumb");
	await page.click(".z-top .z-pair .z-icon-button:first-child");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await me.call("state.set", { url: "#app/inspector", key: "subject", value: "#card/seats" });
	await me.call("window.open", { url: "#app/inspector" });
	const sheet = await (await page.waitForSelector(".z-window-sheet")).boundingBox();
	await until(async () => Math.abs((await page.locator(".z-window-sheet").boundingBox()).y + sheet.height - 800) < 2, 3000, "the sheet risen from the bottom edge");
	assert.ok((await page.locator(".z-window-sheet").boundingBox()).y > 200, "a sheet, not the whole screen");
	await closeWindows();
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.waitForSelector(".z-mode");
});

test("3.14 first run: four named steps, each skippable, the last a personal assistant ready to make", async () => {
	const assistantsBefore = (await me.call("agent.list")).filter((agent) => agent.assistant).length;
	await me.call("settings.update", { set: { firstRun: { done: false } } });
	await page.waitForSelector(".z-first");
	assert.deepEqual((await page.locator(".z-first-steps li").allTextContents()).map((words) => words.replace(/^\d/, "").trim()), ["A deck", "An agent account", "A first canvas", "Your assistant"]);
	await page.click(".z-first .z-button-primary");
	await page.waitForSelector(".z-first-steps li.z-on:has-text('An agent account')");
	await page.click(".z-first-actions .z-button:has-text('Skip')");
	await page.waitForSelector(".z-first-steps li.z-on:has-text('A first canvas')");
	await page.click(".z-first-actions .z-button:has-text('Skip')");
	// the assistant's step starts filled: a name, a face, sending when sure (3.21)
	await page.waitForSelector(".z-first-steps li.z-on:has-text('Your assistant')");
	assert.equal(await page.inputValue(".z-first-assistant input[aria-label='Its name']"), "Assistant");
	assert.equal(await page.getAttribute(".z-first-sends button[aria-checked='true']", "data-label"), "When confident");
	await page.click(".z-first-sends button:has-text('Ask first')");
	assert.equal(await page.getAttribute(".z-first-sends button[aria-checked='true']", "data-label"), "Ask first");
	await page.click(".z-first-actions .z-button:has-text('Skip')");
	await page.waitForSelector(".z-first", { state: "detached" });
	assert.equal((await me.call("settings.read")).firstRun.done, true);
	assert.equal((await me.call("agent.list")).filter((agent) => agent.assistant).length, assistantsBefore, "Skip makes no assistant");
});

test("3.3 a window being dragged goes only where the pointer takes it, whatever the core sends meanwhile", async () => {
	await closeWindows();
	for (const [url, x] of [["#app/settings", 620], ["#app/inspector", 120]]) await me.call("window.open", { url, x, y: 120, width: 420, height: 320 });
	const dragged = page.locator(".z-window[data-url='#app/inspector']");
	await dragged.waitFor();
	await page.locator(".z-window[data-url='#app/settings']").waitFor();
	await page.waitForTimeout(300);
	const other = (await me.call("window.list")).find((one) => one.url === "#app/settings").window;
	const box = await dragged.boundingBox();
	const at = { x: box.x + box.width / 2, y: box.y + 12 };
	await page.evaluate(() => {
		const seen = (window.__seen = []);
		const look = () => { if (window.__seen !== seen) return; seen.push(document.querySelector(".z-window[data-url='#app/inspector']").getBoundingClientRect().x); requestAnimationFrame(look); };
		look();
	});
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	for (let step = 1; step <= 30; step++) {
		await page.mouse.move(at.x + step * 6, at.y + step * 2);
		// the other window moves by itself: the page reads every window again, this one where the core last had it
		if (step % 5 === 0) await me.call("window.move", { window: other, x: 620 + step, y: 120 });
		await page.waitForTimeout(15);
	}
	await page.waitForTimeout(150);
	await page.mouse.up();
	await page.waitForTimeout(400);
	const seen = await page.evaluate(() => { const all = window.__seen; window.__seen = null; return all; });
	const back = seen.filter((x, index) => index > 0 && x < seen[index - 1] - 0.5);
	assert.deepEqual(back, [], `it never jumps back: ${seen.map(Math.round).join(" ")}`);
	assert.equal(Math.round(seen.at(-1)), Math.round(box.x) + 180);
	const kept = (await me.call("window.list")).find((one) => one.url === "#app/inspector");
	assert.equal(Math.round(kept.x), Math.round(box.x) + 180, "the core has where it was let go");
	await closeWindows();
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
