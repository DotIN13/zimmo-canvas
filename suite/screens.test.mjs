// The screens of spec section 3, in this machine's Chrome against the real core and the built
// page: each check does what a person would do and looks at what the page then shows.

import assert from "node:assert/strict";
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

test("3.2 edit: a canvas opens in edit mode with its tools; a press inside a card selects it; Escape never leaves, E does", async () => {
	// edit by default: the tools are there with nothing switched on (3.2, C.8)
	await page.waitForSelector(".z-tool-row");
	// select, hand, frame, text, note, shape, arrow, link, card, and insert (spec 3.2)
	assert.equal(await page.locator(".z-tool").count(), 10);
	// a card stays live, and a press inside it also selects it
	const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
	await page.mouse.click(card.x + card.width / 2, card.y + card.height / 2);
	await page.waitForSelector(".z-item-bar");
	assert.match(await page.textContent(".z-item-bar"), /State and controls/);
	// Escape steps out of one thing at a time, and never out of edit mode
	for (let presses = 0; presses < 4; presses++) await page.keyboard.press("Escape");
	assert.ok((await page.locator(".z-tool-row").count()) > 0, "still edit mode");
	// E switches to browse mode, and back
	await page.keyboard.press("e");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await page.keyboard.press("e");
	await page.waitForSelector(".z-tool-row");
	await editOff();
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

test("3.1 the top row is one line: every part one height, the tools in it, and a window opens clear of it", async () => {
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
});

test("3.1 the mode switch is two equal halves with a thumb that slides between them", async () => {
	const [browse, edit] = [await page.locator(".z-mode button").nth(0).boundingBox(), await page.locator(".z-mode button").nth(1).boundingBox()];
	assert.equal(Math.round(browse.width), Math.round(edit.width));
	// the switch itself moves along the row when the search folds to its icon, so each half is measured afresh
	const thumbAt = async (half) => Math.abs((await page.locator(".z-mode-thumb").boundingBox()).x - (await page.locator(".z-mode button").nth(half).boundingBox()).x) < 1.5;
	await until(() => thumbAt(0), 3000, "the thumb under Browse");
	await editOn();
	await until(() => thumbAt(1), 3000, "the thumb under Edit");
	await editOff();
	await until(() => thumbAt(0), 3000, "the thumb back under Browse");
});

test("keystroke hints are set in the interface font, with their symbols drawn to match", async () => {
	const hint = page.locator(".z-composer-folded kbd");
	assert.match(await hint.evaluate((element) => getComputedStyle(element).fontFamily), /Inter/);
	assert.equal(await hint.locator("svg").count(), 1, "the command sign is an icon, not a borrowed glyph");
	assert.equal((await hint.textContent()).trim(), "J");
	assert.equal(Math.round((await hint.boundingBox()).height), 20);
});

test("3.2 browse: resting the pointer on a card shows the way into its inspector and its window", async () => {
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
});

test("3.2 edit: the selected card's bar sits just above it, and follows it", async () => {
	await editOn();
	const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
	// pressed near its top: lower down, the composer may lie over it
	await page.mouse.click(card.x + card.width / 2, card.y + 30);
	await page.waitForSelector(".z-item-actions");
	const bar = await page.locator(".z-item-actions").boundingBox();
	assert.ok(bar.y + bar.height <= card.y && bar.y + bar.height > card.y - 60, "its foot is a little above the card's top");
	assert.ok(Math.abs(bar.x - card.x) < 2, "and it starts at the card's left edge");
	await editOff();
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
	// the way out lasts 140 ms: held for a second here, so it can be looked at
	await page.evaluate(() => {
		window.__timeout = window.setTimeout;
		window.setTimeout = (run, ms, ...rest) => window.__timeout(run, ms === 140 ? 1200 : ms, ...rest);
	});
	await page.keyboard.press("Escape");
	const leaving = await page.waitForSelector(".z-composer-stack.z-leaving");
	const seen = await leaving.evaluate((stack) => {
		const [line, panel] = [stack.querySelector(".z-conversation-line"), stack.querySelector(".z-composer")];
		const moving = (element) => element.getAnimations().filter((one) => one.playState === "running").map((one) => one.animationName);
		return { stack: getComputedStyle(stack).animationName, line: line ? moving(line) : null, panel: moving(panel) };
	});
	await page.evaluate(() => { window.setTimeout = window.__timeout; });
	assert.equal(seen.stack, "z-composer-shrink", "what holds the panel and the line shrinks into the folded control");
	assert.deepEqual([seen.line, seen.panel], [[], []], "the line and the panel have no way out of their own: they go as one piece");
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

test("3.1 a canvas is renamed from the person's menu", async () => {
	await page.click(".z-pair .z-icon-button:last-child");
	await page.click(".z-menu-item:has-text('Rename this canvas')");
	await page.waitForSelector(".z-desktop-name input");
	await page.keyboard.type("Launch plan 2");
	await page.keyboard.press("Enter");
	await until(async () => (await me.call("canvas.list")).some((canvas) => canvas.name === "launch-plan" && canvas.title === "Launch plan 2"), 4000, "the new title at the core");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan 2"));
});

test("3.1 light and dark", async () => {
	const before = await page.evaluate(() => document.documentElement.dataset.theme);
	await page.click(".z-pair .z-icon-button:first-child");
	await page.waitForFunction((was) => document.documentElement.dataset.theme !== was, before);
	await page.click(".z-pair .z-icon-button:first-child");
});

test("3.16 Home shows a tile for each canvas, and its name leads back there", async () => {
	await page.click(".z-desktop-name");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
	await page.waitForSelector(".z-home-new");
});

test("C.7 zooming into a tile goes into its canvas over Home, zooming out comes back, and it can be done again", async () => {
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
	// the canvas keeps its stage a while, and Home stands at its twin: zooming straight in goes in again
	assert.equal(await page.locator(`.z-desktop:not(.z-desktop-home) .z-stage[data-canvas="${canvas}"]`).count(), 1);
	await pinch(middle, -1, async () => (await front()) === canvas);
	await page.click(".z-desktop-name");
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.trim() === "Home");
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
});

test("3.16 Home: each group says how many canvases it holds, and a double press on empty space makes one there", async () => {
	await page.waitForSelector(".z-home-group:has-text('1 canvas, changed')");
	const tile = await (await page.waitForSelector(".z-home-new-tile")).boundingBox();
	// empty space inside the group, under its tiles
	await page.mouse.dblclick(tile.x + tile.width / 2, tile.y + tile.height + 24);
	await until(async () => (await me.call("canvas.list")).some((canvas) => canvas.name === "untitled-canvas" && canvas.group === "New"), 4000, "a canvas made in the group that was pressed");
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

test("3.14 first run: three named steps, each skippable", async () => {
	await me.call("settings.update", { set: { firstRun: { done: false } } });
	await page.waitForSelector(".z-first");
	assert.deepEqual((await page.locator(".z-first-steps li").allTextContents()).map((words) => words.replace(/^\d/, "").trim()), ["A deck", "An agent account", "A first canvas"]);
	await page.click(".z-first .z-button-primary");
	await page.waitForSelector(".z-first-steps li.z-on:has-text('An agent account')");
	await page.click(".z-first-actions .z-button:has-text('Skip')");
	await page.waitForSelector(".z-first-steps li.z-on:has-text('A first canvas')");
	await page.click(".z-first-actions .z-button:has-text('Skip')");
	await page.waitForSelector(".z-first", { state: "detached" });
	assert.equal((await me.call("settings.read")).firstRun.done, true);
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
