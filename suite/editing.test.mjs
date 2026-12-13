// Editing on the canvas (spec C.8), row by row, in this machine's Chrome against the real core and
// the built page: each check does with the mouse what the row says and reads the canvas from the
// core afterwards. One check per row of rules/editing.json's two tables, and the rules under them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

const rules = JSON.parse(readFileSync(new URL("../rules/editing.json", import.meta.url), "utf8"));

const CARD = `<title>Counter</title>
<div class="doc"><button id="more">Pressed <b id="count">0</b> times</button></div>
<script type="module">
export default function (zimmo) {
	let n = 0;
	zimmo.root.getElementById("more").onclick = () => { n += 1; zimmo.root.getElementById("count").textContent = String(n); };
}
</script>
`;

/** The whiteboard: shapes, a region with notes on it, a live card, a chip, and arrows. Canvas units. */
const BOARD = [
	{ type: "rectangle", id: "box", x: 40, y: 80, width: 150, height: 90, cornerRadius: 14, fill: "#d5e0ee" },
	{ type: "ellipse", id: "oval", x: 260, y: 80, width: 150, height: 90, fill: "#d8e9dc" },
	{ type: "note", id: "note", x: 560, y: 70, width: 100, height: 100, content: "A note" },
	{ type: "frame", id: "ideas", name: "Ideas", x: 450, y: 250, width: 330, height: 180, layout: "none", children: [
		{ type: "rectangle", id: "i1", x: 15, y: 40, width: 90, height: 90, fill: "#f3e3a1" },
		{ type: "rectangle", id: "i2", x: 120, y: 40, width: 90, height: 90, fill: "#d6e8cf" },
	] },
	{ type: "card", id: "live", name: "Counter", url: "#card/counter", x: 840, y: 260, width: 220, height: 150 },
	{ type: "link", id: "chip", x: 40, y: 520, width: 170, height: 34, href: "#canvas/elsewhere" },
	{ type: "frame", id: "panel", x: 260, y: 500, width: 160, height: 100, fill: "#e8e2f4", layout: "none", children: [
		{ type: "rectangle", id: "p1", x: 10, y: 10, width: 60, height: 60, fill: "#b9a7dd" },
	] },
	{ type: "path", id: "a-auto", metadata: { type: "arrow", start: { item: "box" }, end: { item: "oval" } } },
	{ type: "path", id: "a-free", metadata: { type: "arrow", start: { item: "note", side: "bottom" }, end: { x: 610, y: 220 } } },
];

let core;
let me;
let browser;
let page;
before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Elsewhere" });
	await me.call("canvas.create", { title: "Board" });
	await me.call("card.create", { title: "Counter", name: "counter", html: CARD, size: { width: 220, height: 150 } });
	for (const item of BOARD) await me.call("canvas.insert", { canvas: "board", item });
	browser = await openPage(core.address, { width: 1280, height: 800 });
	page = browser.page;
	await page.waitForSelector(".z-desktop-name");
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("board");
	await page.waitForSelector(".z-launcher-row.z-on strong:text('Board')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Board"));
	await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").waitFor({ timeout: 15_000 });
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
});

const item = async (id) => {
	const pen = await me.call("canvas.read", { canvas: "board" });
	const find = (list) => {
		for (const one of list ?? []) {
			if (one.id === id) return one;
			const inner = find(one.children);
			if (inner) return inner;
		}
	};
	return find(pen.children);
};

/** Where a canvas point is on the screen, worked out from the live card, whose box the page places. */
async function screen(x, y) {
	const card = await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").boundingBox();
	const live = await item("live");
	const zoom = card.width / live.width;
	return [card.x + (x - live.x) * zoom, card.y + (y - live.y) * zoom];
}
const at = async (x, y) => page.mouse.move(...(await screen(x, y)));
async function press(x, y, keys = []) {
	await at(x, y);
	for (const key of keys) await page.keyboard.down(key);
	await page.mouse.down();
	await page.mouse.up();
	for (const key of keys) await page.keyboard.up(key);
}
async function drag(from, to, keys = []) {
	await at(...from);
	for (const key of keys) await page.keyboard.down(key);
	await page.mouse.down();
	const [x, y] = await screen(...to);
	await page.mouse.move(x, y, { steps: 8 });
	await page.mouse.up();
	for (const key of keys) await page.keyboard.up(key);
}
const ground = () => press(1000, 620);

test("solid: a press selects it and the same press, moved, drags it", async () => {
	await drag([335, 125], [335, 175], ["Meta"]);
	await until(async () => (await item("oval")).y === 130, 4000, "the oval moved at the core");
	// the arrow that joins it followed, and its line was written into it with the same change
	const arrow = await item("a-auto");
	assert.equal(typeof arrow.geometry, "string");
	assert.ok(arrow.width > 0);
});

test("solid: a press takes what it touches, however deep; Command drags it with snapping off", async () => {
	// p1 sits on a filled frame: a drag on it moves p1 alone, inside the frame
	await drag([300, 540], [360, 540]);
	await until(async () => (await item("p1")).x > 50, 4000, "the child moved, not the frame round it");
	assert.equal((await item("panel")).x, 260);
	const child = await item("p1");
	// with Command held from the press it is still the child, moved exactly: nothing snaps
	await drag([260 + child.x + 30, 500 + child.y + 30], [260 + child.x + 37, 500 + child.y + 33], ["Meta"]);
	await until(async () => (await item("p1")).x === child.x + 7, 4000, "the child moved 7 with snapping off");
	assert.equal((await item("p1")).y, child.y + 3);
	assert.deepEqual([(await item("panel")).x, (await item("panel")).y], [260, 500]);
});

test("corner: a corner handle resizes", async () => {
	await press(115, 125);
	await drag([190, 170], [220, 190], ["Meta"]);
	await until(async () => (await item("box")).width === 180, 4000, "the box resized");
});

test("side: an edge of the selection resizes that side, and so does the handle in its middle", async () => {
	{
		await press(115, 125);
		await drag([223, 135], [243, 135], ["Meta"]);
		await until(async () => (await item("box")).width === 200, 4000, "its right edge moved");
	}
	// the handle in the middle of the top edge moves that side alone; taken back, so the box is as the checks after expect
	{
		await ground();
		const box = await item("box");
		await press(box.x + box.width / 2, box.y + box.height / 2);
		await page.waitForTimeout(rules.doublePress.ms + 100);
		await drag([box.x + box.width / 2, box.y], [box.x + box.width / 2, box.y - 20], ["Meta"]);
		await until(async () => (await item("box")).height === box.height + 20, 4000, "the top edge moved up");
		assert.equal((await item("box")).width, box.width, "and only it");
		await page.keyboard.press("Meta+z");
		await until(async () => (await item("box")).height === box.height, 4000, "taken back");
	}
});

test("turn: just outside a corner turns", async () => {
	await press(115, 125);
	const right = 40 + (await item("box")).width;
	await drag([right + 10, 70], [right + 10, 200]);
	await until(async () => Math.abs((await item("box")).rotation ?? 0) > 20, 4000, "the box turned");
	await page.keyboard.press("Meta+z");
	await until(async () => !(await item("box")).rotation, 4000, "and undo takes it back");
});

test("dot: a drag from a side dot draws an arrow out of that side", async () => {
	// the note's left side: its bottom side has an arrow leaving it, so no dot shows there
	await press(610, 120);
	await page.waitForTimeout(rules.doublePress.ms + 100);
	await drag([560 - rules.look.dot.out, 120], [508, 336]);
	await until(async () => (await me.call("canvas.read", { canvas: "board" })).children.some((one) => one.metadata?.start?.item === "note" && one.metadata?.start?.side === "left"), 4000, "a new arrow out of the note's left side");
	await page.keyboard.press("Escape");
});

test("arrow: a drag on the line of an arrow with a free end moves that end and leaves the joined one", async () => {
	await ground();
	await drag([610, 200], [640, 200], ["Meta"]);
	await until(async () => (await item("a-free")).metadata.end.x === 640, 4000, "the free end moved");
	assert.deepEqual((await item("a-free")).metadata.start, { item: "note", side: "bottom" });
});

test("end: an end dropped near an item's edge joins that side, and elsewhere goes free", async () => {
	await ground();
	await press(625, 200);
	await drag([640, 220], [520, 296]);
	await until(async () => (await item("a-free")).metadata.end.item === "i1", 4000, "joined i1");
	assert.equal((await item("a-free")).metadata.end.side, "top");
});

test("middle: the middle handle bends the line, and a double press takes the bend away", async () => {
	await ground();
	// the oval further off, so the line is long enough for its middle to stand clear of its ends
	const oval = await item("oval");
	await drag([oval.x + 75, oval.y + 45], [oval.x + 275, oval.y + 45], ["Meta"]);
	await until(async () => (await item("oval")).x === oval.x + 200, 4000, "the oval moved away");
	await ground();
	const arrow = await item("a-auto");
	const middle = [arrow.x + arrow.width / 2, arrow.y + arrow.height / 2];
	await press(...middle);
	// a second press in the same place within 400 ms would be a double press (C.8): a person's pause
	await page.waitForTimeout(rules.doublePress.ms + 100);
	await drag(middle, [middle[0], middle[1] - 40]);
	await until(async () => (await item("a-auto")).metadata.route === "curved", 4000, "curved");
	const bent = await item("a-auto");
	assert.ok(Array.isArray(bent.metadata.bend));
	const [x, y] = await screen(middle[0], middle[1] - 40);
	await page.mouse.dblclick(x, y);
	await until(async () => (await item("a-auto")).metadata.bend === undefined, 4000, "straightened");
});

test("region: picked up by its edge with what is on it; its ground starts a marquee", async () => {
	await ground();
	await drag([453, 400], [473, 410], ["Meta"]);
	await until(async () => (await item("ideas")).x === 470, 4000, "the region moved");
	assert.equal((await item("i1")).x, 15, "what is on it went with it, keeping its place in it");
	// a marquee from its ground takes the notes on it, and Delete removes them
	await drag([700, 425], [600, 300]);
	await page.keyboard.press("Backspace");
	await until(async () => !(await item("i2")), 4000, "i2 removed");
	assert.ok(await item("ideas"), "not the region, which did not lie wholly inside");
	await page.keyboard.press("Meta+z");
	await until(async () => Boolean(await item("i2")), 4000, "back");
});

test("ground: a double press on empty canvas starts a text there", async () => {
	await ground();
	const [x, y] = await screen(900, 600);
	await page.mouse.dblclick(x, y);
	await page.waitForSelector(".z-desktop-front .z-stage-field");
	await page.keyboard.type("Started by a double press");
	await page.keyboard.press("Escape");
	await until(async () => (await me.call("canvas.read", { canvas: "board" })).children.some((one) => one.content === "Started by a double press"), 4000, "the text at the core");
});

test("inside: one click selects a card, a double click only makes it active, and the next click is its own", async () => {
	const button = page.locator(".z-desktop-front .z-stage-hosts .zimmo-card-host").locator("#more");
	// in edit mode one click on a card selects it; a double click makes it active, its second click passed on
	const at = await button.boundingBox();
	await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
	await page.waitForTimeout(rules.doublePress.ms + 100);
	assert.equal(await page.locator(".z-desktop-front .z-stage-hosts .zimmo-card-host").locator("#count").textContent(), "0", "one click did not reach it");
	await page.mouse.dblclick(at.x + at.width / 2, at.y + at.height / 2);
	await page.waitForTimeout(300);
	assert.equal(await page.locator(".z-desktop-front .z-stage-hosts .zimmo-card-host").locator("#count").textContent(), "0", "the double click only made it active");
	await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
	await until(async () => (await page.locator(".z-desktop-front .z-stage-hosts .zimmo-card-host").locator("#count").textContent()) === "1", 3000, "counted");
	await page.waitForSelector(".z-item-bar:not(.z-arrow-bar)");
	assert.match(await page.textContent(".z-item-bar:not(.z-arrow-bar)"), /State and controls/, "the card is selected: its bar shows");
});

test("card: in edit mode a drag inside it moves it, its side resizes it, a right click opens the canvas's menu, and its tab picks it up", async () => {
	{
		await ground();
		const live = await item("live");
		await drag([live.x + 60, live.y + 100], [live.x + 80, live.y + 110], ["Meta"]);
		await until(async () => (await item("live")).x === live.x + 20, 4000, "moved by a drag inside it");
		const moved = await item("live");
		await drag([moved.x + moved.width, moved.y + 60], [moved.x + moved.width + 30, moved.y + 60], ["Meta"]);
		await until(async () => (await item("live")).width > moved.width + 20, 4000, `its right side resized it (was ${moved.width})`).catch(async (error) => { throw new Error(`${error.message}: now ${JSON.stringify(await item("live"))}`); });
		const [x, y] = await screen(moved.x + 40, moved.y + 100);
		await page.mouse.click(x, y, { button: "right" });
		await page.waitForSelector(".z-desktop-front .z-menu");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
	}
	{
		await ground();
		const live = await item("live");
		await drag([live.x + 10, live.y - 14], [live.x - 10, live.y - 34], ["Meta"]);
		await until(async () => (await item("live")).x === live.x - 20, 4000, "the card moved by its tab");
	}
});

test("chip: a double press follows it", async () => {
	await ground();
	const [x, y] = await screen(100, 537);
	await page.mouse.dblclick(x, y);
	await until(async () => (await me.call("workspace.read")).desktop === "#canvas/elsewhere", 6000, "followed to the other canvas");
	await page.keyboard.press("Meta+[");
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("board");
	await page.waitForSelector(".z-launcher-row.z-on strong:text('Board')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Board"));
});

test("Escape never leaves edit mode; E does, in browse mode nothing moves, and the canvas keeps the mode it was left in", async () => {
	await ground();
	for (let i = 0; i < 4; i++) await page.keyboard.press("Escape");
	assert.ok((await page.locator(".z-tool-row").count()) > 0, "still edit mode");
	await page.keyboard.press("e");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await until(async () => (await me.call("workspace.read")).desktops["#canvas/board"]?.mode === "browse", 4000, "kept in the workspace");
	const before = (await item("note")).x;
	await drag([610, 120], [700, 120]);
	assert.equal((await item("note")).x, before, "nothing moved");
	await page.keyboard.press("e");
	await page.waitForSelector(".z-tool-row");
	await until(async () => (await me.call("workspace.read")).desktops["#canvas/board"]?.mode === "edit", 4000, "and back");
});

test("under any tool but select a card takes no pointer: the hand pans across it, a shape draws over it", async () => {
	await ground();
	const before = await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").boundingBox();
	await page.keyboard.press("h");
	const [x, y] = [before.x + before.width / 2, before.y + before.height / 2];
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 60, y, { steps: 6 });
	await page.mouse.up();
	const after = await page.locator(".z-desktop-front .z-stage-hosts .zimmo-host").boundingBox();
	assert.ok(after.x < before.x - 40, "the canvas moved under the hand");
	await page.keyboard.press("r");
	const box = after;
	await page.mouse.move(box.x + 20, box.y + 20);
	await page.mouse.down();
	await page.mouse.move(box.x + 60, box.y + 50, { steps: 4 });
	await page.mouse.move(box.x + 100, box.y + 80, { steps: 4 });
	await page.mouse.up();
	await until(async () => (await me.call("canvas.read", { canvas: "board" })).children.some((one) => one.type === "rectangle" && one.id !== "box"), 4000, "a rectangle drawn over the card");
	await page.keyboard.press("Meta+z");
	await page.keyboard.press("v");
});

test("a side dot let go on nothing asks what to link to, and links", async () => {
	await ground();
	const box = await item("box");
	await press(box.x + box.width / 2, box.y + box.height / 2);
	await page.waitForTimeout(rules.doublePress.ms + 100);
	await drag([box.x + box.width / 2, box.y - rules.look.dot.out], [box.x + box.width / 2, box.y - 120]);
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("elsewhere");
	await page.waitForSelector(".z-launcher-row.z-on strong:text('Elsewhere')");
	await page.keyboard.press("Enter");
	await until(async () => ((await item("box")).links ?? []).some((link) => link.href === "#canvas/elsewhere"), 4000, "a link to the other canvas on the box");
});

test("the page said nothing went wrong", () => {
	assert.deepEqual(browser.errors, []);
});
