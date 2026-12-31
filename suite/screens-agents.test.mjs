// The agents over the canvas, their chats, the bell and the reports of their work (spec 3.5 to 3.7, 3.11,
// 3.20 to 3.22, D.16, E.2), in this machine's Chrome against the real core and the built page.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./lib.mjs";
import { agentNamed, browser, chat, chatOf, closeChat, closeWindows, core, editOff, editOn, faceOf, layer, me, onScreen, openChat, outsideFolder, page, startScreens, stopScreens } from "./screens.mjs";

before(() => startScreens());
after(stopScreens);

test("3.5 a press on an agent's face opens its chat beside it: a message is sent from there and the reply is read there", async () => {
	const ada = await agentNamed("Ada");
	await faceOf(ada.id).click();
	await chat.locator(".z-composer-field").waitFor();
	assert.equal(await chat.locator(".z-chat-who strong").textContent(), "Ada");
	assert.equal(await faceOf(ada.id).getAttribute("aria-expanded"), "true");
	// beside its face, not over it
	const [face, panel] = [await faceOf(ada.id).boundingBox(), await chat.boundingBox()];
	assert.ok(panel.x + panel.width <= face.x, "the chat stands to the left of the face");
	// the keys are in its field at once; what the message is about is the canvas in front
	assert.match(await chat.locator(".z-about").textContent(), /Launch plan/);
	await page.keyboard.type("hello from the check");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said:not(.z-said-mine) .z-said-words:has-text('You said: hello from the check')").waitFor({ timeout: 10_000 });
	assert.ok(await chat.locator(".z-did").first().isVisible(), "its tool call, folded to a line");
	await until(async () => (await me.call("workspace.read")).composer.agent === `#agent/${ada.id}`, 4000, "the workspace saying which chat is open");
	// a table wider than the chat scrolls in its own box, and the chat never sideways
	const wide = ["column", "another column", "a third column", "a fourth column", "a fifth column"];
	await me.call("agent.send", { agent: ada.id, message: `wide\n\n| ${wide.join(" | ")} |\n|${"---|".repeat(5)}\n| ${wide.join(" | ")} |` });
	const answered = chat.locator(".z-said:not(.z-said-mine) .z-md-table");
	await answered.waitFor({ timeout: 10_000 });
	assert.ok(await answered.evaluate((table) => table.scrollWidth > table.clientWidth), "the table scrolls");
	assert.equal(await chat.locator(".z-conversation-rows").evaluate((rows) => rows.scrollWidth - rows.clientWidth), 0, "the chat does not");
	// Escape puts it away; the same face opens and closes it
	await page.keyboard.press("Escape");
	await chat.waitFor({ state: "hidden" });
	await until(async () => (await me.call("workspace.read")).composer.open === false, 4000, "the workspace says the chat is closed");
	await faceOf(ada.id).click();
	await chat.locator(".z-composer-field").waitFor();
	await faceOf(ada.id).click();
	await chat.waitFor({ state: "hidden" });
});

test("3.6 a face per agent, and 3.3 a window for a card with its lights", async () => {
	assert.equal(await layer().locator(".l-face").count(), 1);
	// a second agent, whom the checks after this one talk to
	const bo = await me.call("agent.create", { name: "Bo", runtime: "echo", face: { color: "#7c5cf5" } });
	await faceOf(bo.id).waitFor();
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

test("3.6 many agents: the row keeps its few seats, the rest are behind one button, found by name or by how they are, and one can be kept on screen", async () => {
	await closeWindows();
	await closeChat();
	const bo = await agentNamed("Bo");
	const made = [];
	for (let at = 0; at < 40; at++) made.push(await me.call("agent.create", { name: `Crew ${at + 1}`, brief: at === 30 ? "Looks after the hedges" : "Helps out", runtime: "echo" }));
	const more = layer().locator(".l-more");
	const list = layer().locator(".l-roster");
	await more.waitFor();
	// at rest they have no faces: the row is not filled with agents that have nothing to say
	await until(async () => (await layer().locator(".l-face").count()) <= 8, 4000, "no more faces than seats");
	await faceOf(made[20].id).waitFor({ state: "detached" });
	// one that finishes something out of sight comes forward, and no more than eight do
	for (const one of made.slice(5, 20)) await me.call("agent.send", { agent: one.id, message: "Say hello" });
	await until(async () => (await layer().locator(".l-face").count()) === 8, 10_000, "a full row");
	await layer().locator(".l-more .l-unseen[data-group='finished']").waitFor({ timeout: 15_000 });
	const [button, screen] = [await more.boundingBox(), page.viewportSize()];
	assert.ok(button.y + button.height <= screen.height, "the button is on the screen, under the row");
	// the list: groups, and a field that has the keys
	await more.click();
	await list.waitFor();
	await list.locator(".l-roster-chip[data-group='finished']").waitFor();
	await page.keyboard.type("hedges");
	await until(async () => (await list.locator(".l-roster-row").count()) === 1, 3000, "one agent found by what it is for");
	// kept on screen from the list, then let go from its face's menu
	await list.locator(".l-roster-row").hover();
	await list.locator(".l-roster-pin").click();
	await faceOf(made[30].id).waitFor();
	assert.deepEqual((await me.call("state.read", { url: "#app/agents" })).pins, { [made[30].id]: true });
	// Enter opens the chat of the one found, in the list's place
	await list.locator(".l-roster-field").press("Enter");
	await chat.locator(".z-chat-who strong:text-is('Crew 31')").waitFor();
	assert.ok(await list.isHidden(), "one panel at a time");
	await page.keyboard.press("Escape");
	await chat.waitFor({ state: "hidden" });
	await faceOf(made[30].id).click({ button: "right" });
	await layer().locator(".l-menu .z-menu-item:has-text('Unpin from screen')").click();
	await until(async () => Object.keys((await me.call("state.read", { url: "#app/agents" })).pins ?? {}).length === 0, 3000, "let go");
	// Escape takes back what was typed, then closes the list
	await more.click();
	await list.locator(".l-roster-field").fill("nobody at all");
	await list.locator(".l-roster-none").waitFor();
	await page.keyboard.press("Escape");
	assert.equal(await list.locator(".l-roster-field").inputValue(), "");
	await page.keyboard.press("Escape");
	await list.waitFor({ state: "hidden" });
	// few again: everyone has a face, and the button is gone
	for (const one of made) await me.call("agent.remove", { agent: one.id });
	await more.waitFor({ state: "hidden" });
	await faceOf(bo.id).waitFor();
});

test("3.6 going over a face shows its line and then its peek in front of an open chat, its own too, and a press that opens a chat leaves none over it", async () => {
	await closeWindows();
	await closeChat();
	const [ada, bo] = [await agentNamed("Ada"), await agentNamed("Bo")];
	const peek = layer().locator(".l-peek");
	await page.mouse.move(400, 700);
	await peek.waitFor({ state: "hidden" });
	await faceOf(bo.id).click();
	await chatOf(bo.id).waitFor();
	// longer than a rest on the face takes to open its peek
	await page.waitForTimeout(900);
	assert.ok(await peek.isHidden(), "nothing over the chat just opened");
	for (const agent of [bo, ada]) {
		await page.mouse.move(400, 700);
		await peek.waitFor({ state: "hidden" });
		await faceOf(agent.id).hover();
		await peek.locator(".z-peek").waitFor({ timeout: 3000 });
		assert.ok((await peek.textContent()).includes(agent.name));
		const inFront = () => peek.evaluate((element) => { const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); });
		await until(inFront, 2000, "the peek in front of the chat");
		assert.ok(await chatOf(bo.id).isVisible(), "the chat stays open");
	}
	await page.mouse.move(400, 700);
	await peek.waitFor({ state: "hidden" });
	await closeChat();
});

test("3.6 what a face says by itself never lies over a chat: not one open there, nor one that opens there while it speaks", async () => {
	await closeWindows();
	await closeChat();
	const [ada, bo] = [await agentNamed("Ada"), await agentNamed("Bo")];
	const said = layer().locator(".l-peek .l-say");
	const ask = () => me.call("agent.send", { agent: bo.id, message: "ask me about the hero" });
	const answered = async () => {
		await me.call("agent.stop", { agent: bo.id });
		await until(async () => !["working", "asking"].includes((await agentNamed("Bo")).status), 8000, "Bo at rest");
	};
	// said with no chat there, it goes when one opens in its place, well before its few seconds are over
	await page.mouse.move(400, 700);
	await ask();
	await said.waitFor({ timeout: 8000 });
	await faceOf(ada.id).click();
	await chatOf(ada.id).waitFor();
	await page.mouse.move(400, 700);
	await said.waitFor({ state: "detached", timeout: 2500 });
	await answered();
	// with the chat there already, it is not said at all
	await ask();
	await until(async () => (await agentNamed("Bo")).status === "asking", 8000, "Bo asking");
	for (let look = 0; look < 10; look++) {
		assert.equal(await said.count(), 0, "nothing said over the chat");
		await page.waitForTimeout(100);
	}
	await answered();
	await closeChat();
});

test("D.16 the layer over the canvas: pressed through where it is not solid, the keys that work from anywhere still do, and its switch in Settings takes it away", async () => {
	await closeWindows();
	await closeChat();
	const bo = await agentNamed("Bo");
	await editOn();
	// a cut is drawn again at every move of a face: with a mouse the layer is not cut, but handed the mouse over a solid box until it leaves them
	const host = page.locator(".z-layer[data-app='agents']");
	await page.mouse.move(600, 600);
	assert.equal(await host.evaluate((element) => element.style.clipPath), "none");
	const face = await faceOf(bo.id).boundingBox();
	const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".z-layer iframe, .z-layer-catcher")?.localName ?? "canvas", [face.x + face.width / 2, face.y + face.height / 2]);
	// beside the row, past the peek that opens where the mouse rests on a face
	const clear = { x: face.x - 420, y: face.y + 200 };
	const beside = () => page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest(".z-layer")), [clear.x, clear.y]);
	for (let again = 0; again < 3; again++) {
		await page.mouse.move(face.x + face.width / 2, face.y + face.height / 2);
		assert.equal(await under(), "iframe", "the face has the mouse as soon as it comes");
		await until(async () => (await faceOf(bo.id).boundingBox()).width > face.width * 1.2, 2000, "the face swelling under a mouse that came and stopped");
		await page.mouse.move(clear.x, clear.y);
		assert.equal(await beside(), false, "and the canvas as soon as it leaves");
		await until(async () => (await faceOf(bo.id).boundingBox()).width < face.width * 1.05, 2000, "the face at rest again");
	}
	// drawn from the canvas across a face, a press stays the canvas's
	await page.mouse.move(600, 600);
	await page.mouse.down();
	await page.mouse.move(face.x + face.width / 2, face.y + face.height / 2, { steps: 4 });
	assert.equal(await under(), "div", "the face did not take a press begun on the canvas");
	await page.mouse.move(600, 600, { steps: 4 });
	await page.mouse.up();
	await page.keyboard.press("Escape");
	// a finger comes over nothing before it presses: there the layer is cut to its solid boxes, and a tap on a face opens its chat
	const touch = await (await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true })).newPage();
	try {
		await touch.goto(core.address);
		const there = touch.frameLocator(".z-layer[data-app='agents'] iframe").locator(`.l-face[data-agent='${bo.id}']`);
		await there.waitFor({ timeout: 15_000 });
		assert.match(await touch.locator(".z-layer[data-app='agents']").evaluate((element) => element.style.clipPath), /^path\(/);
		await there.tap();
		await touch.frameLocator(".z-layer[data-app='agents'] iframe").locator(".l-chat").waitFor();
	} finally {
		await touch.context().close();
	}
	await closeChat();
	// a press beside the solid boxes reaches the canvas, here selecting the heading
	await openChat(bo);
	const card = await page.locator(".z-stage-hosts .zimmo-host").first().boundingBox();
	await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
	assert.equal(await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)?.closest(".z-layer"), [card.x + card.width / 2, card.y + card.height / 2]), true, "the card is not under a solid part of the layer");
	await page.mouse.click(card.x + card.width / 2, card.y + card.height / 2);
	await chat.locator(".z-about:has-text('The selected item')").waitFor();
	assert.ok(await chat.isVisible(), "the chat stays while the canvas is worked on");
	// from inside the layer: open anything on the command key, then Escape for the chat
	await chat.locator(".z-composer-field").click();
	await page.keyboard.press("Meta+k");
	await page.waitForSelector(".z-launcher input");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-launcher", { state: "detached" });
	await chat.locator(".z-composer-field").click();
	await page.keyboard.press("Escape");
	await chat.waitFor({ state: "hidden" });
	// the chat's own key, from the page: it opens on the agent spoken to last, and closes again
	await page.mouse.click(600, 600);
	await page.keyboard.press("Meta+j");
	await chat.locator(".z-chat-who strong:text-is('Bo')").waitFor();
	await page.keyboard.press("Meta+j");
	await chat.waitFor({ state: "hidden" });
	await editOff();
	// Settings, On the canvas: the app's switch takes its layer off the page, and the chat then opens in the Agents app's window
	try {
		await me.call("settings.update", { set: { layers: { agents: false } } });
		await page.waitForSelector(".z-layer[data-app='agents']", { state: "detached" });
		await page.mouse.click(600, 600);
		await page.keyboard.press("Meta+j");
		const app = page.frameLocator(".z-window[data-url='#app/agents'] iframe");
		await app.locator(".g-chat .z-chat-who strong:text-is('Bo')").waitFor({ timeout: 15_000 });
		// a link to an agent from another app leads there too
		const ada = await agentNamed("Ada");
		await me.call("workspace.update", { set: { composer: { agent: `#agent/${ada.id}`, open: true } } });
		await app.locator(".g-chat .z-chat-who strong:text-is('Ada')").waitFor({ timeout: 15_000 });
	} finally {
		await me.call("settings.update", { set: { layers: { agents: true } } });
		await closeWindows();
	}
	await faceOf(bo.id).waitFor({ timeout: 15_000 });
	// the switch is on the Settings page named On the canvas
	await me.call("state.set", { url: "#app/settings", key: "view", value: "layers" });
	await me.call("window.open", { url: "#app/settings" });
	const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	const row = settings.locator(".s-layer[data-app='agents']");
	await row.waitFor({ timeout: 15_000 });
	await row.locator(".z-switch").click();
	await page.waitForSelector(".z-layer[data-app='agents']", { state: "detached" });
	await row.locator(".z-switch").click();
	await faceOf(bo.id).waitFor({ timeout: 15_000 });
	await me.call("state.delete", { url: "#app/settings", key: "view" });
	await closeWindows();
});

test("3.22 while an agent works: words queue for a runtime that cannot be steered, / lists the commands, Stop holds the queue and it is let go", async () => {
	const dee = await me.call("agent.create", { name: "Dee", runtime: "echo" });
	// a link to an agent, from anywhere, opens its chat
	await me.call("workspace.update", { set: { composer: { agent: `#agent/${dee.id}`, open: true } } });
	const field = chat.locator(".z-composer-field");
	await chat.locator(".z-chat-who strong:text-is('Dee')").waitFor({ timeout: 10_000 });
	await field.fill("ask me first");
	await field.press("Enter");
	await until(async () => (await agentNamed("Dee")).status === "asking", 8000, "Dee asking");
	// Echo cannot be steered: Enter queues, and the field says so
	await chat.locator(".z-composer-field[placeholder*='for after this turn']").waitFor();
	await field.fill("second");
	await field.press("Enter");
	await chat.locator(".z-composer-queued:has-text('second')").waitFor();
	// a message is dragged to another place, and the core's queue follows; the keys of its grip move it too
	for (const words of ["third", "fourth"]) {
		await field.fill(words);
		await field.press("Enter");
		await chat.locator(`.z-composer-queued:has-text('${words}')`).waitFor();
	}
	const queued = async () => (await me.call("agent.queue", { agent: dee.id })).map((one) => one.message);
	const drawn = () => chat.locator(".z-composer-queued-words").allTextContents();
	const [from, onto] = [await chat.locator(".z-composer-queued:has-text('fourth') .z-composer-queued-words").boundingBox(), await chat.locator(".z-composer-queued:has-text('second')").boundingBox()];
	await page.mouse.move(from.x + 20, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(from.x + 24, onto.y + onto.height / 2 + 12, { steps: 4 });
	await page.mouse.move(from.x + 24, onto.y + onto.height / 2, { steps: 4 });
	await chat.locator(".z-composer-queued.z-pulled:has-text('fourth')").waitFor();
	await page.mouse.up();
	await until(async () => (await queued()).join() === "fourth,second,third", 4000, "the core's queue in the new order");
	assert.deepEqual(await drawn(), ["fourth", "second", "third"]);
	assert.equal(await chat.locator(".z-moving").count(), 0);
	await chat.locator(".z-composer-queued:has-text('second') .z-composer-grip").press("ArrowUp");
	await until(async () => (await queued()).join() === "second,fourth,third", 4000, "moved by the keys");
	for (const words of ["fourth", "third"]) await chat.locator(`.z-composer-queued:has-text('${words}') [aria-label='Remove']`).click();
	await until(async () => (await queued()).join() === "second", 4000, "one left");
	// / lists ZimmoCanvas's own commands; Tab takes one, Enter sends it, and its answer shows over the field
	await field.fill("/st");
	await chat.locator(".z-commands .z-menu-item:has-text('/status')").waitFor();
	await field.press("Tab");
	assert.equal(await field.inputValue(), "/status ");
	await field.press("Enter");
	await chat.locator(".z-composer-answer:has-text('Dee is asking')").waitFor();
	assert.match(await chat.locator(".z-composer-answer").textContent(), /1 message waiting/);
	// with nothing written the button that sends stops the agent; that holds the queue, and letting it go runs what waited
	await chat.locator(".z-send.z-send-stop").click();
	await chat.locator(".z-composer-queue-held button:has-text('Let it go')").waitFor();
	await chat.locator(".z-composer-queue-held button").click();
	await until(async () => (await me.call("agent.events", { agent: dee.id })).some((event) => event.kind === "message" && /^You said: second/.test(event.data?.text ?? "")), 8000, "the held message ran");
	await chat.locator(".z-composer-queue").waitFor({ state: "detached" });
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
});

test("3.5 a tool call turns a spinner while it runs, and nothing turns once the agent rests", async () => {
	const sol = await me.call("agent.create", { name: "Sol", runtime: "echo" });
	try {
		await me.call("workspace.update", { set: { composer: { agent: `#agent/${sol.id}`, open: true } } });
		await chat.locator(".z-composer-field[placeholder^='Message Sol,']").waitFor({ timeout: 10_000 });
		// Echo takes three seconds over three steps for a message that starts with slow
		await me.call("agent.send", { agent: sol.id, message: "slow count the seats" });
		await chat.locator(".z-did:has-text('Thinking it over') .z-spinner").waitFor({ timeout: 10_000 });
		// the step before it answered: its own icon is back
		assert.equal(await chat.locator(".z-did:has-text('Reading the message') .z-spinner").count(), 0);
		await until(async () => (await agentNamed("Sol")).status === "idle", 10_000, "Sol at rest");
		await chat.locator(".z-did .z-spinner").waitFor({ state: "detached" });
		assert.equal(await chat.locator(".z-thinking").count(), 0);
	} finally {
		await chat.locator(".z-chat-close").click();
		await chat.waitFor({ state: "hidden" });
		await me.call("agent.remove", { agent: sol.id });
	}
});

test("3.22 a file over 64 MB is asked about before it goes onto the canvas, and one over 2 GB is not sent", async () => {
	const folder = outsideFolder();
	const [large, huge] = [join(folder, "film.bin"), join(folder, "disk.bin")];
	// files of that size with nothing in them: they take no room on this disk
	for (const [file, size] of [[large, 66 * 1024 * 1024], [huge, 3 * 1024 ** 3]]) {
		writeFileSync(file, "");
		truncateSync(file, size);
	}
	const picker = page.locator(".z-desktop-front > input[type=file]");
	const question = page.locator(".z-ask");
	const kept = async () => (await me.call("file.list", { path: "assets/launch-plan" }).catch(() => [])).map((one) => one.name);
	await picker.setInputFiles(large);
	await question.waitFor();
	assert.deepEqual([await question.getAttribute("aria-label"), await question.locator("p").textContent()], ["Upload film.bin?", "It is 66 MB. That takes a while to upload, and as much room in the deck."]);
	// Escape is a no: nothing is sent
	await page.keyboard.press("Escape");
	await question.waitFor({ state: "detached" });
	assert.ok(!(await kept()).includes("film.bin"));
	// a yes sends it, saying how far it is, and it is whole in the deck
	await picker.setInputFiles(large);
	await question.locator("button:text-is('Upload')").click();
	await question.waitFor({ state: "detached" });
	await page.locator(".z-notice-following").waitFor();
	await until(async () => (await kept()).includes("film.bin"), 60_000, "the large file is saved");
	assert.equal((await me.call("file.list", { path: "assets/launch-plan" })).find((one) => one.name === "film.bin").size, 66 * 1024 * 1024);
	// one the deck does not take is said, and never asked about
	await picker.setInputFiles(huge);
	await page.locator(".z-notice:has-text('disk.bin is 3 GB: the largest file the deck takes is 2 GB')").waitFor();
	assert.equal(await question.count(), 0);
	assert.ok(!(await kept()).includes("disk.bin"));
	// the canvas and the deck as they were
	const placed = (await me.call("canvas.read", { canvas: "launch-plan", depth: 1 })).children.find((item) => item.name === "film.bin");
	if (placed) await me.call("canvas.delete", { canvas: "launch-plan", item: placed.id });
	await me.call("file.remove", { url: "#asset/launch-plan/film.bin" });
});

test("3.22 a file attached is sent in parts, says how far it is, and is whole once it is a chip of the message", async () => {
	const ada = await agentNamed("Ada");
	await openChat(ada);
	// three megabytes, each byte its place in the file, so a part lost or out of order would show
	const bytes = Buffer.alloc(3 * 1024 * 1024);
	for (let place = 0; place < bytes.length; place++) bytes[place] = (place * 31 + (place >> 16)) & 255;
	await chatOf(ada.id).locator(".z-composer input[type=file]").setInputFiles({ name: "survey.bin", mimeType: "application/octet-stream", buffer: bytes });
	const chips = chat.locator(".z-composer-about .z-about");
	await chips.filter({ hasText: "survey.bin" }).waitFor();
	// its chip is a progress bar until the core has all of it, then a plain attachment
	await chat.locator(".z-uploading").waitFor({ state: "detached", timeout: 20_000 });
	assert.equal(await chips.filter({ hasText: "survey.bin" }).getAttribute("role"), null);
	// kept under the canvas in front, whichever that is by now
	const folders = (await me.call("file.list", { path: "assets" })).filter((one) => one.folder).map((one) => one.name);
	const lists = await Promise.all(folders.map(async (folder) => ((await me.call("file.list", { path: `assets/${folder}` })).some((one) => one.name === "survey.bin") ? folder : null)));
	const saved = await (await fetch(`${core.address}/assets/${lists.find(Boolean)}/survey.bin`)).arrayBuffer();
	assert.ok(Buffer.from(saved).equals(bytes), "the file the core kept is the file sent");
	await chips.filter({ hasText: "survey.bin" }).locator(".z-chip-x").click();
	await closeChat();
});

test("E.2 a helper works on after the turn as one live row, and the agent goes on by itself when it is done", async () => {
	const hal = await me.call("agent.create", { name: "Hal Helper", runtime: "echo" });
	try {
		await me.call("workspace.update", { set: { composer: { agent: `#agent/${hal.id}`, open: true } } });
		await chat.locator(".z-composer-field[placeholder^='Message Hal Helper,']").waitFor({ timeout: 10_000 });
		await me.call("agent.send", { agent: hal.id, message: "helper Find the colour" });
		// while it works, after its turn ended: a running row, and the agent is free
		const row = chat.locator(".z-helper").first();
		await row.waitFor({ timeout: 10_000 });
		await until(async () => (await me.call("agent.list")).find((one) => one.id === hal.id)?.helpers?.length === 1, 5_000, "a running helper");
		// then it is done, its steps inside, and the agent went on by itself
		await chat.locator(".z-helper .z-did-result:has-text('Done, 2 steps')").waitFor({ timeout: 10_000 });
		await chat.locator(".z-said-note:has-text('Went on by itself: Find the colour finished')").waitFor({ timeout: 10_000 });
		await row.locator(".z-helper-line").click();
		assert.deepEqual(await row.locator(".z-helper-step .z-did-title").allTextContents(), ["Looking it up", "Writing it down"]);
		assert.equal((await me.call("agent.list")).find((one) => one.id === hal.id)?.helpers?.length ?? 0, 0);
	} finally {
		// the chat of an agent that is gone closes
		await me.call("agent.remove", { agent: hal.id }).catch(() => undefined);
		await chat.waitFor({ state: "hidden" });
	}
});

test("3.21 a personal assistant routes a task whole to the agent named: its card waits for you, you send it, and it says where the task is", async () => {
	const ada = await me.call("agent.create", { name: "Ada Route", runtime: "echo" });
	const pip = await me.call("agent.create", { name: "Pip", runtime: "echo", assistant: { send: "ask" } });
	assert.deepEqual(pip.assistant, { send: "ask", answers: true });
	try {
	await me.call("workspace.update", { set: { composer: { agent: `#agent/${pip.id}`, open: true } } });
	// the chat talks to Pip before anything is typed
	const field = chat.locator(".z-composer-field[placeholder^='Message Pip,']");
	await field.waitFor({ timeout: 10_000 });
	await field.fill("route Fix the handout typo to Ada Route");
	await field.press("Enter");
	const said = async () => (await me.call("agent.events", { agent: pip.id })).filter((event) => event.kind === "message" || event.kind === "plan");
	await until(async () => (await said()).some((event) => event.kind === "plan"), 10_000, "Pip's plan").catch(async (error) => assert.fail(`${error.message}: ${JSON.stringify(await said())}`));
	// the routing card, in Pip's conversation: one task, the agent chosen, how it goes
	const card = chat.locator(".z-plan");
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
	assert.deepEqual(await me.call("progress.read", { agent: ada.id }), [], "no task until something is told of it");
	const task = await me.call("progress.update", { agent: ada.id, changes: [{ setTitle: "The handout's typo" }] });
	assert.equal(task.from.kind, "assistant");
	// what came back reaches Pip as news of the work, shown apart from Pip's own words
	await chat.locator(".z-said-relayed .z-said-from:has-text('News of the work')").first().waitFor({ timeout: 10_000 });
	} finally {
		await me.call("agent.remove", { agent: pip.id });
		await me.call("agent.remove", { agent: ada.id });
		await chat.waitFor({ state: "hidden" });
	}
});

test("3.20 the bell counts what needs you, its agent's face says it or a banner brings it, the center answers it in place, and a finished task takes you to its report", async () => {
	await closeWindows();
	await closeChat();
	const bo = (await me.call("agent.list")).find((agent) => agent.name === "Bo");
	const waitingAsks = async () => (await me.call("notify.list", { state: "waiting" })).filter((n) => n.kind === "ask");
	await page.mouse.move(640, 400);
	await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
	await me.call("agent.send", { agent: bo.id, message: "ask me about the hero" });
	await until(async () => (await waitingAsks()).length === 1, 8000, "the question in the center");
	// its own face says it, once, and no banner comes in over it; the bell counts it
	await layer().locator(".l-peek .l-say:has-text('Shall I say it back?')").waitFor({ timeout: 8000 });
	assert.equal(await page.locator(".z-nc-banner").count(), 0);
	assert.equal((await page.textContent(".z-nc-count")).trim(), "1");
	await layer().locator(".l-peek .l-say").waitFor({ state: "detached", timeout: 8000 });
	await faceOf(bo.id).hover();
	await layer().locator(".l-peek .z-peek-answers button:has-text('No')").click();
	await until(async () => (await waitingAsks()).length === 0 && (await agentNamed("Bo")).status === "idle", 10_000, "answered from the face");
	// with the faces tucked away no face can say it: a banner brings it, with its answers
	await page.mouse.move(640, 400);
	await me.call("state.set", { url: "#app/agents", key: "tucked", value: true });
	await layer().locator(".l-bar .l-tucked").waitFor();
	await me.call("agent.send", { agent: bo.id, message: "ask me about the hero" });
	await page.waitForSelector(".z-nc-banner .z-nc-title:has-text('Shall I say it back?')", { timeout: 8000 });
	await me.call("state.set", { url: "#app/agents", key: "tucked", value: false });
	await until(async () => (await page.locator(".z-nc-count").count()) === 1, 4000, "counted on the bell");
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
	// the turn over, the first report on it makes it a finished task: under Done, and pressing it opens the report in Progress
	await until(async () => (await agentNamed("Bo")).work.status === "done", 8000, "the work over");
	assert.ok(!(await me.call("notify.list", {})).some((n) => n.kind === "done" && /ask me about the hero/.test(n.title)), "no notice of what is no task");
	await me.call("progress.update", { agent: bo.id, changes: [{ setTitle: "The hero question" }, { setFinding: "Said it back, in one go" }, { addStep: { title: "Said it back", status: "done", picture: { kind: "checks", passed: 3, runs: 3 } } }] });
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

test("3.6 faces: dragged to another place and kept there, put back in the row from its menu, tucked away and shown again, and the bar opens Progress", async () => {
	await closeWindows();
	await closeChat();
	const bo = await agentNamed("Bo");
	const face = faceOf(bo.id);
	const placed = async () => (await me.call("state.read", { url: "#app/agents" })).places?.[bo.id];
	const atRest = () => face.evaluate((element) => !element.hasAttribute("data-moving") && element.getAnimations().every((playing) => playing.playState !== "running"));
	await until(atRest, 3000, "the face at rest in the row");
	const dot = await face.boundingBox();
	// dragged, the face stays where it is let go, and the press that ends the drag opens nothing
	await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
	await page.mouse.down();
	await page.mouse.move(dot.x + dot.width / 2 - 140, dot.y + dot.height / 2 + 160, { steps: 8 });
	await page.mouse.up();
	await until(async () => (await placed())?.top > 100, 4000, "the face's place kept in the app's state");
	await until(atRest, 3000, "the face at rest where it was dropped");
	const moved = await face.boundingBox();
	assert.ok(Math.abs(moved.x - (dot.x - 140)) < 12 && Math.abs(moved.y - (dot.y + 160)) < 12, "the face is where it was dropped");
	assert.ok(await chat.isHidden(), "a drag is not a press");
	// its menu, on the right button: the ways into its chat, its task and its settings, and back to the row
	await face.click({ button: "right" });
	const menu = layer().locator(".l-menu .z-menu");
	assert.deepEqual(await menu.locator(".z-menu-item").allTextContents(), ["Chat", "Task progress", "Open in Progress", "Agent settings", "Reset position"]);
	await menu.locator(".z-menu-item:has-text('Reset position')").click();
	await until(async () => (await placed()) === undefined, 4000, "the place forgotten");
	await until(async () => Math.abs((await face.boundingBox()).x - dot.x) < 2, 3000, "the face back in the row");
	// the menu's second way opens the chat on its task
	await face.click({ button: "right" });
	await menu.locator(".z-menu-item:has-text('Task progress')").click();
	await chat.locator(".z-chat-tab[aria-selected='true']:has-text('Progress')").waitFor();
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
	// tucked away: every face goes, a chip with their count stays, and a press on it brings them back
	// the plus stretches open under the pointer: Progress, Find and Tuck slide out of it
	await layer().locator(".l-bar .l-plus").hover();
	await layer().locator(".l-bar .l-tuck").click();
	await layer().locator(".l-bar .l-tucked").waitFor();
	assert.equal(await layer().locator(".l-face").count(), 0);
	assert.equal((await me.call("state.read", { url: "#app/agents" })).tucked, true);
	await layer().locator(".l-bar .l-tucked").click();
	await face.waitFor();
	// the bar's first button opens the Progress app on every task
	await layer().locator(".l-bar .l-plus").hover();
	await layer().locator(".l-bar .l-progress").click();
	await page.waitForSelector(".z-window[data-url='#app/progress']", { timeout: 15_000 });
	await closeWindows();
});

test("3.5 the chat is moved by its top, sized by its edges, and minimized to the tray beside the windows, and comes back as it was left", async () => {
	await closeWindows();
	await closeChat();
	const [ada, bo] = [await agentNamed("Ada"), await agentNamed("Bo")];
	const left = async () => (await me.call("state.read", { url: "#app/agents" })).chats ?? {};
	const near = (now, then, by = 3) => ["x", "y", "width", "height"].every((key) => Math.abs(now[key] - then[key]) <= by);
	const stands = (then, why) => until(async () => near(await chat.boundingBox(), then), 3000, why);
	const pull = async (x, y, dx, dy) => {
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + dx, y + dy, { steps: 8 });
		await page.mouse.up();
	};
	await openChat(bo);
	await until(async () => (await chat.boundingBox()).width === 420, 3000, "the chat at its own size");
	const home = await chat.boundingBox();
	// by its name it is moved, and it stays where it is let go: as far down as it fits above the page's own controls
	await pull(home.x + 150, home.y + 24, -380, 200);
	const moved = { ...home, x: home.x - 380, y: 800 - 64 - home.height };
	await stands(moved, "the chat where it was let go");
	// its lower left corner makes it wider and shorter; the corner across stays
	await pull(moved.x + 3, moved.y + moved.height - 3, -80, -120);
	const sized = { x: moved.x - 80, y: moved.y, width: moved.width + 80, height: moved.height - 120 };
	await stands(sized, "the chat wider and shorter");
	await until(async () => (await left())[bo.id]?.width === sized.width, 3000, "its size kept in the app's state");
	// its menu is whole, however far from the screen's edge the chat stands
	await chat.locator(".z-chat-more").click();
	const [menu, whole] = [await chat.locator(".z-chat-head .z-menu").boundingBox(), await chat.boundingBox()];
	assert.ok(menu.x >= whole.x && menu.x + menu.width <= whole.x + whole.width, "the menu inside the chat");
	await page.keyboard.press("Escape");
	// minimized it goes to the tray, as a window does, and its face stays in the row
	await chat.locator(".z-composer-field").fill("half a thought");
	await chat.locator(".z-chat-minimize").click();
	await chat.waitFor({ state: "hidden" });
	const inTray = (agent) => page.locator(`.z-minimized .z-minimized-one[data-agent='${agent.id}']`);
	await inTray(bo).waitFor();
	assert.equal((await inTray(bo).textContent()).trim().endsWith("Bo"), true, "the chat in the tray by its agent's name");
	assert.ok(await faceOf(bo.id).isVisible());
	// another chat opens meanwhile, beside its own face, as large as the last one was made; minimized too, both wait beside a window
	await openChat(ada);
	await until(async () => { const now = await chat.boundingBox(); return now.width === sized.width && now.height === sized.height && now.x > sized.x + 100; }, 3000, "the other chat beside its own face");
	await chat.locator(".z-chat-minimize").click();
	await inTray(ada).waitFor();
	const { window } = await me.call("window.open", { url: "#app/settings" });
	await me.call("window.mode", { window, mode: "minimized" });
	await until(async () => (await page.locator(".z-minimized-one").count()) === 3, 5000, "two chats and a window in the tray");
	await closeWindows();
	// a press on it brings it back as it was, with what was typed
	await inTray(bo).click();
	await chat.locator(".z-chat-who strong:text-is('Bo')").waitFor();
	await stands(sized, "the chat back where it was");
	assert.equal(await chat.locator(".z-composer-field").inputValue(), "half a thought");
	await inTray(bo).waitFor({ state: "detached" });
	const asLeft = JSON.stringify({ open: true, agent: `#agent/${bo.id}`, shown: [`#agent/${bo.id}`], minimized: [`#agent/${ada.id}`] });
	await until(async () => { const { open, agent, shown, minimized } = (await me.call("workspace.read")).composer; return JSON.stringify({ open, agent, shown, minimized }) === asLeft; }, 4000, "the workspace saying which chats are open and which are in the tray");
	// the tray is the same after the page is loaded again, and a press on the agent's face opens its chat from there too
	await page.reload();
	await inTray(ada).waitFor({ timeout: 15_000 });
	await faceOf(ada.id).click();
	await chat.locator(".z-chat-who strong:text-is('Ada')").waitFor();
	await inTray(ada).waitFor({ state: "detached" });
	assert.equal(await page.locator(".z-minimized-one").count(), 0);
	// back beside its face, at its first size
	await chat.locator(".z-chat-more").click();
	await chat.locator(".z-chat-head .z-menu-item:has-text('Reset position')").click();
	await until(async () => (await left())[ada.id] === undefined, 3000, "nothing kept of its place or size");
	const face = await faceOf(ada.id).boundingBox();
	await until(async () => { const now = await chat.boundingBox(); return now?.width === 420 && now.x + now.width < face.x && face.x - now.x - now.width < 30; }, 3000, "the chat beside its face");
	await closeChat();
});

test("3.5 several agents' chats are open at once, each a window of its own beside the others, and they are there again after a reload", async () => {
	await closeChat();
	const [ada, bo] = [await agentNamed("Ada"), await agentNamed("Bo")];
	const shown = async () => (await me.call("workspace.read")).composer;
	const inFront = (agent) => layer().locator(`.l-chat[data-front][data-agent='${agent.id}']`).waitFor();
	// Bo's was moved by the check before
	await openChat(bo);
	await chat.locator(".z-chat-more").click();
	await chat.locator(".z-chat-head .z-menu-item:has-text('Reset position')").click();
	await closeChat();
	await faceOf(ada.id).click();
	await chatOf(ada.id).locator(".z-composer-field").fill("a word for Ada");
	await until(async () => (await chatOf(ada.id).boundingBox()).width === 420, 3000, "Ada's chat at its own size");
	const adas = await chatOf(ada.id).boundingBox();
	// the second opens clear of the first, which stays where it is with what was typed in it
	await faceOf(bo.id).click();
	await inFront(bo);
	await until(async () => { const now = await chatOf(bo.id).boundingBox(); return now.x + now.width <= adas.x; }, 3000, "Bo's chat to the left of Ada's");
	assert.equal(await chatOf(ada.id).locator(".z-composer-field").inputValue(), "a word for Ada");
	assert.equal((await chatOf(ada.id).boundingBox()).x, adas.x, "Ada's chat has not moved");
	await until(async () => (await shown()).shown.length === 2, 3000, "the workspace holds both");
	assert.deepEqual((await shown()).shown, [`#agent/${ada.id}`, `#agent/${bo.id}`]);
	// each speaks to its own agent
	await chatOf(bo.id).locator(".z-composer-field").fill("for Bo alone");
	await chatOf(bo.id).locator(".z-composer-field").press("Enter");
	await chatOf(bo.id).locator(".z-said-mine:has-text('for Bo alone')").first().waitFor({ timeout: 10_000 });
	assert.equal(await chatOf(ada.id).locator(".z-said-mine:has-text('for Bo alone')").count(), 0);
	// a press in one, or on its agent's face, brings it to the front; the rest stay open
	await chatOf(ada.id).locator(".z-composer-field").click();
	await inFront(ada);
	await until(async () => (await shown()).agent === `#agent/${ada.id}`, 3000, "Ada is the one spoken to last");
	await faceOf(bo.id).click();
	await inFront(bo);
	assert.equal(await layer().locator(".l-chat").count(), 2);
	// a link to an agent adds its chat and closes none, though it names only the one
	const cleo = await me.call("agent.create", { name: "Cleo", runtime: "echo" });
	await faceOf(cleo.id).waitFor();
	await me.call("workspace.update", { set: { composer: { agent: `#agent/${cleo.id}`, open: true } } });
	await inFront(cleo);
	assert.equal(await layer().locator(".l-chat").count(), 3);
	await until(async () => (await shown()).shown.length === 3, 3000, "the three of them in the workspace");
	// after a reload they are all there, the same one in front
	await page.reload();
	await inFront(cleo);
	assert.equal(await layer().locator(".l-chat").count(), 3);
	// Escape puts away the one in front, then the next; an agent that is gone takes its own chat with it
	await me.call("agent.remove", { agent: cleo.id });
	await chatOf(cleo.id).waitFor({ state: "detached" });
	assert.equal(await layer().locator(".l-chat").count(), 2);
	await chat.locator(".z-composer-field").click();
	await page.keyboard.press("Escape");
	await until(async () => (await layer().locator(".l-chat").count()) === 1, 3000, "one put away");
	// the keys are in the next one's field, so the same key puts that away too
	await page.keyboard.press("Escape");
	await until(async () => { const now = await shown(); return now.open === false && now.shown.length === 0; }, 3000, "none open in the workspace");
});

test("3.7 a report shows the work: the card a step made, with nobody describing it, in Progress and in the agent's chat", async () => {
	const bo = await agentNamed("Bo");
	// the picture an agent takes of a card is kept, and is how the card looked then
	const taken = await me.call("picture.get", { url: "#card/seats", width: 512, wait: true });
	assert.match(taken.url, /^\/pictures\//);
	const picture = { kind: "item", url: "#card/seats", still: taken.url, title: "Seats card" };
	const task = await me.call("progress.update", {
		agent: bo.id,
		new: true,
		changes: [{ setTitle: "Seats at a glance" }, { setFinding: "Every seat fits on one card" }, { addStep: { title: "Drew the seats", status: "done", result: "All of them on one card", picture } }, { addStep: { title: "Thought about the price", status: "done" } }, { setPicture: { picture } }, { setStatus: "done" }],
	});
	await me.call("state.set", { url: "#app/progress", key: "task", value: task.id });
	await me.call("window.open", { url: "#app/progress" });
	const app = page.frameLocator(".z-window[data-url='#app/progress'] iframe");
	await app.locator(".p-title:has-text('Seats at a glance')").waitFor({ timeout: 15_000 });
	const drawn = (image) => image.evaluate((element) => element.complete && element.naturalWidth > 0);
	const hero = app.locator(".p-pic-big .p-thing img");
	await until(() => drawn(hero), 8000, "the task's picture is drawn");
	await until(() => drawn(app.locator(".p-step .p-thing img")), 8000, "the step's picture is drawn");
	assert.equal(await app.locator(".p-step").count(), 2);
	assert.equal(await app.locator(".p-step-plain").count(), 1, "a step with nothing to show is its words");
	// longer than a glance is refused, with what to do instead
	await assert.rejects(me.call("progress.update", { task: task.id, changes: [{ setStep: { id: 1, result: "word ".repeat(60) } }] }), /show the rest in its picture/);
	await closeWindows();
	// the same pictures in the chat's Progress tab
	await openChat(bo);
	await chat.locator(".z-chat-tab:has-text('Progress')").click();
	await chat.locator(".z-story-title:has-text('Seats at a glance')").waitFor();
	await until(() => drawn(chat.locator(".z-story-step .p-thing img").first()), 8000, "the step's picture in the chat");
	await chat.locator(".z-chat-tab:text-is('Chat')").click();
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
	await me.call("state.delete", { url: "#app/progress", key: "task" });
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});

test("3.10 a new agent needs only its runtime: the plus asks, makes it and opens its chat, where model, thinking and account are changed", async () => {
	await closeWindows();
	const before = (await me.call("agent.list")).map((one) => one.id);
	const menu = layer().locator(".l-runtimes");
	// Escape puts the question away and makes nothing
	await layer().locator(".l-bar .l-plus").click();
	await menu.waitFor();
	await page.keyboard.press("Escape");
	await menu.waitFor({ state: "detached" });
	assert.equal((await me.call("agent.list")).length, before.length);
	await layer().locator(".l-bar .l-plus").click();
	await menu.locator('[data-runtime="echo"]').click();
	await chat.locator(".z-composer-field").waitFor();
	const made = (await me.call("agent.list")).find((one) => !before.includes(one.id));
	assert.deepEqual([made.name, made.runtime, made.namesItself], ["Echo", "echo", true]);
	assert.equal(await chat.locator(".z-chat-who strong").textContent(), "Echo");
	assert.ok(await faceOf(made.id).isVisible(), "its face is in the row");
	assert.equal(await page.locator(".z-window").count(), 0, "the Agents app stays closed");
	// the keys are in its field at once
	await page.keyboard.type("hello new one");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said-words:has-text('You said: hello new one')").waitFor({ timeout: 10_000 });
	// at its first turn it gave itself a name and a face of its own, which its chat and its face now show
	const own = await until(async () => {
		const now = (await me.call("agent.list")).find((one) => one.id === made.id);
		return now.name !== "Echo" && now.face.emoji ? now : null;
	}, 4000, "it named itself");
	assert.equal(own.namesItself, undefined, "it is asked once");
	assert.ok(!(await me.call("agent.list")).some((one) => one.id !== made.id && one.name === own.name), "a name no other agent has");
	await chat.locator(`.z-chat-who strong:text-is('${own.name}')`).waitFor();
	assert.equal((await faceOf(made.id).locator(".z-face").textContent()).trim(), own.face.emoji);
	// and keeps them: the next turn changes nothing
	await page.keyboard.type("hello again");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said-words:has-text('You said: hello again')").waitFor({ timeout: 10_000 });
	assert.equal((await me.call("agent.list")).find((one) => one.id === made.id).name, own.name);

	// with a second account to choose, the composer's picker has it beside the rest, and stays open
	const key = await me.call("account.add", { title: "Work key", runtime: "echo", key: "k-1" });
	await closeChat();
	await faceOf(made.id).click();
	await chat.locator(".z-model-chip").click();
	const accounts = chat.locator('.z-model-menu [aria-label="Account"]');
	assert.equal(await accounts.locator('[aria-checked="true"]').textContent(), "Server's Echo login");
	await accounts.locator('.z-menu-item:has-text("Work key")').click();
	await until(async () => (await me.call("agent.list")).find((one) => one.id === made.id).account === key.id, 4000, "the other account pays");
	await accounts.locator('[aria-checked="true"]:has-text("Work key")').waitFor();
	// the chat's own menu has the accounts too
	await page.keyboard.press("Escape");
	const headMenu = chat.locator(".z-chat-head .z-menu");
	const choose = async (name) => {
		await chat.locator(".z-chat-more").click();
		await headMenu.locator(`[role="menuitemradio"]:has-text("${name}")`).waitFor();
		await headMenu.locator(`[role="menuitemradio"]:has-text("${name}")`).click();
	};
	await choose("Server's Echo login");
	await until(async () => !(await me.call("agent.list")).find((one) => one.id === made.id).account, 4000, "the server's login pays");
	await choose("Work key");
	await until(async () => (await me.call("agent.list")).find((one) => one.id === made.id).account === key.id, 4000, "the other account pays again");
	await closeChat();

	// the launcher asks the same question in the same place; the next one is paid as the last, and
	// called after the runtime for now: the first gave that name up, and one kept would number this one (model.test.ts)
	await page.keyboard.press("ControlOrMeta+k");
	await page.waitForSelector(".z-launcher");
	await page.keyboard.type("new agent");
	await page.locator(".z-launcher :text-is('New agent')").first().click();
	await menu.locator('[data-runtime="echo"]').waitFor();
	await menu.locator('[data-runtime="echo"]').click();
	await chat.locator(".z-chat-who strong:text-is('Echo')").waitFor();
	const second = (await me.call("agent.list")).find((one) => one.name === "Echo");
	assert.equal(second.permission, "auto", "it goes on without asking for each step");
	assert.equal(second.account, key.id);
	await closeChat();
	for (const one of [made, second]) await me.call("agent.remove", { agent: one.id });
	await me.call("account.remove", { account: key.id });
});
