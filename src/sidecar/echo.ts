// The echo runtime: it says back what it is told. It needs no account, so ZimmoCanvas can be
// tried out, and its checks run, with nothing signed in. A message that starts with "ask" makes
// it ask a question first, so asks can be seen end to end; one that starts with "slow" takes three
// seconds over three steps, so work in progress can be seen. As a personal assistant (3.21), "route
// <task> to <agent>" plans that task for the agent named, through the deck's own tools, so the whole
// way of an assistant can be tried and checked with nothing signed in. One that starts with "helper"
// hands part of the work to a helper that goes on after the turn ends, and then goes on by itself when
// the helper is done (E.2 helpers), so helper work can be seen and checked end to end. One that starts
// with "steps" keeps a to-do list it ticks off and writes its reply word by word (E.2 todo, delta).
// One that starts with "draw", said about a canvas, puts a note on that canvas through the deck's
// own tools, so an agent at work on a canvas (E.5) can be seen and checked.

import type { Json, Runtime, Wire } from "./contract.ts";

/** Echo does turns and nothing more: its words during a turn queue, it lists no commands or models (E.8); it reaches no file and runs no command, so a sandbox has nothing to confine. */
export const ECHO_CAN = { steer: "none", commands: false, compact: "none", usage: ["tokens"], rewind: false, fork: false, resume: false, models: "fixed", effort: [], images: false, skills: [], mcp: false, live: [], helpers: true, todo: true, stream: true, sandbox: { files: true, commands: "all" } };

/** Calls one of the deck's tools as this agent, over its MCP endpoint; answers what the tool said. */
async function tool(mcp: { url?: string; key?: string } | undefined, name: string, args: Json): Promise<Json> {
	if (!mcp?.url) throw new Error("no tools: the runtime was started without the deck's endpoint");
	const answer = await fetch(mcp.url, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${mcp.key ?? ""}` },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
	});
	const said = (await answer.json()) as Json;
	const text = said?.result?.content?.[0]?.text ?? said?.error?.message ?? "";
	if (said?.result?.isError || said?.error) throw new Error(String(text));
	return text ? JSON.parse(text) : null;
}

/** The names and faces an echo agent gives itself when it is told to choose (spec 3.10): the first not taken. */
const OWN_FACES: [name: string, emoji: string, color: string][] = [
	["Pip", "🐣", "#d97706"],
	["Moss", "🌿", "#059669"],
	["Juno", "🪐", "#7c3aed"],
	["Wren", "🪶", "#0891b2"],
	["Ember", "🔥", "#dc2626"],
	["Koi", "🐟", "#db2777"],
];

/** "route <task> to <agent>": the task and the agent's name, when a message says it. */
export function routeOf(message: string): { task: string; to: string } | undefined {
	const found = /^route\s+(.+?)\s+to\s+(.+?)[.!]?$/i.exec(message.trim().split("\n")[0] ?? "");
	return found ? { task: found[1]!, to: found[2]! } : undefined;
}

export function echo(wire: Wire): Runtime {
	let stopped = false;
	let options: Json = {};
	let turns = 0;
	let current = "";
	let asking: { withdraw(): void } | null = null;
	let closed = false;
	let helpers = 0;
	/** A helper: says it began, takes two steps (the last after the turn that started it ended), ends, and the agent goes on by itself. */
	const help = (turn: string, title: string) => {
		const id = `h${++helpers}`;
		const event = (kind: string, data: unknown) => wire.say({ type: "event", turn, kind, data, ...(kind === "helper" ? {} : { helper: id }) });
		event("helper", { id, title, state: "running" });
		event("tool.call", { id: `${id}-1`, name: "Search", title: "Looking it up", input: { title } });
		setTimeout(() => {
			if (closed) return;
			event("tool.result", { use: `${id}-1`, content: "found it", error: false });
			event("tool.call", { id: `${id}-2`, name: "Write", title: "Writing it down", input: {} });
			setTimeout(() => {
				if (closed) return;
				event("tool.result", { use: `${id}-2`, content: "done", error: false });
				event("message", { text: `${title}: done.` });
				event("helper", { id, title, state: "done", summary: `${title}: done.` });
				// the helper's result comes back, and the agent goes on by itself
				const begun = `r-${Date.now().toString(36)}`;
				wire.say({ type: "begun", turn: begun, why: `${title} finished` });
				wire.say({ type: "event", turn: begun, kind: "message", data: { text: `My helper finished: ${title}.` } });
				wire.say({ type: "done", turn: begun, usage: { tokens: 1, ms: 1, cost: 0 } });
			}, 900);
		}, 600);
	};
	const runtime: Runtime = {
		async start(given) {
			options = given ?? {};
			wire.say({ type: "session", session: `echo-${Date.now().toString(36)}` });
			wire.say({ type: "ready", can: ECHO_CAN });
		},
		async turn(turn, message, context) {
			stopped = false;
			current = turn;
			try {
				await run(turn, message, context);
			} finally {
				if (current === turn) current = "";
			}
		},
		async stop() {
			stopped = true;
			asking?.withdraw();
			// a stop with no turn running ends nothing, so says nothing
			if (!current) return;
			const ended = current;
			current = "";
			wire.say({ type: "done", turn: ended, stopped: true, usage: {} });
		},
		close() {
			stopped = true;
			closed = true;
		},
	};

	return runtime;

	/** One turn, said to its end unless it is stopped. */
	async function run(turn: string, message: string, context: Json) {
		turns += 1;
		const started = Date.now();
		const event = (kind: string, data: unknown) => wire.say({ type: "event", turn, kind, data });
		if (/^ask\b/i.test(message.trim())) {
			const question = wire.ask(turn, "Shall I say it back?", ["Yes", "No"]);
			asking = question;
			const answer = await question.answer;
			asking = null;
			if (stopped) return;
			if (String(answer).toLowerCase() !== "yes") {
				event("message", { text: "Then I will keep quiet." });
				return wire.say({ type: "done", turn, usage: { tokens: 0, ms: Date.now() - started } });
			}
		}
		if (options.namesItself) {
			// as a new agent is told to: a name and a face of its own, before anything else
			const taken = new Set((Array.isArray(options.namesItself.taken) ? options.namesItself.taken : []).map((name: unknown) => String(name).toLowerCase()));
			const [name, emoji, color] = OWN_FACES.find(([name]) => !taken.has(name.toLowerCase())) ?? [`Echo ${Date.now().toString(36)}`, "🔔", "#0891b2"];
			options.namesItself = null;
			event("tool.call", { id: `t${turns}-name`, name: "zimmo_call", title: "Choosing a name and a face", input: { call: "agent.update", name } });
			let chosen = `I am ${name} now.`;
			try {
				await tool(options.mcp, "zimmo_call", { call: "agent.update", args: { agent: options.agent, set: { name, face: { color, emoji } } } });
			} catch (error) {
				chosen = `I could not name myself: ${(error as Error).message}`;
			}
			if (stopped) return;
			event("tool.result", { use: `t${turns}-name`, content: chosen, error: !chosen.startsWith("I am") });
		}
		const route = options.assistant ? routeOf(message) : undefined;
		if (route) {
			// as an assistant: the named agent takes the task whole, and the plan shows for the person
			event("tool.call", { id: `t${turns}`, name: "assistant_plan", title: `Planning "${route.task}" for ${route.to}`, input: route });
			let words: string;
			try {
				const roster = (await tool(options.mcp, "agent_roster", {})) as { agent: string; name: string }[];
				const agent = roster.find((one) => one.name.toLowerCase() === route.to.toLowerCase());
				if (!agent) throw new Error(`no agent named ${route.to}`);
				const planned = await tool(options.mcp, "assistant_plan", { tasks: [{ title: route.task, brief: route.task, to: agent.agent, how: "start", why: "named by you", sure: true }] });
				words = planned?.sent ? `Sent "${route.task}" to ${agent.name}.` : `The plan is above: send it when you are ready.`;
				event("tool.result", { use: `t${turns}`, content: "planned", error: false });
			} catch (error) {
				words = `I could not plan that: ${(error as Error).message}`;
				event("tool.result", { use: `t${turns}`, content: words, error: true });
			}
			event("message", { text: words });
			return wire.say({ type: "done", turn, usage: { tokens: message.length, ms: Date.now() - started, cost: 0 } });
		}
		event("tool.call", { id: `t${turns}`, name: "Think", title: "Reading the message", input: { about: context?.subject ?? null } });
		await new Promise((resolve) => setTimeout(resolve, 350));
		if (stopped) return;
		event("tool.result", { use: `t${turns}`, content: `${message.length} letters`, error: false });
		if (/^slow\b/i.test(message.trim())) {
			// two more steps, slowly, so that what is happening now can be watched changing
			for (const [at, title] of [[1, "Thinking it over"], [2, "Writing it back"]] as const) {
				event("tool.call", { id: `t${turns}-${at}`, name: at === 1 ? "Think" : "Write", title, input: {} });
				await new Promise((resolve) => setTimeout(resolve, 1500));
				if (stopped) return;
				event("tool.result", { use: `t${turns}-${at}`, content: "done", error: false });
			}
		}
		if (/^steps\b/i.test(message.trim())) {
			// a to-do list ticked off step by step, then the reply written word by word
			const items = ["Read the message", "Think it over", "Write it back"];
			for (let at = 0; at <= items.length; at += 1) {
				event("todo", { items: items.map((text, index) => ({ text, state: index < at ? "done" : index === at ? "active" : "pending" })) });
				if (at < items.length) await new Promise((resolve) => setTimeout(resolve, 500));
				if (stopped) return;
			}
			const words = `You said: ${message}`.split(" ");
			for (const [index, word] of words.entries()) {
				event("delta", { text: `${index ? " " : ""}${word}` });
				await new Promise((resolve) => setTimeout(resolve, 120));
				if (stopped) return;
			}
		}
		if (/^helper\b/i.test(message.trim())) help(turn, message.trim().replace(/^helper\s*/i, "") || "A side task");
		const canvas = /^draw\b/i.test(message.trim()) ? /^#canvas\/([^/?]+)/.exec(String(context?.subject ?? ""))?.[1] : undefined;
		if (canvas) {
			// a note put on the canvas the message is about, and left a moment before the reply, so an agent at work on a canvas can be watched
			event("tool.call", { id: `t${turns}-draw`, name: "canvas_insert", title: "Putting a note on the canvas", input: { canvas } });
			let drawn = "drawn";
			try {
				await tool(options.mcp, "canvas_insert", { canvas: decodeURIComponent(canvas), item: { type: "note", name: "Echo's note", content: message.trim().replace(/^draw\s*/i, "") || "A note", x: 120, y: 120, width: 220, height: 140 } });
				await new Promise((resolve) => setTimeout(resolve, 1500));
			} catch (error) {
				drawn = `I could not draw that: ${(error as Error).message}`;
			}
			if (stopped) return;
			event("tool.result", { use: `t${turns}-draw`, content: drawn, error: drawn !== "drawn" });
		}
		event("message", { text: `You said: ${message}${context?.subject ? `\n\nIt was about ${context.subject}.` : ""}` });
		wire.say({ type: "done", turn, usage: { tokens: message.length, ms: Date.now() - started, cost: 0 } });
	}
}
