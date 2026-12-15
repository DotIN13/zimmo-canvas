// The Documents app (spec 3.18, D.10, D.11), in this machine's Chrome against the real core and the built
// page: writing, saving, versions, two people at once, and what agents read of it.

import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openPage, until } from "./lib.mjs";
import { agentNamed, browser, chat, closeWindows, core, me, openChat, outsideFolder, page, startScreens, stopScreens } from "./screens.mjs";

before(() => startScreens());
after(stopScreens);

/** Documents opened on a file (D.10): its instance's URL, its window's page, and opening it with the list beside it. */
const docUrl = (path) => {
	const url = path.startsWith("file://") ? path : `#asset/${path.replace(/^assets\//, "").split("/").map(encodeURIComponent).join("/")}`;
	return `#app/documents?open=${url.replace(/[#?&%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
};
const docWindow = (path) => page.frameLocator(`.z-window[data-url='${docUrl(path)}'] iframe`);
const openDoc = async (path) => {
	await me.call("state.set", { url: docUrl(path), key: "side", value: "open" });
	await me.call("window.open", { url: docUrl(path) });
	return docWindow(path);
};

test("3.18 Documents folds its list of files away and back, and every window keeps it as it was left", async () => {
	await me.call("file.write", { url: "assets/fold/plan.md", content: "# Plan\n\nWords.\n" });
	// the app's own window is the list; a file picked there opens in that window, the list beside it
	await me.call("window.open", { url: "#app/documents" });
	const list = page.frameLocator(".z-window[data-url='#app/documents'] iframe");
	await list.locator(".a-item:has-text('fold')").click({ timeout: 15_000 });
	await list.locator(".a-item:has-text('plan.md')").click();
	await until(async () => (await me.call("window.list")).map((w) => w.url).join() === docUrl("assets/fold/plan.md"), 5000, "the window became Documents opened on it");
	const app = docWindow("assets/fold/plan.md");
	const fold = app.locator(".d-side-button");
	await fold.waitFor({ timeout: 15_000 });
	const sideWidth = () => app.locator(".a-side").evaluate((side) => side.getBoundingClientRect().width);
	assert.ok((await sideWidth()) > 200, "the list shows at first");
	assert.equal(await app.locator(".a-back").isVisible(), false, "the way back is for a narrow window only");
	await fold.click();
	await until(async () => (await sideWidth()) < 1, 3000, "the list folded away");
	await until(async () => (await me.call("state.read", { url: docUrl("assets/fold/plan.md") })).side === "folded", 3000, "kept in the document's state");
	// a window opened again finds it folded
	await closeWindows();
	await me.call("window.open", { url: docUrl("assets/fold/plan.md") });
	await app.locator(".d-side-button").waitFor({ timeout: 15_000 });
	await until(async () => (await sideWidth()) < 1, 3000, "still folded in a new window");
	await app.locator(".cm-content").click();
	await page.keyboard.press("Meta+Backslash");
	await until(async () => (await sideWidth()) > 200, 3000, "Command backslash brought it back");
	// every column is as wide as it is dragged, and kept: the list by the divider at its edge
	const dragBy = async (selector, dx) => {
		const box = await app.locator(selector).boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 + dx / 2, box.y + box.height / 2, { steps: 4 });
		await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 4 });
		await page.mouse.up();
	};
	await until(async () => Math.abs((await sideWidth()) - 240) < 2, 3000, "the list at its first width");
	await dragBy(".d-split > .a-divider", 100);
	await until(async () => Math.abs((await sideWidth()) - 340) < 3, 3000, "the list dragged 100 px wider");
	await until(async () => Math.abs(((await me.call("state.read", { url: "#app/documents" })).sideWidth ?? 0) - 340) < 3, 3000, "its width kept");
	// at its narrowest (180 px) nothing in it scrolls sideways, whichever tab shows
	await dragBy(".d-split > .a-divider", -300);
	await until(async () => Math.abs((await sideWidth()) - 180) < 2, 3000, "the list at its narrowest");
	for (const tab of ["Outline", "Versions", "Files"]) {
		await app.locator(`.d-side-tabs button:has-text('${tab}')`).click();
		const sideways = await app.locator(".a-side").evaluate((side) => [side, ...side.querySelectorAll("*")].filter((el) => el.scrollWidth > el.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(el).overflowX)).map((el) => el.className));
		assert.deepEqual(sideways, [], `nothing scrolls sideways under ${tab}`);
	}
	// a double press puts the list's width back
	const edge = await app.locator(".d-split > .a-divider").boundingBox();
	await page.mouse.dblclick(edge.x + edge.width / 2, edge.y + edge.height / 2);
	await until(async () => Math.abs((await sideWidth()) - 240) < 2, 3000, "back to its first width");
	await closeWindows();
});

test("3.18 Documents is written as it reads, saves itself, and takes a write from outside as an edit to review", async () => {
	await me.call("file.write", { url: "assets/fold/notes.md", content: "# Notes\n\nWe ship in May.\n\nSome **bold** words.\n" });
	const app = await openDoc("assets/fold/notes.md");
	await app.locator(".cm-content").waitFor({ timeout: 15_000 });
	// written as it reads: the heading drawn as a heading, its marks folded away while the caret is elsewhere
	await app.locator(".md-h1").first().waitFor();
	await app.locator(".md-strong:has-text('bold')").waitFor();
	assert.equal(await app.locator("button:has-text('Save')").count(), 0, "there is no Save");
	// typed at the end, it reaches the file by itself
	await app.locator(".cm-content").click();
	await page.keyboard.press("Meta+ArrowDown");
	await page.keyboard.type("Typed here.");
	await until(async () => (await me.call("file.read", { url: "assets/fold/notes.md" })).content.includes("Typed here."), 3000, "saved by itself");
	await app.locator(".d-saving:has-text('Saved')").waitFor();
	// a write from outside lands on the page as an edit to review, tinted, and accepting it keeps it
	const now = (await me.call("file.read", { url: "assets/fold/notes.md" })).content;
	await me.call("file.write", { url: "assets/fold/notes.md", content: now.replace("in May", "in June") });
	await app.locator(".d-review:has-text('1 edit from another program')").waitFor({ timeout: 6000 });
	await app.locator(".rv-add:has-text('June')").waitFor();
	await app.locator(".d-review button:has-text('Accept all')").click();
	await app.locator(".d-review").waitFor({ state: "hidden" });
	assert.ok((await me.call("file.read", { url: "assets/fold/notes.md" })).content.includes("in June"), "kept in the file");
	// another, rejected: the old words are written back
	await me.call("file.write", { url: "assets/fold/notes.md", content: (await me.call("file.read", { url: "assets/fold/notes.md" })).content.replace("Some", "A few") });
	await app.locator(".d-review:has-text('1 edit from another program')").waitFor({ timeout: 6000 });
	await app.locator(".d-review button:has-text('Reject all')").click();
	await until(async () => (await me.call("file.read", { url: "assets/fold/notes.md" })).content.includes("Some **bold**"), 3000, "the old words written back");
	// the whole file as plain markdown, and back
	await app.locator(".z-choice button:has-text('Markdown')").click();
	await app.locator(".cm-editor.plain").waitFor();
	await app.locator(".z-choice button:has-text('Formatted')").click();
	await app.locator(".cm-editor.formatted").waitFor();
	await closeWindows();
});

test("D.11 two windows of one document typing at once merge, and an agent reads it and goes to a heading", async () => {
	await me.call("file.write", { url: "assets/fold/shared.md", content: "# Shared\n\nThe start.\n\n## Later\n\nThe end.\n" });
	const one = await openDoc("assets/fold/shared.md");
	await one.locator(".md-h1:has-text('Shared')").waitFor({ timeout: 15_000 });
	// a second window of the same document: the app in a tab of its own, on its own connection
	const second = await openPage(new URL(`/app/documents/?open=${encodeURIComponent("#asset/fold/shared.md")}`, page.url()).href);
	const tab = second.page;
	await tab.locator(".md-h1:has-text('Shared')").waitFor({ timeout: 15_000 });
	// both type at once: one at the start's end, the other at the end's end
	await one.locator(".cm-line:has-text('The start.')").click();
	await page.keyboard.press("End");
	await tab.locator(".cm-line:has-text('The end.')").click();
	await tab.keyboard.press("End");
	await Promise.all([page.keyboard.type(" From one.", { delay: 15 }), tab.keyboard.type(" From two.", { delay: 15 })]);
	const want = "# Shared\n\nThe start. From one.\n\n## Later\n\nThe end. From two.\n";
	await until(async () => (await me.call("file.read", { url: "assets/fold/shared.md" })).content === want, 6000, "the file holds both windows' typing");
	await one.locator(".cm-line:has-text('From two.')").waitFor({ timeout: 4000 });
	await tab.locator(".cm-line:has-text('From one.')").waitFor({ timeout: 4000 });
	await second.close();
	// what an agent reads of it, and a control it runs there
	await until(async () => {
		const exposed = await me.call("exposure.read", { url: docUrl("assets/fold/shared.md") }).catch(() => null);
		return exposed?.title === "shared.md" && (exposed.computed?.outline ?? []).length === 2;
	}, 6000, "the title and outline exposed");
	const exposed = await me.call("exposure.read", { url: docUrl("assets/fold/shared.md") });
	assert.deepEqual(exposed.computed.outline, [{ level: 1, text: "Shared" }, { level: 2, text: "Later" }]);
	assert.equal(exposed.computed.waiting, 0);
	assert.ok(exposed.controls.go_to && exposed.controls.find, "go to a heading, and find");
	const went = await me.call("control.run", { url: docUrl("assets/fold/shared.md"), control: "go_to", args: { heading: "Lat" } });
	assert.deepEqual(went, { ok: true, value: { heading: "Later", level: 2 } });
	const found = await me.call("control.run", { url: docUrl("assets/fold/shared.md"), control: "find", args: { words: "From" } });
	assert.deepEqual(found, { ok: true, value: { matches: 2 } });
	await one.locator(".d-find").waitFor();
	await closeWindows();
});

test("3.18 Documents: outline and versions, find, places on the server, and files read only, gone, not text or changed while closed", async () => {
	const deckFile = (path) => join(core.deck, path);
	await me.call("file.write", { url: "assets/fold/story.md", content: "# Story\n\nThe first part.\n\n## Middle\n\nWords in the middle.\n\n## End\n\nThe last words.\n" });
	let app = await openDoc("assets/fold/story.md");
	await app.locator(".cm-content").waitFor({ timeout: 15_000 });
	// the outline: its headings, and a press goes to one
	// one sidebar: the files, the outline and the versions, as its three views
	await app.locator(".d-side-tabs button:has-text('Outline')").click();
	await app.locator(".d-outline-row").first().waitFor();
	assert.deepEqual(await app.locator(".d-outline-row").allTextContents(), ["Story", "Middle", "End"]);
	await app.locator(".d-outline-row:has-text('End')").click();
	// typed there, and a pause: a version is kept, and the first can be put back
	await page.keyboard.press("End");
	await page.keyboard.type(" Now longer.");
	await until(async () => (await me.call("file.read", { url: "assets/fold/story.md" })).content.includes("## End Now longer."), 3000, "typed at the heading pressed");
	await page.waitForTimeout(1400);
	await app.locator(".d-side-tabs button:has-text('Versions')").click();
	await until(async () => (await app.locator(".d-version-row").count()) >= 2, 4000, "two versions listed");
	await app.locator(".d-version-row").last().click();
	await app.locator(".d-version-text").waitFor();
	await app.locator("button:has-text('Put this back')").click();
	await until(async () => !(await me.call("file.read", { url: "assets/fold/story.md" })).content.includes("Now longer"), 3000, "the first version put back, and saved");
	// find, on Command F
	await app.locator(".cm-content").click();
	await page.keyboard.press("Meta+f");
	await app.locator(".d-find").waitFor();
	await page.keyboard.type("middle");
	await app.locator(".cm-searchMatch").first().waitFor();
	// typing selects the next match from the caret, so the count says which one it is
	await app.locator(".d-find-count", { hasText: /^[12] of 2$/ }).waitFor();
	// and replace, on demand: every match at once
	await app.locator(".d-find button[title='Replace']").click();
	await app.locator(".d-find-replace input").fill("centre");
	await app.locator(".d-find-replace button:has-text('Replace all')").click();
	await until(async () => (await me.call("file.read", { url: "assets/fold/story.md" })).content.includes("Words in the centre."), 3000, "replaced and saved");
	await app.locator(".d-find-field").first().click();
	await page.keyboard.press("Escape");
	await app.locator(".d-find").waitFor({ state: "detached" });
	// changed while no window had it: it opens with the change as an edit to review
	await closeWindows();
	await until(async () => !(await me.call("window.list")).length, 3000, "the window closed");
	writeFileSync(deckFile("assets/fold/story.md"), (await me.call("file.read", { url: "assets/fold/story.md" })).content.replace("The last words.", "The very last words."));
	await page.waitForTimeout(1200);
	await me.call("window.open", { url: docUrl("assets/fold/story.md") });
	await app.locator(".d-review:has-text('1 edit from another program')").waitFor({ timeout: 15_000 });
	await app.locator(".d-review button:has-text('Accept all')").click();
	// a file that cannot be written opens read only, and nothing is saved
	await me.call("file.write", { url: "assets/fold/locked.md", content: "# Locked\n" });
	chmodSync(deckFile("assets/fold/locked.md"), 0o444);
	await closeWindows();
	app = await openDoc("assets/fold/locked.md");
	await app.locator(".d-chip:has-text('Read only')").waitFor({ timeout: 6000 });
	chmodSync(deckFile("assets/fold/locked.md"), 0o644);
	// one that is not text is not opened, and says why
	writeFileSync(deckFile("assets/fold/binary.md"), Buffer.from([0, 159, 146, 150]));
	await closeWindows();
	app = await openDoc("assets/fold/binary.md");
	await app.locator(".d-cannot:has-text('not a text file')").waitFor({ timeout: 6000 });
	// one taken away while open says it is gone, and is written again where it was
	await me.call("file.write", { url: "assets/fold/brief.md", content: "# Brief\n" });
	await closeWindows();
	app = await openDoc("assets/fold/brief.md");
	await app.locator(".md-h1:has-text('Brief')").waitFor({ timeout: 6000 });
	rmSync(deckFile("assets/fold/brief.md"));
	await app.locator(".d-gone:has-text('is gone')").waitFor({ timeout: 6000 });
	await app.locator(".d-gone button:has-text('Write it again there')").click();
	await until(() => existsSync(deckFile("assets/fold/brief.md")), 3000, "written again where it was");
	// a folder of this device, added as a place in Settings, is listed beside the deck's own files
	const outside = outsideFolder();
	writeFileSync(join(outside, "elsewhere.md"), "# Elsewhere\n\nOn this device.\n");
	await me.call("settings.update", { set: { filesystem: [`file://${outside}`] } });
	await app.locator(".d-side-tabs button:has-text('Files')").click();
	await app.locator(".d-places button").nth(1).waitFor({ timeout: 6000 });
	await app.locator(".d-places button").nth(1).click();
	await app.locator(".a-item:has-text('elsewhere.md')").click();
	app = docWindow(`file://${join(outside, "elsewhere.md")}`);
	await app.locator(".md-h1:has-text('Elsewhere')").waitFor({ timeout: 6000 });
	await app.locator(".cm-content").click();
	await page.keyboard.press("Meta+ArrowDown");
	await page.keyboard.type("Written back.");
	await until(() => readFileSync(join(outside, "elsewhere.md"), "utf8").includes("Written back."), 3000, "written back where it is");
	await me.call("settings.update", { set: { filesystem: [] } });
	await closeWindows();
});

test("3.18 Documents holds no chat: an agent's own chat is about the document in front, and the agent reads what is marked and goes to a heading through what it shares", async () => {
	await closeWindows();
	const ada = await agentNamed("Ada");
	await me.call("file.write", { url: "assets/fold/ask.md", content: "# Ask\n\nTwelve seats for now.\n\n## Later\n\nTwenty.\n" });
	await openDoc("assets/fold/ask.md");
	const app = docWindow("assets/fold/ask.md");
	await app.locator(".cm-content").waitFor({ timeout: 15_000 });
	assert.equal(await app.locator(".z-chat, .z-composer").count(), 0, "no chat in the app");
	await app.locator(".cm-content").click();
	await page.keyboard.press("Meta+a");
	const url = docUrl("assets/fold/ask.md");
	await until(async () => /Twelve seats for now\./.test((await me.call("state.read", { url })).selected ?? ""), 4000, "what is marked, shared");
	// the chat opened over it is about the document, with nothing said to the app
	await openChat(ada);
	await chat.locator(".z-about:has-text('ask.md in Documents')").waitFor();
	await chat.locator(".z-composer-field").click();
	await page.keyboard.type("what is this");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said:not(.z-said-mine) .z-said-words:has-text('It was about #app/documents')").last().waitFor({ timeout: 10_000 });
	const shared = await me.call("state.read", { url });
	assert.match(shared.selected, /Twelve seats for now\./, "still marked while the person writes in the chat");
	assert.deepEqual(shared.outline.map((heading) => heading.text), ["Ask", "Later"]);
	assert.equal((await me.call("control.run", { url, control: "go_to", args: { heading: "Later" } })).value.heading, "Later");
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
	await closeWindows();
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
