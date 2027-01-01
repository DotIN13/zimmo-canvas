// An agent's work as a feed, and the Pictures and Code apps they open in (spec 3.5, 3.25, 3.26), in this
// machine's Chrome against the real core and the built page. The conversation is written to the
// deck as a runtime would have left it, with files of this machine that lie outside the deck.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { until } from "./lib.mjs";
import { chat, closeWindows, core, faceOf, me, outsideFolder, page, startScreens, stopScreens } from "./screens.mjs";

/** A plain picture, 200 by 120. */
const PNG = (() => {
	const chunk = (name, data) => {
		const whole = Buffer.concat([Buffer.from(name), data]);
		const ends = Buffer.alloc(8);
		ends.writeUInt32BE(data.length, 0);
		ends.writeUInt32BE(crc32(whole), 4);
		return Buffer.concat([ends.subarray(0, 4), whole, ends.subarray(4)]);
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(200, 0);
	head.writeUInt32BE(120, 4);
	head.set([8, 2], 8);
	return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc(120 * 601, 0))), chunk("IEND", Buffer.alloc(0))]);
})();
let bo;
let place;

before(async () => {
	await startScreens();
	place = outsideFolder();
	writeFileSync(join(place, "sign.png"), PNG);
	writeFileSync(join(place, "secret.png"), PNG);
	writeFileSync(join(place, "sign.ts"), "export const color = \"green\";\n");
	writeFileSync(join(place, "notes.md"), "# Notes\n\nThe sign is green.\n");
	bo = await me.call("agent.create", { name: "Bo", runtime: "echo" });
	const folder = join((await me.call("settings.read")).deck.folder, "agents", bo.id);
	const now = Date.now();
	const event = (kind, data, author = "agent") => ({ kind, data, author });
	const events = [
		event("message", { text: "Make the sign green." }, "person"),
		event("message", { text: "I'll change the sign's colour. Then I look at it." }),
		event("tool.call", { id: "a", name: "Bash", title: "Running cd", input: { command: `cd ${place}; python3 - <<'E'\np='sign.ts';s=open(p).read()\ns=s.replace('color = "red"','color = "green"')\nopen(p,'w').write(s)\nE` } }),
		event("tool.result", { use: "a", content: "", error: false }),
		event("tool.call", { id: "b", name: "Read", title: "Reading", input: { file_path: join(place, "sign.png") } }),
		event("tool.result", { use: "b", content: "[a picture]", error: false }),
		event("message", { text: "The sign is green." }),
		event("usage", {}),
	];
	mkdirSync(join(folder, "conversations"), { recursive: true });
	writeFileSync(join(folder, "conversations", "c1.jsonl"), events.map((one, at) => `${JSON.stringify({ seq: at + 1, turn: "u1", time: now - 1000 + at, ...one })}\n`).join(""));
	writeFileSync(join(folder, "runtime.json"), JSON.stringify({ conversation: "c1", session: null, turns: 1, events: events.length, started: now }));
	await faceOf(bo.id).click();
	await chat.locator(".z-chat-tab:has-text('Feed')").click();
	await chat.locator(".z-feed-entry").first().waitFor({ timeout: 10_000 });
});
after(stopScreens);

const app = () => page.frameLocator(".z-window:not(.z-window-chat) iframe");

test("3.5 the feed tells an agent's work newest first, with the lines it changed and the pictures it looked at", async () => {
	assert.deepEqual(await chat.locator(".z-feed-entry h3").allTextContents(), ["The sign is green.", "I'll change the sign's colour.", "Make the sign green."]);
	const work = chat.locator(".z-feed-entry").nth(1);
	// the picture shows at once; the files are folded until they are asked for
	assert.equal(await work.locator(".z-feed-edit").count(), 0);
	assert.equal(await work.locator(".z-feed-filebar .z-feed-title").textContent(), "sign.ts");
	await work.locator(".z-feed-filebar").click();
	assert.equal(await work.locator(".z-feed-name b").textContent(), "sign.ts");
	if (!(await work.locator(".z-feed-line").count())) await work.locator(".z-feed-fold").click();
	assert.deepEqual(await work.locator(".z-feed-line mark").allTextContents(), ["red", "green"], "the words that differ are marked");
	const picture = work.locator(".z-feed-look img");
	await picture.waitFor({ timeout: 10_000 });
	await until(() => picture.evaluate((one) => one.naturalWidth === 200), 5000, "the picture from outside the deck");
	// the steps are folded until they are asked for, and each opens to what was run
	assert.equal(await work.locator(".z-feed-step").count(), 0);
	await work.locator(".z-feed-stepbar").click();
	assert.deepEqual(await work.locator(".z-feed-step .z-feed-title").allTextContents(), ["Edited sign.ts", "Opened sign.png"]);
	await work.locator(".z-feed-step").first().click();
	assert.match(await work.locator(".z-feed-detail").first().textContent(), /s\.replace/);
	// what an agent does next comes in at the top
	await me.call("agent.send", { agent: bo.id, message: "hello feed" });
	await chat.locator(".z-feed-entry h3:has-text('You said: hello feed')").waitFor({ timeout: 10_000 });
});

test("3.5 a file outside the deck is served only for the event that names it", async () => {
	const status = async (name, seq, agent = bo.id) => (await fetch(`${core.address}/outside?path=${encodeURIComponent(join(place, name))}&agent=${agent}&seq=${seq}`)).status;
	assert.equal(await status("sign.png", 5), 200);
	assert.equal(await status("sign.png", 1), 403, "an event that does not name it");
	assert.equal(await status("secret.png", 5), 403, "a file no event names");
	assert.equal(await status("sign.ts", 3), 403, "a file that is no picture");
	assert.equal(await status("sign.png", 5, "../x"), 403);
});

test("3.25 a picture opens in Pictures; what is drawn on a copy goes with the message, and the file stays as it was", async () => {
	await chat.locator(".z-feed-look").first().click();
	const canvas = app().locator(".v-canvas");
	await canvas.waitFor({ timeout: 15_000 });
	assert.deepEqual((await me.call("window.list")).map((one) => one.url), [`#app/agents?open=%23agent/${bo.id}`, "#app/pictures"]);
	assert.equal(await app().locator(".v-name strong").textContent(), "sign.png");
	await app().locator("button:has-text('Edit a copy')").click();
	await app().locator(".v-tools [aria-label='Box']").click();
	const box = await canvas.boundingBox();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.mouse.move(x - 60, y - 40);
	await page.mouse.down();
	await page.mouse.move(x + 60, y + 30, { steps: 5 });
	await page.mouse.up();
	await app().locator("button:has-text('Add to chat')").click();
	await chat.locator(".z-composer .z-about:has-text('sign-copy.png')").waitFor({ timeout: 10_000 });
	assert.ok(existsSync(join((await me.call("settings.read")).deck.folder, "assets", "launch-plan", "sign-copy.png")));
	assert.deepEqual(readFileSync(join(place, "sign.png")), PNG, "the file itself is unchanged");
	// the copy is shown, with the picture it came from beside it, a key away
	await app().locator(".v-name strong:has-text('sign-copy.png')").waitFor();
	assert.equal(await app().locator(".v-small").count(), 2);
	await app().locator(".v-name").click();
	await page.keyboard.press("ArrowLeft");
	await app().locator(".v-name strong:text-is('sign.png')").waitFor();
	await closeWindows();
});

test("3.26 a file opens in Code: its project as a tree, its language coloured, the agent's lines marked", async () => {
	await chat.locator(".z-feed-name").first().click();
	const lines = app().locator(".cm-content");
	await lines.waitFor({ timeout: 15_000 });
	assert.equal(await lines.getAttribute("contenteditable"), "false");
	await app().locator(".cm-content .k-flow:has-text('export')").waitFor({ timeout: 5000 });
	await app().locator(".cm-content .k-text:has-text('green')").waitFor();
	assert.equal(await app().locator(".c-row[aria-selected='true'] .c-name").textContent(), "sign.ts");
	assert.ok(await app().locator(".c-row[aria-selected='true'][data-changed]").count(), "the tree tells which file the agent changed");
	// another file of the tree is one more tab in the same window
	await app().locator(".c-row:has-text('notes.md')").click();
	await app().locator(".c-tab[data-on]:has-text('notes.md')").waitFor();
	assert.equal(await app().locator(".c-tab").count(), 2);
	await app().locator("button:has-text('Preview')").click();
	assert.equal(await app().locator(".c-written [data-level]").first().textContent(), "Notes");
	await app().locator(".c-tab-name:has-text('sign.ts')").click();
});

test("3.26 a copy of a file is saved as it is typed, and the tabs are there when Code opens again", async () => {
	await app().locator("button:has-text('Edit a copy')").click();
	await app().locator(".cm-content").click();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("first");
	await app().locator("button:has-text('Save copy')").click();
	const copy = join((await me.call("settings.read")).deck.folder, "assets", "launch-plan", "sign-copy.ts");
	await until(() => existsSync(copy) && readFileSync(copy, "utf8") === "first", 8000, "the copy");
	await app().locator(".c-tab[data-on]:has-text('sign-copy.ts')").waitFor();
	await app().locator(".cm-content").click();
	await page.keyboard.type("second ");
	await until(() => /second/.test(readFileSync(copy, "utf8")), 8000, "the copy saved as it is typed");
	assert.match(readFileSync(join(place, "sign.ts"), "utf8"), /green/, "the file itself is unchanged");
	await until(async () => (await me.call("state.read", { url: "#app/code" })).tabs?.open?.length === 3, 4000, "the tabs kept");
	await closeWindows();
	await me.call("window.open", { url: "#app/code" });
	await app().locator(".c-tab").nth(2).waitFor({ timeout: 10_000 });
	await closeWindows();
});
