// The agents over the canvas, their chats, the bell and the reports of their work (spec 3.5 to 3.7, 3.11,
// 3.20 to 3.22, D.16, E.2), in this machine's Chrome against the real core and the built page.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "./lib.mjs";
import { agentNamed, browser, chat, chatOf, closeChat, closeWindows, editOff, editOn, faceOf, layer, me, onScreen, openChat, page, startScreens, stopScreens } from "./screens.mjs";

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
	assert.equal((await me.call("workspace.read")).composer.agent, `#agent/${ada.id}`, "the workspace says which chat is open");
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

test("3.5 the chat's composer: what a message is about is left out and another thing added, and what the work made is listed", async () => {
	const bo = await me.call("agent.create", { name: "Bo", runtime: "echo", face: { color: "#7c5cf5" } });
	await faceOf(bo.id).click();
	await chat.locator(".z-composer-field").waitFor();
	assert.equal(await chat.locator(".z-chat-who strong").textContent(), "Bo");
	assert.equal(await chat.locator(".z-about").count(), 1);
	assert.match(await chat.locator(".z-about").textContent(), /Launch plan/);
	await chat.locator(".z-about .z-chip-x").click();
	await chat.locator(".z-about").waitFor({ state: "detached" });
	// the plus finds anything in the deck by its name, in the chat itself
	await chat.locator(".z-about-add").click();
	await chat.locator(".z-find-field").fill("seats");
	await chat.locator(".z-find .z-menu-item").first().waitFor();
	await chat.locator(".z-find .z-menu-item", { hasText: /^Seats(?! card)/ }).first().click();
	await chat.locator(".z-about:has-text('Seats')").waitFor();
	await chat.locator(".z-composer-field").click();
	await page.keyboard.type("hello Bo");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said:not(.z-said-mine) .z-said-words:has-text('You said: hello Bo')").waitFor({ timeout: 10_000 });
	await chat.locator(".z-said:not(.z-said-mine) .z-said-words:has-text('It was about #card/seats')").waitFor();
	// what the work made: a card, an item of a canvas, and three pictures of one folder
	const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
	const { children } = await me.call("canvas.read", { canvas: "launch-plan" });
	const title = children.find((item) => item.name === "Title").id;
	for (const name of ["one", "two", "three"]) await me.call("asset.put", { project: "shots", name: `${name}.png`, base64: pixel });
	await me.call("progress.update", { agent: bo.id, changes: [{ addMade: { url: "#card/seats", title: "Seats card" } }, { addMade: { url: `#item/launch-plan/${title}` } }, ...["one", "two", "three"].map((name) => ({ addMade: { url: `#asset/shots/${name}.png` } }))] });
	// its task step by step is the chat's other tab, with the way into the Progress app
	await chat.locator(".z-chat-tab:has-text('Progress')").click();
	await chat.locator(".z-chat-story .z-story-title").waitFor();
	assert.ok(await chat.locator(".z-chat-progress").isVisible(), "Open in Progress");
	// what the work made is listed there, each with what it is, and each opens: a card its window, an item is flown
	// to, a picture is shown over the desktop, the pictures of one folder are one row
	const thing = (words) => chat.locator(`.z-chat-story .z-thing:has-text('${words}')`);
	assert.match(await thing("Card").textContent(), /Seats/);
	await thing("Card").click();
	await page.waitForSelector(".z-window[data-url='#card/seats']");
	await closeWindows();
	const before = await onScreen(0, 0);
	await thing("Text on Launch plan").click();
	await until(async () => { const now = await onScreen(0, 0); return Math.abs(now.x - before.x) + Math.abs(now.y - before.y) > 20; }, 4000, "the camera flown to the item");
	await thing("3 pictures").click();
	await chat.locator(".z-chat-story .z-thing-tile").nth(1).click();
	await page.waitForSelector(".z-look img");
	assert.equal(await page.locator(".z-look h2").textContent(), "two.png");
	await page.keyboard.press("Escape");
	await page.waitForSelector(".z-look", { state: "detached" });
	await chat.locator(".z-chat-tab:text-is('Chat')").click();
	await chat.locator(".z-conversation").waitFor();
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
});

test("3.6 an agent's face says how it is: a line while it works, its words at once under the pointer and its peek on resting there, and a dot until what it finished is read", async () => {
	const bo = await agentNamed("Bo");
	const face = faceOf(bo.id);
	// reading the chat (the check before) took the mark of a finished task away
	await layer().locator(`.l-face[data-agent='${bo.id}'][data-state='none']`).waitFor();
	await me.call("agent.send", { agent: bo.id, message: "slow, take your time" });
	await layer().locator(`.l-face[data-agent='${bo.id}']:is([data-state='working'], [data-state='planning'])`).waitFor();
	assert.match(await layer().locator(".l-bar .l-progress").getAttribute("title"), /1 at work/);
	// the pointer on the face says at once who it is and what it does; resting there shows the whole peek, without opening anything
	await face.hover();
	await layer().locator(".l-peek .l-say b:text-is('Bo')").waitFor();
	const peek = layer().locator(".l-peek .z-peek");
	await peek.locator(".z-peek-head strong:text-is('Bo')").waitFor();
	await peek.locator(".z-peek-now:has-text('Writing it back')").waitFor({ timeout: 10_000 });
	assert.ok(await chat.isHidden(), "a peek opens no chat");
	// the work over: the face is marked finished until its chat is opened
	await layer().locator(`.l-face[data-agent='${bo.id}'][data-state='finished']`).waitFor({ timeout: 10_000 });
	await layer().locator(".l-bar .l-progress[title='Progress: every task']").waitFor({ state: "attached" });
	// nothing was told of it, so it is no task in Progress; its peek still says what it was asked
	assert.ok(!(await me.call("progress.read", {})).some((task) => task.task === "slow, take your time"), "only a report makes a task");
	await peek.locator(".z-peek-task:has-text('slow, take your time')").waitFor();
	assert.equal(await peek.locator(".z-peek-progress").count(), 0);
	// its dot sits on the face's rim and is whole: the layer is solid to the dot's own edge (D.16)
	await until(
		async () => {
			const mark = await face.locator(".z-agent-mark").boundingBox();
			const [x, y, r] = [mark.x + mark.width / 2, mark.y + mark.height / 2, mark.width / 2];
			return await page.evaluate((points) => points.every(([px, py]) => document.elementFromPoint(px, py)?.closest(".z-layer")), [0, 45, 90, 135, 180, 225, 270, 315].map((turn) => [x + r * Math.cos((turn * Math.PI) / 180), y + r * Math.sin((turn * Math.PI) / 180)]));
		},
		3000,
		"the whole dot inside the layer's solid part",
	);
	// the peek leaves a moment after the pointer does
	await page.mouse.move(400, 500);
	await peek.waitFor({ state: "detached" });
	await face.click();
	await layer().locator(`.l-face[data-agent='${bo.id}'][data-state='none']`).waitFor();
	// the chat's line says the same while it works, with Stop on it
	await chat.locator(".z-composer-field").fill("slow, once again");
	await chat.locator(".z-composer-field").press("Enter");
	await chat.locator(".z-chat-line:has-text('Thinking it over')").waitFor();
	assert.ok(await chat.locator(".z-chat-stop").isVisible());
	await chat.locator(".z-chat-line:has-text('Writing it back')").waitFor({ timeout: 10_000 });
	await until(async () => (await agentNamed("Bo")).status === "idle", 10_000, "Bo at rest again");
	await chat.locator(".z-chat-stop").waitFor({ state: "detached" });
	await page.keyboard.press("Escape");
	await chat.waitFor({ state: "hidden" });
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
	await layer().locator(".l-menu .z-menu-item:has-text('No longer keep on screen')").click();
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

test("3.5 what is said is drawn as markdown, and nothing in it runs", async () => {
	const bo = await agentNamed("Bo");
	await openChat(bo);
	await chat.locator(".z-composer-field").fill("## Seats\n\nWe have **twelve**, see [the plan](#canvas/launch-plan).\n\n| Plan | Seats |\n|---|--:|\n| Team | 12 |\n\n```ts\nconst a = 1;\n```\n\n<img src=x onerror=\"window.ran=1\">");
	await chat.locator(".z-composer-field").press("Enter");
	const said = chat.locator(".z-said:not(.z-said-mine)").last();
	await said.locator("table td:text-is('12')").waitFor({ timeout: 10_000 });
	assert.equal(await said.locator("strong").textContent(), "twelve");
	assert.equal(await said.locator(".z-md-code code").textContent(), "const a = 1;");
	assert.equal(await said.locator("a.z-link").first().getAttribute("href"), "#canvas/launch-plan");
	assert.equal(await said.locator("img").count(), 0, "HTML in a message is words");
	assert.ok((await said.textContent()).includes("<img src=x"));
	assert.equal(await chat.locator(".z-said-mine").last().locator("h4").textContent(), "Seats", "the person's own words too");
	await until(async () => (await agentNamed("Bo")).status === "idle", 10_000, "Bo at rest again");
	// the row of what a message is about: every tag one height, and the plus round
	const tags = await chat.locator(".z-composer-about > .z-chip").evaluateAll((all) => all.map((one) => [Math.round(one.getBoundingClientRect().width), Math.round(one.getBoundingClientRect().height)]));
	assert.deepEqual([...new Set(tags.map(([, height]) => height))], [26]);
	assert.deepEqual(tags.at(-1), [26, 26]);
	await page.keyboard.press("Escape");
	await chat.waitFor({ state: "hidden" });
});

test("D.16 the layer over the canvas: pressed through where it is not solid, the keys that work from anywhere still do, and its switch in Settings takes it away", async () => {
	await closeWindows();
	await closeChat();
	const bo = await agentNamed("Bo");
	await editOn();
	// the layer is cut to its solid boxes: a press beside them reaches the canvas, here selecting the heading
	assert.match(await page.locator(".z-layer[data-app='agents']").evaluate((host) => host.style.clipPath), /^path\(/);
	await openChat(bo);
	const card = await page.locator(".z-stage-hosts .zimmo-host").first().boundingBox();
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

test("3.5 and 3.6 an update about an agent changes words in place: the open chat and the faces stay as they are", async () => {
	const bo = await agentNamed("Bo");
	await openChat(bo);
	await chat.locator(".z-conversation .z-said").first().waitFor();
	// a mark on the open conversation and on the face: taken off the page and put back, either would lose it
	await chat.locator(".z-conversation").evaluate((element) => (element.dataset.kept = "yes"));
	await faceOf(bo.id).evaluate((element) => (element.dataset.kept = "yes"));
	const kept = async () => [await chat.locator(".z-conversation").getAttribute("data-kept"), await faceOf(bo.id).getAttribute("data-kept")];
	// the narrator's way: the agent's story is told step by step, and the agent itself is changed
	for (let step = 1; step <= 4; step += 1) {
		await me.call("progress.update", { agent: bo.id, changes: [{ addStep: { id: 100 + step, title: `Told step ${step}`, status: "done" } }] });
		await page.waitForTimeout(150);
	}
	await me.call("agent.update", { agent: bo.id, set: { brief: "Says things back" } });
	await page.waitForTimeout(300);
	assert.deepEqual(await kept(), ["yes", "yes"], "nothing was taken off the page and put back");
	// a turn of work: its lines arrive in the open conversation, which stays
	const written = () => chat.locator(".z-did-title:has-text('Writing it back')").count();
	const before = await written();
	await me.call("agent.send", { agent: bo.id, message: "slow, once more" });
	await until(async () => (await written()) > before, 10_000, "the turn's lines in the open conversation");
	await until(async () => (await agentNamed("Bo")).status === "idle", 10_000, "Bo at rest again");
	await page.waitForTimeout(400);
	assert.deepEqual(await kept(), ["yes", "yes"], "the chat and the face stayed through the turn");
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
});

test("3.6 an agent's question is answered from its peek", async () => {
	await closeChat();
	const bo = await agentNamed("Bo");
	await page.mouse.move(400, 500);
	await me.call("agent.send", { agent: bo.id, message: "ask me first" });
	await layer().locator(`.l-face[data-agent='${bo.id}'][data-state='asking']`).waitFor({ timeout: 10_000 });
	await faceOf(bo.id).hover();
	const peek = layer().locator(".l-peek .z-peek");
	await peek.locator(".z-peek-question:has-text('Shall I say it back')").waitFor();
	await peek.locator(".z-peek-answers button:has-text('Yes')").click();
	await until(async () => (await me.call("agent.events", { agent: bo.id })).some((event) => event.kind === "message" && /You said: ask me first/.test(event.data?.text ?? "")), 8000, "the agent went on after the answer");
	await until(async () => (await agentNamed("Bo")).status === "idle", 8000, "the agent idle again");
	await layer().locator(`.l-face[data-agent='${bo.id}'][data-state='finished']`).waitFor();
	await page.mouse.move(400, 500);
	await peek.waitFor({ state: "detached" });
});

test("3.6 an agent at work on the canvas in front stands beside what it changes, and floats home when it is done", async () => {
	await closeChat();
	const bo = await agentNamed("Bo");
	const face = faceOf(bo.id);
	await page.mouse.move(400, 500);
	const home = await face.boundingBox();
	// Echo, told to draw, puts a note at the canvas's left through the deck's own tools
	await me.call("agent.send", { agent: bo.id, message: "draw Here", subject: "#canvas/launch-plan" });
	await until(async () => (await face.boundingBox()).x < home.x - 200, 8000, "the face beside the note it drew");
	await until(async () => Math.abs((await face.boundingBox()).x - home.x) < 2, 15_000, "the face home again");
	await until(async () => (await agentNamed("Bo")).status === "idle", 8000, "Bo at rest");
	// the canvas as it was
	const drawn = (await me.call("canvas.read", { canvas: "launch-plan" })).children.find((item) => item.name === "Echo's note");
	assert.ok(drawn, "the note it drew is on the canvas");
	await me.call("canvas.delete", { canvas: "launch-plan", item: drawn.id });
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
	// / lists ZimmoCanvas's own commands; Tab takes one, Enter sends it, and its answer shows over the field
	await field.fill("/st");
	await chat.locator(".z-commands .z-menu-item:has-text('/status')").waitFor();
	await field.press("Tab");
	assert.equal(await field.inputValue(), "/status ");
	await field.press("Enter");
	await chat.locator(".z-composer-answer:has-text('Dee is asking')").waitFor();
	assert.match(await chat.locator(".z-composer-answer").textContent(), /1 message waiting/);
	// Stop, on the chat's line, holds the queue; letting it go runs what waited
	await chat.locator(".z-chat-stop").click();
	await chat.locator(".z-composer-queue-held button:has-text('Let it go')").waitFor();
	await chat.locator(".z-composer-queue-held button").click();
	await until(async () => (await me.call("agent.events", { agent: dee.id })).some((event) => event.kind === "message" && /^You said: second/.test(event.data?.text ?? "")), 8000, "the held message ran");
	await chat.locator(".z-composer-queue").waitFor({ state: "detached" });
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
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
	assert.deepEqual(await menu.locator(".z-menu-item").allTextContents(), ["Chat", "Its task, step by step", "Open in Progress", "Agent settings", "Put back in the row"]);
	await menu.locator(".z-menu-item:has-text('Put back in the row')").click();
	await until(async () => (await placed()) === undefined, 4000, "the place forgotten");
	await until(async () => Math.abs((await face.boundingBox()).x - dot.x) < 2, 3000, "the face back in the row");
	// the menu's second way opens the chat on its task
	await face.click({ button: "right" });
	await menu.locator(".z-menu-item:has-text('Its task, step by step')").click();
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

test("3.6 a face at rest keeps its full colour, and what is pressed goes in, springs back, and is still pressed", async () => {
	await closeWindows();
	await closeChat();
	const ada = await agentNamed("Ada");
	const wide = async (thing) => (await thing.boundingBox()).width;
	const look = await faceOf(ada.id).locator(".z-face").evaluate((face) => [getComputedStyle(face).filter, getComputedStyle(face).opacity, getComputedStyle(face, "::before").content]);
	assert.deepEqual(look, ["none", "1", "none"], "nothing pales the face");
	// the face: in under the pointer, out again past its size, and its chat is open
	await faceOf(ada.id).hover();
	await page.waitForTimeout(700);
	const whole = await wide(faceOf(ada.id));
	await page.mouse.down();
	await until(async () => (await wide(faceOf(ada.id))) < whole * 0.86, 2000, "the face gone in");
	await page.mouse.up();
	await chatOf(ada.id).waitFor();
	await until(async () => (await wide(faceOf(ada.id))) > whole * 0.8 && (await faceOf(ada.id).evaluate((face) => face.getAnimations().length)) === 0, 2000, "the face back out");
	// a button of the chat, pressed at its very edge, where it is no longer once it is in
	const tab = chatOf(ada.id).locator(".z-chat-tab:has-text('Progress')");
	const box = await tab.boundingBox();
	await page.mouse.move(box.x + 1, box.y + box.height / 2);
	await page.mouse.down();
	await until(async () => (await wide(tab)) < box.width - 5, 2000, "the tab gone in");
	await page.mouse.up();
	await chatOf(ada.id).locator(".z-chat-tab[aria-selected='true']:has-text('Progress')").waitFor();
	// let go somewhere else, it presses nothing
	const close = chatOf(ada.id).locator(".z-chat-close");
	await close.hover();
	await page.mouse.down();
	await page.mouse.move(400, 600, { steps: 4 });
	await page.mouse.up();
	assert.ok(await chatOf(ada.id).isVisible());
	await closeChat();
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
	assert.deepEqual((await me.call("workspace.read")).composer, { open: true, agent: `#agent/${bo.id}`, shown: [`#agent/${bo.id}`], minimized: [`#agent/${ada.id}`] });
	// the tray is the same after the page is loaded again, and a press on the agent's face opens its chat from there too
	await page.reload();
	await inTray(ada).waitFor({ timeout: 15_000 });
	await faceOf(ada.id).click();
	await chat.locator(".z-chat-who strong:text-is('Ada')").waitFor();
	await inTray(ada).waitFor({ state: "detached" });
	assert.equal(await page.locator(".z-minimized-one").count(), 0);
	// back beside its face, at its first size
	await chat.locator(".z-chat-more").click();
	await chat.locator(".z-chat-head .z-menu-item:has-text('Put back beside its face')").click();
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
	await chat.locator(".z-chat-head .z-menu-item:has-text('Put back beside its face')").click();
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

test("3.11 a window left off this screen is drawn on it, and 3.7 the Progress app's Chat opens the chat with the agent on the task", async () => {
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
	// Chat, under the task, opens the chat with the agent on it, beside that agent's face
	const app = page.frameLocator(".z-window[data-url='#app/progress'] iframe");
	await app.getByRole("button", { name: "Chat", exact: true }).click();
	await chat.locator(".z-chat-who strong:text-is('Bo')").waitFor();
	await chat.locator(".z-said").first().waitFor();
	assert.deepEqual((await me.call("workspace.read")).composer, { agent: `#agent/${bo.id}`, open: true, shown: [`#agent/${bo.id}`], minimized: [] });
	await chat.locator(".z-chat-close").click();
	await chat.waitFor({ state: "hidden" });
	// dragged by its top row, the window is kept where it was dropped: from where it was drawn, not from where it was left
	await page.mouse.move(drawn.x + 300, drawn.y + 20);
	await page.mouse.down();
	await page.mouse.move(drawn.x + 200, drawn.y + 60, { steps: 6 });
	await page.mouse.up();
	await until(async () => Math.abs((await kept()).x - (drawn.x - 100)) < 3, 4000, "the window kept where it was dropped");
	const dropped = await laidOut();
	assert.ok(Math.abs(dropped.x - (drawn.x - 100)) < 3 && Math.abs(dropped.y - (drawn.y + 40)) < 3, "and drawn there");
	await closeWindows();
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
	assert.deepEqual([made.name, made.runtime], ["Echo", "echo"]);
	assert.equal(await chat.locator(".z-chat-who strong").textContent(), "Echo");
	assert.ok(await faceOf(made.id).isVisible(), "its face is in the row");
	assert.equal(await page.locator(".z-window").count(), 0, "the Agents app stays closed");
	// the keys are in its field at once
	await page.keyboard.type("hello new one");
	await page.keyboard.press("Enter");
	await chat.locator(".z-said-words:has-text('You said: hello new one')").waitFor({ timeout: 10_000 });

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
	await closeChat();

	// the launcher asks the same question in the same place; the next one is numbered and paid as the last
	await page.keyboard.press("ControlOrMeta+k");
	await page.waitForSelector(".z-launcher");
	await page.keyboard.type("new agent");
	await page.locator(".z-launcher :text-is('New agent')").first().click();
	await menu.locator('[data-runtime="echo"]').waitFor();
	await menu.locator('[data-runtime="echo"]').click();
	await chat.locator(".z-chat-who strong:text-is('Echo 2')").waitFor();
	const second = (await me.call("agent.list")).find((one) => one.name === "Echo 2");
	assert.equal(second.permission, "auto", "it goes on without asking for each step");
	assert.equal(second.account, key.id);
	await closeChat();
	for (const one of [made, second]) await me.call("agent.remove", { agent: one.id });
	await me.call("account.remove", { account: key.id });
});
