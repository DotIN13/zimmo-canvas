// A card's box as tall as its contents (spec D.3, `grow`): with nobody looking, through the browser
// that takes pictures, and on the page as what is in the card changes.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

let core;
let me;
let web;

before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Board" });
});
after(async () => {
	await web?.close();
	me?.close();
	await core?.stop();
});

const height = async (id) => (await me.call("canvas.read", { canvas: "board", item: id })).height;
const becomes = (id, wanted, within = 15_000) => until(async () => (await height(id)) === wanted, within, `${id} as tall as ${wanted}`);
const place = (id, card, more) => me.call("canvas.insert", { canvas: "board", item: { type: "card", id, url: `#card/${card}`, x: 0, y: 0, ...more } });

/** A list of rows, 100 each, and a button that adds one or takes one away. */
const LIST = `<title>List</title><style>#list > div { height: 100px; } button { display: block; height: 50px; margin: 0; }</style>
<button id="more">More</button><button id="less">Less</button><div id="list"><div>1</div><div>2</div><div>3</div></div>
<script type="module">
export default function (zimmo) {
	const list = zimmo.root.getElementById("list");
	zimmo.root.getElementById("more").onclick = () => list.append(document.createElement("div"));
	zimmo.root.getElementById("less").onclick = () => list.lastElementChild.remove();
}
</script>`;

test("with no page open, a card an agent placed at a guess is made as tall as its contents, and a slide is left as it is", async () => {
	await me.call("card.create", { title: "List", name: "list", html: LIST, size: { width: 400, height: 900 } });
	await me.call("card.create", { title: "Slide", name: "slide", html: `<title>Slide</title><div style="height:100cqh">One</div>`, size: { width: 640, height: 360 } });
	await place("list", "list", { width: 300, height: 120 });
	await place("slide", "slide", { x: 400, width: 320, height: 180 });
	await becomes("list", 400);
	// looked at, it says how large its contents are, and a card placed now has its size at once
	const looked = await me.call("picture.get", { url: "#card/list", width: 512, wait: true });
	assert.deepEqual([looked.contents, looked.note], [{ width: 400, height: 400 }, undefined]);
	assert.equal((await place("later", "list", { x: 800 })).height, 400);
	await me.call("picture.get", { url: "#card/slide", width: 512, wait: true });
	assert.equal(await height("slide"), 180);
});

test("on the page the box follows what is in the card as it changes, and contents too wide are drawn to fit", async () => {
	web = await openPage(core.address, { width: 1280, height: 900 });
	await me.call("desktop.show", { canvas: "board" });
	const inList = web.page.locator(".zimmo-host[data-item='list'] .zimmo-card-host");
	await inList.locator("#more").waitFor({ timeout: 15_000 });
	await web.page.locator(".z-seg button:nth-child(1)").click();
	await inList.locator("#more").click();
	await inList.locator("#more").click();
	await becomes("list", 600, 5000);
	await inList.locator("#less").click();
	await becomes("list", 500, 5000);
	assert.equal(await height("later"), 400, "the other placement shows its own");
	// 500 wide in a card of 400: four fifths of its size, and as much less tall
	await me.call("card.create", { title: "Wide", name: "wide", html: `<title>Wide</title><div style="width:500px;height:300px;background:teal">Wide</div>`, size: { width: 400, height: 100 } });
	await place("wide", "wide", { y: 700 });
	await becomes("wide", 240);
	assert.deepEqual(web.errors, [], "the page said no error");
});

test("a card dragged by its bottom edge keeps that height, and Fit height to contents in its menu gives it back", async () => {
	const { page } = web;
	const box = () => page.locator(".zimmo-host[data-item='list']").boundingBox();
	await page.locator(".z-seg button:nth-child(2)").click();
	await page.waitForSelector(".z-tool-row");
	const before = await box();
	const [x, bottom] = [before.x + before.width / 4, before.y + before.height];
	// picked up first: the edges of what is selected resize it
	await page.mouse.click(x, before.y + before.height / 2);
	await page.mouse.move(x, bottom);
	await page.keyboard.down("Meta");
	await page.mouse.down();
	await page.mouse.move(x, bottom - before.height / 4, { steps: 8 });
	await page.mouse.up();
	await page.keyboard.up("Meta");
	await until(async () => (await height("list")) < 450, 4000, "shorter by the drag");
	const item = await me.call("canvas.read", { canvas: "board", item: "list" });
	assert.equal(item.grow, false, "it stopped following its contents");
	const now = await box();
	await page.mouse.click(now.x + now.width / 2, now.y + now.height / 2, { button: "right" });
	await page.locator(".z-desktop-front .z-menu").getByText("Fit height to contents").click();
	await becomes("list", 500, 5000);
});
