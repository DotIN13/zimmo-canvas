// Settings and the built-in apps' windows (spec 3.10, 3.13, 3.17, 3.23), and a Claude agent's chat on
// its stand-in (3.22 recall), in this machine's Chrome against
// the real core and the built page.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { until } from "./lib.mjs";
import { browser, chat, closeChat, closeWindows, core, me, openChat, outsideFolder, page, startScreens, stopScreens } from "./screens.mjs";

// Claude is asked for its plan's limits by the Usage page, and runs the turn words are recalled from: here its stand-in answers,
// never the login of whoever runs the checks
process.env.ZIMMO_SIDECAR_SDK = fileURLToPath(new URL("../src/sidecar/stand-ins/claude-sdk.mjs", import.meta.url));
before(() => startScreens());
after(stopScreens);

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

test("3.13 Settings keeps the filesystem, the folders on the server apps may open files from, chosen in the folder chooser", async () => {
	const folder = outsideFolder();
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
		const folder = outsideFolder();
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
		// gone from the page too, or it takes the press meant for what is under it
		await page.locator(".z-window[data-url='#app/agents']").waitFor({ state: "detached" });
		// taken out, and the sandbox off again
		await settings.locator(".s-folder-blocked button[title^='Take']").click();
		await settings.locator(".s-folder-blocked").waitFor({ state: "detached" });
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

test("3.10 Add account, in Settings, is a modal wizard: choose the kind, give what it needs, and the account is listed under its runtime with a tag for how it pays; Escape puts it away", async () => {
	await closeWindows();
	// the Agents app has the way there: its Accounts button opens Settings on its Accounts page
	await me.call("window.open", { url: "#app/agents" });
	await page.frameLocator(".z-window[data-url='#app/agents'] iframe").locator(".a-top button:has-text('Accounts')").click({ timeout: 15_000 });
	const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	await settings.locator(".s-section[data-id='accounts'][data-on='true']").waitFor({ timeout: 15_000 });
	await settings.locator(".s-accounts-head button:has-text('Add account')").click();
	const wizard = settings.locator(".s-wiz[role='dialog']");
	await wizard.waitFor();
	// two words each, "<provider> subscription" or "<provider> API", Claude's first; a Claude subscription chosen to
	// start with; no folder of the person's choosing
	await wizard.locator(".s-wiz-option:has-text('ChatGPT subscription')").waitFor();
	const kinds = await wizard.locator(".s-wiz-option b").allTextContents();
	assert.deepEqual(kinds.slice(0, 2), ["Claude subscription", "Claude API"]);
	assert.ok(["OpenAI API", "Google AI subscription", "Gemini API"].every((one) => kinds.includes(one)), kinds.join(", "));
	assert.ok(kinds.every((one) => / (subscription|API)$/.test(one)), kinds.join(", "));
	assert.equal(await wizard.locator(".s-wiz-option[aria-checked='true'] b").textContent(), "Claude subscription");
	// Escape puts it away, and nothing was added
	await page.keyboard.press("Escape");
	await wizard.waitFor({ state: "detached" });
	const before = (await me.call("account.list")).length;
	// an API key: a name and the key, then the account is listed by its kind
	await settings.locator(".s-accounts-head button:has-text('Add account')").click();
	await wizard.locator(".s-wiz-option:has-text('ChatGPT subscription')").waitFor();
	await wizard.locator(".s-wiz-option:has-text('Claude API')").click();
	await wizard.locator("button:has-text('Continue')").click();
	await wizard.locator(".s-wiz-title:has-text('Claude API')").waitFor();
	// no key: the Anthropic Console sign-in is offered in its place
	await wizard.locator("button:has-text('Sign in with Anthropic Console')").waitFor();
	await wizard.locator("input[aria-label='Account name']").fill("Wizard key");
	await wizard.locator("input[aria-label='API key']").fill("sk-ant-test-0000");
	await wizard.locator("button:has-text('Add account')").click();
	await wizard.locator(".s-wiz-title:has-text('Account added')").waitFor();
	await wizard.locator("button:has-text('Done')").click();
	await wizard.waitFor({ state: "detached" });
	const after = await me.call("account.list");
	assert.equal(after.length, before + 1);
	const made = after.find((one) => one.title === "Wizard key");
	assert.equal(made.kind, "api");
	await settings.locator(".s-account:has-text('Wizard key') span:has-text('API key')").waitFor();
	// listed under its own runtime, Claude, with a one-word tag for how it pays
	await settings.locator(".s-account-group[data-runtime='claude'] h2:has-text('Claude')").waitFor();
	assert.equal(await settings.locator(".s-account-group[data-runtime='claude'] .s-account:has-text('Wizard key') .s-account-tag").textContent(), "API");
	await me.call("account.remove", { account: made.id });
	await closeWindows();
});

test("3.22 Usage, in Settings: what is left of each plan first, asked of its runtime, then the days and who used them; a day pressed shows that day alone", async () => {
	await closeWindows();
	const ada = (await me.call("agent.list")).find((one) => one.name === "Ada");
	await me.call("agent.send", { agent: ada.id, message: "Hello" });
	await until(async () => (await me.call("usage.read", {})).days.length === 1, 10_000, "Ada's turn is counted");
	await me.call("window.open", { url: "#app/settings" });
	const settings = page.frameLocator(".z-window[data-url='#app/settings'] iframe");
	await settings.locator(".s-rows button:has-text('Usage')").click({ timeout: 15_000 });
	const claude = settings.locator(".s-plan[data-account='machine']");
	const spent = claude.locator(".s-limit[data-tone='out']");
	await spent.waitFor({ timeout: 15_000 });
	assert.equal(await claude.locator(".s-tag").textContent(), "Max");
	// the model's own limit is spent, so it stands first and says what can still be done; the week for all is under it
	assert.deepEqual(await claude.locator(".s-limit-name").allTextContents(), ["Big Model", "All models"]);
	assert.deepEqual(await claude.locator(".s-limit-used").allTextContents(), ["100%", "43%"]);
	assert.match(await spent.locator(".s-limit-says").textContent(), /^Used up until .+\. Other models still work$/);
	assert.match(await claude.locator(".s-plan-resets").textContent(), /^Week resets /);
	await settings.locator(".s-usage-age:text-is('just now')").waitFor();
	await settings.locator(".s-plans > .s-quiet-words:has-text(\"Echo doesn't say\")").waitFor();
	// who used them, on what, and what it cost: Echo's turns are free
	const row = settings.locator(".s-spender:has-text('Ada')");
	assert.deepEqual([await row.locator(".s-spender-words span").textContent(), await row.locator(".s-spender-cost").textContent()], ["1 turn on Echo", "$0.00"]);
	const days = settings.locator(".s-day");
	assert.equal(await days.count(), 7);
	await days.last().click();
	await settings.locator(".s-day[aria-pressed='true'] small:has-text('Today')").waitFor();
	assert.equal(await settings.locator(".s-total .s-quiet-words").textContent(), new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }));
	await settings.locator(".s-usage .z-choice button:has-text('30 days')").click();
	await until(async () => (await days.count()) === 30, 4000, "a month of days");
	assert.equal(await settings.locator(".s-day[aria-pressed='true']").count(), 0, "another stretch of days lets go of the day");
	await closeWindows();
});

test("3.22 words added to a turn wait unread, go back to the field when recalled, and are said once the agent has read them", async () => {
	const { id } = await me.call("agent.create", { name: "Cleo", runtime: "claude" });
	const cleo = async () => (await me.call("agent.list")).find((one) => one.id === id);
	// a step that lasts until words that start with "go" are sent: what is added meanwhile is not read
	await me.call("agent.send", { agent: id, message: "slow until go" });
	await until(async () => (await cleo()).can?.recall === true && (await cleo()).status === "working", 15_000, "Cleo is at work in a runtime that can recall");
	await openChat(await cleo());
	await chat.locator(".z-did").first().waitFor({ timeout: 15_000 });
	const field = chat.locator(".z-composer-field");
	const mine = () => chat.locator(".z-said-mine:not(.z-said-unread)").allInnerTexts();
	await field.fill("also check the totals");
	await field.press("Enter");
	const unread = chat.locator(".z-said-unread");
	await unread.locator(".z-said-waits span:text-is('Not read yet')").waitFor();
	assert.deepEqual((await cleo()).steers.map((one) => one.message), ["also check the totals"]);
	assert.deepEqual(await mine(), ["slow until go"], "not said in the conversation while it is unread");
	// recalled: gone from the turn, and back in the field to change
	await unread.locator(".z-said-recall").click();
	await unread.waitFor({ state: "detached" });
	assert.equal(await field.inputValue(), "also check the totals");
	assert.deepEqual((await cleo()).steers, []);
	// sent again and left alone, the agent reads it when its step ends: then it is part of the turn
	await field.fill("also check the sums");
	await field.press("Enter");
	await unread.waitFor();
	await field.fill("go on now");
	await field.press("Enter");
	await chat.locator(".z-said .z-md", { hasText: "waited | added: also check the sums, go on now" }).waitFor({ timeout: 15_000 });
	await unread.first().waitFor({ state: "detached" });
	assert.deepEqual(await mine(), ["slow until go", "also check the sums\n\nAdded to the turn", "go on now\n\nAdded to the turn"]);
	const said = (await me.call("agent.events", { agent: id })).filter((event) => event.author === "person").map((event) => event.data.text);
	assert.deepEqual(said, ["slow until go", "also check the sums", "go on now"], "the words recalled were never said");
	await closeChat();
	await me.call("agent.remove", { agent: id });
});

test("nothing went wrong in the page's console", () => {
	assert.deepEqual(browser.errors, []);
});
