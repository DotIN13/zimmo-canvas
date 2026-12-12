// The status of a thread, in one line (spec 3.5): what the open composer's line says, and what the
// folded composer reads in place of its placeholder.

import { describe, expect, test } from "vitest";
import type { Said } from "./made.ts";
import { foldedStatus, openAsk, rowsOf, statusOf, waitingAsk } from "./thread.ts";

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
