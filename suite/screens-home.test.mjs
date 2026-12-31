// Home: a tile for each canvas, their groups and links, and going in and out (spec 3.16, C.7), in this
// machine's Chrome against the real core and the built page.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "./lib.mjs";
import { browser, core, me, page, startScreens, stopScreens } from "./screens.mjs";

before(() => startScreens());
after(stopScreens);

test("3.16 Home shows a tile for each canvas, and its name leads back there", async () => {
	await page.click(".z-home-button");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
	await page.waitForSelector(".z-home-new");
});

test("C.7 zooming into a tile goes into its canvas only with the experimental setting on; then zooming out comes back", async () => {
	// off by default: zooming far in on a tile leaves Home in front
	const home = () => page.evaluate(() => document.querySelector(".z-desktop-front .z-stage")?.dataset.canvas);
	const tile = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	await page.mouse.move(tile.x - tile.width * (40 / 300) - tile.width / 2, tile.y + tile.height * 0.4);
	await page.keyboard.down("Control");
	for (let step = 0; step < 20; step++) { await page.mouse.wheel(0, -30); await new Promise((wait) => setTimeout(wait, 20)); }
	await page.keyboard.up("Control");
	await new Promise((wait) => setTimeout(wait, 400));
	assert.equal(await home(), "home", "zooming alone went into nothing");
	await page.click(".z-zoom .z-icon-button[title^='Zoom to fit']");
	await new Promise((wait) => setTimeout(wait, 600));
	await me.call("settings.update", { set: { experimental: { zoomCrossing: true } } });
	// the core keeps an outline of each canvas, and Home draws its tiles from them
	const outlines = await me.call("home.outlines");
	assert.ok(outlines.find((outline) => outline.canvas === "launch-plan")?.boxes.length >= 2, "an outline of the canvas, a box an item");
	const front = () => page.evaluate(() => document.querySelector(".z-desktop-front .z-stage")?.dataset.canvas);
	const pinch = async (at, direction, done) => {
		await page.mouse.move(at.x, at.y);
		await page.keyboard.down("Control");
		try {
			await until(async () => { await page.mouse.wheel(0, direction * 30); await new Promise((wait) => setTimeout(wait, 40)); return done(); }, 12_000, direction < 0 ? "the canvas in front" : "Home in front");
		} finally {
			await page.keyboard.up("Control");
		}
	};
	// the last tile of the group stands just before the place for a new one
	const place = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	await pinch({ x: place.x - place.width * (40 / 300) - place.width / 2, y: place.y + place.height * 0.4 }, -1, async () => (await front()) !== "home");
	const canvas = await front();
	await until(async () => (await me.call("workspace.read")).desktop === `#canvas/${canvas}`, 3000, "the core told which desktop is in front");
	// Home was not thrown away: it lies under the canvas, asleep
	await page.waitForSelector(".z-desktop-home.z-desktop-asleep", { state: "attached" });
	assert.equal((await page.textContent(".z-desktop-name")).trim() === "Home", false);
	const middle = { x: 640, y: 400 };
	await pinch(middle, 1, async () => (await front()) === "home");
	await until(async () => (await me.call("workspace.read")).desktop === "#canvas/home", 3000, "the core told Home is in front");
	// the canvas keeps its stage a while, so going in again is at once
	assert.equal(await page.locator(`.z-desktop:not(.z-desktop-home) .z-stage[data-canvas="${canvas}"]`).count(), 1);
	// the whole of Home in view and at rest, for the checks that follow
	await page.click(".z-zoom .z-icon-button[title^='Zoom to fit']");
	let last = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	await until(async () => {
		await new Promise((wait) => setTimeout(wait, 150));
		const now = await page.locator(".z-home-new-tile").boundingBox();
		const still = now && Math.abs(now.x - last.x) < 0.5 && Math.abs(now.width - last.width) < 0.5;
		last = now ?? last;
		return still;
	}, 5000, "Home at rest");
	await me.call("settings.update", { set: { experimental: { zoomCrossing: false } } });
});

test("3.16 Home: each group says how many canvases it holds, and a double press on empty space makes one there", async () => {
	await page.waitForSelector(".z-home-group:has-text('1 canvas, changed')");
	const tile = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	// empty space inside the group, under its tiles
	await page.mouse.dblclick(tile.x + tile.width / 2, tile.y + tile.height + 24);
	await until(async () => (await me.call("canvas.list")).some((canvas) => canvas.name === "untitled-canvas" && canvas.group === "New"), 4000, "a canvas made in the group that was pressed");
	// it opens with its title field ready to type its name; Escape keeps "Untitled canvas"
	await page.waitForFunction(() => document.activeElement?.matches(".z-desktop-name input"));
	await page.keyboard.press("Escape");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Untitled canvas"));
});

test("3.16 Home: links between canvases are drawn from tile to tile, a group sorts, and a canvas pins to its top", async () => {
	await me.call("canvas.insert", { canvas: "untitled-canvas", item: { type: "text", name: "Pointer", content: "See the plan", x: 80, y: 80, fontFamily: "Inter", fontSize: 16, links: [{ href: "#canvas/launch-plan", show: "chip" }] } });
	await page.click(".z-home-button");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
	// the whole of Home in view, so every tile's corner can be reached
	await page.click(".z-zoom .z-icon-button[title^='Zoom to fit']");
	await page.waitForSelector(".z-home-tie-count:has-text('1 link')");
	assert.equal(await page.locator(".z-home-ties path").count(), 1);
	await page.waitForSelector(".z-home-group:has-text('2 canvases')");
	const tileX = async (canvas) => (await me.call("home.read")).children.flatMap((group) => group.children ?? []).find((tile) => tile.url === `#canvas/${canvas}`).x;
	assert.ok((await tileX("launch-plan")) < (await tileX("untitled-canvas")), "as made: the first canvas first");
	await page.click(".z-home-sort-button");
	await page.click(".z-home-sort .z-menu-item:has-text('Sort by recent')");
	await until(async () => (await tileX("untitled-canvas")) < (await tileX("launch-plan")), 4000, "the canvas changed last comes first");
	// the pin shows on the tile under the pointer; pinned, the canvas takes the group's first place
	// once the camera and the tiles have come to rest, the tile before the empty place is the one sorted last
	let place = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	await until(async () => {
		await page.waitForTimeout(250);
		const now = await page.locator(".z-home-new-tile").boundingBox();
		const still = now.x === place.x && now.width === place.width;
		place = now;
		return still;
	}, 5000, "the tiles at rest");
	await page.mouse.move(place.x - place.width * 0.6, place.y + place.height / 2);
	await page.mouse.move(place.x - place.width * 0.6 + 3, place.y + place.height / 2 + 3);
	await page.click(".z-home-pin");
	await until(async () => (await tileX("launch-plan")) < (await tileX("untitled-canvas")), 4000, "the pinned canvas first");
	await page.waitForSelector(".z-home-pin.z-on");
});

test("3.16 open anything on Home flies to the canvas's tile, then goes in", async () => {
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("launch plan");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Launch plan')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan"));
	await until(async () => (await me.call("workspace.read")).desktop === "#canvas/launch-plan", 3000, "the core told which desktop is in front");
	// Home's camera flew to the tile and the canvas was laid over it: Home is still on the page, under it
	await page.waitForSelector(".z-desktop-home.z-desktop-asleep", { state: "attached" });
});

test("3.1 the canvas's name opens the menu of canvases: search, those opened lately, a new one, and what is done to this one", async () => {
	const menu = page.locator(".z-canvas-menu");
	const front = (title) => page.waitForFunction((title) => document.querySelector(".z-canvas-name")?.textContent?.trim() === title, title);
	const rows = () => menu.locator(".z-menu-item").allTextContents();
	const open = async () => {
		await page.click(".z-canvas-name");
		await page.waitForFunction(() => document.activeElement?.matches(".z-canvas-find input"));
	};
	await open();
	assert.deepEqual((await rows()).map((row) => row.trim()), ["Home", "Untitled canvas", "New canvas", "Open in a new browser tab", "Rename", "Share", "History", "Move to trash"]);
	const box = await menu.boundingBox();
	assert.ok(box.x >= 0 && box.y > 50 && box.y + box.height <= page.viewportSize().height, "the whole menu on the screen");
	// found by a part of its title, and gone into with Enter
	await page.keyboard.type("titled");
	await menu.locator(".z-menu-item.z-on:has-text('Untitled canvas')").waitFor();
	await page.keyboard.press("Enter");
	await front("Untitled canvas");
	await menu.waitFor({ state: "detached" });
	// the one left is the first of the recent ones; the arrows reach it
	await open();
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await menu.locator(".z-menu-item.z-on:has-text('Launch plan')").waitFor();
	await page.keyboard.press("Enter");
	await front("Launch plan");
	// a title no canvas has makes one of that title
	await open();
	await page.keyboard.type("Orchard");
	assert.deepEqual((await rows()).map((row) => row.trim()), ["Create “Orchard”"]);
	await page.keyboard.press("Enter");
	await front("Orchard");
	// renamed and trashed from the same menu
	await open();
	await menu.locator(".z-menu-item:has-text('Rename')").click();
	await page.waitForFunction(() => document.activeElement?.matches(".z-desktop-name input"));
	await page.keyboard.type("Meadow");
	await page.keyboard.press("Enter");
	await front("Meadow");
	await open();
	await menu.locator(".z-menu-item:has-text('Move to trash')").click();
	await front("Home");
	// Escape and a press elsewhere put it away
	await open();
	await page.keyboard.press("Escape");
	await menu.waitFor({ state: "detached" });
	await open();
	await page.mouse.click(700, 600);
	await menu.waitFor({ state: "detached" });
	// left as it was found: on the canvas
	await open();
	await menu.locator(".z-menu-item:has-text('Launch plan')").click();
	await front("Launch plan");
});

test("3.16 a canvas is made and named at once, renamed and trashed from its tile, and Undo brings it back", async () => {
	const titled = async (title) => (await me.call("canvas.list")).find((canvas) => canvas.title === title);
	// made from the person's menu, it opens with its title field ready
	await page.click(".z-pair .z-icon-button:last-child");
	await page.click(".z-menu-item:has-text('New canvas')");
	await page.waitForFunction(() => document.activeElement?.matches(".z-desktop-name input"));
	await page.keyboard.type("Garden");
	await page.keyboard.press("Enter");
	await until(async () => !!(await titled("Garden")), 4000, "named Garden at the core");
	const garden = (await titled("Garden")).name;
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Garden"));
	// trashed from inside it: Home comes forward, and Undo brings it back
	await page.click(".z-pair .z-icon-button:last-child");
	await page.click(".z-menu-item:has-text('Move canvas to trash')");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
	await until(async () => !(await titled("Garden")), 4000, "gone to the trash");
	await page.locator(".z-notice-action:has-text('Undo')").last().click();
	await until(async () => (await titled("Garden"))?.name === garden, 8000, "back from the trash");
	// on Home, a secondary press on its tile opens the tile's menu: rename it in place
	await page.click(".z-zoom .z-icon-button[title^='Zoom to fit']");
	const box = async () => {
		const home = await me.call("home.read");
		const group = home.children.find((one) => (one.children ?? []).some((tile) => tile.url === `#canvas/${garden}`));
		const tile = group.children.find((one) => one.url === `#canvas/${garden}`);
		// where Home's new tile button stands in this group, worked out as Home does, maps Home's units to the screen
		const tiles = group.children.filter((one) => String(one.url ?? "").startsWith("#canvas/")).map((one) => ({ x: group.x + one.x, y: group.y + one.y, width: one.width, height: one.height })).sort((a, b) => a.y - b.y || a.x - b.x);
		const last = tiles.at(-1);
		const fits = last.x + last.width + 40 + last.width <= group.x + group.width - 20;
		const next = fits ? { x: last.x + last.width + 40, y: last.y } : { x: group.x + 40, y: last.y + last.height + 40 };
		const button = await page.locator(`.z-home-new-tile[title='New canvas in ${group.name}']`).boundingBox();
		const zoom = button.width / last.width;
		return { x: button.x + (group.x + tile.x - next.x) * zoom, y: button.y + (group.y + tile.y - next.y) * zoom, width: tile.width * zoom, height: tile.height * zoom };
	};
	let at = await box();
	await until(async () => { await page.waitForTimeout(200); const now = await box(); const still = Math.abs(now.x - at.x) < 0.5 && Math.abs(now.width - at.width) < 0.5; at = now; return still; }, 5000, "Home at rest");
	await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2, { button: "right" });
	await page.click(".z-home-tile-menu .z-menu-item:has-text('Rename')");
	await page.waitForFunction(() => document.activeElement?.matches(".z-home-naming"));
	await page.keyboard.type("Garden 2");
	await page.keyboard.press("Enter");
	await until(async () => (await titled("Garden 2"))?.name === garden, 4000, "renamed from its tile");
	assert.equal(await page.locator(".z-desktop-name").textContent().then((words) => words.trim()), "Home", "renaming from Home stays on Home");
	// its ⋯ button, shown while the tile is hovered, opens the same menu: move it to the trash
	await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
	await page.mouse.move(at.x + at.width / 2 + 3, at.y + at.height / 2 + 3);
	await page.click(".z-home-more");
	// with the menu open and the pointer on it, the tile keeps both its buttons: the pin on the left, ⋯ on the right
	await page.hover(".z-home-tile-menu .z-menu-item:has-text('Open')");
	const moreBox = await page.locator(".z-home-more").boundingBox();
	const pinBox = (await Promise.all((await page.locator(".z-home-pin").all()).map((pin) => pin.boundingBox()))).find((box) => box && Math.abs(box.y - moreBox.y) < 2 && box.x < moreBox.x && moreBox.x - box.x < 60);
	assert.ok(pinBox && moreBox && pinBox.x + pinBox.width <= moreBox.x, "both shown, the pin to the left of ⋯");
	await page.click(".z-home-tile-menu .z-menu-item:has-text('Move to trash')");
	await until(async () => !(await me.call("canvas.list")).some((canvas) => canvas.name === garden), 4000, "trashed from its tile");
	await page.click(".z-notice:has(.z-notice-action) .z-chip-x");
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
