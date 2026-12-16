import { afterEach, describe, expect, it } from "vitest";
import type { Json } from "../../api/gen/api.ts";
import { chat, type Chat, type ChatOptions } from "./chat.ts";
import { aboutDesk } from "./composer.ts";
import { agentsOf } from "./live.ts";
import { agent, deck, said, settled, story } from "./testing.ts";

let open: Chat | undefined;
afterEach(() => {
	open?.dispose();
	open?.element.remove();
	open = undefined;
});

/** A chat on the page, with its agents read. */
async function chatWith(made: ReturnType<typeof deck>, options: Partial<ChatOptions> = {}): Promise<Chat> {
	const agents = agentsOf(made.zimmo);
	await agents.ready;
	open = chat(made.zimmo, agents, { agent: "ada", open: () => undefined, progress: () => undefined, settings: () => undefined, usage: () => undefined, ...options });
	document.body.append(open.element);
	await settled();
	return open;
}
const field = (shown: Chat) => shown.element.querySelector<HTMLTextAreaElement>(".z-composer-field")!;
const press = (target: Element, key: string, more: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));

describe("the chat with one agent (3.5, 3.6)", () => {
	it("shows who it is with and the conversation so far", async () => {
		const made = deck({ agents: [agent("ada")], events: { ada: [said("message", { text: "hello" }, { author: "person" }), said("message", { text: "hello back" })] } });
		const shown = await chatWith(made);
		expect(shown.element.querySelector(".z-chat-who strong")!.textContent).toBe("Ada");
		expect(shown.element.querySelectorAll(".z-said")).toHaveLength(2);
		expect(shown.element.dataset.tab).toBe("chat");
	});

	it("sends what is typed on Enter, with what the message is about, and clears the field", async () => {
		const made = deck({ agents: [agent("ada")] });
		const shown = await chatWith(made, { about: () => [{ url: "#canvas/plans", label: "Plans" }], selection: () => ["box"] });
		field(shown).value = "tidy this";
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toEqual({ agent: "ada", message: "tidy this", when: "now", subject: "#canvas/plans", selection: ["box"], attachments: [] });
		expect(field(shown).value).toBe("");
	});

	it("leaves out what the person took away from what the message is about", async () => {
		const made = deck({ agents: [agent("ada")] });
		const shown = await chatWith(made, { about: () => [{ url: "#canvas/plans", label: "Plans" }] });
		expect(shown.element.querySelector(".z-about-words")!.textContent).toBe("Plans");
		shown.element.querySelector<HTMLButtonElement>(".z-about .z-chip-x")!.click();
		field(shown).value = "about nothing";
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toEqual({ agent: "ada", message: "about nothing", when: "now", selection: [], attachments: [] });
	});

	it("shows the words marked in the app as a chip and sends them under the message as a quote, unless left out", async () => {
		const made = deck({ agents: [agent("ada")] });
		let marked = "Twelve seats\nfor now";
		const shown = await chatWith(made, { marked: () => marked });
		const chips = () => [...shown.element.querySelectorAll(".z-about-words")].map((chip) => chip.textContent);
		expect(chips()).toEqual(["4 marked words"]);
		field(shown).value = "is this right";
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toMatchObject({ message: "is this right\n\n> Twelve seats\n> for now" });
		// left out with its chip, the next message goes alone; marked again, the chip is back
		marked = "Other words";
		shown.draw();
		shown.element.querySelector<HTMLButtonElement>(".z-about .z-chip-x")!.click();
		expect(chips()).toEqual([]);
		field(shown).value = "and this";
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")[1]!.args).toMatchObject({ message: "and this" });
		marked = "Words again";
		shown.draw();
		expect(chips()).toEqual(["2 marked words"]);
	});

	it("keeps a message for after the turn on Command and Enter", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })] });
		const shown = await chatWith(made);
		field(shown).value = "then this";
		press(field(shown), "Enter", { metaKey: true });
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toMatchObject({ message: "then this", when: "after" });
	});

	it("changes the model, the thinking level and the account in one menu, which stays open", async () => {
		const can = { models: "listed", effort: ["low", "high"] } as never;
		const made = deck({
			agents: [agent("ada", { runtime: "codex", model: "big", can })],
			answers: {
				"models.list": ({ account }: { account?: string }) => (account ? [{ id: "default", title: "Default" }, { id: "small", title: "Small" }] : [{ id: "default", title: "Default" }, { id: "big", title: "Big" }]),
				"runtime.list": () => [{ runtime: "codex", title: "Codex", ready: true, accounts: [{ id: "c1", title: "ada@example.com", kind: "login", plan: "Plus" }] }],
				"agent.update": ({ set }: { set: object }) => {
					const next = { ...made.held.agents[0]!, ...set };
					made.changed(next);
					return next;
				},
			},
		});
		let managed = 0;
		const shown = await chatWith(made, { accounts: () => void managed++ });
		const part = (name: string) => [...shown.element.querySelectorAll<HTMLButtonElement>(`.z-model-menu [aria-label="${name}"] button`)];
		const on = (name: string) => part(name).filter((one) => one.getAttribute("aria-checked") === "true" || one.getAttribute("aria-pressed") === "true").map((one) => one.textContent);
		shown.element.querySelector<HTMLButtonElement>(".z-model-chip")!.click();
		await settled();
		expect([on("Model"), on("Account")]).toEqual([["Big"], ["Server's Codex login"]]);
		part("Thinking level").find((one) => one.textContent === "High")!.click();
		await settled();
		expect(on("Thinking level")).toEqual(["High"]);
		// the other account has no such model: the agent goes on with its runtime's own
		part("Account").find((one) => one.textContent!.startsWith("ada@"))!.click();
		await settled(40);
		expect(made.core.named("agent.update").map((one) => (one.args as { set: object }).set)).toEqual([{ effort: "high" }, { account: "c1" }, { model: null }]);
		expect([on("Model"), on("Account")]).toEqual([["Default"], ["ada@example.comPlus"]]);
		expect(part("Model").map((one) => one.textContent)).toEqual(["Default", "Small"]);
		part("Account").find((one) => one.textContent === "Manage")!.click();
		expect(managed).toBe(1);
		expect(shown.element.querySelector(".z-model-menu")).toBeNull();
	});

	it("offers Stop while the agent works, and stops it", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })] });
		const shown = await chatWith(made);
		shown.element.querySelector<HTMLButtonElement>(".z-chat-stop")!.click();
		await settled();
		expect(made.core.named("agent.stop")[0]!.args).toEqual({ agent: "ada" });
		made.changed(agent("ada"));
		await settled();
		expect(shown.element.querySelector(".z-chat-stop")).toBeNull();
	});

	it("tells the task as a story on its second tab, with the ring in words on the tab", async () => {
		const made = deck({
			agents: [agent("ada", { status: "working", work: { id: "t_1", asked: "Tidy the plan", status: "working" } })],
			stories: [story("t_1", "ada", { title: "Clean the code", steps: [{ id: 1, title: "Read it", status: "done" }, { id: 2, title: "Tidy it", status: "active" }] as never })],
		});
		let tabbed = "";
		const shown = await chatWith(made, { tabbed: (tab) => (tabbed = tab) });
		expect(shown.element.querySelector(".z-chat-count")!.textContent).toBe("1 of 2");
		[...shown.element.querySelectorAll<HTMLButtonElement>(".z-chat-tab")].find((tab) => tab.textContent!.startsWith("Progress"))!.click();
		expect(tabbed).toBe("progress");
		expect(shown.element.dataset.tab).toBe("progress");
		expect(shown.element.querySelector(".z-story-title")!.textContent).toBe("Clean the code");
		expect(shown.element.querySelectorAll(".z-story-step")).toHaveLength(2);
	});

	it("shows the task's pictures in the story, and only the last steps of a long one", async () => {
		const picture = (still: string) => ({ kind: "item", url: "#card/plan", title: "The plan", still });
		const steps = Array.from({ length: 9 }, (_, at) => ({ id: at + 1, title: `Step ${at + 1}`, status: "done", picture: picture(`/pictures/${at + 1}.webp`) }));
		const made = deck({ agents: [agent("ada", { work: { id: "t_1", asked: "Tidy the plan", status: "done" } })], stories: [story("t_1", "ada", { title: "Clean the plan", hero: picture("/pictures/hero.webp"), steps } as never)] });
		const shown = await chatWith(made);
		[...shown.element.querySelectorAll<HTMLButtonElement>(".z-chat-tab")].find((tab) => tab.textContent!.startsWith("Progress"))!.click();
		expect(shown.element.querySelector(".z-story > .p-pic img")!.getAttribute("src")).toBe("/pictures/hero.webp");
		expect([...shown.element.querySelectorAll(".z-story-step img")].map((image) => image.getAttribute("src"))).toEqual([4, 5, 6, 7, 8, 9].map((at) => `/pictures/${at}.webp`));
		expect(shown.element.querySelector(".z-story")!.textContent).toContain("3 earlier steps are in Progress");
	});

	it("asks its app to minimize it, and is as it was when the app puts it back on the page", async () => {
		const made = deck({ agents: [agent("ada")], events: { ada: [said("message", { text: "hello back" })] } });
		let asked = 0;
		const shown = await chatWith(made, { minimize: () => void asked++ });
		field(shown).value = "half a thought";
		shown.element.querySelector<HTMLButtonElement>(".z-chat-minimize")!.click();
		expect(asked).toBe(1);
		shown.element.remove();
		document.body.append(shown.element);
		shown.draw();
		expect(field(shown).value).toBe("half a thought");
		expect(shown.element.querySelectorAll(".z-said")).toHaveLength(1);
	});

	it("has no button to minimize it in an app that does not keep it", async () => {
		expect((await chatWith(deck({ agents: [agent("ada")] }))).element.querySelector(".z-chat-minimize")).toBeNull();
	});

	it("puts itself away on Escape and by its close button, where it can be closed", async () => {
		const made = deck({ agents: [agent("ada")] });
		let closed = 0;
		const shown = await chatWith(made, { close: () => void closed++ });
		press(field(shown), "Escape");
		shown.element.querySelector<HTMLButtonElement>(".z-chat-close")!.click();
		expect(closed).toBe(2);
		open!.dispose();
		const fixed = await chatWith(made);
		expect(fixed.element.querySelector(".z-chat-close")).toBeNull();
	});

	it("opens Progress on the agent's task from its tabs", async () => {
		const made = deck({ agents: [agent("ada")] });
		let opened = 0;
		const shown = await chatWith(made, { progress: () => void opened++ });
		shown.element.querySelector<HTMLButtonElement>(".z-chat-progress")!.click();
		expect(opened).toBe(1);
	});

	it("follows the conversation as the agent goes on", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })] });
		const shown = await chatWith(made);
		made.core.tell("agent.delta", { agent: "ada", turn: "t1", text: "Writing" } as unknown as Json);
		await settled();
		expect(shown.element.querySelector(".z-said:last-child")!.textContent).toContain("Writing");
	});
});

describe("what is in front, as what a message is about", () => {
	it("is nothing where no canvas is drawn: a page in a tab of its own", async () => {
		const made = deck();
		expect(aboutDesk(made.zimmo, agentsOf(made.zimmo))).toEqual([]);
	});

	it("is the window in front, named by the file it is opened on where there is one", () => {
		const made = deck();
		const agents = agentsOf(made.zimmo);
		const about = (window: string) => aboutDesk({ ...made.zimmo, desk: { window, canvas: "plan", selection: [], camera: { x: 0, y: 0, zoom: 1 } } } as never, agents).map((one) => [one.url, one.label]);
		const file = "#app/documents?open=%23asset/fold/plan%2520%252B%2520b.md";
		expect(about(file)).toEqual([[file, "plan + b.md in Documents"]]);
		expect(about("#app/progress")).toEqual([["#app/progress", "Progress: state and controls"]]);
	});
});
