// @vitest-environment node

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { backgroundOf, commandOf, contentOf, decisionOf, filesOf, formQuestions, formValue, helperTitle, modelsOf, permissionAsk, summaryOf, takeEvents, titleOf, todoItems, tokensOf, wokenBy, writtenBy } from "./events.ts";
import { CAN, opencodeListed } from "./listing.ts";
import { opencodeConfines } from "./sandbox.ts";
import { contextOf, limitHit, limitsOf } from "./usage.ts";

describe("what OpenCode says, in the contract's words", () => {
	test("a helper is called by the task it was handed, and ends with its last words on one line", () => {
		expect(helperTitle({ agent: "general", description: "Create hello.txt", prompt: "a long brief" })).toBe("Create hello.txt");
		expect(helperTitle({ agent: "explore" })).toBe("The explore helper");
		expect(helperTitle(undefined)).toBe("A helper");
		expect(helperTitle({ prompt: "x".repeat(100) })).toHaveLength(60);
		expect(summaryOf("Wrote it.\n\n  All done.  ")).toBe("Wrote it. All done.");
		expect(summaryOf("y".repeat(300))).toHaveLength(200);
	});

	test("a background result names what ended and how, and says why the agent went on", () => {
		const result = backgroundOf('<background-result kind="subagent" sessionID="ses_1" state="completed" description="Create hello.txt">\ndone\n</background-result>');
		expect(result).toEqual({ kind: "subagent", session: "ses_1", state: "completed", description: "Create hello.txt" });
		expect(backgroundOf("just words")).toBeNull();
		expect(wokenBy(result)).toBe("Create hello.txt finished");
		expect(wokenBy(result, "Its own title")).toBe("Its own title finished");
		expect(wokenBy({ kind: "subagent", state: "error", description: "" })).toBe("A helper failed");
		expect(wokenBy({ kind: "shell", state: "completed", description: "" })).toBe("Background work finished");
		expect(wokenBy(null)).toBe("The agent went on by itself");
	});

	test("server-sent events are taken whole, the rest kept for the next chunk", () => {
		const first = takeEvents('data: {"type":"a"}\n\n: heartbeat\n\ndata: {"type":"b"');
		expect(first.events).toEqual([{ type: "a" }]);
		const second = takeEvents(`${first.rest}}\r\n\r\n`);
		expect(second.events).toEqual([{ type: "b" }]);
		expect(second.rest).toBe("");
	});

	test("a permission request is a question with the tool and its input", () => {
		const asked = permissionAsk({ id: "per_1", action: "edit", resources: ["notes.txt"] }, { name: "write", input: { path: "cards/a/notes.txt" } });
		expect(asked).toEqual({ question: "Allow Writing a/notes.txt?", choices: ["Allow", "Always allow", "Deny"], detail: { tool: "write", input: { path: "cards/a/notes.txt" } } });
		const outside = permissionAsk({ action: "external_directory", resources: ["/etc/*"] });
		expect(outside.question).toBe("Allow reaching outside the deck (/etc/*)?");
		expect(outside.detail.tool).toBe("external_directory");
		expect(permissionAsk({ action: "zimmo_canvas_insert", resources: ["*"] }).question).toBe("Allow canvas insert?");
		expect([decisionOf("Allow"), decisionOf("Always allow"), decisionOf("Deny"), decisionOf(null)]).toEqual(["once", "always", "reject", "reject"]);
	});

	test("a form's fields are questions, answered with the values the form wants", () => {
		const form = { title: "Questions", fields: [
			{ key: "q0", title: "Colour", description: "Red or blue?", type: "string", options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] },
			{ key: "ok", title: "Go on?", type: "boolean" },
			{ key: "secret", type: "string", hidden: true },
		] };
		const questions = formQuestions(form);
		expect(questions).toEqual([
			{ key: "q0", type: "string", question: "Red or blue?", choices: ["Red", "Blue"], header: "Colour" },
			{ key: "ok", type: "boolean", question: "Go on?", choices: ["Yes", "No"] },
		]);
		expect(formValue(questions[0]!, form.fields[0]!.options, "Blue")).toBe("blue");
		expect(formValue(questions[0]!, form.fields[0]!.options, "Green")).toBe("Green");
		expect(formValue(questions[1]!, undefined, "Yes")).toBe(true);
		expect(formValue({ key: "m", type: "multiselect", question: "", choices: [] }, [{ value: "a", label: "A" }], "A, B")).toEqual(["a", "B"]);
	});

	test("tool calls get a line a person reads, and writers name their files", () => {
		expect(titleOf("shell", { command: "npm test\nmore" })).toBe("Running npm test");
		expect(titleOf("zimmo_canvas_insert", {})).toBe("canvas insert");
		expect(writtenBy("write", { path: "a.txt" }, "/deck")).toEqual(["/deck/a.txt"]);
		expect(writtenBy("edit", { filePath: "/abs/b.md" }, "/deck")).toEqual(["/abs/b.md"]);
		expect(writtenBy("read", { path: "a.txt" }, "/deck")).toEqual([]);
		expect(contentOf([{ type: "text", text: "one" }, { type: "file", uri: "x", mime: "image/png", name: "shot.png" }])).toBe("one\n[shot.png]");
	});

	test("a slash command of OpenCode's is a command; /compact always is", () => {
		expect(commandOf("/review the diff", ["review"])).toEqual({ name: "review", text: "the diff" });
		expect(commandOf("/compact", [])).toEqual({ name: "compact", text: "" });
		expect(commandOf("/unknown thing", ["review"])).toBeNull();
		expect(commandOf("not a command", ["review"])).toBeNull();
	});

	test("chat models are listed as provider/model with their window and thinking levels", () => {
		const models = modelsOf([
			{ id: "m1", modelID: "m1", providerID: "opencode", type: "chat", name: "M1", limit: { context: 1000 }, variants: [{ id: "minimal" }, { id: "low" }, { id: "max" }] },
			{ id: "e", providerID: "opencode", type: "embedding", name: "E" },
			{ id: "off", providerID: "x", type: "chat", enabled: false },
		]);
		expect(models).toEqual([{ id: "default", title: "Default" }, { id: "opencode/m1", title: "M1", window: 1000, effort: ["low", "max"], about: "opencode" }]);
		expect(tokensOf({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } })).toBe(15);
	});

	test("list offers it without installing, says how a key is paid, and declares a sandbox only where it confines", async () => {
		const listed = await opencodeListed();
		expect(listed.ready).toBe(true);
		expect(listed.auth).toEqual({ key: "OPENCODE_API_KEY", keyTitle: "OpenCode Zen API key" });
		expect(listed.can.sandbox).toEqual(opencodeConfines() ?? undefined);
		expect(CAN.steer).toBe("next-step");
		expect(CAN).toMatchObject({ images: true, todo: true, stream: true, context: true, rewindFiles: true, usage: ["tokens", "cost", "context", "limits"] });
		expect(opencodeConfines("darwin")).toEqual({ files: true, commands: "all" });
		expect(opencodeConfines("linux", () => true)).toEqual({ files: true, commands: "all" });
		expect(opencodeConfines("linux", () => false)).toBeNull();
		expect(opencodeConfines("win32", () => true)).toBeNull();
	});

	test("the todowrite list is the whole to-do list; a task given up is off it", () => {
		const items = todoItems({ todos: [{ content: "Read", status: "completed" }, { content: "Draw", status: "in_progress" }, { content: "Ask", status: "pending" }, { content: "Gone", status: "cancelled" }] });
		expect(items).toEqual([{ text: "Read", state: "done" }, { text: "Draw", state: "active" }, { text: "Ask", state: "pending" }]);
		expect(todoItems(undefined)).toEqual([]);
	});

	test("an attached picture in the deck's assets goes as a data: URL with its name; other files do not", () => {
		const deck = mkdtempSync(join(tmpdir(), "zc-opencode-files-"));
		mkdirSync(join(deck, "assets", "p"), { recursive: true });
		writeFileSync(join(deck, "assets", "p", "dot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		writeFileSync(join(deck, "assets", "p", "notes.txt"), "words");
		try {
			expect(filesOf(["#asset/p/dot.png", "#asset/p/notes.txt", "#asset/../../etc/passwd.png", "#card/x", 7], deck)).toEqual([{ uri: "data:image/png;base64,iVBORw==", name: "dot.png" }]);
			expect(filesOf(undefined, deck)).toEqual([]);
		} finally {
			rmSync(deck, { recursive: true, force: true });
		}
	});

	test("OpenCode's context usage is the breakdown: its parts in the window's order, then what is kept and what is free", () => {
		const info = {
			estimatedTotal: 900,
			window: { measured: 1200, limit: 10000, reserve: 2000, model: { providerID: "opencode", id: "free-one" } },
			buckets: [
				{ id: "chat", tokens: 300, items: [{ label: "hello", tokens: 300 }] },
				{ id: "something_new", tokens: 50, items: [] },
				{ id: "baseline", tokens: 600, items: [{ label: "date", tokens: 10 }, { label: "Model system prompt", tokens: 590 }] },
				{ id: "mcp", tokens: 250, items: [{ label: "zimmo_ab_canvas_read", tokens: 200 }, { label: "mine_search", tokens: 50 }] },
				{ id: "notices", tokens: 0, items: [] },
			],
		};
		expect(contextOf(info, "zimmo_ab")).toEqual({
			model: "opencode/free-one",
			used: 1200,
			max: 10000,
			parts: [
				{ id: "baseline", name: "System prompt", tokens: 600, kind: "used", items: [{ name: "Model system prompt", tokens: 590 }, { name: "date", tokens: 10 }] },
				{ id: "mcp", name: "ZimmoCanvas and MCP tools", tokens: 250, kind: "used", items: [{ name: "canvas.read", tokens: 200 }, { name: "mine_search", tokens: 50 }] },
				{ id: "chat", name: "Conversation", tokens: 300, kind: "used", items: [{ name: "hello", tokens: 300 }] },
				{ id: "something_new", name: "something_new", tokens: 50, kind: "used" },
				{ id: "reserve", name: "Kept for compacting", tokens: 2000, kind: "reserve" },
				{ id: "free", name: "Free", tokens: 6800, kind: "free" },
			],
		});
		// before the first step the estimate stands in; a long list is cut to twelve lines
		const many = { estimatedTotal: 900, window: { measured: 0, limit: 1000 }, buckets: [{ id: "files", tokens: 900, items: Array.from({ length: 20 }, (_, at) => ({ label: `f${at}`, tokens: 45 })) }] };
		const cut = contextOf(many)!;
		expect(cut.used).toBe(900);
		expect(cut.model).toBe("default");
		expect(cut.parts[0]!.items).toHaveLength(12);
		expect(cut.parts[0]!.items!.at(-1)).toEqual({ name: "and 9 more", tokens: 405 });
		expect(cut.parts.at(-1)).toEqual({ id: "free", name: "Free", tokens: 100, kind: "free" });
		expect(contextOf(null)).toBeNull();
	});

	test("OpenCode Go's meters and the Console's budgets are plan limits; a turn that failed at one is told as a limit", () => {
		const limits = limitsOf({
			workspace: { id: "w" },
			go: { rolling: { percent: 100, limited: true, resetsAt: 5 }, weekly: { percent: 85, limited: false, resetsAt: 6 }, monthly: { percent: 10, limited: false, resetsAt: 7 } },
			budgets: [{ id: "b1", limit: 20, spent: 5, picked: true, resetsAt: 8 }, { id: "b2", limit: 10, spent: 10, picked: false, resetsAt: 9 }],
		});
		expect(limits).toEqual([
			{ window: "five_hour", used: 1, resets: 5, status: "rejected" },
			{ window: "seven_day", used: 0.85, resets: 6, status: "warning" },
			{ window: "monthly", used: 0.1, resets: 7, status: "allowed" },
			{ window: "budget_b1", used: 0.25, resets: 8, status: "allowed" },
			{ window: "budget_b2", used: 1, resets: 9, status: "rejected", picked: false },
		]);
		expect(limitHit(limits)).toEqual({ window: "five_hour", resets: 5 });
		// a budget that does not apply to the model in use stops nothing
		expect(limitHit(limits.slice(1))).toBeNull();
		expect(limitsOf(null)).toEqual([]);
	});
});
