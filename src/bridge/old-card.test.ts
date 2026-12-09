import { expect, test } from "vitest";
import type { View } from "./face.ts";
import { asOldCard, cardStore, cardUrl } from "./old-card.ts";
import { fakeBridges, fakeCore } from "./testing.ts";

const CARD = "#card/sales";
const address = "http://deck.test/cards/sales/index.html";

const agents = [
	{ id: "a1", name: "Mason", runtime: "claude", status: "idle" },
	{ id: "a2", name: "Ivy", runtime: "claude", status: "working" },
];

function oldCard(answers: Record<string, (args: never) => unknown> = {}) {
	const core = fakeCore({ "agent.list": () => agents, ...answers });
	const root = {} as ShadowRoot;
	const { bridge, control } = fakeBridges().make(CARD, { root, width: 1000, height: 625 }, core.deps, { plan: "Team" });
	const card = asOldCard(bridge, { address, body: {} as HTMLElement, storage: () => memoryStorage });
	return { core, bridge, control, card, root };
}

const kept = new Map<string, string>();
const memoryStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };

test("what a module gets is the bridge, with the old members beside it", () => {
	const { bridge, card, root } = oldCard();
	for (const member of ["self", "view", "signal", "root", "call", "expose", "frame", "file", "state"] as const) expect(card[member]).toBe(bridge[member]);
	expect(card.root).toBe(root);
	expect(card.url).toBe(address);
	expect(card.path).toBe("cards/sales/index.html");
	expect(card.file("data.json")).toBe("/cards/sales/data.json");
	expect(card.state.get("plan")).toBe("Team");
});

test("theme, size, active and awake read the view as it is now", () => {
	const { card, control } = oldCard();
	expect([card.theme, card.size, card.active, card.awake]).toEqual(["light", { w: 1000, h: 625 }, false, true]);
	control.setView({ theme: "dark", width: 800, active: true, awake: false });
	expect([card.theme, card.size, card.active, card.awake]).toEqual(["dark", { w: 800, h: 625 }, true, false]);
});

test("the four old events are heard from the view's changes, and the bridge's two still work", () => {
	const { card, control } = oldCard();
	const heard: string[] = [];
	card.on("theme", () => heard.push("theme"));
	card.on("size", () => heard.push("size"));
	card.on("active", () => heard.push("active"));
	const stopAwake = card.on("awake", () => heard.push("awake"));
	card.on("view", (_view: View, changed: (keyof View)[]) => heard.push(`view:${changed.join("+")}`));
	card.on("state", (keys: string[]) => heard.push(`state:${keys.join("+")}`));

	control.setView({ theme: "dark" });
	control.setView({ width: 800, height: 500 });
	control.setView({ active: true, awake: false });
	stopAwake();
	control.setView({ awake: true });
	control.stateChanged(["plan"], { plan: "Solo" }, { kind: "person" });
	expect(heard).toEqual(["theme", "view:theme", "size", "view:width+height", "active", "awake", "view:active+awake", "view:awake", "state:plan"]);
});

test("old listeners stop by themselves when the card is taken down", () => {
	const { card, control } = oldCard();
	let heard = 0;
	card.on("theme", () => heard++);
	control.dispose();
	control.setView({ theme: "dark" });
	expect(heard).toBe(0);
});

test("card.frame is the bridge's loop: it runs only while awake", () => {
	const core = fakeCore();
	const bridges = fakeBridges();
	const { bridge, control } = bridges.make(CARD, { width: 1, height: 1 }, core.deps, {});
	const card = asOldCard(bridge, { address, body: {} as HTMLElement });
	let drawn = 0;
	card.frame(() => drawn++);
	bridges.turn();
	control.setView({ awake: false });
	bridges.turn();
	expect(drawn).toBe(1);
});

test("decks.agent.send finds the agent by name or id and sends the task with the cards as URLs", async () => {
	const { core, card } = oldCard({ "agent.send": () => ({ turn: "u9" }) });
	const answer = await card.decks.agent!.send!("mason", { task: "Check the totals", cards: [card.path, "canvases/plan/cards/pricing/index.html"] });
	expect(core.named("agent.send")[0]).toMatchObject({
		args: { agent: "a1", message: "Check the totals", subject: CARD, attachments: ["#card/sales", "#card/pricing"] },
		caller: { kind: "card", url: CARD },
	});
	expect(answer).toEqual({ delivered: true, turn: "u9" });

	await card.decks.agent!.send!("a2", "A plain message");
	expect(core.named("agent.send")[1]!.args).toEqual({ agent: "a2", message: "A plain message", subject: CARD });
});

test("decks.agent.get answers the agent, and says so when there is none of that name", async () => {
	const { card } = oldCard();
	expect(await card.decks.agent!.get!("Ivy")).toMatchObject({ id: "a2" });
	await expect(card.decks.agent!.get!("Nobody")).rejects.toThrow('There is no agent called "Nobody".');
});

test("verbs with a call of the same meaning are made as that call", async () => {
	const { core, card } = oldCard({
		"canvas.list": () => [{ name: "plan" }],
		"file.read": () => ({ content: "hello", hash: "h1" }),
		"app.logs": () => ({ text: "one\ntwo" }),
	});
	expect(await card.decks.canvas!.list!()).toEqual([{ name: "plan" }]);
	await card.decks.canvas!.create!("Launch");
	await card.decks.card!.list!();
	await card.decks.card!.get!("cards/pricing/index.html");
	expect(await card.decks.file!.read!("cards/sales/data.json")).toEqual({ content: "hello", hash: "h1", text: "hello" });
	await card.decks.file!.write!("cards/sales/data.json", "{}");
	expect(await card.decks.file!.url!("data.json")).toBe("/cards/sales/data.json");
	await card.decks.view!.goto!("plan");
	await card.decks.view!.open!("notes", { kind: "app" });
	await card.decks.view!.open!("cards/pricing/index.html");
	await card.decks.view!.open!("plan", { kind: "canvas" });
	await card.decks.apps!.list!();
	await card.decks.apps!.restart!("notes");
	expect(await card.decks.apps!.logs!("notes", { tail: 20 })).toEqual(["one", "two"]);

	expect(core.calls.map((call) => [call.name, call.args])).toEqual([
		["canvas.list", {}],
		["canvas.create", { title: "Launch" }],
		["card.list", {}],
		["card.read", { url: "#card/pricing" }],
		["file.read", { url: "cards/sales/data.json" }],
		["file.write", { url: "cards/sales/data.json", content: "{}" }],
		["desktop.show", { canvas: "plan" }],
		["window.open", { url: "#app/notes" }],
		["window.open", { url: "#card/pricing" }],
		["desktop.show", { canvas: "plan" }],
		["app.list", {}],
		["app.restart", { app: "notes" }],
		["app.logs", { app: "notes", lines: 20 }],
	]);
});

test("decks.now answers the time where the person is, without asking the core", async () => {
	const { core, card } = oldCard();
	const now = (await card.decks.now()) as { iso: string; epoch: number; timezone: string };
	expect(Math.abs(now.epoch - Date.now())).toBeLessThan(1000);
	expect(new Date(now.iso).getTime()).toBe(now.epoch);
	expect(core.calls).toHaveLength(0);
});

test("a verb with no call of the same meaning rejects and says what to use", async () => {
	const { core, card } = oldCard();
	await expect(card.decks.canvas!.insert!({ type: "note" }, { beside: "cards/sales/index.html" })).rejects.toThrow("card.decks.canvas.insert: ZimmoCanvas has no call of this meaning for a Decks card.");
	await expect(card.decks.here()).rejects.toThrow("card.decks.here:");
	await expect(card.decks.web!.open!("https://example.com")).rejects.toThrow("card.decks.web.open:");
	await expect(card.decks.view!.open!("something")).rejects.toThrow("say what");
	expect(core.calls).toHaveLength(0);
});

test("awaiting card.decks or one of its groups is not a call", async () => {
	const { card } = oldCard();
	expect(typeof (await card.decks)).toBe("function");
	expect(typeof (await card.decks.agent)).toBe("function");
});

test("a Decks card path becomes the card's URL", () => {
	expect(cardUrl("cards/pricing/index.html", CARD)).toBe("#card/pricing");
	expect(cardUrl("canvases/plan/cards/pricing@r12/index.html", CARD)).toBe("#card/pricing");
	expect(cardUrl("#card/pricing", CARD)).toBe("#card/pricing");
	expect(cardUrl("pricing", CARD)).toBe("#card/pricing");
	expect(cardUrl("", CARD)).toBe(CARD);
});

test("card.store keeps strings in this browser under the card's name", () => {
	const { card } = oldCard();
	card.store.setItem("tab", "costs");
	expect(card.store.getItem("tab")).toBe("costs");
	expect(kept.get("zimmo.card:sales:tab")).toBe("costs");
	expect(cardStore("pricing", () => memoryStorage).getItem("tab")).toBeNull();
	card.store.removeItem("tab");
	expect(card.store.getItem("tab")).toBeNull();
});

test("card.store keeps a value on the page when the browser refuses its storage", () => {
	const refused = cardStore("sales", () => {
		throw new Error("SecurityError");
	});
	refused.setItem("tab", "costs");
	expect(refused.getItem("tab")).toBe("costs");
	refused.removeItem("tab");
	expect(refused.getItem("tab")).toBeNull();
});
