// What the checks of the screens (spec section 3) share: one small deck with a canvas, a card and an
// agent, the page on it, and the things a person does over and over there. Each screens-*.test.mjs
// starts its own, so a check finds only what its own file left.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, openPage, startCore } from "./lib.mjs";

export let core;
export let me;
export let browser;
export let page;

export const CARD = `<title>Seats</title>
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

/** Starts the core on the deck and opens its page, on Home, or with `canvas` on Launch plan in browse. */
export async function startScreens({ canvas = true } = {}) {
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
	if (!canvas) return;
	await me.call("desktop.show", { canvas: "launch-plan" });
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Launch plan"));
	// a canvas opens in edit mode: browse is the control's left half
	await page.click(".z-seg button:nth-child(1)");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
	await inCard("#count").waitFor({ timeout: 15_000 });
}

const folders = [];
/** A folder of this device outside the deck, deleted when the file's checks end. */
export function outsideFolder() {
	const folder = mkdtempSync(join(tmpdir(), "zc-place-"));
	folders.push(folder);
	return folder;
}

export async function stopScreens() {
	await browser?.close();
	me?.close();
	await core?.stop();
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
}

/** The card's own page element on the canvas, inside its shadow root. */
export const inCard = (selector) => page.locator(".z-stage-hosts .zimmo-card-host").locator(selector);

/** The Agents app's layer over the canvas (D.16): a face for each agent, the plus over them and a peek. */
export const layer = () => page.frameLocator(".z-layer[data-app='agents'] iframe");
export const faceOf = (id) => layer().locator(`.l-face[data-agent='${id}']`);
/** An agent's chat is a window (3.5): its page inside, and round it the window's own name and lights. */
const chatIn = (selector) => {
	const frame = () => page.locator(selector);
	return {
		window: frame,
		locator: (...how) => frame().frameLocator("iframe").locator(...how),
		waitFor: (how) => frame().waitFor(how),
		isHidden: () => frame().isHidden(),
		isVisible: () => frame().isVisible(),
		boundingBox: () => frame().boundingBox(),
		named: (name) => frame().locator(`.z-window-title:text-is('${name}')`).waitFor(),
		close: () => frame().locator(".z-window-top-row button[title='Close']").click(),
		minimize: () => frame().locator(".z-light-min").click(),
	};
};
/** The chat in front. */
export const chat = chatIn(".z-window-chat.z-window-top");
export const agentNamed = async (name) => (await me.call("agent.list")).find((agent) => agent.name === name);
const CHAT = "#app/agents?open=%23agent/";
/** The chat of one agent, in front or behind. */
export const chatOf = (id) => chatIn(`.z-window-chat[data-url='${CHAT}${id}']`);
/** The agents whose chats are windows on the canvas in front, from the back to the front. */
export const chatsOpen = async () => (await me.call("window.list")).filter((one) => one.url.startsWith(CHAT) && one.mode !== "minimized").map((one) => one.url.slice(CHAT.length));
/** Opens an agent's chat by its face as the only one, and waits for it. */
export const openChat = async (agent) => {
	const open = await chatsOpen();
	if (!(open.length === 1 && open[0] === agent.id)) {
		await closeChat();
		await faceOf(agent.id).click();
	}
	await chatOf(agent.id).waitFor();
	await chat.locator(".z-composer-field").waitFor();
};
/** Closes every chat. */
export const closeChat = async () => {
	for (const one of await me.call("window.list")) if (one.url.startsWith(CHAT)) await me.call("window.close", { window: one.window });
	await page.locator(".z-window-chat").first().waitFor({ state: "detached" });
	// the faces hear of it a moment later
	await layer().locator(".l-face[aria-expanded='true']").first().waitFor({ state: "detached" });
};

/** Where a point of the canvas is on the screen, worked out from where the card is drawn (it sits at 80, 180, 360 wide). */
export const onScreen = async (x, y) => {
	const card = await page.locator(".z-stage-hosts .zimmo-host").boundingBox();
	const zoom = card.width / 360;
	return { x: card.x + (x - 80) * zoom, y: card.y + (y - 180) * zoom };
};
export const editOn = async () => {
	await page.click(".z-seg button:nth-child(2)");
	await page.waitForSelector(".z-tool-row");
};
export const editOff = async () => {
	// Escape steps out of one thing at a time (a panel, the selection) but never out of edit mode: the control does (C.8)
	for (let presses = 0; presses < 3; presses++) {
		await page.keyboard.press("Escape");
		await page.waitForTimeout(80);
	}
	await page.click(".z-seg button:nth-child(1)");
	await page.waitForSelector(".z-tool-row", { state: "detached" });
};
/** Closes every window but the agents' chats, which closeChat closes. */
export const closeWindows = async () => {
	for (const desktop of [{}, { desktop: "everywhere" }]) for (const one of await me.call("window.list", desktop)) if (!one.url.startsWith(CHAT)) await me.call("window.close", { window: one.window });
	await page.locator(".z-window:not(.z-window-chat)").first().waitFor({ state: "detached" });
};
