// @vitest-environment node
// The Pi runtime's checks (spec E.2): its mapping functions, the bridge from the deck's MCP endpoint
// to pi custom tools, and whole turns through the sidecar against stand-ins of pi's SDK and the
// endpoint (stand-ins/pi-sdk.mjs, stand-ins/pi-mcp.mjs), so nothing here costs money.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
// @ts-expect-error: a plain module of the suite\'s, without types
import { serveMcp } from "../stand-ins/pi-mcp.mjs";
import { piConfines } from "./sandbox.ts";

type Line = Record<string, any>;

// ------------------------------------------------------------------------------------------------
// Whole turns, through the sidecar

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
const SDK = fileURLToPath(new URL("../stand-ins/pi-sdk.mjs", import.meta.url));
const running: { close(): void }[] = [];
afterEach(() => {
	for (const one of running.splice(0)) one.close();
});

/** The sidecar running the Pi runtime against the stand-in SDK; its lines kept as they come. */
function sidecar(env: Record<string, string> = {}, args: string[] = []) {
	const child = spawn(process.execPath, [MAIN, "pi", ...args], { env: { ...process.env, ZIMMO_PI_SDK: SDK, ...env }, stdio: ["pipe", "pipe", "pipe"] });
	const lines: Line[] = [];
	let buffer = "";
	let wake: () => void = () => undefined;
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		let at: number;
		while ((at = buffer.indexOf("\n")) >= 0) {
			lines.push(JSON.parse(buffer.slice(0, at)));
			buffer = buffer.slice(at + 1);
			wake();
		}
	});
	const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
	const one = {
		lines,
		exited,
		send: (line: Line) => child.stdin.write(`${JSON.stringify(line)}\n`),
		/** The first line that matches, waiting for it up to a time. */
		async until(match: (line: Line) => boolean, ms = 5000): Promise<Line> {
			const ends = Date.now() + ms;
			for (;;) {
				const found = lines.find(match);
				if (found) return found;
				if (Date.now() > ends) throw new Error(`No such line within ${ms} ms; heard ${JSON.stringify(lines)}`);
				await new Promise<void>((resolve) => {
					wake = resolve;
					setTimeout(resolve, 50);
				});
			}
		},
		end: () => child.stdin.end(),
		close: () => child.kill(),
	};
	running.push(one);
	return one;
}

const deck = () => mkdtempSync(join(tmpdir(), "zc-pi-deck-"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("whole turns against the stand-in", () => {
	test("start, ready, a turn's events and exactly one done with usage", async () => {
		const mcp = await serveMcp("k-2");
		try {
			const pi = sidecar();
			pi.send({ type: "start", agent: "a1", session: null, cwd: deck(), permission: "edit", mcp: { url: mcp.url, key: "k-2" }, model: "stand-in/small", effort: "low" });
			const ready = await pi.until((line) => line.type === "ready");
			expect(ready.can.resume).toBe(true);
		expect(ready.can.compact).toBe("auto");
			expect((await pi.until((line) => line.type === "session")).session).toMatch(/\.jsonl$/);
			expect(await pi.until((line) => line.type === "effort")).toMatchObject({ level: "low", model: "stand-in/small" });
			expect((await pi.until((line) => line.type === "models")).models.map((model: Line) => model.id)).toEqual(["default", "stand-in/small", "stand-in/plain", "other/big"]);
			pi.send({ type: "turn", turn: "u1", message: "hello there", context: {} });
			const done = await pi.until((line) => line.type === "done");
			await settle();
			const message = pi.lines.find((line) => line.type === "event" && line.kind === "message");
			expect(message?.data.text).toMatch(/^You said: hello there \(prompt 1 .*model stand-in\/small, with the deck's instructions\)$/);
			expect(pi.lines.filter((line) => line.type === "done")).toHaveLength(1);
			expect(done.usage.tokens).toBeGreaterThan(0);
			expect(done.usage.context).toEqual({ used: done.usage.tokens, max: 1000 });
			expect(done.session).toMatch(/\.jsonl$/);
		} finally {
			await mcp.close();
		}
	});

	test("a call of the deck's tools goes through the bridge with the agent's key, told as tool.call and tool.result", async () => {
		const mcp = await serveMcp("k-3");
		try {
			const pi = sidecar();
			pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "ask", mcp: { url: mcp.url, key: "k-3" } });
			await pi.until((line) => line.type === "ready");
			pi.send({ type: "turn", turn: "u1", message: "tool please", context: {} });
			await pi.until((line) => line.type === "done");
			const call = pi.lines.find((line) => line.kind === "tool.call");
			const result = pi.lines.find((line) => line.kind === "tool.result");
			expect(call?.data).toMatchObject({ name: "mcp__zimmo__echo_say", title: "echo say", input: { text: "hi" } });
			expect(result?.data).toEqual({ use: call?.data.id, content: '{"said":"hi"}', error: false });
			// the deck's tools are never asked for, even under ask
			expect(pi.lines.some((line) => line.type === "ask")).toBe(false);
			expect(mcp.calls).toEqual([{ name: "echo_say", arguments: { text: "hi" }, key: "Bearer k-3" }]);
		} finally {
			await mcp.close();
		}
	});

	test("under ask, a write is a question; allowed, it runs and is told as file.changed", async () => {
		const cwd = deck();
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd, permission: "ask" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "write it", context: {} });
		const ask = await pi.until((line) => line.type === "ask");
		expect(ask).toMatchObject({ turn: "u1", question: "Allow Writing notes.txt?", choices: ["Allow", "Always allow", "Deny"], detail: { tool: "write" } });
		pi.send({ type: "answer", ask: ask.ask, value: "Allow" });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.find((line) => line.kind === "file.changed")?.data).toEqual({ path: join(cwd, "notes.txt"), tool: "write" });
		expect(readFileSync(join(cwd, "notes.txt"), "utf8")).toBe("hi");
	});

	test("denied, the write does not run and the model is told no", async () => {
		const cwd = deck();
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd, permission: "ask" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "write it", context: {} });
		const ask = await pi.until((line) => line.type === "ask");
		pi.send({ type: "answer", ask: ask.ask, value: "Deny" });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.find((line) => line.kind === "tool.result")?.data).toMatchObject({ content: "The person said no to this.", error: true });
		expect(pi.lines.some((line) => line.kind === "file.changed")).toBe(false);
		expect(existsSync(join(cwd, "notes.txt"))).toBe(false);
	});

	test("under edit, a write runs without asking", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "edit" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "write it", context: {} });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.some((line) => line.type === "ask")).toBe(false);
		expect(pi.lines.some((line) => line.kind === "file.changed")).toBe(true);
	});

	test("stop ends a running turn with done { stopped }, once, within 5 s", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "slow work", context: {} });
		await settle();
		const asked = Date.now();
		pi.send({ type: "stop" });
		const done = await pi.until((line) => line.type === "done");
		expect(Date.now() - asked).toBeLessThan(5000);
		expect(done).toMatchObject({ turn: "u1", stopped: true });
		expect(done.error).toBeUndefined();
		await settle();
		expect(pi.lines.filter((line) => line.type === "done")).toHaveLength(1);
		// the next turn runs as usual
		pi.send({ type: "turn", turn: "u2", message: "again", context: {} });
		const next = await pi.until((line) => line.type === "done" && line.turn === "u2");
		expect(next.stopped).toBeUndefined();
	});

	test("a stop under a question takes it back, then the turn is done { stopped }", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "ask" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "write it", context: {} });
		const ask = await pi.until((line) => line.type === "ask");
		pi.send({ type: "stop" });
		const done = await pi.until((line) => line.type === "done");
		const withdrawn = pi.lines.findIndex((line) => line.type === "withdrawn" && line.ask === ask.ask);
		expect(withdrawn).toBeGreaterThan(-1);
		expect(withdrawn).toBeLessThan(pi.lines.indexOf(done));
		expect(done.stopped).toBe(true);
	});

	test("words steered into a running turn reach it", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "slow work", context: {} });
		await settle();
		pi.send({ type: "steer", turn: "u1", message: "also this", context: {} });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.find((line) => line.kind === "message")?.data.text).toBe("Steered: also this");
	});

	test("model and thinking level change live", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", model: "stand-in/small", effort: "low" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "set", model: "stand-in/plain", effort: "high" });
		await pi.until((line) => line.type === "effort" && line.level === "high");
		pi.send({ type: "turn", turn: "u1", message: "which", context: {} });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.find((line) => line.kind === "message")?.data.text).toMatch(/model stand-in\/plain/);
	});

	test("closing stdin ends the process; restarted with its session, the conversation goes on", async () => {
		const cwd = deck();
		const first = sidecar();
		first.send({ type: "start", agent: "a1", cwd, permission: "auto" });
		await first.until((line) => line.type === "ready");
		first.send({ type: "turn", turn: "u1", message: "one", context: {} });
		const { session } = await first.until((line) => line.type === "done");
		first.end();
		expect(await Promise.race([first.exited, new Promise((resolve) => setTimeout(() => resolve("still running"), 5000))])).toBe(0);
		const second = sidecar();
		second.send({ type: "start", agent: "a1", cwd, session, permission: "auto" });
		await second.until((line) => line.type === "ready");
		second.send({ type: "turn", turn: "u2", message: "two", context: {} });
		await second.until((line) => line.type === "done");
		expect(second.lines.find((line) => line.kind === "message")?.data.text).toMatch(/prompt 2 of this session/);
	});

	test("a provider's error ends the turn with it", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "fail now", context: {} });
		expect((await pi.until((line) => line.type === "done")).error).toBe("The provider is down");
	});

	test("an account's key is handed to its own provider alone, never to another provider's model", async () => {
		const pi = sidecar({ PI_API_KEY: "sk-ant-mine" });
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", model: "stand-in/small" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "set", model: "other/big" });
		pi.send({ type: "turn", turn: "u1", message: "who", context: {} });
		await pi.until((line) => line.type === "done");
		const who = JSON.parse(pi.lines.find((line) => line.kind === "message")!.data.text);
		expect(who.model).toBe("other/big");
		expect(who.keys).toEqual({ anthropic: "sk-ant-mine" });
	});

	test("a key of no known shape goes to the provider of the starting model, and stays there", async () => {
		const pi = sidecar({ PI_API_KEY: "plain-key" });
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", model: "stand-in/small" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "set", model: "other/big" });
		pi.send({ type: "turn", turn: "u1", message: "who", context: {} });
		await pi.until((line) => line.type === "done");
		expect(JSON.parse(pi.lines.find((line) => line.kind === "message")!.data.text).keys).toEqual({ "stand-in": "plain-key" });
	});

	test("an extension's tool is asked for under ask and under edit, and runs unasked under auto", async () => {
		for (const permission of ["ask", "edit"]) {
			const pi = sidecar();
			pi.send({ type: "start", agent: "a1", cwd: deck(), permission });
			await pi.until((line) => line.type === "ready");
			pi.send({ type: "turn", turn: "u1", message: "deploy it", context: {} });
			const ask = await pi.until((line) => line.type === "ask");
			expect(ask).toMatchObject({ question: "Allow deploy?", detail: { tool: "deploy" } });
			pi.send({ type: "answer", ask: ask.ask, value: "Deny" });
			await pi.until((line) => line.type === "done");
			expect(pi.lines.find((line) => line.kind === "message")?.data.text).toBe("I did not deploy it.");
		}
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "deploy it", context: {} });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.some((line) => line.type === "ask")).toBe(false);
	});

	test("the person's AGENTS.md comes only with their own skills; the deck's is always read", async () => {
		const read = async (skills: string[]) => {
			const cwd = deck();
			writeFileSync(join(cwd, "AGENTS.md"), "The deck's own");
			const pi = sidecar();
			pi.send({ type: "start", agent: "a1", cwd, permission: "auto", skills });
			await pi.until((line) => line.type === "ready");
			pi.send({ type: "turn", turn: "u1", message: "who", context: {} });
			await pi.until((line) => line.type === "done");
			return { cwd, agents: JSON.parse(pi.lines.find((line) => line.kind === "message")!.data.text).agents as string[] };
		};
		const plain = await read(["own"]);
		expect(plain.agents).toEqual([join(plain.cwd, "AGENTS.md")]);
		const own = await read(["own", "user"]);
		expect(own.agents).toHaveLength(2);
		expect(own.agents).toContain(join(own.cwd, "AGENTS.md"));
	});

	test("/compact is told as compacted once", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "/compact", context: {} });
		const done = await pi.until((line) => line.type === "done");
		expect(done.error).toBeUndefined();
		await settle();
		expect(pi.lines.filter((line) => line.type === "compacted")).toHaveLength(1);
		expect(pi.lines.find((line) => line.kind === "message")?.data.text).toBe("The conversation was compacted.");
	});

	test("stop during /compact cancels the compaction", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "/compact slow", context: {} });
		await settle();
		pi.send({ type: "stop" });
		expect((await pi.until((line) => line.type === "done")).stopped).toBe(true);
		pi.send({ type: "turn", turn: "u2", message: "who", context: {} });
		await pi.until((line) => line.type === "done" && line.turn === "u2");
		expect(JSON.parse(pi.lines.find((line) => line.kind === "message" && line.turn === "u2")!.data.text).compactionAborted).toBe(true);
		expect(pi.lines.some((line) => line.type === "compacted")).toBe(false);
	});

	test("a steer carries the canvas context", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "slow work", context: {} });
		await settle();
		pi.send({ type: "steer", turn: "u1", message: "this one", context: { selection: ["#item/c/1"] } });
		await pi.until((line) => line.type === "done");
		expect(pi.lines.find((line) => line.kind === "message")?.data.text).toBe("Steered: this one\n\n<context>\nSelected on the canvas: #item/c/1.\n</context>");
	});

	test("\"default\" mid-session is the default model pi's settings name", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", model: "stand-in/small" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "set", model: "default" });
		pi.send({ type: "turn", turn: "u1", message: "who", context: {} });
		await pi.until((line) => line.type === "done");
		expect(JSON.parse(pi.lines.find((line) => line.kind === "message")!.data.text).model).toBe("stand-in/plain");
	});

	test("\"default\" mid-session with no default in pi's settings says the model is unchanged", async () => {
		const pi = sidecar({ STAND_IN_NO_DEFAULT: "1" });
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", model: "stand-in/small" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "set", model: "default" });
		const failed = await pi.until((line) => line.type === "failed");
		expect(failed).toMatchObject({ of: "set" });
		expect(failed.message).toMatch(/stays on stand-in\/small/);
		pi.send({ type: "turn", turn: "u1", message: "who", context: {} });
		await pi.until((line) => line.type === "done");
		expect(JSON.parse(pi.lines.find((line) => line.kind === "message")!.data.text).model).toBe("stand-in/small");
	});

});

const said = (pi: ReturnType<typeof sidecar>, turn: string) => pi.lines.find((line) => line.kind === "message" && line.turn === turn)?.data.text as string;
const turnOf = async (pi: ReturnType<typeof sidecar>, turn: string, message: string) => {
	pi.send({ type: "turn", turn, message, context: {} });
	return pi.until((line) => line.type === "done" && line.turn === turn);
};
const historyOf = async (pi: ReturnType<typeof sidecar>, turn: string) => {
	await turnOf(pi, turn, "who");
	return JSON.parse(said(pi, turn)).history as string[];
};

describe("the / menu", () => {
	test("its commands are listed after ready, the person's own only with their own skills", async () => {
		const plain = sidecar();
		plain.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", skills: ["own"] });
		expect((await plain.until((line) => line.type === "commands")).commands.map((one: Line) => one.name)).toEqual(["compact", "skill:drawing"]);
		const own = sidecar();
		own.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", skills: ["own", "user"], servers: { docs: { command: "x" } } });
		const { commands } = await own.until((line) => line.type === "commands");
		// the MCP extension's /mcp needs pi's terminal, so it is not offered
		expect(commands.map((one: Line) => [one.name, one.from])).toEqual([["compact", "runtime"], ["hello", "user"], ["review", "user"], ["skill:drawing", "skill"], ["skill:mine", "user"]]);
	});

	test("a turn starting with a command runs it: an extension command, a skill, a prompt template", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto", skills: ["own", "user"] });
		await pi.until((line) => line.type === "commands");
		const ran = await turnOf(pi, "u1", "/hello world");
		expect(ran.error).toBeUndefined();
		expect(said(pi, "u1")).toBe("Ran /hello.");
		expect(JSON.parse((await turnOf(pi, "u2", "who"), said(pi, "u2"))).ran).toBe("hello world");
		pi.send({ type: "turn", turn: "u3", message: "/skill:drawing a cat", context: { subject: "#card/a" } });
		await pi.until((line) => line.type === "done" && line.turn === "u3");
		expect(said(pi, "u3")).toMatch(/^You said: <skill name="drawing" location=".*drawing\/SKILL.md">/);
		await turnOf(pi, "u4", "/review the card");
		expect(said(pi, "u4")).toMatch(/^You said: Review: the card \(/);
	});
});

describe("rewind and fork", () => {
	test("each turn is marked; rewinding twice goes back each time; a fork after a rewind holds the conversation to its turn", async () => {
		const cwd = deck();
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd, permission: "auto" });
		await pi.until((line) => line.type === "ready");
		for (const [turn, words] of [["u1", "one"], ["u2", "two"], ["u3", "three"]]) await turnOf(pi, turn!, words!);
		const marks = Object.fromEntries(pi.lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
		expect(Object.keys(marks)).toEqual(["u1", "u2", "u3"]);
		// each mark comes before its turn's done
		expect(pi.lines.findIndex((line) => line.type === "mark" && line.turn === "u2")).toBeLessThan(pi.lines.findIndex((line) => line.type === "done" && line.turn === "u2"));

		pi.send({ type: "rewind", toTurn: "u3", marks });
		expect(await historyOf(pi, "u4")).toEqual(["one", "two", "who"]);
		pi.send({ type: "rewind", toTurn: "u2", marks });
		expect(await historyOf(pi, "u5")).toEqual(["one", "who"]);
		expect(pi.lines.some((line) => line.type === "failed")).toBe(false);

		// a fork from u1, after the rewinds: the conversation up to and with u1, in a new file
		pi.send({ type: "fork", fromTurn: "u1", agent: "a2", marks });
		const forked = await pi.until((line) => line.type === "forked");
		expect(forked.agent).toBe("a2");
		expect(forked.session).not.toBe(pi.lines.find((line) => line.type === "session")!.session);
		const fork = sidecar();
		fork.send({ type: "start", agent: "a2", cwd, session: forked.session, permission: "auto" });
		await fork.until((line) => line.type === "ready");
		expect(await historyOf(fork, "f1")).toEqual(["one", "who"]);
		// the agent forked from goes on as it was
		expect(await historyOf(pi, "u6")).toEqual(["one", "who", "who"]);
	});

	test("a rewind holds across a restart, and a restarted agent rewinds with the marks the core kept", async () => {
		const cwd = deck();
		const first = sidecar();
		first.send({ type: "start", agent: "a1", cwd, permission: "auto" });
		await first.until((line) => line.type === "ready");
		await turnOf(first, "u1", "one");
		const { session } = await turnOf(first, "u2", "two");
		const marks = Object.fromEntries(first.lines.filter((line) => line.type === "mark").map((line) => [line.turn, line.message]));
		first.send({ type: "rewind", toTurn: "u2", marks });
		first.end();
		await first.exited;
		const second = sidecar();
		second.send({ type: "start", agent: "a1", cwd, session, permission: "auto", marks });
		await second.until((line) => line.type === "ready");
		expect(await historyOf(second, "u3")).toEqual(["one", "who"]);
		// back to before the first turn: nothing is left
		second.send({ type: "rewind", toTurn: "u1", marks: {} });
		expect(await historyOf(second, "u4")).toEqual(["who"]);
	});

	test("rewinding to a turn it has no mark for, or forking from one off the branch, is refused in words", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "rewind", toTurn: "u9", marks: {} });
		expect((await pi.until((line) => line.type === "failed")).message).toMatch(/no turn u9/);
		pi.send({ type: "fork", fromTurn: "u9", agent: "x", marks: {} });
		expect((await pi.until((line) => line.type === "failed" && line.of === "fork")).message).toMatch(/nothing to fork from/);
	});
});

describe("the person's MCP servers", () => {
	test("they reach pi's MCP extension declared directly, and their calls are asked for under ask", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "ask", servers: { docs: { command: "docs-server" }, zimmo: { url: "x" } } });
		await pi.until((line) => line.type === "ready");
		pi.send({ type: "turn", turn: "u1", message: "servers", context: {} });
		const ask = await pi.until((line) => line.type === "ask");
		expect(ask.detail.tool).toBe("mcp__docs__ping");
		pi.send({ type: "answer", ask: ask.ask, value: "Allow" });
		await pi.until((line) => line.type === "done");
		const told = JSON.parse(said(pi, "u1"));
		expect(told.servers.map((one: Line) => [one.name, one.config.exposure])).toEqual([["docs", "direct"]]);
		expect(told.ran).toBe(true);
	});

	test("the narrator, an assistant and a sandboxed agent run none", async () => {
		for (const extra of [{ role: { narrates: true } }, { sandbox: { deck: "", temp: [], home: null, folders: [] } }]) {
			const cwd = deck();
			const pi = sidecar();
			pi.send({ type: "start", agent: "a1", cwd, permission: "auto", servers: { docs: { command: "docs-server" } }, ...extra, ...(extra.sandbox ? { sandbox: { ...extra.sandbox, deck: cwd } } : {}) });
			await pi.until((line) => line.type === "ready");
			await turnOf(pi, "u1", "servers");
			expect(JSON.parse(said(pi, "u1")).servers).toEqual([]);
		}
	});
});

describe("the sandbox, through the sidecar", () => {
	const sandboxed = (cwd: string, folders: Line[] = []) => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd, permission: "auto", skills: ["own", "user"], sandbox: { deck: cwd, temp: [], home: homedir(), folders } });
		return pi;
	};

	test("it says what it confines here; file tools keep to the folders; an extension's tool does not run", async () => {
		const cwd = deck();
		writeFileSync(join(cwd, "notes.txt"), "mine");
		mkdirSync(join(cwd, "secret"));
		writeFileSync(join(cwd, "secret", "key"), "k");
		const pi = sandboxed(cwd, [{ path: join(cwd, "secret"), access: "block" }]);
		expect((await pi.until((line) => line.type === "ready")).can.sandbox).toEqual(piConfines());
		await turnOf(pi, "u1", "read notes.txt");
		expect(said(pi, "u1")).toBe("Read: mine");
		await turnOf(pi, "u2", "read secret/key");
		expect(pi.lines.find((line) => line.kind === "tool.result" && line.turn === "u2")?.data).toMatchObject({ error: true, content: expect.stringMatching(/blocked by the sandbox/) });
		await turnOf(pi, "u3", "read /etc/hosts");
		expect(pi.lines.find((line) => line.kind === "tool.result" && line.turn === "u3")?.data.content).toMatch(/outside the folders/);
		// even under auto, a tool nothing confines is refused; and no extension of the person's own loads
		await turnOf(pi, "u4", "deploy it");
		expect(said(pi, "u4")).toBe("I did not deploy it.");
		expect((pi.lines.find((line) => line.type === "commands")?.commands ?? []).some((one: Line) => one.name === "hello")).toBe(false);
	});

	test.skipIf(process.platform !== "darwin")("on macOS a command writing outside the folders fails, inside works", async () => {
		const cwd = deck();
		const outside = join(homedir(), `zc-pi-escape-${process.pid}-${Date.now()}`);
		try {
			const pi = sandboxed(cwd);
			await pi.until((line) => line.type === "ready");
			await turnOf(pi, "u1", `bash echo inside > ${join(cwd, "in.txt")} && echo wrote`);
			expect(said(pi, "u1")).toBe("Ran: wrote");
			expect(readFileSync(join(cwd, "in.txt"), "utf8")).toBe("inside\n");
			await turnOf(pi, "u2", `bash echo out > ${outside}`);
			expect(said(pi, "u2")).toMatch(/^Failed: .*Operation not permitted/s);
			expect(existsSync(outside)).toBe(false);
			// nothing of the home folder is read but what is listed
			await turnOf(pi, "u3", `bash ls ${homedir()}/Documents`);
			expect(said(pi, "u3")).toMatch(/^Failed: .*Operation not permitted/s);
		} finally {
			rmSync(outside, { force: true });
		}
	});
});

describe("streaming", () => {
	test("the reply's words come as delta events, at most about 20 a second, before the whole message", async () => {
		const pi = sidecar();
		pi.send({ type: "start", agent: "a1", cwd: deck(), permission: "auto" });
		await pi.until((line) => line.type === "ready");
		const started = Date.now();
		await turnOf(pi, "u1", "stream it");
		const took = Date.now() - started;
		const deltas = pi.lines.filter((line) => line.kind === "delta");
		const message = pi.lines.findIndex((line) => line.kind === "message");
		expect(deltas.length).toBeGreaterThan(1);
		// 40 pieces over 200 ms and more come as a handful, never more than 20 a second (and the first at once)
		expect(deltas.length).toBeLessThanOrEqual(Math.ceil(took / 50) + 1);
		expect(deltas.map((line) => line.data.text).join("").trim()).toBe(said(pi, "u1"));
		expect(pi.lines.lastIndexOf(deltas.at(-1)!)).toBeLessThan(message);
	});
});

describe("many agents in one process (--shared)", () => {
	/** Two agents of one account in one shared process, each with its own deck endpoint and key, folder, model and level. */
	async function two() {
		const mcpA = await serveMcp("kA");
		const mcpB = await serveMcp("kB");
		const pi = sidecar({ PI_API_KEY: "sk-ant-one-account" }, ["--shared"]);
		const [cwdA, cwdB] = [deck(), deck()];
		pi.send({ type: "start", for: "A", agent: "A", session: null, cwd: cwdA, permission: "ask", mcp: { url: mcpA.url, key: "kA" }, model: "stand-in/small", effort: "low" });
		pi.send({ type: "start", for: "B", agent: "B", session: null, cwd: cwdB, permission: "auto", mcp: { url: mcpB.url, key: "kB" }, model: "stand-in/plain", effort: "high" });
		await pi.until((line) => line.type === "ready" && line.for === "A");
		await pi.until((line) => line.type === "ready" && line.for === "B");
		const close = async () => {
			await mcpA.close();
			await mcpB.close();
		};
		return { pi, mcpA, mcpB, cwdA, cwdB, close };
	}
	const said = (pi: ReturnType<typeof sidecar>, agent: string, turn: string) => pi.lines.find((line) => line.for === agent && line.kind === "message" && line.turn === turn)?.data.text;

	test("each agent keeps its own session, folder, model, level and key", async () => {
		const { pi, cwdA, cwdB, close } = await two();
		try {
			const sessionA = (await pi.until((line) => line.type === "session" && line.for === "A")).session;
			const sessionB = (await pi.until((line) => line.type === "session" && line.for === "B")).session;
			expect(sessionA).not.toBe(sessionB);
			pi.send({ type: "turn", for: "A", turn: "a1", message: "who", context: {} });
			pi.send({ type: "turn", for: "B", turn: "b1", message: "who", context: {} });
			await pi.until((line) => line.type === "done" && line.for === "A");
			await pi.until((line) => line.type === "done" && line.for === "B");
			const a = JSON.parse(said(pi, "A", "a1"));
			const b = JSON.parse(said(pi, "B", "b1"));
			expect(a).toMatchObject({ model: "stand-in/small", thinking: "low", cwd: cwdA, session: sessionA, keys: { anthropic: "sk-ant-one-account" } });
			// B's level is its own (the stand-in keeps what it is given; pi would clamp it for a model that does not think)
			expect(b).toMatchObject({ model: "stand-in/plain", thinking: "high", cwd: cwdB, session: sessionB, keys: { anthropic: "sk-ant-one-account" } });
			// one process for both
			expect(a.pid).toBe(b.pid);
			// a change to one agent leaves the other as it was
			pi.send({ type: "set", for: "A", model: "stand-in/plain", effort: "medium" });
			await pi.until((line) => line.type === "effort" && line.for === "A" && line.level === "medium");
			pi.send({ type: "turn", for: "B", turn: "b2", message: "who", context: {} });
			await pi.until((line) => line.type === "done" && line.for === "B" && line.turn === "b2");
			expect(JSON.parse(said(pi, "B", "b2"))).toMatchObject({ model: "stand-in/plain", thinking: "high" });
			expect(pi.lines.some((line) => line.type === "effort" && line.for === "B" && line.level === "medium")).toBe(false);
		} finally {
			await close();
		}
	});

	test("turns at the same time do not cross: each its own tools key, permission, steer and stop", async () => {
		const { pi, mcpA, mcpB, cwdA, cwdB, close } = await two();
		try {
			// both call the deck at once, each through its own endpoint with its own key
			pi.send({ type: "turn", for: "A", turn: "a1", message: "tool please", context: {} });
			pi.send({ type: "turn", for: "B", turn: "b1", message: "tool please", context: {} });
			await pi.until((line) => line.type === "done" && line.for === "A" && line.turn === "a1");
			await pi.until((line) => line.type === "done" && line.for === "B" && line.turn === "b1");
			expect(mcpA.calls).toEqual([{ name: "echo_say", arguments: { text: "hi" }, key: "Bearer kA" }]);
			expect(mcpB.calls).toEqual([{ name: "echo_say", arguments: { text: "hi" }, key: "Bearer kB" }]);

			// A (ask) is asked before writing; B (auto) writes at once, in its own folder
			pi.send({ type: "turn", for: "A", turn: "a2", message: "write it", context: {} });
			pi.send({ type: "turn", for: "B", turn: "b2", message: "write it", context: {} });
			const ask = await pi.until((line) => line.type === "ask" && line.for === "A");
			await pi.until((line) => line.type === "done" && line.for === "B" && line.turn === "b2");
			expect(pi.lines.some((line) => line.type === "ask" && line.for === "B")).toBe(false);
			expect(pi.lines.find((line) => line.for === "B" && line.kind === "file.changed")?.data.path).toBe(join(cwdB, "notes.txt"));
			expect(existsSync(join(cwdA, "notes.txt"))).toBe(false);
			pi.send({ type: "answer", for: "A", ask: ask.ask, value: "Allow" });
			await pi.until((line) => line.type === "done" && line.for === "A" && line.turn === "a2");
			expect(pi.lines.find((line) => line.for === "A" && line.kind === "file.changed")?.data.path).toBe(join(cwdA, "notes.txt"));

			// two slow turns: A is steered, B is stopped; neither touches the other
			pi.send({ type: "turn", for: "A", turn: "a3", message: "slow work", context: {} });
			pi.send({ type: "turn", for: "B", turn: "b3", message: "slow work", context: {} });
			await settle();
			pi.send({ type: "stop", for: "B" });
			const stopped = await pi.until((line) => line.type === "done" && line.for === "B" && line.turn === "b3");
			expect(stopped.stopped).toBe(true);
			expect(pi.lines.some((line) => line.type === "done" && line.turn === "a3")).toBe(false);
			pi.send({ type: "steer", for: "A", turn: "a3", message: "also this", context: {} });
			const steered = await pi.until((line) => line.type === "done" && line.for === "A" && line.turn === "a3");
			expect(steered.stopped).toBeUndefined();
			expect(said(pi, "A", "a3")).toBe("Steered: also this");
			// every line in the shared process names its agent, and each turn has exactly one done
			expect(pi.lines.every((line) => line.for === "A" || line.for === "B")).toBe(true);
			for (const turn of ["a1", "a2", "a3", "b1", "b2", "b3"]) expect(pi.lines.filter((line) => line.type === "done" && line.turn === turn)).toHaveLength(1);
		} finally {
			await close();
		}
	});

	test("ending one agent, even mid-turn, leaves the other running; closing input ends the process", async () => {
		const { pi, close } = await two();
		try {
			pi.send({ type: "turn", for: "A", turn: "a1", message: "slow work", context: {} });
			await settle();
			pi.send({ type: "end", for: "A" });
			await settle();
			const heard = pi.lines.length;
			pi.send({ type: "turn", for: "B", turn: "b1", message: "still here", context: {} });
			const done = await pi.until((line) => line.type === "done" && line.for === "B");
			expect(done.error).toBeUndefined();
			expect(said(pi, "B", "b1")).toMatch(/^You said: still here \(prompt 1 /);
			// nothing more is said for the ended agent of its own; a turn sent to it is answered at once, so it never waits
			pi.send({ type: "turn", for: "A", turn: "a2", message: "anyone", context: {} });
			await settle();
			expect(pi.lines.slice(heard).filter((line) => line.for === "A").map((line) => [line.type, line.turn])).toEqual([["done", "a2"]]);
			expect(pi.lines.find((line) => line.for === "A" && line.turn === "a2")?.error).toMatch(/not running/);
			// an agent of that name can start again, anew
			pi.send({ type: "start", for: "A", agent: "A", session: null, cwd: deck(), permission: "auto", model: "stand-in/small" });
			await pi.until((line) => line.type === "ready" && line.for === "A" && pi.lines.indexOf(line) >= heard);
			pi.send({ type: "turn", for: "A", turn: "a3", message: "back", context: {} });
			await pi.until((line) => line.type === "done" && line.for === "A" && line.turn === "a3");
			expect(said(pi, "A", "a3")).toMatch(/prompt 1 of this session/);
			pi.end();
			expect(await Promise.race([pi.exited, new Promise((resolve) => setTimeout(() => resolve("still running"), 5000))])).toBe(0);
		} finally {
			await close();
		}
	});
});

test("`models pi` lists the models pi can use here, with no session", async () => {
	const child = spawn(process.execPath, [MAIN, "models", "pi"], { env: { ...process.env, ZIMMO_PI_SDK: SDK }, stdio: ["ignore", "pipe", "ignore"] });
	let out = "";
	child.stdout.on("data", (data: Buffer) => (out += data.toString()));
	expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
	const said = JSON.parse(out.trim().split("\n").at(-1)!);
	expect(said.type).toBe("models");
	expect(said.models[0]).toEqual({ id: "default", title: "Default" });
	expect(said.models.length).toBeGreaterThan(1);
});
