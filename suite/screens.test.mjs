// The screens of spec section 3, in this machine's Chrome against the real core and the built
// page: each check does what a person would do and looks at what the page then shows.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

const CARD = `<title>Seats</title>
<div class="doc"><h1 id="count"></h1><button id="more">More</button></div>
<script type="module">
export default function (zimmo) {
	const draw = () => (zimmo.root.getElementById("count").textContent = (zimmo.state.get("seats") ?? 12) + " seats");
	// its own change it draws itself; on("state") tells it of changes made elsewhere (D.4)
	zimmo.root.getElementById("more").onclick = () => { zimmo.state.set("seats", (zimmo.state.get("seats") ?? 12) + 1); draw(); };
	zimmo.on("state", draw);
	zimmo.expose({ title: "Seats", controls: { reset: { label: "Reset", run: () => zimmo.state.set("seats", 12) } } });
	draw();
}
</script>
`;

let core;
let me;
let browser;
let page;
before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Launch plan" });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", name: "Title", content: "Launch plan heading", x: 80, y: 80, fontFamily: "Inter", fontSize: 32, fontWeight: "700" } });
	await me.call("card.create", { title: "Seats", name: "seats", html: CARD, size: { width: 360, height: 220 } });
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "card", name: "Seats card", url: "#card/seats", x: 80, y: 180, width: 360, height: 220 } });
	await me.call("agent.create", { name: "Ada", runtime: "echo" });
	browser = await openPage(core.address);
	page = browser.page;
	await page.waitForSelector(".z-desktop-name");
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
});

/** The card's own page element on the canvas, inside its shadow root. */
const inCard = (selector) => page.locator(".z-stage-hosts .zimmo-card-host").locator(selector);

test("3.1 the frame around every desktop: its name, browse or edit, open anything, theme, agents, composer", async () => {
	assert.equal((await page.textContent(".z-desktop-name")).trim(), "Home");
	for (const part of [".z-seg", ".z-open-anything", ".z-pair", ".z-bubbles", ".z-composer-folded"]) assert.ok(await page.isVisible(part), part);
});

test("3.4 open anything finds a canvas and Enter makes it the desktop", async () => {
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("launch plan");
	await page.waitForSelector(".z-launcher-row.z-on strong:text('Launch plan')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan"));
	assert.equal((await me.call("workspace.read")).desktop, "#canvas/launch-plan");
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

test("3.5 the composer sends to an agent and the conversation rises above it", async () => {
	await page.click(".z-composer-folded");
	await page.waitForSelector(".z-composer-field");
	assert.match(await page.textContent(".z-composer-about"), /Ada/);
	await page.keyboard.type("hello from the check");
	await page.keyboard.press("Enter");
	// one line on the composer says what is happening: here the reply's newest line
	await page.waitForSelector(".z-conversation-line:has-text('It was about')", { timeout: 10_000 });
	await page.click(".z-conversation-line-button");
	await page.waitForSelector(".z-said:not(.z-said-mine) .z-said-words:text-matches('You said: hello from the check')");
	assert.ok(await page.isVisible(".z-did"), "its tool call, folded to a line");
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	await page.keyboard.press("Escape");
});

test("3 what draws over what: canvas, apps, composer, the agents' indicators, then the floating controls and their menus", async () => {
	await closeWindows();
	assert.equal(await page.locator(".z-bubble").count(), 1, "an agent's indicator shows");
	// a window under the top right, where the indicators and the person's menu are
	// (an app no other check opens: a window opens where it was last left)
	const opened = await me.call("window.open", { url: "#app/history", x: 700, y: 20, width: 560, height: 400 });
	await page.waitForSelector(".z-window[data-url='#app/history']");
	const topOf = (x, y) => page.evaluate(([x, y]) => {
		const el = document.elementFromPoint(x, y);
		return el?.closest(".z-person-menu") ? "menu" : el?.closest(".z-bubbles") ? "indicator" : el?.closest(".z-composer-row") ? "composer" : el?.closest(".z-window") ? "window" : el?.closest(".z-top") ? "controls" : "canvas";
	}, [x, y]);
	const middle = async (selector) => { const box = await page.locator(selector).first().boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
	assert.equal(await topOf(...(await middle(".z-bubble"))), "indicator", "the indicator over the window");
	await page.click(".z-person");
	await page.waitForSelector(".z-person-menu");
	const menu = await page.locator(".z-person-menu").boundingBox();
	// every corner of the menu is the menu: nothing draws over it
	for (const [x, y] of [[menu.x + 8, menu.y + 8], [menu.x + menu.width - 8, menu.y + 8], [menu.x + 8, menu.y + menu.height - 8], [menu.x + menu.width - 8, menu.y + menu.height - 8]]) assert.equal(await topOf(x, y), "menu", `the menu at ${x}, ${y}`);
	await page.keyboard.press("Escape");
	await page.locator(".z-person-menu").waitFor({ state: "detached" });
	// a window filling the screen hides the controls and the indicators, as full screen on a Mac hides its menu bar
	await me.call("window.mode", { window: opened.window, mode: "full" });
	await until(() => page.evaluate(() => getComputedStyle(document.querySelector(".z-top")).visibility === "hidden"), 4000, "the controls hidden");
	assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".z-bubbles")).visibility), "hidden");
	await me.call("window.mode", { window: opened.window, mode: "open" });
	await until(() => page.evaluate(() => getComputedStyle(document.querySelector(".z-top")).visibility === "visible"), 4000, "the controls back");
	await closeWindows();
});

test("3.6 a bubble per agent, and 3.3 a window for a card with its lights", async () => {
	assert.equal(await page.locator(".z-bubble").count(), 1);
	const opened = await me.call("window.open", { url: "#card/seats" });
	await page.waitForSelector(".z-window");
	assert.equal((await page.textContent(".z-window-title")).trim(), "Seats");
	await page.locator(".z-window .zimmo-card-host").locator("#count").waitFor({ timeout: 10_000 });
	await page.click(".z-light-min");
	await page.waitForSelector(".z-minimized-one");
	await page.click(".z-minimized-one");
	await page.waitForSelector(".z-window");
	await page.click(".z-light-close");
	await page.waitForSelector(".z-window", { state: "detached" });
	assert.equal((await me.call("window.list")).some((window) => window.window === opened.window), false);
});

test("3.17 a built-in app opens as a window on the bridge: Settings from the person's menu, the Inspector on a card", async () => {
	await page.click(".z-pair .z-icon-button:last-child");
	await page.click(".z-menu-item:has-text('Settings')");
	const settings = page.frameLocator(".z-window iframe");
	await settings.locator("text=Theme").first().waitFor({ timeout: 15_000 });
	await page.click(".z-light-close");
	await page.waitForSelector(".z-window", { state: "detached" });
	// the inspector shows what the card exposes, and runs its control in the page that has the card
	await me.call("state.set", { url: "#app/inspector", key: "subject", value: "#card/seats" });
	await me.call("window.open", { url: "#app/inspector" });
	const inspector = page.frameLocator(".z-window iframe");
	await inspector.locator("text=Reset").first().waitFor({ timeout: 15_000 });
	await inspector.locator("button:has-text('Run')").first().click();
	await until(async () => (await me.call("state.read", { url: "#card/seats" })).seats === 12, 5000, "the control run through the core, in the page");
	await page.click(".z-light-close");
	await page.waitForSelector(".z-window", { state: "detached" });
});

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

test("3.13 an accent colour chosen in Settings is every app's, and the page's; each app's own comes back", async () => {
	await closeWindows();
	await me.call("window.open", { url: "#app/documents" });
	const docs = page.frameLocator(".z-window[data-url='#app/documents'] iframe");
	const fillOf = (frame) => frame.locator("html").evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--a-fill").trim());
	await docs.locator(".a-side").waitFor({ timeout: 15_000 });
	await until(async () => (await fillOf(docs)) !== "", 5000, "Documents has its colour");
	const own = await fillOf(docs);
	await me.call("window.open", { url: "#app/settings" });
	const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	await settings.locator(".s-swatch[aria-label='Pink']").click({ timeout: 15_000 });
	await until(async () => (await me.call("settings.read")).accent === "#db2777", 4000, "kept in the settings");
	await settings.locator(".s-swatch[aria-label='Pink'][aria-pressed='true']").waitFor();
	// every app takes it at once, the page's own kit too
	await until(async () => (await fillOf(docs)) === "#db2777", 4000, "Documents in pink");
	await until(async () => (await fillOf(settings)) === "#db2777", 4000, "Settings in pink");
	assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--z-accent").trim()), "#db2777", "the page's accent");
	// a colour that is not one is refused
	await assert.rejects(me.call("settings.update", { set: { accent: "pink" } }));
	// each app's own again
	await settings.locator(".s-swatch[aria-label=\"Each app's own\"]").click();
	await until(async () => (await me.call("settings.read")).accent === null, 4000, "back to none");
	await until(async () => (await fillOf(docs)) === own, 4000, "Documents in its own colour again");
	assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--z-accent").trim()), "#2563eb", "the kit's own blue");
	await closeWindows();
});

test("3.13 Settings keeps the filesystem, the folders on the server apps may open files from, chosen in the folder chooser", async () => {
	const folder = mkdtempSync(join(tmpdir(), "zc-place-"));
	await me.call("window.open", { url: "#app/settings" });
	const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	await settings.locator(".a-item:has-text('Filesystem')").click();
	await settings.locator("text=No folders added").waitFor({ timeout: 15_000 });
	await settings.locator(".s-place-add button:has-text('Add folder')").click();
	const chooser = settings.locator(".a-chooser[role='dialog']");
	await chooser.waitFor();
	// a path that is not whole is refused; a whole one opens, and Choose takes the folder open
	await chooser.locator(".a-chooser-go").fill("notes");
	await chooser.locator(".a-chooser-go").press("Enter");
	await chooser.locator(".a-error:has-text('full path')").waitFor();
	await chooser.locator(".a-chooser-go").fill(folder);
	await chooser.locator(".a-chooser-go").press("Enter");
	await chooser.locator(".a-chooser-empty:has-text('This folder is empty')").waitFor();
	await chooser.locator(".a-chooser-foot button:has-text('Choose')").click();
	await chooser.waitFor({ state: "detached" });
	await until(async () => ((await me.call("settings.read")).filesystem ?? []).includes(`file://${folder}`), 4000, "the folder kept as a place");
	await settings.locator(".s-places button[title='Take this folder out of the filesystem']").click();
	await until(async () => ((await me.call("settings.read")).filesystem ?? []).length === 0, 4000, "taken out again");
	await closeWindows();
});

test("3.23 the agents' sandbox: switched on, the deck and temporary folders are always open, folders are added through the chooser, read only or read and write, and a path is blocked", async () => {
	try {
		const folder = mkdtempSync(join(tmpdir(), "zc-agents-"));
		writeFileSync(join(folder, ".env"), "KEY=1");
		await me.call("window.open", { url: "#app/settings" });
		const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
		await settings.locator(".a-item:has-text('Agents')").click();
		await settings.locator("button[role='switch'][aria-label='Agents sandbox']").click();
		await until(async () => (await me.call("settings.read")).agents.sandbox.on === true, 4000, "the sandbox on");
		await settings.locator(".s-enforced").waitFor();
		assert.match(await settings.locator(".s-enforced").textContent(), /Enforced on this server|Shell commands/);
		await settings.locator(".s-folder:has-text('The deck, always read and write')").waitFor();
		await settings.locator(".s-folder:has-text('Temporary folders')").waitFor();
		// a folder, through the chooser, starts read only; New folder makes one inside it
		await settings.locator(".s-folder-add button:has-text('Add folder')").click();
		const chooser = settings.locator(".a-chooser[role='dialog']");
		await chooser.locator(".a-chooser-go").fill(folder);
		await chooser.locator(".a-chooser-go").press("Enter");
		await chooser.locator(".a-chooser-foot button:has-text('New folder')").click();
		await settings.locator(".a-ask input[aria-label='Name']").fill("drafts");
		await settings.locator(".a-ask button:has-text('Make it')").click();
		await chooser.locator(".a-chooser-on:has-text('drafts')").waitFor();
		await chooser.locator(".a-chooser-foot button:has-text('Choose “drafts”')").click();
		await chooser.waitFor({ state: "detached" });
		const drafts = join(folder, "drafts");
		await until(async () => ((await me.call("settings.read")).agents.sandbox.folders ?? []).some((one) => one.path === drafts && one.access === "read"), 4000, "drafts listed, read only");
		const row = settings.locator(`.s-folder:has-text('${drafts}')`);
		await row.locator("button:has-text('Read and write')").click();
		await until(async () => ((await me.call("settings.read")).agents.sandbox.folders ?? []).some((one) => one.path === drafts && one.access === "write"), 4000, "drafts read and write");
		// a path blocked, through the chooser, a file this time; hidden files are shown on asking
		await settings.locator(".s-folder-add button:has-text('Block path')").click();
		await chooser.locator(".a-chooser-go").fill(folder);
		await chooser.locator(".a-chooser-go").press("Enter");
		await chooser.locator(".a-chooser-foot button:has-text('Show hidden')").click();
		await chooser.locator(".a-chooser-row:has-text('.env')").click();
		await chooser.locator(".a-chooser-foot button:has-text('Block “.env”')").click();
		await settings.locator(".s-folder-blocked:has-text('.env')").waitFor();
		assert.ok(((await me.call("settings.read")).agents.sandbox.folders ?? []).some((one) => one.access === "block" && one.path.endsWith(".env")));
		// an agent's own settings narrow the list: Fen is let use none of it
		const fen = await me.call("agent.create", { name: "Fen", runtime: "echo" });
		await me.call("state.set", { url: "#app/agents", key: "agent", value: `#agent/${fen.id}` });
		await me.call("window.open", { url: "#app/agents" });
		const agentsApp = page.frameLocator(".z-window[data-url='#app/agents'] iframe");
		await agentsApp.locator(`button[role='switch'][aria-label='Let it use ${drafts}']`).click({ timeout: 15_000 });
		await until(async () => JSON.stringify((await me.call("agent.list")).find((one) => one.id === fen.id).folders) === "[]", 4000, "Fen narrowed to none of the list");
		await me.call("agent.remove", { agent: fen.id });
		const agentsWindow = (await me.call("window.list")).find((one) => one.url === "#app/agents");
		if (agentsWindow) await me.call("window.close", { window: agentsWindow.window });
		await settings.locator(".s-folder-blocked").waitFor();
		// taken out, and the sandbox off again
		await settings.locator(".s-folder-blocked button[title^='Take']").click();
		await row.locator("button[title^='Take']").click();
		await until(async () => ((await me.call("settings.read")).agents.sandbox.folders ?? []).length === 0, 4000, "the list empty");
		await settings.locator("button[role='switch'][aria-label='Agents sandbox']").click();
		await until(async () => (await me.call("settings.read")).agents.sandbox.on === false, 4000, "the sandbox off");
		await closeWindows();
	} finally {
		// the sandbox is left off for every check after this one, whatever happened
		await me.call("settings.update", { set: { agents: { sandbox: { on: false, folders: [] } } } });
	}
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
	const outside = mkdtempSync(join(tmpdir(), "zc-place-"));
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

/** Where a point of the canvas is on the screen, worked out from where the card is drawn (it sits at 80, 180, 360 wide). */
const onScreen = async (x, y) => {
	const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
	const zoom = card.width / 360;
	return { x: card.x + (x - 80) * zoom, y: card.y + (y - 180) * zoom };
};
const editOn = async () => {
	await page.click(".z-seg button:nth-child(2)");
	await page.waitForSelector(".z-tool-row");
};
const editOff = async () => {
	// Escape steps out of one thing at a time (a panel, the selection) but never out of edit mode: the control does (C.8)
	for (let presses = 0; presses < 3; presses++) {
		await page.keyboard.press("Escape");
		await page.waitForTimeout(80);
	}
	await page.click(".z-seg button:nth-child(1)");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
};
const closeWindows = async () => {
	for (const window of await me.call("window.list")) await me.call("window.close", { window: window.window });
	for (const window of await me.call("window.list", { desktop: "everywhere" })) await me.call("window.close", { window: window.window });
	await page.waitForSelector(".z-window", { state: "detached" });
};

test("3.1 the top row: one line of parts one height with the tools in it, a window opens clear of it, the mode switch's thumb slides, key hints in the interface font", async () => {
	{
		await editOn();
		// the tools drop into the row: measured once they rest
		await until(async () => Math.round((await page.locator(".z-tool-row").boundingBox()).y) === 14, 3000, "the tools at rest in the top row");
		const parts = [];
		for (const part of [".z-desktop-name", ".z-mode", ".z-open-anything", ".z-pair", ".z-tool-row"]) parts.push(await page.locator(part).first().boundingBox());
		assert.deepEqual([...new Set(parts.map((box) => Math.round(box.height)))], [40], "every part of the top row is 40 px tall");
		assert.deepEqual([...new Set(parts.map((box) => Math.round(box.y)))], [14], "and they share one line");
		// nothing in the row runs into its neighbour
		const across = [...parts].sort((a, b) => a.x - b.x);
		for (let at = 1; at < across.length; at++) assert.ok(across[at].x >= across[at - 1].x + across[at - 1].width + 6, "the parts of the top row keep a gap");
		// a control inside a bar is 32 px: the size a pointer hits without aiming
		const tool = await page.locator(".z-tool").first().boundingBox();
		assert.equal(Math.round(tool.width), 32);
		assert.equal(Math.round(tool.height), 32);
		await me.call("window.open", { url: "#card/seats" });
		const window = await page.waitForSelector(".z-window");
		const [frame, tools] = [await window.boundingBox(), await page.locator(".z-tool-row").boundingBox()];
		assert.ok(frame.y >= tools.y + tools.height, "a window opens under the tools, not over them");
		await closeWindows();
		await editOff();
	}
	// the mode switch: two equal halves with a thumb that slides between them
	{
		const [browse, edit] = [await page.locator(".z-mode button").nth(0).boundingBox(), await page.locator(".z-mode button").nth(1).boundingBox()];
		assert.equal(Math.round(browse.width), Math.round(edit.width));
		// the switch itself moves along the row when the search folds to its icon, so each half is measured afresh
		const thumbAt = async (half) => Math.abs((await page.locator(".z-mode-thumb").boundingBox()).x - (await page.locator(".z-mode button").nth(half).boundingBox()).x) < 1.5;
		await until(() => thumbAt(0), 3000, "the thumb under Browse");
		await editOn();
		await until(() => thumbAt(1), 3000, "the thumb under Edit");
		await editOff();
		await until(() => thumbAt(0), 3000, "the thumb back under Browse");
	}
	// keystroke hints: the interface font, with their symbols drawn to match
	{
		const hint = page.locator(".z-composer-folded kbd");
		assert.match(await hint.evaluate((element) => getComputedStyle(element).fontFamily), /Inter/);
		assert.equal(await hint.locator("svg").count(), 1, "the command sign is an icon, not a borrowed glyph");
		assert.equal((await hint.textContent()).trim(), "J");
		assert.equal(Math.round((await hint.boundingBox()).height), 20);
	}
});

test("3.2 a card's bars: in browse, resting the pointer shows the way into its inspector and its window; in edit, the selected card's bar sits just above it", async () => {
	{
		const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
		await page.mouse.move(card.x + card.width / 2, card.y + 30);
		await page.mouse.move(card.x + card.width / 2 + 4, card.y + 34);
		const bar = await page.waitForSelector(".z-host-bar");
		assert.ok((await bar.boundingBox()).y < card.y, "above the card, not over it");
		await page.click(".z-host-bar .z-icon-button:nth-child(2)");
		await page.waitForSelector(".z-window[data-url='#card/seats']");
		await closeWindows();
		await page.mouse.move(640, 300);
		await page.waitForSelector(".z-host-bar", { state: "detached" });
	}
	// edit mode: its ten tools, and a press near the card's top selects it
	{
		await editOn();
		// select, hand, frame, text, note, shape, arrow, link, card, and insert (spec 3.2)
		assert.equal(await page.locator(".z-tool").count(), 10);
		const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
		// pressed near its top: lower down, the composer may lie over it
		await page.mouse.click(card.x + card.width / 2, card.y + 30);
		await page.waitForSelector(".z-item-actions");
		const bar = await page.locator(".z-item-actions").boundingBox();
		assert.ok(bar.y + bar.height <= card.y && bar.y + bar.height > card.y - 60, "its foot is a little above the card's top");
		assert.ok(Math.abs(bar.x - card.x) < 2, "and it starts at the card's left edge");
		assert.match(await page.textContent(".z-item-bar"), /State and controls/);
		await editOff();
	}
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
	await page.click(".z-link-details button:has-text('Point it elsewhere')");
	await page.waitForSelector(".z-launcher-link input");
	await page.keyboard.type("seats");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Seats')");
	await page.keyboard.press("Enter");
	await until(async () => { const links = await me.call("link.outgoing", { item: "#item/launch-plan/box" }); return links.length === 1 && links[0].href === "#card/seats" && links[0].label === "Old sheet"; }, 4000, "the link pointing at the card, its label kept");
	await page.waitForSelector(".z-link-out:not(.z-link-broken)");
	assert.equal(await page.locator(".z-link-broken").count(), 0);
	await editOff();
});

test("3.9 choosing a link's target takes a label and how it shows", async () => {
	await editOn();
	await page.keyboard.press("l");
	const from = await onScreen(505, 120);
	// drawn out of the box and let go over nothing: the launcher asks what to link to
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x + 30, from.y + 90, { steps: 4 });
	await page.mouse.move(from.x + 60, from.y + 150, { steps: 4 });
	await page.mouse.up();
	await page.waitForSelector(".z-launcher-link input");
	assert.equal(await page.locator(".z-launcher-link-fields .z-seg button").count(), 2, "chip or hidden: an arrow is an item of its own");
	await page.keyboard.type("launch plan");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Launch plan')");
	await page.fill(".z-launcher-link-fields input", "belongs to");
	await page.click(".z-launcher-link-fields .z-seg button:has-text('Hidden')");
	await page.click(".z-launcher-row.z-on");
	await until(async () => (await me.call("link.outgoing", { item: "#item/launch-plan/box" })).some((link) => link.href === "#canvas/launch-plan" && link.label === "belongs to" && link.show === "none"), 4000, "the link with its label and its way of showing");
	await editOff();
});

test("3.4 open anything: recent things first, each kind by its own picture, and a card in a window on the command key", async () => {
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher-row");
	assert.equal((await page.textContent(".z-launcher-group:first-child .z-label")).trim(), "Recent");
	const recent = await page.locator(".z-launcher-group:first-child .z-launcher-row strong").allTextContents();
	assert.deepEqual(recent, ["Seats", "Launch plan"], "what was opened last comes first: the card from its window, then the canvas");
	assert.match(await page.textContent(".z-launcher-row[data-kind='canvas'] .z-launcher-words span"), /Canvas in New, open now/, "each with where it lives");
	// an agent is its own face, an app its own icon on its colour; nothing is a robot
	assert.ok(await page.isVisible(".z-launcher-row[data-kind='agent'] .z-face"));
	const settings = page.locator(".z-launcher-row[data-kind='app']:has-text('Settings') .z-app-icon");
	assert.equal(await settings.evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(100, 116, 139)");
	assert.equal(await page.locator(".z-launcher svg.lucide-bot, .z-launcher [data-icon='bot']").count(), 0);
	await page.keyboard.type("seats card");
	await page.waitForSelector(".z-launcher-row.z-on[data-kind='item']");
	assert.ok(await page.isVisible(".z-launcher-hint-window"), "the hint says the command key opens it in a window");
	await page.keyboard.press("Meta+Enter");
	await page.waitForSelector(".z-window[data-url='#card/seats']");
	await page.waitForSelector(".z-launcher", { state: "detached" });
	await closeWindows();
});

test("3.3 a window goes by its app's icon and colour, stays alive while minimized, and can show on every desktop", async () => {
	const opened = await me.call("window.open", { url: "#app/settings" });
	await page.waitForSelector(".z-window[data-url='#app/settings'] .z-window-name .z-app-icon");
	await page.frameLocator(".z-window iframe").locator("text=Theme").first().waitFor({ timeout: 15_000 });
	await page.click(".z-light-min");
	const chip = await page.waitForSelector(".z-minimized-one");
	assert.ok(await chip.$(".z-app-icon"), "the minimized row shows the app's icon too");
	assert.equal(await page.locator(".z-window.z-window-minimized iframe").count(), 1, "its page is kept, not loaded again");
	// the row sits at the right of the bottom edge, clear of the composer in the middle
	const [row, composer] = [await chip.boundingBox(), await page.locator(".z-composer-folded").boundingBox()];
	assert.ok(row.x > composer.x + composer.width, "minimized windows do not sit under the composer");
	await chip.click();
	await page.waitForSelector(".z-window:not(.z-window-minimized)[data-url='#app/settings']");
	await page.click(".z-window-menu-button");
	await page.click(".z-window-menu .z-menu-item:has-text('Show on every desktop')");
	await until(async () => (await me.call("workspace.read")).everywhere.some((window) => window.id === opened.window), 4000, "the window among those shown everywhere");
	await closeWindows();
});

test("3.5 the composer: a subject left out and another added, @name to change agent, the thread's head, and what was made", async () => {
	const bo = await me.call("agent.create", { name: "Bo", runtime: "echo", face: { color: "#7c5cf5" } });
	await page.click(".z-composer-folded");
	await page.waitForSelector(".z-composer-field");
	assert.equal(await page.locator(".z-about").count(), 1);
	assert.match(await page.textContent(".z-about"), /Launch plan/);
	await page.click(".z-about .z-chip-x");
	await page.waitForSelector(".z-about", { state: "detached" });
	await page.click(".z-about-add");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.type("seats");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Seats')");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-about:has-text('Seats: state and controls')");
	// @ and the start of a name lists the agents; Enter talks to the one chosen and takes the name out again
	await page.click(".z-composer-field");
	await page.keyboard.type("@b");
	await page.waitForSelector(".z-mentions .z-menu-item:has-text('Bo')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-to")?.textContent?.includes("Bo"));
	assert.equal(await page.inputValue(".z-composer-field"), "");
	await page.keyboard.type("hello Bo");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-conversation-line:has-text('It was about #card/seats')", { timeout: 10_000 });
	await page.click(".z-conversation-line-button");
	await page.waitForSelector(".z-said:not(.z-said-mine) .z-said-words:text-matches('You said: hello Bo')");
	assert.match(await page.textContent(".z-conversation-head"), /Bo\s*on Launch plan/);
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	// what the work made is listed under the turn, each a link to follow
	await me.call("progress.update", { agent: bo.id, changes: [{ addMade: { url: "#card/seats", title: "Seats card" } }] });
	await page.waitForSelector(".z-conversation-line:has-text('Made Seats card')");
	// the thread folds away and comes back; the composer stays
	// one line on the composer at first; the whole thread a press away, and back to one line
	await page.waitForSelector(".z-conversation-line");
	await page.click(".z-conversation-line-button");
	await page.waitForSelector(".z-conversation .z-conversation-head");
	await page.waitForSelector(".z-made:has-text('Seats card')");
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	await page.waitForSelector(".z-conversation-line");
	await page.click(".z-conversation-line-button");
	// the thread's head hides the conversation and its line together; the composer stays, and a button in it brings the line back
	await page.click(".z-conversation-head .z-icon-button[title^='Hide']");
	await page.waitForSelector(".z-conversation", { state: "detached" });
	assert.equal(await page.isVisible(".z-conversation-line"), false);
	assert.ok(await page.isVisible(".z-composer-field"));
	await page.click(".z-composer-line-show");
	await page.waitForSelector(".z-conversation-line");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded");
});

test("3.5 the composer's status: folded it reads what the agent is doing, open its line is there unless hidden", async () => {
	// folded and at rest: the placeholder
	await page.waitForSelector(".z-composer-folded .z-composer-ask:not(.z-composer-doing):has-text('Ask Bo about')");
	// its laid out size: the way in scales it for a moment, which a box on the screen would measure
	const laidOut = () => page.locator(".z-composer-folded").evaluate((control) => [control.offsetWidth, control.offsetHeight]);
	const atRest = await laidOut();
	await page.click(".z-composer-folded");
	await page.waitForSelector(".z-composer-field");
	await page.keyboard.type("slow, take your time");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-conversation-line[data-status='working']");
	await page.keyboard.press("Escape");
	// folded while the agent works: what it is doing stands in the placeholder's place, changing as the work does, in a control of the same size
	await page.waitForSelector(".z-composer-folded .z-composer-doing:has-text('Thinking it over')");
	assert.deepEqual(await laidOut(), atRest, "the folded control keeps its size");
	await page.waitForSelector(".z-composer-folded .z-composer-doing:has-text('Writing it back')");
	// the work over: the placeholder again
	await page.waitForSelector(".z-composer-folded .z-composer-ask:not(.z-composer-doing)", { timeout: 10_000 });
	// folded while the agent asks: the question
	await page.click(".z-composer-folded");
	await page.keyboard.type("ask first");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-conversation-line[data-status='asking']:has-text('Bo asks: Shall I say it back?')");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded .z-composer-doing:has-text('Bo asks: Shall I say it back?')");
	// open, the line is hidden by its own button, and stays hidden: the answer, the reply and a new message do not bring it back
	await page.click(".z-composer-folded");
	await page.click(".z-conversation-line-hide");
	await page.waitForSelector(".z-conversation-line", { state: "detached" });
	await page.waitForSelector(".z-composer-line-show[data-status='asking'] .z-composer-line-dot");
	await until(async () => (await me.call("workspace.read")).composer.line === false, 5_000, "the hidden line kept in the workspace");
	const asked = (await me.call("agent.events", { agent: (await me.call("agent.list")).find((agent) => agent.name === "Bo").id })).findLast((event) => event.kind === "ask");
	await me.call("agent.answer", { agent: (await me.call("agent.list")).find((agent) => agent.name === "Bo").id, ask: asked.data.ask, value: "Yes" });
	await page.waitForSelector(".z-composer-line-show[data-status='idle']", { timeout: 10_000 });
	await page.click(".z-composer-field");
	await page.keyboard.type("hello again");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-composer-line-show[data-status='working']");
	await page.waitForSelector(".z-composer-line-show[data-status='idle']", { timeout: 10_000 });
	assert.equal(await page.isVisible(".z-conversation-line"), false, "a new message does not bring a hidden line back");
	// shown again by the button in the composer, and kept so
	await page.click(".z-composer-line-show");
	await page.waitForSelector(".z-conversation-line:has-text('It was about')");
	await until(async () => (await me.call("workspace.read")).composer.line === true, 5_000, "the shown line kept in the workspace");
	// an agent nothing was said to yet still has its line: it says the agent is ready
	await me.call("agent.create", { name: "Cy", runtime: "echo" });
	await page.click(".z-composer-field");
	await page.keyboard.type("@c");
	await page.waitForSelector(".z-mentions .z-menu-item:has-text('Cy')");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-conversation-line[data-status='resting']:has-text('Cy is ready')");
	await page.keyboard.type("@b");
	await page.waitForSelector(".z-mentions .z-menu-item:has-text('Bo')");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-conversation-line:has-text('It was about')");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded");
});

test("3.5 folding the composer takes its status line with it: they shrink into the folded control as one piece", async () => {
	await page.click(".z-composer-folded");
	await page.waitForSelector(".z-conversation-line");
	await page.waitForTimeout(400);
	// at rest the line is a tab the panel carries: where the two overlap, the panel is in front and the line's lower edge is behind it
	const inFront = await page.evaluate(() => {
		const [line, panel] = [document.querySelector(".z-conversation-line").getBoundingClientRect(), document.querySelector(".z-composer").getBoundingClientRect()];
		// the line's lower edge reaches just under the panel's top border, which is drawn across it
		const overlap = line.bottom - panel.top;
		const hit = document.elementFromPoint(line.left + line.width / 2, panel.top + overlap / 2);
		return { overlap, panel: !!hit?.closest(".z-composer"), line: !!hit?.closest(".z-conversation-line") };
	});
	assert.ok(inFront.overlap > 0, `the line reaches ${inFront.overlap} px under the panel's top edge`);
	assert.deepEqual([inFront.panel, inFront.line], [true, false], "where they overlap, the panel is in front of the line");
	// the way out lasts 140 ms: held for a second here, so it can be looked at. What holds the panel and the line
	// shrinks into the folded control, so they go as one piece (whether each also ran an animation of its own
	// at that moment was read mid-flight and was not steady, so it is not checked)
	await page.evaluate(() => {
		window.__timeout = window.setTimeout;
		window.setTimeout = (run, ms, ...rest) => window.__timeout(run, ms === 140 ? 1200 : ms, ...rest);
	});
	await page.keyboard.press("Escape");
	const leaving = await page.waitForSelector(".z-composer-stack.z-leaving");
	const shrinks = await leaving.evaluate((stack) => getComputedStyle(stack).animationName);
	await page.evaluate(() => { window.setTimeout = window.__timeout; });
	assert.equal(shrinks, "z-composer-shrink", "what holds the panel and the line shrinks into the folded control");
	await page.waitForSelector(".z-composer-stack", { state: "detached" });
	await page.waitForSelector(".z-composer-folded");
});

test("3.5 and 3.6 an update about an agent changes words in place: the open conversation stays, and the bubbles glide only when one changes size", async () => {
	const bo = (await me.call("agent.list")).find((agent) => agent.name === "Bo");
	await page.click(".z-composer-folded");
	await page.waitForSelector(".z-conversation-line");
	assert.match(await page.textContent(".z-to"), /Bo/);
	await page.click(".z-conversation-line-button");
	await page.waitForSelector(".z-conversation .z-conversation-head");
	await page.waitForTimeout(400);
	// a mark on the open conversation, and a count of every glide a bubble starts
	await page.evaluate(() => {
		document.querySelector(".z-conversation").dataset.kept = "yes";
		window.__glides = 0;
		window.__counting = setInterval(() => {
			for (const slot of document.querySelectorAll(".z-bubble-slot")) for (const playing of slot.getAnimations()) if (playing.id === "glide" && !playing.__counted) { playing.__counted = true; window.__glides += 1; }
		}, 20);
	});
	// the narrator's way: the agent's story is told step by step, and the agent itself is changed; no bubble changes size
	for (let step = 1; step <= 4; step += 1) {
		await me.call("progress.update", { agent: bo.id, changes: [{ addStep: { id: 100 + step, title: `Told step ${step}`, status: "done" } }] });
		await page.waitForTimeout(150);
	}
	await me.call("agent.update", { agent: bo.id, set: { brief: "Says things back" } });
	await page.waitForTimeout(300);
	assert.equal(await page.evaluate(() => document.querySelector(".z-conversation")?.dataset.kept), "yes", "the open conversation was not taken off the page and put back");
	assert.equal(await page.evaluate(() => window.__glides), 0, "no bubble glided: none changed size");
	// a turn of work: its lines arrive in the open conversation, which stays; the bubbles glide for the bubble opening and for it closing, no more
	await me.call("agent.send", { agent: bo.id, message: "slow, once more" });
	await page.waitForSelector(".z-did-title:has-text('Writing it back')");
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === bo.id).status === "idle", 10_000, "Bo at rest again");
	await page.waitForTimeout(400);
	const [glides, bubbles] = [await page.evaluate(() => { clearInterval(window.__counting); return window.__glides; }), await page.locator(".z-bubble-slot").count()];
	assert.ok(glides <= 2 * bubbles, `${glides} glides for ${bubbles} bubbles: at most one each as the bubble opens and one each as it closes`);
	assert.equal(await page.evaluate(() => document.querySelector(".z-conversation")?.dataset.kept), "yes", "the conversation stayed open through the turn");
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	await page.waitForSelector(".z-conversation-line");
	await page.click(".z-composer-field");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded");
});

test("3.5 and 3.6 an agent's question is answered from its bubble", async () => {
	const bo = (await me.call("agent.list")).find((agent) => agent.name === "Bo");
	await me.call("agent.send", { agent: bo.id, message: "ask me first" });
	await page.waitForSelector(`.z-bubble-slot[data-agent='${bo.id}'] .z-bubble-ask button`);
	assert.match(await page.textContent(`.z-bubble-slot[data-agent='${bo.id}'] .z-bubble-words`), /Shall I say it back/);
	await page.click(`.z-bubble-slot[data-agent='${bo.id}'] .z-bubble-ask button:has-text('Yes')`);
	await until(async () => (await me.call("agent.events", { agent: bo.id })).some((event) => event.kind === "message" && /You said: ask me first/.test(event.data?.text ?? "")), 8000, "the agent went on after the answer");
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === bo.id).status === "idle", 8000, "the agent idle again");
	await page.waitForSelector(`.z-bubble-slot.z-bubble-quiet[data-agent='${bo.id}']`);
});

test("3.22 while an agent works: words queue for a runtime that cannot be steered, / lists the commands, Stop holds the queue and it is let go", async () => {
	const dee = await me.call("agent.create", { name: "Dee", runtime: "echo" });
	await me.call("workspace.update", { set: { composer: { agent: `#agent/${dee.id}`, open: true } } });
	await page.waitForSelector(".z-composer-field");
	await page.fill(".z-composer-field", "ask me first");
	await page.keyboard.press("Enter");
	await until(async () => (await me.call("agent.list")).find((agent) => agent.id === dee.id).status === "asking", 8000, "Dee asking");
	// Echo cannot be steered: Enter queues, and the field says so
	await page.waitForFunction(() => /for after this turn/.test(document.querySelector(".z-composer-field")?.getAttribute("placeholder") ?? ""));
	await page.fill(".z-composer-field", "second");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-composer-queued:has-text('second')");
	// / lists ZimmoCanvas's own commands; Tab takes one, Enter sends it, and its answer shows over the field
	await page.fill(".z-composer-field", "/st");
	await page.waitForSelector(".z-commands .z-menu-item:has-text('/status')");
	await page.keyboard.press("Tab");
	assert.equal(await page.inputValue(".z-composer-field"), "/status ");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".z-composer-answer:has-text('Dee is asking')");
	assert.match(await page.textContent(".z-composer-answer"), /1 message waiting/);
	// Stop holds the queue; letting it go runs what waited
	await page.click(".z-stop");
	await page.waitForSelector(".z-composer-queue-held button:has-text('Let it go')");
	await page.click(".z-composer-queue-held button");
	await until(async () => (await me.call("agent.events", { agent: dee.id })).some((event) => event.kind === "message" && /^You said: second/.test(event.data?.text ?? "")), 8000, "the held message ran");
	await page.waitForSelector(".z-composer-queue", { state: "detached" });
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded");
});

test("3.10 Add account is a modal wizard: choose the kind, give what it needs, and the account is listed under its runtime with a tag for how it pays; Escape puts it away", async () => {
	await closeWindows();
	await me.call("window.open", { url: "#app/agents" });
	const agents = page.frameLocator(".z-window[data-url='#app/agents'] iframe");
	await agents.locator("button:has-text('Accounts')").first().click({ timeout: 15_000 });
	await agents.locator(".g-accounts-head button:has-text('Add account')").click();
	const wizard = agents.locator(".g-wiz[role='dialog']");
	await wizard.waitFor();
	// two words each, "<provider> subscription" or "<provider> API", Claude's first; a Claude subscription chosen to
	// start with; no folder of the person's choosing
	await wizard.locator(".g-wiz-option:has-text('ChatGPT subscription')").waitFor();
	const kinds = await wizard.locator(".g-wiz-option b").allTextContents();
	assert.deepEqual(kinds.slice(0, 2), ["Claude subscription", "Claude API"]);
	assert.ok(["OpenAI API", "Google AI subscription", "Gemini API"].every((one) => kinds.includes(one)), kinds.join(", "));
	assert.ok(kinds.every((one) => / (subscription|API)$/.test(one)), kinds.join(", "));
	assert.equal(await wizard.locator(".g-wiz-option[aria-checked='true'] b").textContent(), "Claude subscription");
	// Escape puts it away, and nothing was added
	await page.keyboard.press("Escape");
	await wizard.waitFor({ state: "detached" });
	const before = (await me.call("account.list")).length;
	// an API key: a name and the key, then the account is listed by its kind
	await agents.locator(".g-accounts-head button:has-text('Add account')").click();
	await wizard.locator(".g-wiz-option:has-text('ChatGPT subscription')").waitFor();
	await wizard.locator(".g-wiz-option:has-text('Claude API')").click();
	await wizard.locator("button:has-text('Continue')").click();
	await wizard.locator(".g-wiz-title:has-text('Claude API')").waitFor();
	// no key: the Anthropic Console sign-in is offered in its place
	await wizard.locator("button:has-text('Sign in with Anthropic Console')").waitFor();
	await wizard.locator("input[aria-label='Account name']").fill("Wizard key");
	await wizard.locator("input[aria-label='API key']").fill("sk-ant-test-0000");
	await wizard.locator("button:has-text('Add account')").click();
	await wizard.locator(".g-wiz-title:has-text('Account added')").waitFor();
	await wizard.locator("button:has-text('Done')").click();
	await wizard.waitFor({ state: "detached" });
	const after = await me.call("account.list");
	assert.equal(after.length, before + 1);
	const made = after.find((one) => one.title === "Wizard key");
	assert.equal(made.kind, "api");
	await agents.locator(".g-account:has-text('Wizard key') span:has-text('API key')").waitFor();
	// listed under its own runtime, Claude, with a one-word tag for how it pays
	await agents.locator(".g-account-group[data-runtime='claude'] h2:has-text('Claude')").waitFor();
	assert.equal(await agents.locator(".g-account-group[data-runtime='claude'] .g-account:has-text('Wizard key') .g-account-tag").textContent(), "API");
	await me.call("account.remove", { account: made.id });
	await closeWindows();
});

test("E.2 a helper works on after the turn as one live row, and the agent goes on by itself when it is done", async () => {
	const hal = await me.call("agent.create", { name: "Hal Helper", runtime: "echo" });
	try {
		await me.call("workspace.update", { set: { composer: { agent: `#agent/${hal.id}`, open: true } } });
		await page.waitForSelector(".z-composer-field[placeholder^='Message Hal Helper,']", { timeout: 10_000 });
		await me.call("agent.send", { agent: hal.id, message: "helper Find the colour" });
		await me.call("workspace.update", { set: { composer: { line: true, thread: true } } });
		// while it works, after its turn ended: a running row, and the agent is free
		const row = page.locator(".z-helper").first();
		await row.waitFor({ timeout: 10_000 });
		await until(async () => (await me.call("agent.list")).find((one) => one.id === hal.id)?.helpers?.length === 1, 5_000, "a running helper");
		// then it is done, its steps inside, and the agent went on by itself
		await page.locator(".z-helper .z-did-result:has-text('Done, 2 steps')").waitFor({ timeout: 10_000 });
		await page.locator(".z-said-note:has-text('Went on by itself: Find the colour finished')").waitFor({ timeout: 10_000 });
		await row.locator(".z-helper-line").click();
		assert.deepEqual(await row.locator(".z-helper-step .z-did-title").allTextContents(), ["Looking it up", "Writing it down"]);
		assert.equal((await me.call("agent.list")).find((one) => one.id === hal.id)?.helpers?.length ?? 0, 0);
	} finally {
		await me.call("workspace.update", { set: { composer: { thread: false } } });
		await me.call("agent.remove", { agent: hal.id }).catch(() => undefined);
	}
});

test("3.21 a personal assistant routes a task whole to the agent named: its card waits for you, you send it, and it says where the task is", async () => {
	const ada = await me.call("agent.create", { name: "Ada Route", runtime: "echo" });
	const pip = await me.call("agent.create", { name: "Pip", runtime: "echo", assistant: { send: "ask" } });
	assert.deepEqual(pip.assistant, { send: "ask", answers: true });
	try {
	await me.call("workspace.update", { set: { composer: { agent: `#agent/${pip.id}`, open: true } } });
	await page.waitForSelector(".z-composer-field");
	// the composer talks to Pip before anything is typed
	await page.waitForSelector(".z-composer-field[placeholder^='Message Pip,']", { timeout: 10_000 });
	await page.fill(".z-composer-field", "route Fix the handout typo to Ada Route");
	await page.keyboard.press("Enter");
	// a message from the composer folds the thread to its line; it is opened again to see the card
	const said = async () => (await me.call("agent.events", { agent: pip.id })).filter((event) => event.kind === "message" || event.kind === "plan");
	await until(async () => (await said()).some((event) => event.kind === "plan"), 10_000, "Pip's plan").catch(async (error) => assert.fail(`${error.message}: ${JSON.stringify(await said())}`));
	await me.call("workspace.update", { set: { composer: { thread: true } } });
	// the routing card, in Pip's conversation: one task, the agent chosen, how it goes
	const card = page.locator(".z-plan");
	await card.waitFor({ timeout: 10_000 });
	await card.locator(".z-plan-head:has-text('One task, for your yes')").waitFor();
	await card.locator(".z-plan-title:has-text('Fix the handout typo')").waitFor();
	assert.equal(await card.locator(".z-plan-select").inputValue(), ada.id);
	await card.locator(".z-plan-chip:has-text('Starts now')").waitFor();
	await card.locator("button:has-text('Send')").click();
	// Ada gets the task whole, from Pip, as a task of her own; the card follows it to the end
	await until(async () => (await me.call("agent.events", { agent: ada.id })).some((event) => event.kind === "message" && event.data?.from?.id === pip.id && /Fix the handout typo/.test(event.data?.text ?? "")), 10_000, "Ada got the task");
	await card.locator(".z-plan-head:has-text('One task, sent')").waitFor({ timeout: 10_000 });
	await card.locator(".z-plan-chip:has-text('Done')").waitFor({ timeout: 10_000 });
	const [task] = await me.call("progress.read", { agent: ada.id });
	assert.equal(task.from.kind, "assistant");
	// what came back reaches Pip as news of the work, shown apart from Pip's own words
	await page.locator(".z-said-relayed .z-said-from:has-text('News of the work')").first().waitFor({ timeout: 10_000 });
	} finally {
		await me.call("workspace.update", { set: { composer: { thread: false } } });
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await me.call("agent.remove", { agent: pip.id });
		await me.call("agent.remove", { agent: ada.id });
	}
});

test("3.20 the bell counts what needs you, a banner brings it, the center answers it in place, and a finished task takes you to its report", async () => {
	await closeWindows();
	const bo = (await me.call("agent.list")).find((agent) => agent.name === "Bo");
	const waitingAsks = async () => (await me.call("notify.list", { state: "waiting" })).filter((n) => n.kind === "ask");
	await page.mouse.move(640, 400);
	await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
	await me.call("agent.send", { agent: bo.id, message: "ask me about the hero" });
	await until(async () => (await waitingAsks()).length === 1, 8000, "the question in the center");
	// a banner brings it, with its answers, and the bell counts it
	await page.waitForSelector(".z-nc-banner .z-nc-title:has-text('Shall I say it back?')", { timeout: 8000 });
	assert.equal((await page.textContent(".z-nc-count")).trim(), "1");
	await page.click(".z-nc-banner button[title='Later']");
	await page.waitForSelector(".z-nc-banner", { state: "detached" });
	assert.equal((await page.textContent(".z-nc-count")).trim(), "1", "Later only puts the banner away");
	// the center: the question under Needs you, answered in place
	await page.click(".z-nc-bell");
	await page.waitForSelector(".z-nc .z-nc-group:has-text('Needs you')");
	const item = page.locator(".z-nc-item", { hasText: "Shall I say it back?" });
	await item.locator("button:has-text('Yes')").click();
	await until(async () => (await waitingAsks()).length === 0, 8000, "answered");
	await until(async () => (await me.call("agent.events", { agent: bo.id })).some((event) => event.kind === "answer" && event.data?.value === "Yes"), 8000, "the agent heard the answer");
	await page.waitForSelector(".z-nc-count", { state: "detached" });
	// the turn over, its task is done: under Done, and pressing it opens the task's report in Progress
	await until(async () => (await me.call("notify.list", {})).some((n) => n.kind === "done" && n.text === undefined && /ask me about the hero/.test(n.title)), 8000, "the finished task in the center");
	const task = (await me.call("progress.read", { agent: bo.id }))[0];
	await me.call("progress.update", { task: task.id, changes: [{ setTitle: "The hero question" }, { setFinding: "Said it back, in one go" }, { addStep: { title: "Said it back", status: "done", picture: { kind: "checks", passed: 3, runs: 3 } } }] });
	await page.click(".z-nc-filters button:has-text('Done')");
	const done = page.locator(".z-nc-item", { hasText: "The hero question" });
	await done.waitFor({ timeout: 8000 });
	await done.locator(".z-nc-text:has-text('Said it back, in one go')").waitFor();
	await done.locator(".z-nc-title").click();
	await page.waitForSelector(".z-window[data-url='#app/progress']", { timeout: 15_000 });
	const progress = page.frameLocator(".z-window[data-url='#app/progress'] iframe");
	// named by what it was for, with what it found under it
	await progress.locator(".p-title:has-text('The hero question')").waitFor({ timeout: 15_000 });
	await progress.locator(".p-finding:has-text('Said it back, in one go')").waitFor();
	await progress.locator(".p-asked:has-text('ask me about the hero')").waitFor();
	await progress.locator(".p-pic-checks svg").waitFor();
	await progress.locator(".p-group:has-text('Done')").waitFor();
	// Escape puts the center away
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-nc", { state: "detached" });
	await closeWindows();
});

test("3.6 bubbles: pinned open, dragged to another place, and a press opens the story beside the bubble", async () => {
	assert.ok((await page.locator(".z-bubble-slot.z-bubble-quiet").count()) >= 1, "an idle agent is its face alone");
	await page.click(".z-bubble-tools .z-icon-button:first-child");
	await page.waitForFunction(() => document.querySelectorAll(".z-bubble-slot.z-bubble-quiet").length === 0);
	assert.equal((await me.call("workspace.read")).agents.pinned, true);
	await page.click(".z-bubble-tools .z-icon-button:first-child");
	await page.waitForSelector(".z-bubble-slot.z-bubble-quiet");
	// the bubbles glide to their places as they shrink: measured once they rest, as a person would press what they see
	await page.waitForFunction(() => ![...document.querySelectorAll(".z-bubble-slot")].some((slot) => slot.getAnimations({ subtree: true }).some((playing) => playing.playState === "running" && (playing.id === "glide" || playing.transitionProperty))));
	// dragged by any bubble, the stack stays where it is let go
	const dot = await page.locator(".z-bubble-quiet .z-bubble-dot").first().boundingBox();
	await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
	await page.mouse.down();
	await page.mouse.move(dot.x - 100, dot.y + 120, { steps: 6 });
	await page.mouse.up();
	await until(async () => (await me.call("workspace.read")).agents.place?.top > 100, 4000, "the stack's place kept in the workspace");
	const moved = await page.locator(".z-bubble-quiet .z-bubble-dot").first().boundingBox();
	assert.ok(Math.abs(moved.x - (dot.x - 100 - dot.width / 2)) < 12, "the stack is where it was dropped");
	assert.equal(await page.locator(".z-window").count(), 0, "a drag is not a press");
	// a press opens the agent's story beside it
	await page.mouse.click(moved.x + moved.width / 2, moved.y + moved.height / 2);
	const story = await (await page.waitForSelector(".z-window[data-url='#app/progress']")).boundingBox();
	assert.ok(story.x + story.width <= moved.x, "the story opens to the left of the bubble");
	await closeWindows();
	// a double press on the controls puts the stack back at its edge
	await page.dblclick(".z-bubble-tools", { position: { x: 54, y: 2 } });
	await until(async () => (await me.call("workspace.read")).agents.place == null, 4000, "the stack back at the edge");
});

test("3.11 a window left off this screen is drawn on it, and 3.7 the Progress app's Conversation opens the whole conversation", async () => {
	const bo = (await me.call("agent.list")).find((agent) => agent.name === "Bo");
	const kept = async () => (await me.call("window.list")).find((window) => window.url === "#app/progress");
	// a window kept where this screen does not reach, as one opened on a wider screen is
	await me.call("state.set", { url: "#app/progress", key: "agent", value: `#agent/${bo.id}` });
	await me.call("window.open", { url: "#app/progress", x: 1910, y: 187, width: 740, height: 560 });
	const frame = page.locator(".z-window[data-url='#app/progress']");
	await frame.waitFor();
	// where it is laid out: the way in scales it for a moment, which a box on the screen would measure
	const laidOut = () => frame.evaluate((element) => ({ x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight }));
	const drawn = await laidOut();
	const screen = page.viewportSize();
	assert.ok(drawn.x >= 0 && drawn.x + drawn.width <= screen.width, `the window is drawn wholly on the screen, at ${drawn.x}`);
	assert.equal(Math.round(drawn.y), 187, "at the height it was left at");
	assert.equal((await kept()).x, 1910, "the place it was left at is kept");
	// pressed without being moved, it still is where it was left
	await page.mouse.click(drawn.x + 300, drawn.y + 20);
	assert.equal((await kept()).x, 1910);
	// Conversation opens the whole conversation with the story's agent above the composer; Talk only points the composer at it
	const app = page.frameLocator(".z-window[data-url='#app/progress'] iframe");
	await app.getByRole("button", { name: "Conversation" }).click();
	await page.waitForSelector(".z-conversation .z-conversation-head:has-text('Bo')");
	await page.waitForSelector(".z-said");
	assert.equal((await me.call("workspace.read")).composer.thread, true);
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	await page.waitForSelector(".z-conversation-line");
	await until(async () => (await me.call("workspace.read")).composer.thread === false, 4000, "the conversation back to its line, kept in the workspace");
	await app.getByRole("button", { name: "Talk" }).click();
	await page.waitForTimeout(300);
	assert.equal(await page.isVisible(".z-conversation .z-conversation-head"), false, "Talk does not open the whole conversation");
	// with the line hidden, Conversation shows it again and opens the thread
	await page.click(".z-conversation-line-hide");
	await page.waitForSelector(".z-conversation-line", { state: "detached" });
	await app.getByRole("button", { name: "Conversation" }).click();
	await page.waitForSelector(".z-conversation .z-conversation-head:has-text('Bo')");
	await page.click(".z-conversation-head .z-icon-button[aria-pressed]");
	await page.waitForSelector(".z-conversation-line");
	// dragged by its top row, the window is kept where it was dropped: from where it was drawn, not from where it was left
	await page.mouse.move(drawn.x + 300, drawn.y + 20);
	await page.mouse.down();
	await page.mouse.move(drawn.x + 200, drawn.y + 60, { steps: 6 });
	await page.mouse.up();
	await until(async () => Math.abs((await kept()).x - (drawn.x - 100)) < 3, 4000, "the window kept where it was dropped");
	const dropped = await laidOut();
	assert.ok(Math.abs(dropped.x - (drawn.x - 100)) < 3 && Math.abs(dropped.y - (drawn.y + 40)) < 3, "and drawn there");
	await closeWindows();
	await page.click(".z-composer-field");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-composer-folded");
});

test("3.2 a change made elsewhere to the canvas in front is said, with who made it", async () => {
	await me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", name: "From elsewhere", content: "Added from another screen", x: 80, y: 430, fontFamily: "Inter", fontSize: 14 } });
	await page.waitForSelector(".z-changed-by");
	assert.match(await page.textContent(".z-changed-by"), /Changed on another screen/);
});

test("3.1 the person's menu renames the canvas, and light and dark switch", async () => {
	{
		await page.click(".z-pair .z-icon-button:last-child");
		await page.click(".z-menu-item:has-text('Rename this canvas')");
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

test("3.16 Home shows a tile for each canvas, and its name leads back there", async () => {
	await page.click(".z-desktop-name");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
	await page.waitForSelector(".z-home-new");
});

test("C.7 zooming into a tile goes into its canvas only with the experimental setting on; then zooming out comes back", async () => {
	// off by default: zooming far in on a tile leaves Home in front
	const home = () => page.evaluate(() => document.querySelector(".z-desktop-front .z-stage")?.dataset.canvas);
	const tile = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	await page.mouse.move(tile.x - tile.width * (40 / 300) - tile.width / 2, tile.y + tile.height * 0.4);
	await page.keyboard.down("Control");
	for (let step = 0; step < 40; step++) { await page.mouse.wheel(0, -15); await new Promise((wait) => setTimeout(wait, 20)); }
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
			await until(async () => { await page.mouse.wheel(0, direction * 10); await new Promise((wait) => setTimeout(wait, 40)); return done(); }, 12_000, direction < 0 ? "the canvas in front" : "Home in front");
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
	await page.click(".z-desktop-name");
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
	await page.keyboard.type("launch plan 2");
	await page.waitForSelector(".z-launcher-row.z-on strong:text-is('Launch plan 2')");
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan 2"));
	// renamed, the canvas keeps its name: only its title is "Launch plan 2"
	await until(async () => (await me.call("workspace.read")).desktop === "#canvas/launch-plan", 3000, "the core told which desktop is in front");
	// Home's camera flew to the tile and the canvas was laid over it: Home is still on the page, under it
	await page.waitForSelector(".z-desktop-home.z-desktop-asleep", { state: "attached" });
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
	await page.click(".z-menu-item:has-text('Move this canvas to the trash')");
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
	await page.click(".z-home-tile-menu .z-menu-item:has-text('Move to the trash')");
	await until(async () => !(await me.call("canvas.list")).some((canvas) => canvas.name === garden), 4000, "trashed from its tile");
	await page.click(".z-notice:has(.z-notice-action) .z-chip-x");
});

test("3.15 on a phone the same screen fits: agents tucked, words folded to icons, tools by the thumb, the inspector a sheet", async () => {
	await page.setViewportSize({ width: 390, height: 800 });
	await page.waitForSelector(".z-bubble-tucked");
	assert.equal(await page.isVisible(".z-open-anything .z-words"), false);
	// nothing in the top row hangs off the screen or runs into its neighbour, once the row has taken its phone shape
	await page.waitForSelector(".z-top .z-pair .z-open-anything");
	await until(async () => {
		const [name, agents, controls] = [await page.locator(".z-desktop-name").boundingBox(), await page.locator(".z-bubble-tucked").boundingBox(), await page.locator(".z-top .z-pair").boundingBox()];
		return name.x + name.width <= agents.x && agents.x + agents.width <= controls.x && controls.x + controls.width <= 390;
	}, 3000, "the name, the count of agents and the controls sharing the row");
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

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
