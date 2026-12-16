// The helpers of an OpenCode agent (`can.helpers`): each child session its session, or one of its
// helpers, started. Told as it is made, works and ends, under the turn that started it, also after that
// turn ended; its tokens and cost are the agent's.

import { isAbsolute, resolve } from "node:path";
import type { Json } from "../contract.ts";
import { contentOf, helperTitle, summaryOf, titleOf, tokensOf, writtenBy } from "./events.ts";
import { at, hub, type Member, request, type Server } from "./server.ts";
import { plainName } from "./setup.ts";

/** A helper session the agent's session (or one of its helpers) started, as the core is told of it. */
export interface Helper {
	/** Its session's id, which is also its id on the wire and its background job's. */
	id: string;
	title: string;
	/** The turn that started it (or last set it working again), whose conversation its steps belong to. */
	turn: string;
	state: "running" | "done" | "failed" | "stopped";
	/** Its last words, the summary when it ends. */
	last: string;
	/** Its tool calls by id, so its permission requests name the tool and its input. */
	tools: Map<string, { name: string; input?: Json }>;
	/** The files it was said to change, each said once. */
	changed: Set<string>;
	/** Says it stopped when OpenCode, asked to cancel it, did not say so itself. */
	stopTimer?: ReturnType<typeof setTimeout>;
}

/** A helper's summary when it ended without a word. */
const ENDED = { done: "Finished", failed: "Failed", stopped: "Stopped" };

/** The tools that hand work to a helper session. */
const HANDOFF = new Set(["subagent", "task"]);

/** The agent whose helpers these are. */
export interface HelperHost {
	say(line: Json): void;
	/** The turn running now, or "". */
	turn(): string;
	/** The last turn there was: whose a helper made with none running is. */
	lastTurn(): string;
	cwd(): string;
	/** The name of the agent's own MCP server, whose tools are named <deck>_<call>. */
	deck(): string;
	member: Member;
	server(): Server | null;
	/** A helper session was made, and needs the agent's rules as they are now. */
	made(session: string): void;
	/** A helper ended: its questions are taken back. */
	ended(session: string): void;
	/** A helper's tokens or cost moved. */
	used(): void;
}

export function helperSessions(host: HelperHost) {
	/** By session id, from the moment each is made; ended ones are kept, as OpenCode may wake them again. */
	const helpers = new Map<string, Helper>();
	/** The subagent calls made but whose session is not yet made, by the session that called: what each was handed. */
	const handoffs = new Map<string, Json[]>();
	/** Each one's running totals. */
	const usage = new Map<string, { tokens: number; cost: number }>();
	/** Those the person stopped, whose cancelled result OpenCode still hands the session (2.5.1 does, and wakes it). */
	const stopped = new Set<string>();

	/** One step of a helper: under the turn that started it, tagged with its id, also after that turn ended. */
	const step = (helper: Helper, kind: string, data: Json) => host.say({ type: "event", turn: helper.turn, helper: helper.id, kind, data });

	/** A tool a session called: a subagent call names the helper session it is about to make. */
	function called(session: string, name: string, input: Json) {
		if (HANDOFF.has(name)) handoffs.set(session, [...(handoffs.get(session) ?? []), input ?? {}]);
	}

	/** A helper session made: told to the core under the turn that started it, with what it was handed as its title. */
	function meet(id: string, parent: string, title?: string): Helper {
		const known = helpers.get(id);
		if (known) return known;
		const task = handoffs.get(parent)?.shift();
		const helper: Helper = {
			id,
			title: title || helperTitle(task),
			// a helper of a helper belongs to the turn its parent does, even after that turn ended
			turn: host.turn() || helpers.get(parent)?.turn || host.lastTurn(),
			state: "running",
			last: "",
			tools: new Map(),
			changed: new Set(),
		};
		helpers.set(id, helper);
		host.say({ type: "event", turn: helper.turn, kind: "helper", data: { id, title: helper.title, state: "running" } });
		return helper;
	}

	/** A helper ended, once per run of it: told with its last words as the summary; its questions are taken back. */
	function end(helper: Helper, state: "done" | "failed" | "stopped", summary = helper.last) {
		if (helper.stopTimer) clearTimeout(helper.stopTimer);
		helper.stopTimer = undefined;
		if (helper.state !== "running") return;
		helper.state = state;
		host.ended(helper.id);
		helper.tools.clear();
		host.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state, summary: summaryOf(summary || helper.last) || ENDED[state] } });
	}

	/**
	 * OpenCode's background job for a subagent, which says what the helper was handed when it starts and how it
	 * ended (also when it was cancelled, which its session may not say). Other jobs (commands, pictures) are not helpers.
	 */
	function heardJob(info: Json) {
		if (info?.kind !== "subagent" || !info.childSessionID) return;
		const id = String(info.childSessionID);
		if (hub.owners.get(id) !== host.member && hub.owners.get(String(info.sessionID)) === host.member) hub.owners.set(id, host.member);
		const title = helperTitle({ description: info.description ?? info.title, agent: info.agent });
		const helper = helpers.get(id) ?? meet(id, String(info.sessionID ?? ""), title);
		if (info.status === "completed") end(helper, "done");
		else if (info.status === "error") end(helper, "failed");
		else if (info.status === "cancelled") end(helper, "stopped");
	}

	/**
	 * An event of a helper session its session started. A new helper is given the agent's rules as they are now
	 * (OpenCode made it with a copy of its owner's, which may since have changed) and told to the core; each of
	 * its steps is said as the turn's would be, tagged with it, also after the turn that started it ended.
	 */
	function heard(e: Json, session: string) {
		const data = e?.data ?? {};
		if (e.type === "session.created") {
			host.made(session);
			meet(session, String(data.parentID ?? ""));
			return;
		}
		const helper = helpers.get(session);
		if (!helper) return;
		if (e.type === "session.usage.updated") {
			// a helper's tokens and cost are the agent's
			usage.set(session, { tokens: tokensOf(data.tokens), cost: Number(data.cost) || 0 });
			host.used();
			return;
		}
		if (e.type === "session.execution.started") {
			if (helper.state === "running") return;
			// woken again (the agent sent it more work): it works for the turn that did so, when one runs
			helper.state = "running";
			helper.turn = host.turn() || helper.turn;
			helper.last = "";
			helper.changed.clear();
			host.say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state: "running" } });
		} else if (e.type === "session.tool.input.started") helper.tools.set(String(data.id), { name: plainName(String(data.name), host.deck()) });
		else if (e.type === "session.tool.called") {
			const tool = helper.tools.get(String(data.id)) ?? { name: "tool" };
			tool.input = data.input ?? {};
			helper.tools.set(String(data.id), tool);
			called(session, tool.name, tool.input);
			if (tool.name !== "question") step(helper, "tool.call", { id: String(data.id), name: tool.name, title: titleOf(tool.name, tool.input), input: tool.input });
		} else if (e.type === "session.tool.success" || e.type === "session.tool.failed") {
			const tool = helper.tools.get(String(data.id));
			helper.tools.delete(String(data.id));
			if (tool?.name === "question") return;
			const failed = e.type === "session.tool.failed";
			step(helper, "tool.result", { use: String(data.id), content: failed ? String(data.error?.message ?? contentOf(data.content)) : contentOf(data.content), error: failed });
			if (!failed && tool) for (const path of writtenBy(tool.name, tool.input, host.cwd())) fileChanged(helper, path, tool.name);
		} else if (e.type === "session.text.ended") {
			const text = String(data.text ?? "");
			if (!text.trim()) return;
			helper.last = text;
			step(helper, "message", { text });
		} else if (e.type === "session.step.ended" || e.type === "session.step.failed") {
			for (const path of Array.isArray(data.files) ? data.files : []) fileChanged(helper, isAbsolute(String(path)) ? String(path) : resolve(host.cwd(), String(path)), "opencode");
		} else if (e.type === "session.retry.scheduled") {
			step(helper, "status", { retry: data.attempt, message: String(data.error?.message ?? "") });
		} else if (e.type === "session.execution.succeeded") end(helper, "done");
		else if (e.type === "session.execution.failed") end(helper, "failed", String(data.error?.message ?? "") || helper.last);
		else if (e.type === "session.execution.interrupted") end(helper, "stopped");
	}

	/** A file a helper changed: the agent's change, under the turn that started the helper. */
	function fileChanged(helper: Helper, path: string, tool: string) {
		if (helper.changed.has(path)) return;
		helper.changed.add(path);
		step(helper, "file.changed", { path, tool });
	}

	/**
	 * Stops a running helper: its background job is cancelled (so it hands the agent no result that would wake
	 * it), or, when OpenCode does not take that, its session is interrupted. Said as stopped when OpenCode does not.
	 */
	async function stop(helper: Helper) {
		// the server as it is now: an agent ending lets go of it while its helpers are still being stopped
		const on = host.server();
		if (helper.state !== "running" || !on) return;
		stopped.add(helper.id);
		helper.stopTimer ??= setTimeout(() => end(helper, "stopped"), 4000);
		try {
			await request(on, "POST", `/api/experimental/job/${helper.id}/cancel?${at(host.member.cwd)}`);
		} catch {
			await request(on, "POST", `/api/session/${helper.id}/interrupt`).catch((error) => console.error(`OpenCode did not stop the helper ${helper.id}: ${(error as Error)?.message ?? error}`));
		}
	}

	return {
		get: (session: string) => helpers.get(session),
		all: () => [...helpers.values()],
		called,
		end,
		heard,
		heardJob,
		stop,
		stopped,
		/** What all of them used. */
		used(): { tokens: number; cost: number } {
			let tokens = 0;
			let cost = 0;
			for (const one of usage.values()) {
				tokens += one.tokens;
				cost += one.cost;
			}
			return { tokens, cost };
		},
		/** The agent goes on in another conversation: their figures stay with the one they were of. */
		forgetUse: () => usage.clear(),
	};
}
