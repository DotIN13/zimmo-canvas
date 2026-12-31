import { afterEach, describe, expect, it } from "vitest";
import type { Json } from "../../api/gen/api.ts";
import { chat, type Chat, type ChatOptions } from "./chat.ts";
import { agentsOf } from "./live.ts";
import { PART } from "../../apps/shared/upload.ts";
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

	it("has the accounts in its own menu too, marks the one that pays, and changes it there", async () => {
		const made = deck({
			agents: [agent("ada", { runtime: "codex" })],
			answers: {
				"runtime.list": () => [{ runtime: "codex", title: "Codex", ready: true, accounts: [{ id: "c1", title: "Work key", kind: "api" }] }],
				"agent.update": ({ set }: { set: object }) => {
					const next = { ...made.held.agents[0]!, ...set };
					made.changed(next);
					return next;
				},
			},
		});
		let managed = 0;
		const shown = await chatWith(made, { accounts: () => void managed++ });
		const more = shown.element.querySelector<HTMLButtonElement>(".z-chat-more")!;
		const choices = () => [...shown.element.querySelectorAll<HTMLButtonElement>('.z-chat-head [role="menuitemradio"]')];
		const marks = () => choices().map((one) => [one.querySelector(".a-menu-label")!.textContent, one.getAttribute("aria-checked")]);
		more.click();
		expect(marks()).toEqual([["Server's Codex login", "true"], ["Work key", "false"]]);
		choices()[1]!.click();
		await settled(40);
		expect(made.core.named("agent.update").map((one) => (one.args as { set: object }).set)).toEqual([{ account: "c1" }]);
		more.click();
		expect(marks()).toEqual([["Server's Codex login", "false"], ["Work key", "true"]]);
		[...shown.element.querySelectorAll<HTMLButtonElement>(".z-chat-head .z-menu-item")].find((one) => one.textContent === "Manage accounts")!.click();
		expect(managed).toBe(1);
	});

	it("moves a waiting message with the keys of its grip, shown at once and put back when the core refuses", async () => {
		const waits = ["a", "b", "c"].map((turn) => ({ turn, message: `say ${turn}`, time: 1 }));
		let refuse = false;
		const made = deck({
			agents: [agent("ada", { status: "working", queue: waits } as never)],
			answers: { "agent.queue": () => { if (refuse) throw new Error("no"); return []; } },
		});
		const shown = await chatWith(made);
		const words = () => [...shown.element.querySelectorAll(".z-composer-queued-words")].map((one) => one.textContent);
		const grip = (at: number) => shown.element.querySelectorAll<HTMLElement>(".z-composer-grip")[at]!;
		press(grip(0), "ArrowUp");
		press(grip(0), "ArrowDown");
		expect(words()).toEqual(["say b", "say a", "say c"]);
		expect(document.activeElement).toBe(grip(1));
		await settled();
		expect(made.core.named("agent.queue").map((one) => one.args)).toEqual([{ agent: "ada", action: "move", turn: "a", to: 1 }]);
		made.changed({ ...made.held.agents[0]!, queue: [waits[1], waits[0], waits[2]] } as never);
		await settled();
		expect(words()).toEqual(["say b", "say a", "say c"]);
		refuse = true;
		press(grip(2), "ArrowUp");
		expect(words()).toEqual(["say b", "say c", "say a"]);
		await settled();
		expect(words()).toEqual(["say b", "say a", "say c"]);
	});

	it("has one button: it stops the agent while it works and nothing is written, and sends what is written", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })] });
		const shown = await chatWith(made);
		const button = () => shown.element.querySelector<HTMLButtonElement>(".z-send")!;
		expect(shown.element.querySelectorAll(".z-composer-tools .z-send")).toHaveLength(1);
		expect([button().classList.contains("z-send-stop"), button().getAttribute("aria-label")]).toEqual([true, "Stop Ada"]);
		// words written: the same button sends them into the turn, and stops nothing
		field(shown).value = "also the footer";
		field(shown).dispatchEvent(new Event("input", { bubbles: true }));
		await settled();
		expect(button().classList.contains("z-send-stop")).toBe(false);
		button().click();
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toMatchObject({ agent: "ada", message: "also the footer" });
		expect(made.core.named("agent.stop")).toHaveLength(0);
		// nothing written again: it stops
		expect(button().classList.contains("z-send-stop")).toBe(true);
		button().click();
		await settled();
		expect(made.core.named("agent.stop")[0]!.args).toEqual({ agent: "ada" });
		// at rest it only sends, and has nothing to send
		made.changed(agent("ada"));
		await settled();
		expect([button().classList.contains("z-send-stop"), button().disabled]).toEqual([false, true]);
	});

	it("turns a spinner on a tool while it runs, and says the agent thinks while it works with nothing to show", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })], events: { ada: [said("message", { text: "count the seats" }, { author: "person" })] } });
		const shown = await chatWith(made);
		const turning = () => ({ thinking: shown.element.querySelector(".z-thinking")?.textContent ?? null, tools: [...shown.element.querySelectorAll(".z-did")].map((did) => [did.querySelector(".z-did-title")!.textContent, did.querySelector(".z-spinner") !== null]) });
		expect(turning()).toEqual({ thinking: "Thinking", tools: [] });
		made.hears("ada", said("tool.call", { id: "a", name: "Read", title: "Reading the plan", input: {} }));
		await settled();
		expect(turning()).toEqual({ thinking: null, tools: [["Reading the plan", true]] });
		made.hears("ada", said("tool.result", { use: "a", content: "40 seats", error: false }));
		await settled();
		expect(turning()).toEqual({ thinking: "Thinking", tools: [["Reading the plan", false]] });
		// the row of thinking stays the last, under what came since
		expect(shown.element.querySelector(".z-conversation-rows")!.lastElementChild!.className).toBe("z-thinking");
		made.hears("ada", said("message", { text: "There are 40." }));
		made.changed(agent("ada"));
		await settled();
		expect(turning()).toEqual({ thinking: null, tools: [["Reading the plan", false]] });
	});

	it("shows how far an attached file is while it is sent, and holds the message until the file is in", async () => {
		const made = deck({ agents: [agent("ada")] });
		const shown = await chatWith(made);
		made.core.hold = true;
		const drop = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", { value: { files: [new File([new Uint8Array(PART + PART / 2)], "plan.pdf")] } });
		shown.element.querySelector(".z-composer")!.dispatchEvent(drop);
		await settled();
		const chip = () => shown.element.querySelector(".z-uploading");
		expect([chip()?.getAttribute("role"), chip()?.getAttribute("aria-valuenow"), chip()?.querySelector(".z-about-words")?.textContent]).toEqual(["progressbar", "0", "plan.pdf"]);
		// the core has its first part: two thirds of it
		made.core.named("asset.put")[0]!.answer({ upload: "u1", received: PART });
		await settled();
		expect([chip()?.getAttribute("aria-valuenow"), chip()?.querySelector(".z-upload-percent")?.textContent]).toEqual(["66", "66%"]);
		// a message sent now would leave the file behind: it waits
		field(shown).value = "read this";
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")).toHaveLength(0);
		made.core.named("asset.put")[1]!.answer({ url: "#asset/attachments/plan.pdf" });
		await settled();
		expect(chip()).toBeNull();
		made.core.hold = false;
		press(field(shown), "Enter");
		await settled();
		expect(made.core.named("agent.send")[0]!.args).toMatchObject({ message: "read this", attachments: ["#asset/attachments/plan.pdf"] });
	});

	it("stops a file on its way from its chip: no more of it is sent, and it is not attached", async () => {
		const made = deck({ agents: [agent("ada")] });
		const shown = await chatWith(made);
		made.core.hold = true;
		const drop = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", { value: { files: [new File([new Uint8Array(PART * 3)], "film.mov")] } });
		shown.element.querySelector(".z-composer")!.dispatchEvent(drop);
		await settled();
		shown.element.querySelector<HTMLButtonElement>(".z-uploading .z-chip-x")!.click();
		made.core.named("asset.put")[0]!.answer({ upload: "u1", received: PART });
		await settled();
		expect(shown.element.querySelector(".z-uploading")).toBeNull();
		// the one part that went, and the word that the upload is given up
		expect(made.core.named("asset.put").map((one) => (one.args as { stop?: boolean }).stop === true)).toEqual([false, true]);
		expect((made.core.named("asset.put")[1]!.args as { upload?: string }).upload).toBe("u1");
		expect([...shown.element.querySelectorAll(".z-about-words")].map((one) => one.textContent)).not.toContain("film.mov");
	});

	it("asks before a file over 64 MB is sent, and sends none over 2 GB", async () => {
		const made = deck({ agents: [agent("ada")] });
		const shown = await chatWith(made);
		made.core.hold = true;
		const sized = (name: string, size: number) => Object.defineProperty(new File([new Uint8Array(8)], name), "size", { value: size });
		const dropped = async (file: File) => {
			const drop = new Event("drop", { bubbles: true, cancelable: true });
			Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
			shown.element.querySelector(".z-composer")!.dispatchEvent(drop);
			await settled();
		};
		const question = () => document.querySelector<HTMLElement>(".a-ask");
		// told no: nothing is sent, and no chip stands for it
		await dropped(sized("film.mov", 1.5 * 1024 ** 3));
		expect([question()?.getAttribute("aria-label"), question()?.querySelector("p")?.textContent]).toEqual(["Upload film.mov?", "It is 1.5 GB. That takes a while to upload, and as much room in the deck."]);
		expect(shown.element.querySelector(".z-uploading")).toBeNull();
		[...question()!.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click();
		await settled();
		expect([question(), shown.element.querySelector(".z-uploading"), made.core.named("asset.put").length]).toEqual([null, null, 0]);
		// told yes: it is on its way
		await dropped(sized("film.mov", 1.5 * 1024 ** 3));
		[...question()!.querySelectorAll("button")].find((button) => button.textContent === "Upload")!.click();
		await settled();
		expect(shown.element.querySelector(".z-uploading .z-about-words")?.textContent).toBe("film.mov");
		expect(made.core.named("asset.put")).toHaveLength(1);
		// past what the deck takes: said, never asked, never sent
		await dropped(sized("disk.img", 3 * 1024 ** 3));
		expect(question()).toBeNull();
		expect(document.querySelector(".a-notice")?.textContent).toBe("disk.img is 3 GB: the largest file the deck takes is 2 GB");
		expect(made.core.named("asset.put")).toHaveLength(1);
	});

	it("shows words the agent has not read at the foot, and gives them back to the field when they are recalled", async () => {
		const unread = { steer: "s1", turn: "t1", message: "and the totals too" };
		const working = agent("ada", { status: "working", can: { steer: "next-step", recall: true }, steers: [unread] });
		const made = deck({
			agents: [working],
			events: { ada: [said("message", { text: "tidy this" }, { author: "person" }), said("tool.call", { name: "Read", title: "Reading the plan" })] },
			answers: { "agent.recall": () => ({ message: "and the totals too" }) },
		});
		const shown = await chatWith(made);
		const waits = shown.element.querySelector<HTMLElement>(".z-said-unread")!;
		expect(waits.querySelector(".z-md")!.textContent).toBe("and the totals too");
		expect(waits.querySelector(".z-said-waits span")!.textContent).toBe("Not read yet");
		// after what was said and done, before the line that says the agent thinks
		expect(waits.previousElementSibling!.classList.contains("z-did-run")).toBe(true);
		waits.querySelector<HTMLButtonElement>(".z-said-recall")!.click();
		await settled();
		expect(made.core.named("agent.recall")[0]!.args).toEqual({ agent: "ada", steer: "s1" });
		expect(field(shown).value).toBe("and the totals too");
		// the core says they are gone: nothing waits any more
		made.changed({ ...working, steers: [] });
		await settled();
		expect(shown.element.querySelector(".z-said-unread")).toBeNull();
	});

	it("says the words are part of the turn when the agent read them before they could be recalled", async () => {
		const working = agent("ada", { status: "working", can: { steer: "next-step", recall: true }, steers: [{ steer: "s1", turn: "t1", message: "one more" }] });
		const refuse = () => {
			throw Object.assign(new Error("the agent has read these words already: they are part of its turn now"), { code: "conflict" });
		};
		const made = deck({ agents: [working], events: { ada: [said("message", { text: "tidy this" }, { author: "person" })] }, answers: { "agent.recall": refuse } });
		const shown = await chatWith(made);
		shown.element.querySelector<HTMLButtonElement>(".z-said-recall")!.click();
		await settled();
		expect(field(shown).value).toBe("");
		// read, they are said in the conversation as added to the turn
		made.changed({ ...working, steers: [] });
		made.hears("ada", said("message", { text: "one more", steered: true }, { author: "person" }));
		await settled();
		expect(shown.element.querySelector(".z-said-unread")).toBeNull();
		expect([...shown.element.querySelectorAll(".z-said-mine")].at(-1)!.textContent).toContain("Added to the turn");
	});

	it("has nothing between the conversation and the composer, and nothing under the composer", async () => {
		const shown = await chatWith(deck({ agents: [agent("ada", { status: "working" })] }));
		expect([...shown.element.children].map((part) => part.className.split(" ").at(-1))).toEqual(["z-chat-head", "z-chat-tabs", "z-chat-body", "z-composer"]);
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
