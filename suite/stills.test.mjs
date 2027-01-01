// Cards that show as their picture (spec C.2), in this machine's Chrome: which cards of a canvas
// have page elements as the person zooms and pans, and that a card that is its picture still
// answers, changes and comes back as it was.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

/** A card of one colour, which its state sets, with the count of its presses and a control. */
const CARD = `<title>Panel</title>
<style>.doc { padding: 0; height: 100cqb; } #more { width: 100%; height: 300px; border: 0; }</style>
<div class="doc"><button id="more"></button></div>
<script type="module">
export default function (zimmo) {
	const button = zimmo.root.getElementById("more");
	const draw = () => {
		button.textContent = "Pressed " + (zimmo.state.get("presses") ?? 0);
		button.style.background = zimmo.state.get("colour") ?? "rgb(200, 30, 30)";
	};
	button.onclick = () => { zimmo.state.set("presses", (zimmo.state.get("presses") ?? 0) + 1); draw(); };
	zimmo.on("state", draw);
	zimmo.expose({ controls: { double: { label: "Double", run: () => { const now = (zimmo.state.get("presses") ?? 0) * 2; zimmo.state.set("presses", now); draw(); return now; } } } });
	draw();
}
</script>
`;
/** Twelve cards in a row, each 400 by 300 and 500 from the next. */
const COUNT = 12;
/** Where the first one's corner is on the screen as the checks begin. */
const [LEFT, TOP] = [40, 200];

let core;
let me;
let browser;
let page;
before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Wall" });
	for (let n = 0; n < COUNT; n++) {
		await me.call("card.create", { title: `Panel ${n}`, name: `panel-${n}`, html: CARD, size: { width: 400, height: 300 } });
		await me.call("canvas.insert", { canvas: "wall", item: { type: "card", id: `p${n}`, url: `#card/panel-${n}`, x: n * 500, y: 0, width: 400, height: 300 } });
	}
	browser = await openPage(core.address, { width: 1200, height: 800 });
	page = browser.page;
	await page.waitForSelector(".z-desktop-name");
	await me.call("workspace.update", { set: { desktops: { "#canvas/wall": { camera: { x: -LEFT, y: -TOP, zoom: 1 } } } } });
	await me.call("desktop.show", { canvas: "wall" });
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Wall"));
	await page.click(".z-seg button:nth-child(1)");
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
});

const zoomNow = async () => Number.parseInt(await page.textContent(".z-corner"), 10) / 100;
/** Turns the wheel with Control held, over the first card's corner, until the canvas is at a zoom: that corner stays where it is. Answers the zoom. */
const zoomTo = async (zoom) => {
	await page.mouse.move(LEFT, TOP);
	await page.keyboard.down("Control");
	const closer = (await zoomNow()) < zoom;
	for (let turns = 0; turns < 200 && (closer ? (await zoomNow()) < zoom : (await zoomNow()) > zoom); turns++) {
		await page.mouse.wheel(0, closer ? -20 : 20);
		await page.waitForTimeout(20);
	}
	await page.keyboard.up("Control");
	return zoomNow();
};
const panBy = async (x) => {
	await page.mouse.move(600, 700);
	for (let part = 0; part < 10; part++) (await page.mouse.wheel(x / 10, 0), await page.waitForTimeout(20));
};
/** A point above the words of a card on the screen, the canvas at a zoom and the first card's corner where it began. */
const ground = (n, zoom) => [LEFT + (n * 500 + 200) * zoom, TOP + 60 * zoom];
/** The cards with a page element, by item id. */
const live = () => page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").evaluateAll((hosts) => hosts.map((host) => host.dataset.item).sort());
const isLive = (ids, within = 20_000) => until(async () => JSON.stringify(await live()) === JSON.stringify([...ids].sort()), within, `only ${ids.join(", ") || "none"} live`);
/** The colour on the screen at a point, read from a picture of the page. */
const colourAt = async (x, y) => {
	const shot = (await page.screenshot({ clip: { x, y, width: 1, height: 1 } })).toString("base64");
	return page.evaluate(async (shot) => {
		const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
		const pen = new OffscreenCanvas(1, 1).getContext("2d");
		pen.drawImage(bitmap, 0, 0);
		return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
	}, shot);
};
const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 90;
const isGreen = ([r, g, b]) => g > 110 && r < 90 && b < 90;

test("at its own size, only the cards on the screen and just off it are live", async () => {
	await isLive(["p0", "p1", "p2", "p3"]);
});

test("a card left behind is taken down, and the ones come to are started", async () => {
	await panBy(4000);
	await until(async () => { const on = await live(); return on.includes("p8") && !on.includes("p0") && !on.includes("p3"); }, 10_000, "the far end live, the near end not");
	await panBy(-4000);
	await until(async () => { const on = await live(); return on.includes("p0") && !on.includes("p8"); }, 10_000, "the near end live again, the far end not");
});

test("zoomed out, no card is live, and each shows as its picture", async () => {
	const zoom = await zoomTo(0.25);
	await isLive([]);
	for (const n of [0, 5, 8]) await until(async () => isRed(await colourAt(...ground(n, zoom))), 20_000, `panel ${n} drawn`);
});

test("a change to a card that is its picture shows in the picture", async () => {
	await me.call("state.set", { url: "#card/panel-5", key: "colour", value: "rgb(20, 140, 40)" });
	await until(async () => isGreen(await colourAt(...ground(5, await zoomNow()))), 20_000, "panel 5 green");
	assert.deepEqual(await live(), []);
});

test("a control of a card that is its picture runs, out of sight", async () => {
	await me.call("state.set", { url: "#card/panel-1", key: "presses", value: 4 });
	assert.deepEqual(await me.call("control.run", { url: "#card/panel-1", control: "double" }), { ok: true, value: 8 });
	assert.deepEqual(await live(), ["p1"], "it was started for that, alone");
	assert.equal(await page.locator(".zimmo-host[data-item=p1]").evaluate((host) => host.style.visibility), "hidden");
});

test("zoomed in again, a card is live, as it was left, and takes a press", async () => {
	await zoomTo(1);
	const button = page.locator(".z-desktop-front .zimmo-host[data-item=p1]").locator("#more");
	await until(async () => (await button.textContent().catch(() => "")) === "Pressed 8", 15_000, "its state shown");
	await button.click();
	await until(async () => (await button.textContent()) === "Pressed 9", 3000, "the press counted");
});

test("a card's picture has the shape of the box it was asked in, and its own shape when asked in none (C.3)", async () => {
	/** How large the picture at an address is, read as the page reads it. */
	const sizeOf = (address) => page.evaluate(async (address) => { const bitmap = await createImageBitmap(await (await fetch(address)).blob()); return [bitmap.width, bitmap.height]; }, address);
	const url = "#card/panel-11";
	const own = await me.call("picture.get", { url, width: 512, wait: true });
	const taller = await me.call("picture.get", { url, width: 512, size: { width: 400, height: 450 }, wait: true });
	assert.equal(taller.stale, false);
	assert.deepEqual(await sizeOf(own.url), [512, 384], "400 by 300, its own size");
	assert.deepEqual(await sizeOf(taller.url), [512, 576], "400 by 450, the box it is placed in");
	// a box of its own size is its own picture, kept once
	assert.equal((await me.call("picture.get", { url, width: 512, size: { width: 400, height: 300 }, wait: true })).url, own.url);
});

test("an app drawn too small to use is its still picture, and once it runs a zoom out does not stop it (C.2)", async () => {
	const still = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
	for (const [name, pictured] of [["game", true], ["bare", false]]) {
		const folder = join(core.deck, "apps", name);
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "app.json"), JSON.stringify({ name, title: name, kind: "static" }));
		writeFileSync(join(folder, "index.html"), `<!doctype html><title>${name}</title><p>${name}</p>`);
		if (pictured) writeFileSync(join(folder, "still.jpg"), still);
	}
	await until(async () => (await me.call("app.list")).filter((app) => ["game", "bare"].includes(app.name)).length === 2, 10_000, "the apps in the deck");
	await me.call("canvas.create", { title: "Arcade" });
	for (const [at, name] of ["game", "bare"].entries()) await me.call("canvas.insert", { canvas: "arcade", item: { type: "browser", id: name, url: `#app/${name}`, x: at * 700, y: 0, width: 600, height: 400 } });
	await me.call("workspace.update", { set: { desktops: { "#canvas/arcade": { camera: { x: -LEFT, y: -TOP, zoom: 0.2 } } } } });
	await me.call("desktop.show", { canvas: "arcade" });
	await isLive(["bare"]);
	await page.waitForTimeout(1500);
	assert.deepEqual(await live(), ["bare"], "the one with a picture is not started");
	await zoomTo(0.6);
	await isLive(["bare", "game"]);
	await zoomTo(0.2);
	await page.waitForTimeout(1000);
	assert.deepEqual(await live(), ["bare", "game"], "what was going on in it is kept");
});

test("a canvas that was left gives its canvas elements' memory back, and is drawn whole when it is come back to", async () => {
	const sizes = (canvas) => page.evaluate((canvas) => [...document.querySelectorAll(`.z-desktop${canvas} .z-stage > canvas`)].map((one) => one.width), canvas);
	assert.ok((await sizes("-front")).every((width) => width === 1200));
	await until(async () => (await sizes("-asleep")).length >= 2 && (await sizes("-asleep")).every((width) => width === 1), 5000, "the canvases out of sight made small");
	await me.call("desktop.show", { canvas: "wall" });
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Wall"));
	await until(async () => (await sizes("-front")).every((width) => width === 1200), 2000, "the canvas come back to at its full size");
	// a picture of the screen holds the drawing: the note is its own colour, not the empty ground
	await me.call("canvas.insert", { canvas: "wall", item: { type: "rectangle", id: "mark", x: 0, y: 320, width: 300, height: 100, fill: "#00aa00" } });
	await me.call("desktop.show", { canvas: "arcade" });
	await until(async () => (await sizes("-asleep")).every((width) => width === 1), 5000, "asleep again");
	await me.call("desktop.show", { canvas: "wall" });
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Wall"));
	await until(async () => {
		const shot = (await page.screenshot()).toString("base64");
		return page.evaluate(async (shot) => {
			const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
			const context = new OffscreenCanvas(picture.width, picture.height).getContext("2d");
			context.drawImage(picture, 0, 0);
			const { data } = context.getImageData(0, 0, picture.width, picture.height);
			let green = 0;
			for (let at = 0; at < data.length; at += 4) if (data[at] < 12 && Math.abs(data[at + 1] - 170) < 12 && data[at + 2] < 12) green++;
			return green > 100;
		}, shot);
	}, 5000, "the drawing on the screen");
});

test("nothing went wrong on the page", () => assert.deepEqual(browser.errors, []));
