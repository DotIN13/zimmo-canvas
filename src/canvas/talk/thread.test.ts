// The status of a thread, in one line (spec 3.5): what the open composer's line says, and what the
// folded composer reads in place of its placeholder.

import { describe, expect, test } from "vitest";
import type { Said } from "./made.ts";
import { foldedStatus, howWords, openAsk, planWords, rowsOf, statusOf, waitingAsk, type Plan } from "./thread.ts";

let seq = 0;
const event = (kind: string, data: Record<string, unknown>, author?: "agent" | "person"): Said => ({ seq: ++seq, turn: "t1", time: 0, kind, ...(author ? { author } : {}), data });
const mine = (text: string) => event("message", { text }, "person");
const said = (text: string) => event("message", { text }, "agent");
const call = (id: string, title: string, name = "Think") => event("tool.call", { id, name, title, input: {} });
const result = (use: string) => event("tool.result", { use, content: "done", error: false });
const rows = (events: Said[]) => rowsOf(events, "/deck", []);
const title = (url: string) => url.slice(1);
const ada = (status: string) => ({ name: "Ada", status });

describe("the status line", () => {
	test("before anything was said it says the agent is ready", () => {
		expect(statusOf([], ada("idle"), title)).toMatchObject({ words: "Ada is ready", running: false, tool: true });
	});

	test("a message sent and not yet taken up says the agent is working on it", () => {
		expect(statusOf(rows([mine("count the seats")]), ada("working"), title)).toMatchObject({ words: "Ada is working on it", running: true });
	});

	test("while the agent works it is the newest tool's title, and it spins until the agent rests", () => {
		const during = [mine("count"), call("a", "Reading the message")];
		expect(statusOf(rows(during), ada("working"), title)).toMatchObject({ words: "Reading the message", running: true, tool: true });
		// the tool answered and the agent thinks on: still at work
		expect(statusOf(rows([...during, result("a")]), ada("working"), title)).toMatchObject({ words: "Reading the message", running: true });
		expect(statusOf(rows([...during, result("a")]), ada("stopped"), title)).toMatchObject({ words: "Reading the message", running: false });
	});

	test("a reply is its newest line, in the agent's own voice", () => {
		const status = statusOf(rows([mine("count"), said("You said: count\n\nIt was about the seats.")]), ada("idle"), title);
		expect(status).toMatchObject({ words: "It was about the seats.", running: false, tool: false });
	});

	test("a question that waits is the question, with its answers to give", () => {
		const asked = rows([mine("ask first"), event("ask", { ask: "q1", question: "Shall I say it back?", choices: ["Yes", "No"] })]);
		const status = statusOf(asked, ada("asking"), title);
		expect(status.words).toBe("Ada asks: Shall I say it back?");
		expect(status.ask?.choices).toEqual(["Yes", "No"]);
		expect(openAsk(asked, "asking")?.ask).toBe("q1");
	});

	test("a question answered no longer waits", () => {
		const answered = rows([mine("ask first"), event("ask", { ask: "q1", question: "Shall I?" }), event("answer", { ask: "q1", value: "Yes" })]);
		expect(openAsk(answered, "working")).toBeUndefined();
		expect(statusOf(answered, ada("working"), title).ask).toBeUndefined();
	});

	test("an agent that asks before its question has been read still says it asks", () => {
		expect(statusOf([], ada("asking"), title)).toMatchObject({ words: "Ada asks a question", running: false });
	});

	test("what a turn made is named", () => {
		const made = rowsOf([mine("make it"), call("a", "Made a card", "card.create"), event("tool.result", { use: "a", content: "#card/seats", error: false })], "/deck", ["#card/seats"]);
		expect(statusOf(made, ada("idle"), title).words).toBe("Made card/seats");
	});
});

describe("the question an agent waits on", () => {
	const ask = (id: string, question: string) => event("ask", { ask: id, question, choices: ["Yes", "No"] });
	const answer = (id: string) => event("answer", { ask: id, value: "Yes" });

	test("is the newest one no answer followed", () => {
		expect(waitingAsk([ask("a1", "First?"), answer("a1"), ask("a2", "Second?")])?.question).toBe("Second?");
		expect(waitingAsk([ask("a1", "First?"), answer("a1")])).toBeUndefined();
		expect(waitingAsk([])).toBeUndefined();
	});

	test("is found when a runtime that started again asks under an id it used before", () => {
		expect(waitingAsk([ask("a1", "First?"), answer("a1"), ask("a1", "Again?")])).toMatchObject({ ask: "a1", question: "Again?" });
	});

	test("comes with Yes and No when the runtime named no answers", () => {
		expect(waitingAsk([event("ask", { ask: "a1", question: "Go on?" })])?.choices).toEqual(["Yes", "No"]);
	});
});

describe("the folded composer", () => {
	const working = statusOf(rows([mine("count"), call("a", "Reading the message")]), ada("working"), title);

	test("at rest it keeps its placeholder: there is no status to read", () => {
		expect(foldedStatus(statusOf([], ada("idle"), title), ada("idle"))).toBeUndefined();
		expect(foldedStatus(working, ada("stopped"))).toBeUndefined();
		expect(foldedStatus(working, undefined)).toBeUndefined();
	});

	test("while the agent works it reads the same status as the open line", () => {
		expect(foldedStatus(working, ada("working"))).toBe(working);
	});

	test("while the agent asks it reads the question", () => {
		const asked = statusOf(rows([mine("ask"), event("ask", { ask: "q2", question: "Keep it?" })]), ada("asking"), title);
		expect(foldedStatus(asked, ada("asking"))?.words).toBe("Ada asks: Keep it?");
	});
});

describe("going back and adding to a turn", () => {
	const at = (turn: string, kind: string, data: Record<string, unknown>, author?: "agent" | "person"): Said => ({ seq: ++seq, turn, time: 0, kind, ...(author ? { author } : {}), data });
	test("words added to a running turn are marked as such", () => {
		const shown = rows([at("u1", "message", { text: "count" }, "person"), at("u1", "message", { text: "and the chairs", steered: true }, "person")]);
		expect(shown.map((row) => row.kind === "mine" && row.steered === true)).toEqual([false, true]);
	});
	test("a rewind takes away the turns it went back past and leaves a note", () => {
		const shown = rows([
			at("u1", "message", { text: "one" }, "person"),
			at("u1", "message", { text: "said one" }, "agent"),
			at("u2", "message", { text: "two" }, "person"),
			at("u2", "message", { text: "said two" }, "agent"),
			at("u2", "status", { rewound: "u2", undone: 1 }),
		]);
		expect(shown.map((row) => ("text" in row ? row.text : row.kind))).toEqual(["one", "said one", "Went back to before a message, and took back what 1 turn changed"]);
	});
	test("a compacting is a note with how much it took away", () => {
		const shown = rows([at("u3", "status", { compacted: { before: 812000, after: 64000 } })]);
		expect(shown[0]).toMatchObject({ kind: "note", text: "The conversation was shortened, from 812k to 64k tokens" });
	});
});

describe("a personal assistant's thread (3.21)", () => {
	const plan = (state: Plan["state"], tasks: Plan["tasks"][number]["state"][]): Plan => ({
		id: "p_1",
		agent: "pip",
		state,
		tasks: tasks.map((one, at) => ({ title: `Task ${at}`, brief: "b", agent: "ada", how: "start", state: one })),
	});
	test("a plan is one row, where it was made, as it now is", () => {
		const rows = rowsOf([mine("two things"), event("plan", { ...plan("waiting", ["planned", "planned"]) }, "agent"), event("message", { text: "News", from: { kind: "core" } }, "agent"), event("plan", { ...plan("sent", ["done", "sent"]) }, "agent")], "", []);
		expect(rows.map((row) => row.kind)).toEqual(["mine", "plan", "relayed"]);
		const shown = rows[1]!;
		expect(shown.kind === "plan" && shown.plan.state).toBe("sent");
	});
	test("a message from another agent is relayed, not the agent's own words", () => {
		const rows = rowsOf([event("message", { text: "A task from Pip", from: { kind: "agent", id: "pip" } }, "agent"), said("On it")], "", []);
		expect(rows[0]).toMatchObject({ kind: "relayed", from: "pip", text: "A task from Pip" });
		expect(rows[1]).toMatchObject({ kind: "said", text: "On it" });
	});
	test("a plan and how its tasks go are said in plain words", () => {
		expect(planWords(plan("waiting", ["planned", "dropped"]))).toBe("A plan of 1 task waits for you");
		expect(planWords(plan("sent", ["done", "sent"]))).toBe("1 of 2 tasks at work");
		expect(planWords(plan("sent", ["done", "failed"]))).toBe("All 2 tasks came back");
		expect(howWords({ how: "queue", ahead: 2 })).toBe("Waits behind 2");
		expect(howWords({ how: "steer" })).toBe("Added to its work");
	});
});

describe("helper agents (E.2 helpers)", () => {
	const helper = (data: Record<string, unknown>) => event("helper", data);
	const step = (kind: string, data: Record<string, unknown>) => event(kind, { ...data, helper: "h1" });

	test("a helper is one row where it began, its steps inside, kept up to date after its turn ended", () => {
		const events = [
			mine("look it up"),
			helper({ id: "h1", title: "Look it up", state: "running" }),
			step("tool.call", { id: "c1", name: "Search", title: "Searching", input: {} }),
			said("I asked a helper."),
			event("usage", {}),
			step("tool.result", { use: "c1", content: "found it", error: false }),
			step("message", { text: "It is blue." }),
			helper({ id: "h1", title: "Look it up", state: "done", summary: "It is blue." }),
			event("status", { begun: "Look it up finished" }),
		];
		const shown = rows(events);
		const row = shown.find((one) => one.kind === "helper");
		expect(row).toMatchObject({ kind: "helper", title: "Look it up", state: "done", summary: "It is blue.", said: "It is blue." });
		expect(row?.kind === "helper" && row.calls.map((did) => [did.title, did.result])).toEqual([["Searching", "found it"]]);
		// its steps are not among the agent's own rows
		expect(shown.filter((one) => one.kind === "did")).toHaveLength(0);
		expect(shown.at(-1)).toMatchObject({ kind: "note", text: "Went on by itself: Look it up finished" });
	});

	test("while only helpers work, the line says so, and the folded composer shows it", () => {
		const resting = { name: "Ada", status: "idle", helpers: [{ title: "Look it up" }] };
		const status = statusOf(rows([said("Done for now.")]), resting, title);
		expect(status).toMatchObject({ words: "Helper working: Look it up", running: true });
		expect(foldedStatus(status, resting)).toBe(status);
		expect(statusOf([], { ...resting, helpers: [{ title: "A" }, { title: "B" }] }, title).words).toBe("2 helpers working");
	});

	test("a helper's question says whose it is", () => {
		const events = [helper({ id: "h1", title: "Look it up", state: "running" }), event("ask", { ask: "a1", question: "Read the web?", choices: ["Yes", "No"], helper: "h1" })];
		expect(rows(events).find((one) => one.kind === "ask")).toMatchObject({ question: "Look it up: Read the web?" });
	});
});

describe("the to-do list (E.2 todo)", () => {
	test("one checklist row per turn, where it first came, kept as it now is; the line says how far it is", () => {
		const list = (states: string[]) => event("todo", { items: states.map((state, at) => ({ text: `Step ${at + 1}`, state })) });
		const shown = rows([mine("go"), list(["active", "pending"]), call("c1", "Reading"), list(["done", "active"])]);
		const todo = shown.filter((one) => one.kind === "todo");
		expect(todo).toHaveLength(1);
		expect(todo[0]).toMatchObject({ items: [{ text: "Step 1", state: "done" }, { text: "Step 2", state: "active" }] });
		expect(statusOf(rows([mine("go"), list(["done", "active", "pending"])]), ada("working"), title).words).toBe("1 of 3 done: Step 2");
	});
});
