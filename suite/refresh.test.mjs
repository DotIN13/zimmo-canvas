// A card shows its newest files (spec D.9), in this machine's Chrome: the parts its modules import,
// which a page keeps by address, and the assets it loads, whether its manifest lists them or not.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

const SIZE = { width: 400, height: 200 };
/** Above the 4 MB from which a file is sent without a mark to compare it by. */
const big = (text) => Buffer.concat([Buffer.from(text), Buffer.alloc(5_000_000)]);
const picture = (width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
const main = (n) => `import { part, deep } from "./lib/part.js";
globalThis.runs = globalThis.runs ?? 0;
export default async function (zimmo) {
	const run = ++globalThis.runs;
	const read = async (address) => (await (await fetch(address)).text()).slice(0, 7);
	const words = ["card-${n}", part, deep, (await import("./late.js")).late, await read(zimmo.file("#asset/m/small.txt")), await read(zimmo.file("#asset/m/big.bin")), await read(zimmo.file("#asset/m/skin/") + "a.txt")];
	zimmo.root.getElementById("out").textContent = words.join(" ");
	zimmo.root.getElementById("run").textContent = run;
}`;

let core;
let me;
let web;
let card;
let asset;

const out = () => web.page.locator(".zimmo-host[data-item='c'] #out").textContent();
const runs = async () => Number(await web.page.locator(".zimmo-host[data-item='c'] #run").textContent());
const shows = (words) => until(async () => (await out().catch(() => "")) === words, 8000, `the card showing ${words}`);

before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Board" });
	mkdirSync(join(core.deck, "assets", "m", "skin"), { recursive: true });
	asset = (name, content) => writeFileSync(join(core.deck, "assets", "m", name), content);
	asset("small.txt", "small-1");
	asset("big.bin", big("large-1"));
	asset("skin/a.txt", "skins-1");
	asset("look.svg", picture(10));
	asset("offer.zip", "one");
	asset("other.txt", "one");
	await me.call("card.create", { title: "C", name: "c", size: SIZE, html: `<title>C</title><p id="out"></p><p id="run"></p><img id="look" src="#asset/m/look.svg"><a href="#asset/m/offer.zip" download>Take it</a><script type="module" src="card.js"></script>` });
	const folder = join(core.deck, "cards", "c");
	mkdirSync(join(folder, "lib"), { recursive: true });
	card = (name, content) => writeFileSync(join(folder, name), content);
	card("deep.js", `export const deep = "deep-1";`);
	card("late.js", `export const late = "late-1";`);
	card("lib/part.js", `export { deep } from "../deep.js"; export const part = "part-1";`);
	card("card.js", main(1));
	card("card.json", JSON.stringify({ version: 1, title: "C", size: SIZE, files: ["index.html", "card.js", "deep.js", "late.js", "lib/part.js"] }));
	await new Promise((resolve) => setTimeout(resolve, 1000));
	await me.call("canvas.insert", { canvas: "board", item: { type: "card", id: "c", url: "#card/c", x: 0, y: 0, ...SIZE } });
	web = await openPage(core.address);
	await me.call("desktop.show", { canvas: "board" });
	await shows("card-1 part-1 deep-1 late-1 small-1 large-1 skins-1");
});
after(async () => {
	await web?.close();
	me?.close();
	await core?.stop();
});

test("a part another part imports is run as it is now, however it is imported", async () => {
	card("deep.js", `export const deep = "deep-2";`);
	card("late.js", `export const late = "late-2";`);
	await shows("card-1 part-1 deep-2 late-2 small-1 large-1 skins-1");
	card("lib/part.js", `export { deep } from "../deep.js"; export const part = "part-2";`);
	card("card.js", main(2));
	await shows("card-2 part-2 deep-2 late-2 small-1 large-1 skins-1");
});

test("assets the manifest does not list start the card again, once for a few written together", async () => {
	const before = await runs();
	asset("small.txt", "small-2");
	await new Promise((resolve) => setTimeout(resolve, 300));
	asset("big.bin", big("large-2"));
	asset("skin/a.txt", "skins-2");
	await shows("card-2 part-2 deep-2 late-2 small-2 large-2 skins-2");
	await new Promise((resolve) => setTimeout(resolve, 1200));
	assert.equal(await runs(), before + 1);
});

test("a picture its HTML names is drawn as it is now", async () => {
	asset("look.svg", picture(77));
	const look = web.page.locator(".zimmo-host[data-item='c'] #look");
	await until(async () => (await look.evaluate((img) => img.naturalWidth).catch(() => 0)) === 77, 8000, "the new picture");
});

test("a file it only offers, or does not use, does not", async () => {
	const before = await runs();
	asset("offer.zip", "two");
	asset("other.txt", "two");
	await new Promise((resolve) => setTimeout(resolve, 1800));
	assert.equal(await runs(), before);
	assert.deepEqual(web.errors, []);
});
