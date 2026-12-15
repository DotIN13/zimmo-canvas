// Sync and sharing (spec B.7, B.10, 3.24) as two people would meet them: a cloud, two cores on
// decks of their own and this machine's Chrome on each. One signs in from Settings with the code,
// typed on the cloud's own page where the account is made, shares a canvas from its Share sheet, sends it again, sends its cards' code along and stops
// sharing; the other forks it from the link, takes the newer version, trusts it and takes that back.
// Then the first person's second machine, with canvases of its own, signs in to the same account:
// an account has one deck, so it joins it, and the cloud's page lists what the deck holds.
// Needs both programs built (cargo build -p zimmod -p zimmo-cloud) and the page (npm run build:page).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect, openPage, startCloud, startCore, until } from "./lib.mjs";

// a card whose script changes what it shows: 12 as written, 42 once it runs
const CARD = `<div style="padding:16px;font:600 20px system-ui">Seats: <span id="n">12</span></div>
<script type="module">export default function (zimmo) { zimmo.root.getElementById("n").textContent = String(6 * 7); }</script>`;

let cloud;
const ada = {};
const bo = {};
// Ada's second machine, used before it was signed in
const laptop = {};
let link;
let fork;

async function machine(into) {
	into.core = await startCore();
	into.me = await connect(into.core.port);
	await into.me.call("settings.update", { set: { firstRun: { done: true } } });
}
async function page(into) {
	into.browser = await openPage(into.core.address);
	into.page = into.browser.page;
	await into.page.waitForSelector(".z-desktop-name");
}
/** Opens the person's menu and presses one of its lines. */
async function fromMenu(of, line) {
	await of.page.locator(".z-person").click();
	await of.page.locator(`.z-person-menu >> text=${line}`).click();
	return of.page.locator(".z-sheet");
}
const closeSheet = async (of) => {
	await of.page.keyboard.press("Escape");
	await until(async () => (await of.page.locator(".z-sheet").count()) === 0, 4000, "the sheet closing");
};

before(async () => {
	cloud = await startCloud();
	await machine(ada);
	await ada.me.call("canvas.create", { title: "Launch plan" });
	await ada.me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", name: "Title", content: "Launch plan heading", x: 80, y: 80, fontFamily: "Inter", fontSize: 32, fontWeight: "700" } });
	await ada.me.call("canvas.insert", { canvas: "launch-plan", item: { type: "note", name: "Why", content: "Ship before the holidays", x: 80, y: 150, width: 240, height: 120 } });
	await ada.me.call("card.create", { title: "Seats", name: "seats", html: CARD, size: { width: 360, height: 160 } });
	await ada.me.call("canvas.insert", { canvas: "launch-plan", item: { type: "card", name: "Seats card", url: "#card/seats", x: 80, y: 300, width: 360, height: 160 } });
	await ada.me.call("desktop.show", { canvas: "launch-plan" });
	await page(ada);
	await machine(bo);
	await page(bo);
});
after(async () => {
	for (const one of [ada, bo, laptop]) {
		await one.browser?.close();
		one.me?.close();
		await one.core?.stop();
	}
	await cloud?.stop();
});

test("Settings signs this machine in with a code, and says when everything is synced (B.7, 3.24)", async () => {
	await ada.me.call("window.open", { url: "#app/settings" });
	const settings = ada.page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	ada.settings = settings;
	await settings.locator(".a-item:has-text('Deck and sync')").click({ timeout: 15_000 });
	await settings.locator(".s-sync-state:has-text('Not signed in')").waitFor({ timeout: 15_000 });
	await settings.locator("input[aria-label=\"The cloud's address\"]").fill(cloud.address);
	await settings.locator("button:has-text('Sign in')").click();
	const code = (await settings.locator(".s-sync-digits").textContent({ timeout: 15_000 })).trim();
	assert.match(code, /^\S{8}$/, "a short code to type");
	await settings.locator(".s-sync-state:has-text('Waiting for the code to be typed')").waitFor();
	// the person opens the address shown, on the cloud's own page: makes an account there, and says the machine is theirs
	const shown = await settings.locator(".s-sync-address").getAttribute("href");
	assert.ok(shown.startsWith(`${cloud.address}/`) && shown.includes(code), "the address to open carries the code");
	const web = await ada.page.context().browser().newPage();
	await web.goto(shown);
	await web.locator("#switch").click();
	await web.locator("#email").fill("ada@example.com");
	await web.locator("#password").fill("correct horse battery");
	await web.locator("#name").fill("Ada");
	await web.locator("#go").click();
	await web.locator("#machine").waitFor({ timeout: 15_000 });
	assert.equal(await web.locator("#code").inputValue(), code, "the code came with the address");
	// an account has one deck, and before any machine has synced the page says there is nothing of it yet
	await web.locator("#deck:has-text('Nothing here yet. Your deck appears when a machine has synced it.')").waitFor();
	assert.equal(await web.locator("#canvases").isVisible(), false);
	await web.locator("#approve").click();
	await web.locator("#asks:has-text('This signs in the machine named')").waitFor();
	assert.equal((await ada.me.call("sync.status")).account ?? null, null, "looking a code up signs nothing in");
	await web.locator("#approve:has-text('Yes, it is mine')").click();
	await web.locator("#asks:has-text('is signed in')").waitFor({ timeout: 15_000 });
	await settings.locator("text=ada@example.com").waitFor({ timeout: 20_000 });
	// sync is on from signing in: nothing to switch on, and no deck to choose
	const status = await until(async () => { const now = await ada.me.call("sync.status"); return now.account ? now : null; }, 10_000, "signed in");
	assert.equal(status.on, true, "sync is on from the moment the machine is signed in");
	await settings.locator(".s-sync-state:has-text('Everything is synced')").waitFor({ timeout: 30_000 });
	await settings.locator(".s-sync-row:has-text('This machine')").waitFor();
	// the account's deck is this machine's, the first signed in: Settings names it with what it holds
	const synced = await ada.me.call("sync.status");
	const mine = await ada.me.call("sync.machines");
	assert.equal(synced.deck, mine.deck.id);
	assert.equal(synced.name, mine.deck.name);
	await settings.locator(`.a-field-row:has-text('Your deck') >> text=${mine.deck.name}, 1 canvas`).waitFor({ timeout: 20_000 });
	// and the cloud's page, left open, shows the deck once it has synced, with its canvas, without a reload
	await web.locator(`#deck .c-row:has-text('${mine.deck.name}')`).waitFor({ timeout: 30_000 });
	await web.locator("#deck .c-row >> text=/1 canvas, 1 card\\. Last changed/").waitFor();
	await web.locator("#canvases .c-row:has-text('Launch plan') >> text=3 items").waitFor();
	await web.locator("#summary:has-text('1 machine, 1 canvas in your deck, 0 shared canvases.')").waitFor();
	await web.close();
});

test("Check now compares what this machine holds with the cloud (B.7)", async () => {
	await ada.settings.locator("button:has-text('Check now')").click();
	await ada.settings.locator("text=/Compared \\d+ histor(y|ies) .*: all the same/").waitFor({ timeout: 20_000 });
	const checked = (await ada.me.call("sync.status")).checked;
	assert.ok(checked.compared >= 3, "the canvas, Home and the card among them");
	assert.deepEqual(checked.differed, []);
});

test("the Share sheet says what is sent, then shares the canvas as a link (B.10, 3.24)", async () => {
	const sheet = await fromMenu(ada, "Share this canvas");
	await sheet.locator("text=/3 items, 1 card as a picture/").waitFor({ timeout: 20_000 });
	await sheet.locator("text=/Left out: scripts, handlers and outward links in cards \\(1\\)/").waitFor();
	await sheet.locator("button:has-text('Share and copy the link')").click();
	const field = sheet.locator(".z-sheet-share .z-sheet-link input");
	await field.waitFor({ timeout: 30_000 });
	link = await field.inputValue();
	assert.match(link, new RegExp(`^${cloud.address}/s/[a-z0-9]{22}$`));
	await sheet.locator("text=/Version 1, not looked at yet/").waitFor();
});

test("the link shows anyone a page that runs nothing, with the canvas's picture and each card's (B.10)", async () => {
	const front = await fetch(link);
	const words = await front.text();
	assert.equal(front.status, 200);
	assert.ok(words.includes("Launch plan") && words.includes("shared by Ada"), "it says what it is and whose");
	assert.ok(!/<script/i.test(words), "the page holds no script");
	// it is a page of the cloud's one address that may run nothing: no script allowed, and no frame's fence
	const policy = front.headers.get("content-security-policy") ?? "";
	assert.ok(policy.startsWith("default-src 'none'") && !/script-src|sandbox/.test(policy), policy);
	const share = await (await fetch(`${link}/share.json`)).json();
	assert.match(String(share.picture), /^files\/[0-9a-f]+\.webp$/, "the copy holds one picture of the whole canvas");
	assert.ok(words.includes(`class="whole" src="${link.split("/").pop()}/${share.picture}"`), "and the page shows it");
	const whole = await fetch(`${link}/${share.picture}`);
	assert.deepEqual([whole.status, whole.headers.get("content-type")], [200, "image/webp"]);
	const still = Object.values(share.cards)[0].still;
	const stillPage = await (await fetch(`${link}/${still}`)).text();
	assert.ok(stillPage.includes("Seats"), "the still page shows the card");
	assert.ok(!/<script/i.test(stillPage), "and holds no script");
	assert.equal(Object.keys(share.files).some((path) => path.startsWith("live/")), false, "no code went along");
});

test("someone else forks it from the link: items as they are, the card a picture, nothing that runs (B.10)", async () => {
	const sheet = await fromMenu(bo, "Open a shared canvas");
	await sheet.locator("input[aria-label=\"The share's link, or an exported folder\"]").fill(link);
	await sheet.locator("button:has-text('Fork')").click();
	fork = await until(async () => (await bo.me.call("canvas.list")).find((canvas) => canvas.title === "Launch plan"), 20_000, "the fork");
	await until(async () => (await bo.page.locator(".z-desktop-name").textContent())?.includes("Launch plan"), 10_000, "the fork shown");
	const items = JSON.stringify(await bo.me.call("canvas.read", { canvas: fork.name }));
	assert.ok(items.includes("Launch plan heading") && items.includes("Ship before the holidays"), "its items arrived");
	assert.ok(items.includes("Look inside"), "the card has a way into its still page");
	assert.ok(!items.includes('"type":"card"'), "no card stands in the fork");
	assert.equal((await bo.me.call("card.list")).length, 0, "the deck holds no card of it");
	assert.equal(await bo.page.locator(".zimmo-card-host").count(), 0, "and the page runs none");
});

test("the owner sends the canvas again, and the fork takes the newer version and keeps its own changes (B.10)", async () => {
	await ada.me.call("canvas.insert", { canvas: "launch-plan", item: { type: "text", name: "Later", content: "Added after sharing", x: 480, y: 80, fontFamily: "Inter", fontSize: 20 } });
	await bo.me.call("canvas.insert", { canvas: fork.name, item: { type: "note", name: "Mine", content: "My own note in the fork", x: 600, y: 300, width: 220, height: 100 } });
	const owners = ada.page.locator(".z-sheet");
	await owners.locator("button:has-text('Send the canvas as it is now')").click();
	await owners.locator("text=/Version 2/").waitFor({ timeout: 30_000 });
	const sheet = await fromMenu(bo, "Share this canvas");
	await sheet.locator("text=/Forked from \"Launch plan\" by Ada, version 1/").waitFor({ timeout: 15_000 });
	await sheet.locator("button:has-text('Check for a newer version')").click();
	await sheet.locator("text=Version 2 is there to take").waitFor({ timeout: 15_000 });
	await sheet.locator("button:has-text('Take version 2')").click();
	await sheet.locator("text=/Forked from \"Launch plan\" by Ada, version 2/").waitFor({ timeout: 20_000 });
	const items = JSON.stringify(await bo.me.call("canvas.read", { canvas: fork.name }));
	assert.ok(items.includes("Added after sharing"), "the owner's new item arrived");
	assert.ok(items.includes("My own note in the fork"), "the forker's own note stayed");
});

test("with the cards' code sent along, the fork can be trusted: its card runs; trust taken back, it is a picture again (B.10)", async () => {
	const sheet = bo.page.locator(".z-sheet");
	await sheet.locator("text=nothing to trust").waitFor();
	await ada.page.locator(".z-sheet button[aria-label=\"Send the cards' code along\"]").click();
	await until(async () => (await (await fetch(`${link}/share.json`)).json()).version === 3, 30_000, "version 3, with the cards' code");
	await sheet.locator("button:has-text('Check for a newer version')").click();
	await sheet.locator("button:has-text('Take version 3')").click({ timeout: 15_000 });
	await sheet.locator("button:has-text('Trust this canvas')").click({ timeout: 20_000 });
	// it asks once more, in plain words, and only then does it
	await sheet.locator("text=/Its cards will run code written by Ada/").waitFor();
	assert.equal((await bo.me.call("card.list")).length, 0, "nothing runs for the asking");
	await sheet.locator("button:has-text('Trust and run its cards')").click();
	await sheet.locator("text=Trusted: its cards run their own code here").waitFor({ timeout: 20_000 });
	assert.equal((await bo.me.call("card.list")).length, 1, "the card is a card of this deck now");
	await closeSheet(bo);
	const shown = () => bo.page.evaluate(() => [...document.querySelectorAll(".zimmo-card-host")].map((host) => host.shadowRoot?.getElementById("n")?.textContent ?? ""));
	await until(async () => (await shown()).includes("42"), 15_000, "the card's own script running in the fork");

	const again = await fromMenu(bo, "Share this canvas");
	await again.locator("button:has-text('Take back trust')").click({ timeout: 15_000 });
	await again.locator("button:has-text('Trust this canvas')").waitFor({ timeout: 20_000 });
	assert.equal((await bo.me.call("card.list")).length, 0, "the card is gone again");
	assert.ok(!JSON.stringify(await bo.me.call("canvas.read", { canvas: fork.name })).includes('"type":"card"'), "and a picture stands where it ran");
	await closeSheet(bo);
});

test("Settings lists the share, and stopping it makes the link open nothing while the fork stays (B.10, 3.24)", async () => {
	await closeSheet(ada);
	await ada.settings.locator(".s-sync-row:has-text('Launch plan') >> text=/Looked at \\d+ times?/").waitFor({ timeout: 15_000 });
	const sheet = await fromMenu(ada, "Share this canvas");
	await sheet.locator("button:has-text('Stop sharing')").click({ timeout: 15_000 });
	await until(async () => (await fetch(link)).status === 404, 15_000, "the link opening nothing");
	await sheet.locator("button:has-text('Share and copy the link')").waitFor({ timeout: 15_000 });
	assert.ok((await bo.me.call("canvas.list")).some((canvas) => canvas.name === fork.name), "the fork is still the forker's");
	await closeSheet(ada);
	assert.deepEqual([...ada.browser.errors, ...bo.browser.errors], [], "neither page said an error");
});

test("a second machine with canvases of its own joins the account's one deck, and the cloud's page lists it all (B.7, 3.24)", async () => {
	// Ada's laptop was used before it was signed in: a canvas of the same name as one of the deck's, and one of its own
	await machine(laptop);
	await laptop.me.call("canvas.create", { title: "Launch plan" });
	await laptop.me.call("canvas.insert", { canvas: "launch-plan", item: { type: "note", name: "Draft", content: "Written on the laptop", x: 0, y: 0 } });
	await laptop.me.call("canvas.create", { title: "Ideas", group: "Work" });
	await laptop.me.call("canvas.insert", { canvas: "ideas", item: { type: "note", name: "Spark", content: "An idea from the laptop", x: 0, y: 0 } });
	// its page is open on its own Home, which the join replaces with the deck's
	await page(laptop);
	await laptop.page.evaluate(() => { window.openedBeforeTheJoin = true; });
	const started = await laptop.me.call("sync.signin", { cloud: cloud.address, name: "Laptop" });
	const signed = await fetch(`${cloud.address}/api/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "ada@example.com", password: "correct horse battery" }) });
	assert.equal(signed.status, 200);
	const cookie = (signed.headers.get("set-cookie") ?? "").split(";")[0];
	await cloud.approve(cookie, started.code.code);

	// both machines come to hold the same deck: the account's canvas keeps its name, the laptop's is kept beside it
	const names = async (of) => (await of.me.call("canvas.list")).map((canvas) => `${canvas.name}: ${canvas.title} (${canvas.group})`).sort();
	const expected = ["ideas: Ideas (Work)", "launch-plan-2: Launch plan (from Laptop) (New)", "launch-plan: Launch plan (New)"];
	await until(async () => JSON.stringify(await names(laptop)) === JSON.stringify(expected), 30_000, "the laptop holding the whole deck");
	await until(async () => JSON.stringify(await names(ada)) === JSON.stringify(expected), 30_000, "the first machine holding the whole deck");
	for (const one of [ada, laptop]) {
		const theirs = await one.me.call("canvas.read", { canvas: "launch-plan" });
		assert.ok(JSON.stringify(theirs).includes("Ship before the holidays"), "the account's canvas is as it was");
		const beside = await one.me.call("canvas.read", { canvas: "launch-plan-2" });
		assert.ok(JSON.stringify(beside).includes("Written on the laptop"), "the laptop's canvas is whole under its new name");
	}
	const status = await until(async () => { const now = await laptop.me.call("sync.status"); return now.state === "in-sync" ? now : null; }, 30_000, "the laptop in sync");
	assert.equal(status.deck, (await ada.me.call("sync.status")).deck, "one deck for the account");
	assert.deepEqual(status.problems, []);
	// the person is told once what the join did, and the notification opens the canvas kept beside
	const told = await until(async () => (await laptop.me.call("notify.list")).find((one) => one.title === "Laptop joined your deck"), 15_000, "the join being told");
	assert.equal(told.where, "#canvas/launch-plan-2");
	assert.equal(told.text, "2 canvases it held were added. Launch plan was already in your deck, so the one it held is kept as Launch plan (from Laptop).");

	// the laptop's page held its old Home: it started again by itself, so what it shows is the deck's
	await until(async () => (await laptop.page.evaluate(() => window.openedBeforeTheJoin).catch(() => true)) === undefined, 20_000, "the laptop's page starting again on the deck's Home");
	await laptop.page.waitForSelector(".z-desktop-name");
	assert.deepEqual(laptop.browser.errors, [], "and said no error");
	// Settings on the first machine names the deck with what it holds now, and lists the laptop
	await ada.settings.locator(".a-field-row:has-text('Your deck') >> text=/, 3 canvases$/").waitFor({ timeout: 30_000 });
	await ada.settings.locator(".s-sync-row:has-text('Laptop')").waitFor({ timeout: 15_000 });
	// the cloud's page lists the deck and each canvas by its title, with how many items it holds
	const web = await ada.page.context().browser().newPage();
	await web.goto(cloud.address);
	await web.locator("#email").fill("ada@example.com");
	await web.locator("#password").fill("correct horse battery");
	await web.locator("#go").click();
	await web.locator("#deck .c-row >> text=/3 canvases, 1 card\\. Last changed/").waitFor({ timeout: 20_000 });
	assert.deepEqual(await web.locator("#canvases .c-name").allTextContents(), ["Ideas", "Launch plan", "Launch plan (from Laptop)"]);
	const held = (await ada.me.call("canvas.list")).find((canvas) => canvas.name === "launch-plan").items;
	assert.deepEqual(await web.locator("#canvases .c-sub").allTextContents(), ["1 item", `${held} items`, "1 item"]);
	assert.equal(await web.locator("#machines .c-row").count(), 2);
	await web.locator("#summary:has-text('2 machines, 3 canvases in your deck, 0 shared canvases.')").waitFor();
	await web.close();
	assert.deepEqual(ada.browser.errors, [], "the page said no error");
});
