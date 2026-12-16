// The helpers Claude Code runs for an agent (E.2, can.helpers): a subagent the Agent tool starts, and a
// task in the background. Each is told as it starts, works and ends, under the turn that started it,
// also after that turn ended.

import type { Json } from "../contract.ts";
import { oneLine } from "./events.ts";

/** A helper the agent's program runs: a subagent of the Agent tool, or a task in the background. */
export interface Helper {
	/** The Agent tool call's id, or the task's when no call started it: what its steps and asks carry. */
	id: string;
	title: string;
	/** The turn that started it. */
	turn: string;
	/** Claude Code's task id, once its task events named it. */
	task: string | null;
	/** It runs in the background: its tool call's result is no end of it. */
	background: boolean;
}

/** The names the Agent tool has had: Task before Claude Code 2.1, Agent since. */
const SPAWNERS = new Set(["Agent", "Task"]);

/** How long after a helper's end a turn Claude Code begins by itself is taken to be about it. */
const CAME_BACK = 60_000;

/** `lastTurn` is the last turn the agent ran: a helper heard of between turns belongs to it. */
export function helperRows(say: (line: Json) => void, lastTurn: () => string) {
	/** The ones running now: by their id, and by Claude Code's task id once its task events named it. */
	const helpers = new Map<string, Helper>();
	const tasks = new Map<string, Helper>();
	/** The one that ended last, and when. */
	let lastEnded: { title: string; time: number } | null = null;

	/** A step of a helper. */
	const step = (helper: Helper, kind: string, data: Json) => say({ type: "event", turn: helper.turn, helper: helper.id, kind, data });
	const tell = (helper: Helper, state: string, summary?: string) => say({ type: "event", turn: helper.turn, kind: "helper", data: { id: helper.id, title: helper.title, state, ...(summary ? { summary } : {}) } });

	/** One began: said once, whichever of its tool call and its task event came first. */
	function start(id: string, title: string, turn: string, background = false): Helper {
		const known = helpers.get(id);
		if (known) return known;
		const helper: Helper = { id, title: oneLine(title) || "A helper", turn: turn || lastTurn(), task: null, background };
		helpers.set(id, helper);
		tell(helper, "running");
		return helper;
	}

	/** One ended: said once, with one line of what it came back with. */
	function end(helper: Helper, state: "done" | "failed" | "stopped", summary: string) {
		if (helpers.get(helper.id) !== helper) return;
		helpers.delete(helper.id);
		if (helper.task) tasks.delete(helper.task);
		lastEnded = { title: helper.title, time: Date.now() };
		tell(helper, state, oneLine(summary) || (state === "done" ? "Finished" : state === "failed" ? "Failed" : "Stopped"));
	}

	const byTask = (id: unknown): Helper | undefined => (typeof id === "string" ? tasks.get(id) : undefined);

	/** A task Claude Code tracks (a subagent, or a shell command in the background) began. */
	function taskStarted(m: Json, turn: string) {
		// housekeeping Claude Code itself hides is no helper of the agent's
		if (m.skip_transcript || m.ambient || typeof m.task_id !== "string") return;
		const id = typeof m.tool_use_id === "string" ? m.tool_use_id : m.task_id;
		const helper = start(id, String(m.description || m.subagent_type || ""), byTask(m.parent_task_id)?.turn ?? turn);
		helper.task = m.task_id;
		if (m.is_backgrounded === true) helper.background = true;
		tasks.set(m.task_id, helper);
	}

	return {
		step,
		end,
		byTask,
		/** Whose step a message of the session is: a helper's (by the call that started it, or its task id),
		 *  the main loop's (null), or a helper's never heard of (undefined), which is left out. */
		of(m: Json): Helper | null | undefined {
			if (!m.parent_tool_use_id) return null;
			return helpers.get(String(m.parent_tool_use_id)) ?? byTask(m.agent_id);
		},
		/** A tool call made during `turn`: one of the Agent tool starts a helper. */
		called(block: Json, turn: string) {
			if (SPAWNERS.has(block.name)) start(String(block.id), String(block.input?.description || block.input?.subagent_type || ""), turn, block.input?.run_in_background === true);
		},
		/** A tool call's result: a helper in the foreground ends with it, when Claude Code sent no task events for it. */
		answered(block: Json, content: string) {
			const helper = helpers.get(String(block.tool_use_id));
			if (helper && !helper.task && !helper.background) end(helper, block.is_error ? "failed" : "done", content);
		},
		/** What Claude Code says of its tasks (a `system` message); whether it was about one. */
		heard(m: Json, turn: string): boolean {
			if (m.subtype === "task_started") {
				taskStarted(m, turn);
			} else if (m.subtype === "task_updated") {
				const helper = byTask(m.task_id);
				if (helper && m.patch?.is_backgrounded === true) helper.background = true;
			} else if (m.subtype === "task_progress") {
				// a one-line status for its row, when Claude Code has one (agentProgressSummaries, or an MCP task's own)
				const helper = byTask(m.task_id);
				if (helper && typeof m.summary === "string" && m.summary.trim()) tell(helper, "running", oneLine(m.summary));
			} else if (m.subtype === "task_notification") {
				const helper = byTask(m.task_id) ?? (typeof m.tool_use_id === "string" ? helpers.get(m.tool_use_id) : undefined);
				if (helper) end(helper, m.status === "completed" ? "done" : m.status === "failed" ? "failed" : "stopped", String(m.summary ?? ""));
			} else return false;
			return true;
		},
		running: (): Helper[] => [...helpers.values()],
		isRunning: (helper: Helper): boolean => helpers.get(helper.id) === helper,
		/** Ends every one: none of them can go on without the program that ran them. */
		drop(why: string) {
			for (const helper of [...helpers.values()]) end(helper, "stopped", why);
		},
		/** The title of one that ended a moment ago, for a turn Claude Code begins right after; null when there is none. */
		cameBack: (): string | null => (lastEnded && Date.now() - lastEnded.time < CAME_BACK ? lastEnded.title : null),
	};
}
