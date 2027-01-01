import { describe, expect, it } from "vitest";
import type { Json } from "../../api/gen/api.ts";
import { canSteer, talkWith } from "./talk.ts";
import { agent, deck, said, settled } from "./testing.ts";

describe("one agent's conversation, kept live (D.17)", () => {
	it("reads the conversation, then follows what only its watchers are told", async () => {
		const made = deck({ agents: [agent("ada")], events: { ada: [said("message", { text: "hello" }, { author: "person" })] } });
		const talk = talkWith(made.zimmo, "ada");
		await settled();
		expect(talk.read()).toBe(true);
		expect(talk.rows()).toHaveLength(1);
		// it watches the agent's own URL: what a conversation says reaches only those who do
		expect([...made.core.hearing].some((one) => one.about === "#agent/ada" && one.names.includes("agent.event"))).toBe(true);
		let told = 0;
		talk.on(() => told++);
		made.hears("ada", said("message", { text: "hello back" }));
		made.hears("bo", said("message", { text: "not for this one" }));
		await settled();
		expect(talk.rows()).toHaveLength(2);
		expect(told).toBe(1);
	});

	it("shows the reply as it is written, and replaces it with the whole message", async () => {
		const made = deck({ agents: [agent("ada", { status: "working" })] });
		const talk = talkWith(made.zimmo, "ada");
		await settled();
		made.core.tell("agent.delta", { agent: "ada", turn: "t1", text: "Dra" } as unknown as Json);
		made.core.tell("agent.delta", { agent: "ada", turn: "t1", text: "wing" } as unknown as Json);
		const writing = talk.rows().at(-1);
		expect(writing).toMatchObject({ kind: "said", text: "Drawing", streaming: true });
		made.hears("ada", said("message", { text: "Drawing it now." }));
		expect(talk.rows().some((row) => "streaming" in row && row.streaming)).toBe(false);
	});

	it("sends a message with what it is about: the first is the subject, the rest go with it", async () => {
		const made = deck({ agents: [agent("ada")] });
		const talk = talkWith(made.zimmo, "ada");
		await talk.send("look at this", { about: ["#canvas/plans", "#card/chart"], selection: ["box"], attachments: ["#asset/plans/a.png"], after: true });
		expect(made.core.named("agent.send")[0]!.args).toEqual({ agent: "ada", message: "look at this", when: "after", subject: "#canvas/plans", selection: ["box"], attachments: ["#card/chart", "#asset/plans/a.png"] });
		await talk.send("and this");
		expect(made.core.named("agent.send")[1]!.args).toEqual({ agent: "ada", message: "and this", when: "now", selection: [], attachments: [] });
	});

	it("stops, answers and works the queue with one call each", async () => {
		const made = deck({ agents: [agent("ada", { status: "asking" })] });
		const talk = talkWith(made.zimmo, "ada");
		await made.zimmo.call("agent.list", {});
		await settled();
		expect(talk.busy()).toBe(true);
		await talk.stop();
		await talk.answer("a1", "Yes");
		await talk.queued("remove", "t9");
		expect(made.core.named("agent.stop")[0]!.args).toEqual({ agent: "ada" });
		expect(made.core.named("agent.answer")[0]!.args).toEqual({ agent: "ada", ask: "a1", value: "Yes" });
		expect(made.core.named("agent.queue")[0]!.args).toEqual({ agent: "ada", action: "remove", turn: "t9" });
	});

	it("keeps no more than the newest events of a long conversation, but not while the older ones are read", async () => {
		const made = deck({ agents: [agent("ada")] });
		const talk = talkWith(made.zimmo, "ada");
		await settled();
		let reading = true;
		talk.mayForget(() => !reading);
		const say = (count: number) => { for (let n = 0; n < count; n++) made.hears("ada", said("message", { text: `line ${n}` })); };
		say(650);
		expect(talk.events()).toHaveLength(650);
		reading = false;
		say(1);
		expect(talk.events()).toHaveLength(250);
		expect(talk.events().at(-1)!.data).toMatchObject({ text: "line 0" });
		say(100);
		expect(talk.events()).toHaveLength(350);
	});

	it("hears nothing more once it is closed", async () => {
		const made = deck({ agents: [agent("ada")] });
		const talk = talkWith(made.zimmo, "ada");
		await settled();
		const before = made.core.hearing.size;
		talk.close();
		expect(made.core.hearing.size).toBe(before - 1);
		made.hears("ada", said("message", { text: "late" }));
		expect(talk.rows()).toHaveLength(0);
	});

	it("knows which agents take words during a turn", () => {
		expect(canSteer(agent("ada", { can: { steer: "next-step" } } as never))).toBe(true);
		expect(canSteer(agent("ada"))).toBe(false);
	});
});
