// @vitest-environment node
// The Claude runtime's checks (spec E.2, E.8): its mapping functions, and whole turns through the
// sidecar against a stand-in of the Claude Agent SDK (stand-ins/claude-sdk.mjs), so nothing here
// costs money. Claude's agents share one sidecar process, so every whole-turn check runs it shared.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { todosOf } from "../words.ts";
import { claude as claudeRuntime } from "./claude.ts";
import { limitOf, mainLoopOf, oneLine, totalOf } from "./events.ts";
import { forkedFromOf, lineageOf, pairOf } from "./sessions.ts";
import { ownSkills } from "./skills.ts";

type Line = Record<string, any>;

describe("mapping", () => {
	test("a plan limit's utilization is already a fraction, and resets come in seconds", () => {
		expect(limitOf({ status: "allowed", utilization: 0.01, resetsAt: 1_800_000_000, rateLimitType: "seven_day" })).toEqual({ window: "seven_day", used: 0.01, resets: 1_800_000_000_000, status: "allowed" });
		// past the cap reads above 1, and stays so
		expect(limitOf({ status: "rejected", utilization: 1.2 })).toMatchObject({ window: "five_hour", used: 1.2, resets: null, status: "rejected" });
		expect(limitOf({ status: "allowed_warning" })).toMatchObject({ used: null, status: "warning" });
		expect(limitOf(null)).toBeNull();
	});

	test("tokens count every model, with the cache read and written", () => {
		expect(totalOf({ a: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 30, cacheCreationInputTokens: 4 }, b: { inputTokens: 5, outputTokens: 6 } })).toBe(48);
		expect(totalOf(undefined)).toBeNull();
		expect(mainLoopOf({ input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 })).toBe(10);
	});

	test("a fork's messages are paired with the originals by what they are, in order", () => {
		const user = (uuid: string, text: string) => ({ type: "user", uuid, message: { role: "user", content: text } });
		const before = [user("a", "one"), { type: "assistant", uuid: "b", message: { id: "m1" } }, user("c", "two")];
		const after = [user("x", "one"), { type: "assistant", uuid: "y", message: { id: "m1" } }, user("z", "two")];
		expect([...pairOf(before, after)]).toEqual([["a", "x"], ["b", "y"], ["c", "z"]]);
		// a message missing from the copy is left out, and the rest still pair
		expect([...pairOf(before, [after[0], after[2]])]).toEqual([["a", "x"], ["c", "z"]]);
	});

	test("a fork made in another process is paired from its transcript's forkedFrom", () => {
		const home = mkdtempSync(join(tmpdir(), "zc-claude-home-"));
		mkdirSync(join(home, "projects", "-deck"), { recursive: true });
		const lines = [{ type: "summary" }, { type: "user", uuid: "new-1", forkedFrom: { sessionId: "old", messageUuid: "old-1" } }, { type: "assistant", uuid: "new-2", forkedFrom: { sessionId: "old", messageUuid: "old-2" } }];
		writeFileSync(join(home, "projects", "-deck", "s1.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\nnot json\n`);
		expect([...forkedFromOf("s1", { CLAUDE_CONFIG_DIR: home })]).toEqual([["old-1", "new-1"], ["old-2", "new-2"]]);
		expect(forkedFromOf("missing", { CLAUDE_CONFIG_DIR: home }).size).toBe(0);
	});

	test("a TodoWrite list becomes the todo event's items, in E.1's states", () => {
		const todos = [
			{ content: "Read the brief", status: "completed", activeForm: "Reading the brief" },
			{ content: " Write the draft ", status: "in_progress", activeForm: "Writing the draft" },
			{ content: "Check it", status: "pending", activeForm: "Checking it" },
			{ content: "", status: "pending" },
			{ status: "pending" },
		];
		expect(todosOf(todos)).toEqual([
			{ text: "Read the brief", state: "done" },
			{ text: "Write the draft", state: "active" },
			{ text: "Check it", state: "pending" },
		]);
		expect(todosOf([{ content: "Odd", status: "later" }])).toEqual([{ text: "Odd", state: "pending" }]);
		expect(todosOf(undefined)).toEqual([]);
	});

	test("a copy's transcript says which conversation it came from, each message's old id by its new", () => {
		const home = mkdtempSync(join(tmpdir(), "zc-claude-home-"));
		mkdirSync(join(home, "projects", "-deck"), { recursive: true });
		const lines = [{ type: "user", uuid: "new-1", forkedFrom: { sessionId: "old", messageUuid: "old-1" } }, { type: "user", uuid: "own-1" }];
		writeFileSync(join(home, "projects", "-deck", "copy.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
		writeFileSync(join(home, "projects", "-deck", "first.jsonl"), `${JSON.stringify({ type: "user", uuid: "a" })}\n`);
		const lineage = lineageOf("copy", { CLAUDE_CONFIG_DIR: home })!;
		expect(lineage.parent).toBe("old");
		expect([...lineage.back]).toEqual([["new-1", "old-1"]]);
		expect(lineageOf("first", { CLAUDE_CONFIG_DIR: home })).toBeNull();
		expect(lineageOf("missing", { CLAUDE_CONFIG_DIR: home })).toBeNull();
	});

	test("a helper's summary is its first line that says something, without markdown", () => {
		expect(oneLine("\n**Found** it: `42`\nmore")).toBe("Found it: 42");
		expect(oneLine("- a point")).toBe("a point");
		expect(oneLine("x".repeat(200))).toHaveLength(160);
		expect(oneLine(undefined)).toBe("");
	});
});

/** A home with the person's own ~/.claude (two skills, a command, settings that must not come along)
 *  and an account's login folder of its own holding one skill of the same name and one of its own. */
function homes() {
	const home = mkdtempSync(join(tmpdir(), "zc-claude-person-"));
	const skill = (folder: string, name: string) => {
		mkdirSync(join(folder, "skills", name), { recursive: true });
		writeFileSync(join(folder, "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n`);
	};
	const personal = join(home, ".claude");
	skill(personal, "drafting");
	skill(personal, "shared");
	// a folder without a SKILL.md is no skill
	mkdirSync(join(personal, "skills", "empty"), { recursive: true });
	mkdirSync(join(personal, "commands"), { recursive: true });
	writeFileSync(join(personal, "commands", "tidy.md"), "Tidy up.\n");
	writeFileSync(join(personal, "settings.json"), JSON.stringify({ hooks: { Stop: [] } }));
	const account = join(home, "account");
	skill(account, "shared");
	skill(account, "billing");
	return { home, personal, account };
}

describe("the person's own skills", () => {
	test("from another login folder, ~/.claude's skills and commands come as the mine plugin, links and nothing else", () => {
		const { home, personal, account } = homes();
		const own = ownSkills({ CLAUDE_CONFIG_DIR: account }, home);
		// the account's by bare name, the person's under mine: a skill both hold is there twice, by two names
		expect(own.names).toEqual(["billing", "shared", "mine:drafting", "mine:shared"]);
		const plugin = own.plugin!;
		expect(JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("mine");
		expect(readlinkSync(join(plugin, "skills"))).toBe(join(personal, "skills"));
		expect(readlinkSync(join(plugin, "commands"))).toBe(join(personal, "commands"));
		for (const left of ["settings.json", "hooks", "agents", ".mcp.json", ".credentials.json"]) expect(existsSync(join(plugin, left))).toBe(false);
		// made again, it is the same folder, and a commands folder removed since is no longer linked
		rmSync(join(personal, "commands"), { recursive: true });
		expect(ownSkills({ CLAUDE_CONFIG_DIR: account }, home).plugin).toBe(plugin);
		expect(existsSync(join(plugin, "commands"))).toBe(false);
	});

	test("when the login folder is ~/.claude itself, its skills load once, by their bare names", () => {
		const { home, personal } = homes();
		expect(ownSkills({}, home)).toEqual({ names: ["drafting", "shared"], plugin: null });
		expect(ownSkills({ CLAUDE_CONFIG_DIR: `${personal}/` }, home)).toEqual({ names: ["drafting", "shared"], plugin: null });
	});
});

// ------------------------------------------------------------------------------------------------
// Whole turns, through the sidecar

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
const SDK = fileURLToPath(new URL("../stand-ins/claude-sdk.mjs", import.meta.url));
const running: { close(): void }[] = [];
afterEach(() => {
	for (const one of running.splice(0)) one.close();
});

/** The shared sidecar running Claude agents against the stand-in SDK, keeping each agent's marks as the core does. */
function sidecar(env: Record<string, string> = {}) {
	const child = spawn(process.execPath, [MAIN, "claude", "--shared"], { env: { ...process.env, ZIMMO_SIDECAR_SDK: SDK, ...env }, stdio: ["pipe", "pipe", "pipe"] });
	const lines: Line[] = [];
	/** Each agent's marks, turn to message, as the core keeps them in its runtime state. */
	const marks: Record<string, Record<string, string>> = {};
	let buffer = "";
	let wake: () => void = () => undefined;
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			const line = JSON.parse(buffer.slice(0, at));
			buffer = buffer.slice(at + 1);
			lines.push(line);
			if (line.type === "mark") (marks[line.for] ??= {})[line.turn] = line.message;
			// the core gives a fork's agent its parent's marks
			if (line.type === "forked") marks[line.agent] = { ...marks[line.for] };
			wake();
		}
	});
	let errors = "";
	child.stderr.on("data", (data: Buffer) => (errors += data.toString()));
	const one = {
		lines,
		marks,
		errors: () => errors,
		send: (line: Line) => child.stdin.write(`${JSON.stringify(line)}\n`),
		/** The first line after `from` that matches, waiting for it up to a time. */
		async until(match: (line: Line) => boolean, ms = 5000, from = 0): Promise<Line> {
			const ends = Date.now() + ms;
			for (;;) {
				const found = lines.slice(from).find(match);
				if (found) return found;
				if (Date.now() > ends) throw new Error(`No such line within ${ms} ms; heard ${JSON.stringify(lines)}\n${errors}`);
				await new Promise<void>((resolve) => {
					wake = resolve;
					setTimeout(resolve, 50);
				});
			}
		},
		start(agent: string, fields: Line = {}) {
			one.send({ type: "start", for: agent, agent, session: null, cwd: deck, permission: "edit", mcp: { url: "http://127.0.0.1:9/mcp", key: "k" }, model: "default", ...fields });
			return one.until((line) => line.type === "ready" && line.for === agent);
		},
		/** Runs one turn to its done; the done line and the words the agent said in it. */
		async turn(agent: string, turn: string, message: string, context: Line = {}) {
			const from = lines.length;
			one.send({ type: "turn", for: agent, turn, message, context });
			const done = await one.until((line) => line.type === "done" && line.for === agent && line.turn === turn, 5000, from);
			const said = lines.slice(from).filter((line) => line.type === "event" && line.kind === "message" && line.for === agent && line.turn === turn).map((line) => line.data.text);
			return { done, said: said.join("\n") };
		},
		close: () => child.kill(),
	};
	running.push(one);
	return one;
}

test("in a shared process a start that failed is kept: later turns end with its words, a turn for no agent ends too", async () => {
	const side = sidecar({ ZIMMO_SIDECAR_SDK: join(deck, "no-such-sdk.mjs") });
	side.send({ type: "start", for: "A", agent: "A", session: null, cwd: deck, permission: "edit", mcp: { url: "http://127.0.0.1:9/mcp", key: "k" }, model: "default" });
	await new Promise((resolve) => setTimeout(resolve, 300));
	const { done } = await side.turn("A", "u1", "hello");
	expect(done.error).toMatch(/could not be loaded/);
	side.send({ type: "context", for: "A", ask: "c1" });
	expect((await side.until((line) => line.type === "context" && line.ask === "c1")).error).toMatch(/could not be loaded/);
	const lost = await side.turn("Z", "u1", "hello");
	expect(lost.done.error).toMatch(/not running/);
});

const deck = mkdtempSync(join(tmpdir(), "zc-claude-deck-"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe("whole turns against the stand-in", () => {
	test("a turn counts the tokens every model used, cache too, and reads the context as a summary", async () => {
		const claude = sidecar();
		await claude.start("A");
		const first = await claude.turn("A", "u1", "hello");
		expect(first.said).toBe("hello | prompts: hello | program 1");
		// main loop 10 + 5 + 100 + 20, the helper 3 + 2
		expect(first.done.usage).toMatchObject({ tokens: 140, cost: 0.01, context: { used: 111, max: 1000 } });
		expect(first.done.session).toMatch(/[0-9a-f-]{36}/);
		// the second turn counts only what it added to the running total
		const second = await claude.turn("A", "u2", "again");
		expect(second.done.usage.tokens).toBe(140);
		await settle();
		expect(claude.lines.filter((line) => line.type === "done")).toHaveLength(2);
	});

	test("rewind twice: each cuts before its turn's message, with the kept turns' marks moved to the copy", async () => {
		const claude = sidecar();
		await claude.start("A");
		for (const [turn, words] of [["u1", "alpha"], ["u2", "beta"], ["u3", "gamma"]] as const) await claude.turn("A", turn, words);
		const before = { ...claude.marks.A };

		claude.send({ type: "rewind", for: "A", toTurn: "u3", marks: claude.marks.A });
		expect((await claude.turn("A", "u4", "delta")).said).toBe("delta | prompts: alpha, beta, delta | program 2");
		// the kept turns are marked anew, at the copy's ids
		expect(claude.marks.A!.u1).not.toBe(before.u1);
		expect(claude.marks.A!.u2).not.toBe(before.u2);

		claude.send({ type: "rewind", for: "A", toTurn: "u2", marks: claude.marks.A });
		expect((await claude.turn("A", "u5", "epsilon")).said).toBe("epsilon | prompts: alpha, epsilon | program 3");

		// back to before the first turn: no conversation at all, and the core is told so
		const from = claude.lines.length;
		claude.send({ type: "rewind", for: "A", toTurn: "u1", marks: claude.marks.A });
		expect((await claude.until((line) => line.type === "session" && line.for === "A", 5000, from)).session).toBeNull();
		expect((await claude.turn("A", "u6", "zeta")).said).toBe("zeta | prompts: zeta | program 4");
		// a turn whose message is no longer in the conversation cannot be gone back to
		const at = claude.lines.length;
		claude.send({ type: "rewind", for: "A", toTurn: "u5", marks: claude.marks.A });
		expect((await claude.until((line) => line.type === "failed" && line.for === "A", 5000, at)).message).toMatch(/no turn u5/);
	});

	test("fork after a rewind holds the turns up to and with its own, and the fork can rewind in turn", async () => {
		const claude = sidecar();
		await claude.start("A");
		for (const [turn, words] of [["u1", "one"], ["u2", "two"], ["u3", "three"]] as const) await claude.turn("A", turn, words);
		claude.send({ type: "rewind", for: "A", toTurn: "u3", marks: claude.marks.A });
		await claude.turn("A", "u4", "four");

		claude.send({ type: "fork", for: "A", fromTurn: "u2", agent: "F", marks: claude.marks.A });
		const forked = await claude.until((line) => line.type === "forked" && line.for === "A");
		expect(forked.agent).toBe("F");
		// the core started the fork's agent with its parent's marks; its start moves them to the copy's ids
		const parent = { ...claude.marks.F };
		await claude.start("F", { session: forked.session, marks: parent });
		expect(claude.marks.F!.u1).not.toBe(parent.u1);
		expect(claude.marks.F!.u2).not.toBe(parent.u2);
		expect((await claude.turn("F", "u5", "five")).said).toBe("five | prompts: one, two, five | program 3");
		claude.send({ type: "rewind", for: "F", toTurn: "u2", marks: claude.marks.F });
		expect((await claude.turn("F", "u6", "six")).said).toBe("six | prompts: one, six | program 4");

		// the parent went on as it was
		expect((await claude.turn("A", "u5", "five")).said).toBe("five | prompts: one, two, four, five | program 2");
		// and a fork of its last turn is the whole conversation
		claude.send({ type: "fork", for: "A", fromTurn: "u5", agent: "G", marks: claude.marks.A });
		const whole = await claude.until((line) => line.type === "forked" && line.agent === "G");
		await claude.start("G", { session: whole.session, marks: { ...claude.marks.G } });
		expect((await claude.turn("G", "u6", "six")).said).toBe("six | prompts: one, two, four, five, six | program 5");
	});

	test("a program that ended between turns is never fed again: the next turn resumes in a new one", async () => {
		const claude = sidecar();
		await claude.start("A");
		expect((await claude.turn("A", "u1", "die after this")).done.error).toBeUndefined();
		await settle();
		expect((await claude.turn("A", "u2", "hello")).said).toBe("hello | prompts: die after this, hello | program 2");
	});

	test("a program that ends in the middle of a turn fails that turn once, and the next turn goes on", async () => {
		const claude = sidecar();
		await claude.start("A");
		await claude.turn("A", "u1", "first");
		const crashed = await claude.turn("A", "u2", "crash now");
		expect(crashed.done.error).toMatch(/Claude Code stopped before the turn ended/);
		expect((await claude.turn("A", "u3", "after")).said).toBe("after | prompts: first, crash now, after | program 2");
		await settle();
		expect(claude.lines.filter((line) => line.type === "done" && line.turn === "u2")).toHaveLength(1);
	});

	test("permission moves live between ask and auto, both ways", async () => {
		const claude = sidecar();
		await claude.start("A", { permission: "ask" });
		expect(JSON.parse((await claude.turn("A", "u1", "who")).said)).toEqual({ mode: "default", bypass: true, canUseTool: true });

		claude.send({ type: "set", for: "A", permission: "auto" });
		// Auto is Claude Code's own: its safety check decides, so routine steps run unasked
		expect(JSON.parse((await claude.turn("A", "u2", "who")).said).mode).toBe("auto");
		const from = claude.lines.length;
		expect((await claude.turn("A", "u3", "tool please")).said).toBe("ran ls");
		expect(claude.lines.slice(from).some((line) => line.type === "ask")).toBe(false);

		claude.send({ type: "set", for: "A", permission: "ask" });
		const at = claude.lines.length;
		claude.send({ type: "turn", for: "A", turn: "u4", message: "tool please", context: {} });
		const ask = await claude.until((line) => line.type === "ask" && line.for === "A", 5000, at);
		expect(ask.question).toBe("Allow Running ls?");
		claude.send({ type: "answer", for: "A", ask: ask.ask, value: "Allow" });
		await claude.until((line) => line.type === "done" && line.turn === "u4", 5000, at);
		expect(claude.lines.slice(at).find((line) => line.type === "event" && line.kind === "message")?.data.text).toBe("ran ls");
		// no change failed
		expect(claude.lines.some((line) => line.type === "failed")).toBe(false);
	});

	test("Auto's safety check: a routine step runs, a risky one is stopped and said, an unclear one asks the person", async () => {
		const claude = sidecar();
		await claude.start("A", { permission: "auto" });
		expect(JSON.parse((await claude.turn("A", "u1", "who")).said).mode).toBe("auto");
		const at = claude.lines.length;
		expect((await claude.turn("A", "u2", "tool please")).said).toBe("ran ls");
		expect((await claude.turn("A", "u3", "tool risky")).said).toBe("was refused");
		const note = claude.lines.slice(at).find((line) => line.type === "event" && line.kind === "status");
		expect(note?.data.note).toBe("Auto's safety check stopped Bash: deletes files outside the project");
		expect(claude.lines.slice(at).some((line) => line.type === "ask")).toBe(false);
		const from = claude.lines.length;
		claude.send({ type: "turn", for: "A", turn: "u4", message: "tool unsure", context: {} });
		const ask = await claude.until((line) => line.type === "ask" && line.for === "A", 5000, from);
		expect(ask.question).toBe("Auto's safety check could not decide. Allow Running ls?");
		claude.send({ type: "answer", for: "A", ask: ask.ask, value: "Allow" });
		await claude.until((line) => line.type === "done" && line.turn === "u4", 5000, from);
	});

	test("an account without Auto runs every step unasked, as before, and says so once", async () => {
		const claude = sidecar({ STAND_IN_NO_AUTO: "1" });
		await claude.start("A", { permission: "auto" });
		const at = claude.lines.length;
		expect((await claude.turn("A", "u1", "tool unsure")).said).toBe("ran ls");
		expect(claude.lines.slice(at).some((line) => line.type === "ask")).toBe(false);
		expect(JSON.parse((await claude.turn("A", "u2", "who")).said).mode).toBe("bypassPermissions");
		const notes = claude.lines.filter((line) => line.type === "event" && line.kind === "status" && /not available/.test(line.data?.note ?? ""));
		expect(notes).toHaveLength(1);
	});

	test("a slash command goes alone, without the canvas's context", async () => {
		const claude = sidecar();
		await claude.start("A");
		const context = { subject: "#card/a", selection: ["#item/c/1"] };
		expect((await claude.turn("A", "u1", "/compact keep the plan", context)).said).toBe("ran /compact keep the plan");
		// other words still carry it
		expect(JSON.parse((await claude.turn("A", "u2", "echo look", context)).said)).toBe("echo look\n\n<context>\nThis is about #card/a.\nSelected on the canvas: #item/c/1.\n</context>");
	});
});

describe("helpers", () => {
	const helperLines = (lines: Line[], id?: string) => lines.filter((line) => line.type === "event" && line.kind === "helper" && (!id || line.data.id === id));

	test("ready declares helpers", async () => {
		const claude = sidecar();
		expect((await claude.start("A")).can.helpers).toBe(true);
	});

	test("a subagent is a helper row: running, its steps tagged with it and its turn, then done with one line", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		const { done, said } = await claude.turn("A", "u1", "helper please");
		expect(done.error).toBeUndefined();
		// the parent's own words are untagged; the helper's words are its own
		expect(said).toBe("Looking it up\nThe helper found 42");
		const heard = claude.lines.slice(from);
		const call = heard.find((line) => line.kind === "tool.call" && line.data.name === "Agent")!;
		// the Agent call stays the parent's step, as it is
		expect(call.helper).toBeUndefined();
		const id = call.data.id;
		expect(helperLines(heard, id).map((line) => [line.turn, line.data.state, line.data.summary])).toEqual([
			["u1", "running", undefined],
			["u1", "running", "Writing the notes"],
			["u1", "done", "Found it: 42"],
		]);
		expect(helperLines(heard, id)[0]!.data.title).toBe("Look it up");
		const steps = heard.filter((line) => line.helper === id);
		expect(steps.map((line) => line.kind)).toEqual(["message", "tool.call", "file.changed", "tool.result"]);
		expect(steps.every((line) => line.turn === "u1")).toBe(true);
		expect(steps.find((line) => line.kind === "file.changed")!.data).toEqual({ path: `${deck}/notes.txt`, tool: "Write" });
		// the parent gets the Agent call's result, untagged, and the turn ends once
		expect(heard.some((line) => line.kind === "tool.result" && line.data.use === id && !line.helper)).toBe(true);
		await settle();
		expect(claude.lines.filter((line) => line.type === "done")).toHaveLength(1);
	});

	test("a helper's permission ask names the helper and the turn that started it", async () => {
		const claude = sidecar();
		await claude.start("A", { permission: "ask" });
		const from = claude.lines.length;
		claude.send({ type: "turn", for: "A", turn: "u1", message: "helper ask first", context: {} });
		const ask = await claude.until((line) => line.type === "ask", 5000, from);
		const started = helperLines(claude.lines.slice(from))[0]!;
		expect(ask).toMatchObject({ turn: "u1", question: "Allow Running ls?", detail: { tool: "Bash", input: { command: "ls" } }, helper: started.data.id });
		claude.send({ type: "answer", for: "A", ask: ask.ask, value: "Deny" });
		await claude.until((line) => line.type === "done" && line.turn === "u1", 5000, from);
		expect(helperLines(claude.lines.slice(from), started.data.id).at(-1)!.data).toMatchObject({ state: "done", summary: "Found it: 42 (without ls)" });
	});

	test("a background helper works on past its turn; its result makes Claude Code go on, as a turn of its own with one done", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		const first = await claude.turn("A", "u1", "background please");
		expect(first.said).toBe("Started it");
		const id = helperLines(claude.lines.slice(from))[0]!.data.id;
		// the turn ended with the helper still running
		expect(helperLines(claude.lines.slice(from), id).map((line) => line.data.state)).toEqual(["running"]);

		const begun = await claude.until((line) => line.type === "begun", 5000, from);
		expect(begun.turn).toMatch(/^r-[0-9a-f]{8}$/);
		expect(begun.why).toBe("Count the files: its result came back");
		const done = await claude.until((line) => line.type === "done" && line.turn === begun.turn, 5000, from);
		expect(done.usage.tokens).toBe(140);
		const heard = claude.lines.slice(from);
		// the helper's late words and its end are under u1, before the turn Claude Code began
		const ended = heard.findIndex((line) => line.kind === "helper" && line.data.state === "done");
		expect(heard[ended]).toMatchObject({ turn: "u1", data: { id, summary: "There are 7 files" } });
		expect(heard.find((line) => line.helper === id && line.kind === "message")).toMatchObject({ turn: "u1", data: { text: "There are 7" } });
		expect(ended).toBeLessThan(heard.indexOf(begun));
		expect(heard.filter((line) => line.kind === "message" && line.turn === begun.turn).map((line) => line.data.text)).toEqual(["It came back: 7 files"]);
		await settle();
		expect(claude.lines.filter((line) => line.type === "done" && line.turn === begun.turn)).toHaveLength(1);
		expect(claude.lines.some((line) => line.type === "done" && !line.turn)).toBe(false);
		// the agent goes on with the core's next turn as before
		expect((await claude.turn("A", "u2", "hello")).said).toMatch(/^hello \| prompts: background please, hello/);
	});

	test("stop between turns stops a helper still running, by its task", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		await claude.turn("A", "u1", "forever please");
		const started = helperLines(claude.lines.slice(from))[0]!;
		expect(started).toMatchObject({ turn: "u1", data: { title: "Wait forever", state: "running" } });
		claude.send({ type: "stop", for: "A" });
		const stopped = await claude.until((line) => line.kind === "helper" && line.data.state === "stopped", 5000, from);
		expect(stopped).toMatchObject({ turn: "u1", data: { id: started.data.id, summary: "Stopped by the host" } });
		await settle();
		// stopping a helper is no turn: nothing began and nothing ended
		expect(claude.lines.slice(from).filter((line) => line.type === "done" || line.type === "begun")).toHaveLength(1);
	});

	test("a helper's program that ends takes it with it", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		await claude.turn("A", "u1", "forever please");
		await claude.turn("A", "u2", "crash now");
		expect(helperLines(claude.lines.slice(from)).at(-1)!.data).toMatchObject({ state: "stopped", summary: "Claude Code stopped" });
	});
});

describe("the person's own skills, given to Claude Code", () => {
	test("an agent allowed them gets the account's and ~/.claude's, under mine; one not allowed gets ZimmoCanvas's alone", async () => {
		const { home, account } = homes();
		const claude = sidecar({ HOME: home, CLAUDE_CONFIG_DIR: account });
		await claude.start("A", { skills: ["own", "user"] });
		const given = JSON.parse((await claude.turn("A", "u1", "skills")).said);
		expect(given.sources).toEqual(["user"]);
		expect(given.skills).toEqual(expect.arrayContaining(["billing", "shared", "mine:drafting", "mine:shared"]));
		expect(given.skills.some((name: string) => name.startsWith("zimmo:"))).toBe(true);
		const mine = given.plugins.find((plugin: Line) => plugin.path !== given.plugins[0].path);
		expect(mine).toMatchObject({ type: "local", skipMcpDiscovery: true });
		expect(realpathSync(join(mine.path, "skills"))).toBe(realpathSync(join(home, ".claude", "skills")));

		await claude.start("B", { skills: ["own"] });
		const bare = JSON.parse((await claude.turn("B", "u1", "skills")).said);
		expect(bare.sources).toEqual([]);
		expect(bare.plugins).toHaveLength(1);
		expect(bare.skills.every((name: string) => name.startsWith("zimmo:"))).toBe(true);
	});
});

describe("streaming, to-do lists and putting files back", () => {
	test("ready declares stream and rewindFiles; no to-do list, since this Claude Code has no TodoWrite", async () => {
		const claude = sidecar();
		expect((await claude.start("A")).can).toMatchObject({ stream: true, rewindFiles: true, todo: false });
	});

	test("the reply streams as deltas of new words only, gathered to at most 20 lines a second, before its whole message", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		const began = Date.now();
		const { said } = await claude.turn("A", "u1", "stream please");
		const took = Date.now() - began;
		const heard = claude.lines.slice(from);
		const deltas = heard.filter((line) => line.kind === "delta");
		// every word once, in order: together they are the closing message, which stays whole
		expect(deltas.map((line) => line.data.text).join("")).toBe(said);
		expect(said.split(" ")).toHaveLength(40);
		expect(deltas.every((line) => line.turn === "u1" && !line.helper)).toBe(true);
		// 40 words came a few ms apart: gathered, not one line each, and never more than 20 a second
		expect(deltas.length).toBeGreaterThan(1);
		expect(deltas.length).toBeLessThan(40);
		expect(deltas.length).toBeLessThanOrEqual(Math.ceil(took / 50) + 2);
		// thinking, a tool call's input and a helper's words are no reply text
		expect(deltas.some((line) => /think|command|helper/.test(line.data.text))).toBe(false);
		// the words come before the message that holds them, and the turn ends after both
		const message = heard.findIndex((line) => line.kind === "message");
		expect(heard.findLastIndex((line) => line.kind === "delta")).toBeLessThan(message);
		expect(heard.findIndex((line) => line.type === "done")).toBeGreaterThan(message);
	});

	test("every reply streams, also a short one", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		const { said } = await claude.turn("A", "u1", "hello");
		expect(claude.lines.slice(from).filter((line) => line.kind === "delta").map((line) => line.data.text).join("")).toBe(said);
	});

	test("TodoWrite's list is a todo event each time, whole; its calls and their results have no rows", async () => {
		const claude = sidecar();
		await claude.start("A");
		const from = claude.lines.length;
		const { said } = await claude.turn("A", "u1", "todo please");
		expect(said).toBe("All done");
		const heard = claude.lines.slice(from);
		expect(heard.filter((line) => line.kind === "todo").map((line) => [line.turn, line.data.items])).toEqual([
			["u1", [{ text: "Read the brief", state: "active" }, { text: "Write the draft", state: "pending" }, { text: "Check it", state: "pending" }]],
			["u1", [{ text: "Read the brief", state: "done" }, { text: "Write the draft", state: "done" }, { text: "Check it", state: "done" }]],
		]);
		expect(heard.some((line) => line.kind === "tool.call" || line.kind === "tool.result")).toBe(false);
	});
});

describe("rewind puts files back", () => {
	/** The runtime itself, driven as the sidecar drives it, with a rewind's `files` handed straight to it. */
	async function direct() {
		process.env.ZIMMO_SIDECAR_SDK = SDK;
		const cwd = realpathSync(mkdtempSync(join(tmpdir(), "zc-claude-files-")));
		const lines: Line[] = [];
		const marks: Record<string, string> = {};
		const runtime = claudeRuntime({
			say(line) {
				lines.push(line);
				if (line.type === "mark") marks[line.turn] = line.message;
			},
			ask: () => ({ id: "never", answer: new Promise(() => undefined), withdraw() {} }),
		});
		running.push({ close: () => runtime.close() });
		await runtime.start({ agent: "A", session: null, cwd, permission: "edit", mcp: { url: "http://127.0.0.1:9/mcp", key: "k" }, model: "default" });
		const turn = async (id: string, message: string) => {
			const from = lines.length;
			await runtime.turn(id, message, {});
			for (let waited = 0; !lines.slice(from).some((line) => line.type === "done" && line.turn === id); waited += 10) {
				if (waited > 5000) throw new Error(`No done for ${id}: ${JSON.stringify(lines.slice(from))}`);
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			return lines.slice(from).filter((line) => line.kind === "message" && line.turn === id).map((line) => line.data.text).join("\n");
		};
		const rewind = (toTurn: string, files?: boolean) => (runtime.rewind as (toTurn: string, marks: Line, files?: boolean) => Promise<void>)(toTurn, { ...marks }, files);
		const notes = () => lines.filter((line) => line.kind === "status" && line.data.note).map((line) => [line.turn, line.data.note]);
		const read = (name: string) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8") : null);
		return { cwd, lines, turn, rewind, notes, read };
	}

	test("with files, the files Claude Code wrote since the turn go back, also those of turns an earlier rewind took away; without, they stay", async () => {
		const agent = await direct();
		writeFileSync(join(agent.cwd, "keep.txt"), "original");
		await agent.turn("u1", "write a.txt");
		await agent.turn("u2", "write keep.txt");
		await agent.turn("u3", "write c.txt");
		expect(agent.read("keep.txt")).toBe("written by write keep.txt");

		// without files, the conversation goes back and the files stay as they are
		await agent.rewind("u3");
		expect(agent.read("c.txt")).toBe("written by write c.txt");
		expect(agent.notes()).toEqual([]);
		await agent.turn("u4", "write d.txt");

		// with files: d.txt (written in the copy), then c.txt and keep.txt (in the conversation it came from)
		await agent.rewind("u2", true);
		expect([agent.read("a.txt"), agent.read("keep.txt"), agent.read("c.txt"), agent.read("d.txt")]).toEqual(["written by write a.txt", "original", null, null]);
		expect(agent.notes()).toEqual([["u2", "Put back 3 files the agent changed since then."]]);
		expect(await agent.turn("u5", "hello")).toMatch(/^hello \| prompts: write a\.txt, hello \|/);
	});

	test("with nothing changed since the turn, the note says none were put back", async () => {
		const agent = await direct();
		await agent.turn("u1", "hello");
		await agent.turn("u2", "write a.txt");
		await agent.rewind("u1", true);
		expect(agent.read("a.txt")).toBeNull();
		await agent.turn("u3", "again");
		await agent.rewind("u3", true);
		expect(agent.notes()).toEqual([
			["u1", "Put back 1 file the agent changed since then."],
			["u3", "No files had changed since then, so none were put back."],
		]);
	});

	test("a turn Claude Code kept no copies from fails the rewind, and nothing changes", async () => {
		// a conversation held before checkpoints were kept: made straight with the stand-in, without them
		const sdk = await import(SDK);
		const cwd = realpathSync(mkdtempSync(join(tmpdir(), "zc-claude-files-")));
		const uuid = "11111111-1111-4111-8111-111111111111";
		const old = sdk.query({ prompt: (async function* () { yield { type: "user", message: { role: "user", content: "write a.txt" }, parent_tool_use_id: null, session_id: "", uuid }; })(), options: { cwd } });
		let session = "";
		for await (const message of old) if (message.type === "result") session = message.session_id;
		expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("written by write a.txt");

		process.env.ZIMMO_SIDECAR_SDK = SDK;
		const lines: Line[] = [];
		const runtime = claudeRuntime({ say: (line) => lines.push(line), ask: () => ({ id: "never", answer: new Promise(() => undefined), withdraw() {} }) });
		running.push({ close: () => runtime.close() });
		await runtime.start({ agent: "A", session, marks: { u1: uuid }, cwd, permission: "edit", mcp: { url: "http://127.0.0.1:9/mcp", key: "k" }, model: "default" });
		const from = lines.length;
		await expect((runtime.rewind as (toTurn: string, marks: Line, files?: boolean) => Promise<void>)("u1", { u1: uuid }, true)).rejects.toThrow("The files could not be put back (No file checkpoint found for this message), so nothing went back");
		// the file and the conversation are as they were
		expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("written by write a.txt");
		expect(lines.slice(from).some((line) => line.type === "session")).toBe(false);
	});
});

test("a Claude sign-in with no Claude to run says so in words a person can act on, and ends", async () => {
	const child = spawn(process.execPath, [MAIN, "login", "claude", "subscription", join(deck, "account")], { env: { ...process.env, ZIMMO_CLAUDE_BINARY: join(deck, "no-such-claude") }, stdio: ["pipe", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	const code = await new Promise<number | null>((resolve) => {
		const timer = setTimeout(() => (child.kill(), resolve(-1)), 5000);
		child.on("exit", (exit) => (clearTimeout(timer), resolve(exit)));
	});
	expect(code).toBe(0);
	const said = JSON.parse(out.trim().split("\n").at(-1)!);
	expect(said.type).toBe("failed");
	expect(said.message).toMatch(/Settings, under Agents/);
	expect(said.message).not.toMatch(/npm install/);
});
