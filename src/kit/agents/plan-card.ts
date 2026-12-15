// A personal assistant's routing card in its conversation (spec 3.21, E.7): one row for each
// separate task the person asked for, the agent that takes it whole, how it goes to them (started,
// added to its running work, or queued), why, and what the assistant learned first. While the plan
// waits, the person changes an agent, drops a task, names a proposed new agent, and sends or drops
// the whole plan. Once sent, each row says where its task is.

import { Sparkles, UserPlus, X } from "lucide";
import { effortWord } from "../../api/words.ts";
import type { Bridge } from "../../bridge/face.ts";
import { h, icon, type Child } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { attempt } from "../../apps/shared/panels.ts";
import type { Agents } from "./live.ts";
import { howWords, stateWords, type Plan, type PlanTask } from "./thread.ts";

/** What the person changed of one row before sending. */
interface Change {
	to?: string;
	drop?: boolean;
	new?: { name?: string; model?: string; effort?: string };
}

/** What a plan's card holds beside the plan: the person's changes before sending, and the models a new agent may use. */
export interface PlanHeld {
	changes: Record<number, Change>;
	busy: boolean;
	models: { id: string; title: string }[] | null;
}
export const newPlanHeld = (): PlanHeld => ({ changes: {}, busy: false, models: null });

/** The card as it now stands. `redraw` is asked for whenever what it holds changed. */
export function planCard(zimmo: Bridge, agents: Agents, plan: Plan, held: PlanHeld, redraw: () => void): HTMLElement {
	const waiting = plan.state === "waiting";
	const assistant = agents.get(plan.agent);
	const levels = (assistant?.can?.effort ?? []) as string[];
	// the agents a task may go to: neither the narrator nor an assistant
	const workers = agents.all().filter((agent) => !(agent.assistant && typeof agent.assistant === "object"));
	const change = (at: number, next: Change) => {
		held.changes = { ...held.changes, [at]: { ...held.changes[at], ...next } };
		redraw();
	};
	const dropped = (at: number, task: PlanTask) => task.state === "dropped" || held.changes[at]?.drop === true;
	const kept = plan.tasks.filter((task, at) => !dropped(at, task));
	// a proposed new agent is made when the plan is sent, unless another agent was chosen for its task
	const makesNew = plan.tasks.some((task, at) => task.new && !dropped(at, task) && !held.changes[at]?.to);
	const loadModels = () => {
		if (held.models !== null) return;
		held.models = [];
		void zimmo
			.call("models.list", { runtime: assistant?.runtime ?? "claude" })
			.then((list) => {
				held.models = (list as { id: string; title?: string }[]).filter((one) => one.id !== "default").map((one) => ({ id: one.id, title: one.title ?? one.id }));
				redraw();
			})
			.catch(() => undefined);
	};
	const act = async (doing: () => Promise<unknown>) => {
		held.busy = true;
		redraw();
		await attempt(doing());
		held.busy = false;
		redraw();
	};
	const send = () =>
		act(() => {
			// a task given to a worker in place of its proposed new agent carries no new agent's fields: they would bring the new agent back
			const list = Object.entries(held.changes).map(([at, one]) => ({ task: Number(at), ...(one.drop ? { drop: true } : {}), ...(one.to ? { to: one.to } : {}), ...(one.new && !one.to && Object.keys(one.new).length ? { new: one.new } : {}) }));
			return zimmo.call("assistant.send", { plan: plan.id, ...(list.length ? { changes: list } : {}) });
		});
	const head = () => {
		const tasks = `${kept.length} separate task${kept.length === 1 ? "" : "s"}`;
		if (plan.state === "dropped") return "Plan dropped";
		if (waiting) return kept.length === 1 ? "One task, for your yes" : `${tasks}, for your yes`;
		return kept.length === 1 ? "One task, sent" : `${tasks}, sent`;
	};

	const row = (task: PlanTask, at: number): Child => {
		const chosen = held.changes[at]?.to ?? task.agent ?? undefined;
		const proposed = !!task.new && !held.changes[at]?.to;
		const gone = dropped(at, task);
		// who does it, while the plan waits: any worker, or the new agent proposed for it
		const picker = () =>
			h(
				"select",
				{ class: "z-select z-plan-select", "aria-label": `Who does ${task.title}`, onchange: (event: Event) => change(at, { to: (event.currentTarget as HTMLSelectElement).value || undefined }) },
				task.new && h("option", { value: "", selected: proposed }, `New agent: ${held.changes[at]?.new?.name ?? task.new.name ?? ""}`),
				workers.map((one) => h("option", { value: one.id, selected: !proposed && one.id === chosen }, one.name)),
			);
		const who = proposed
			? h(
					"span",
					{ class: "z-plan-new" },
					icon(UserPlus, 14),
					waiting
						? [
								h("input", { class: "z-input z-plan-new-name", "aria-label": "The new agent's name", value: held.changes[at]?.new?.name ?? task.new?.name ?? "", oninput: (event: Event) => change(at, { new: { ...held.changes[at]?.new, name: (event.currentTarget as HTMLInputElement).value } }) }),
								workers.length > 0 && picker(),
							]
						: h("span", null, task.new?.name),
				)
			: [face(agents.get(chosen ?? ""), 22), waiting ? picker() : h("span", null, agents.get(chosen ?? "")?.name ?? "An agent that is gone")];
		return h(
			"div",
			{ class: `z-plan-row${gone ? " z-plan-dropped" : ""}` },
			h("div", { class: "z-plan-title" }, h("strong", null, task.title), task.why && !proposed && h("span", { class: "z-muted" }, task.why)),
			h("div", { class: "z-plan-who" }, who),
			h(
				"div",
				{ class: "z-plan-how" },
				waiting ? h("span", { class: `z-plan-chip z-plan-${task.how}` }, proposed ? "Made, then starts" : howWords(task)) : h("span", { class: `z-plan-chip z-plan-${task.state}` }, stateWords(task.state)),
				waiting && h("button", { class: "z-icon-button z-plan-drop", type: "button", title: gone ? "Keep this task" : "Drop this task", "aria-pressed": String(gone), onclick: () => change(at, { drop: !gone }) }, icon(X, 14)),
			),
			proposed &&
				waiting &&
				h(
					"div",
					{ class: "z-plan-new-fields", onpointerenter: loadModels, onfocusin: loadModels },
					h("span", { class: "z-muted" }, task.new?.brief),
					h(
						"select",
						{ class: "z-select", "aria-label": "The new agent's model", onchange: (event: Event) => change(at, { new: { ...held.changes[at]?.new, model: (event.currentTarget as HTMLSelectElement).value } }) },
						h("option", { value: task.new?.model ?? "", selected: !held.changes[at]?.new?.model }, held.models?.find((one) => one.id === task.new?.model)?.title ?? task.new?.model ?? "Default"),
						(held.models ?? []).filter((one) => one.id !== task.new?.model).map((one) => h("option", { value: one.id, selected: held.changes[at]?.new?.model === one.id }, one.title)),
					),
					levels.length > 0 &&
						h(
							"select",
							{ class: "z-select", "aria-label": "The new agent's thinking level", onchange: (event: Event) => change(at, { new: { ...held.changes[at]?.new, effort: (event.currentTarget as HTMLSelectElement).value } }) },
							levels.map((level) => h("option", { value: level, selected: level === (held.changes[at]?.new?.effort ?? task.new?.effort ?? "medium") }, effortWord(level))),
						),
				),
			!waiting && task.said && h("div", { class: "z-plan-said" }, task.said),
		);
	};

	return h(
		"div",
		{ class: `z-plan${plan.state === "dropped" ? " z-plan-over" : ""}`, role: "group", "aria-label": `${assistant?.name ?? "The assistant"}'s plan` },
		h("div", { class: "z-plan-head" }, icon(Sparkles, 14), h("span", null, head())),
		(plan.learned ?? []).map((one) => h("div", { class: "z-plan-learned" }, face(agents.get(one.from), 18), h("span", null, h("span", { class: "z-muted" }, `Asked ${agents.get(one.from)?.name ?? "an agent"} first: `), one.said))),
		plan.tasks.map(row),
		waiting &&
			h(
				"div",
				{ class: "z-plan-actions" },
				h("button", { class: "z-button z-button-primary z-button-small", type: "button", disabled: held.busy || kept.length === 0, onclick: () => void send() }, makesNew ? "Create and send" : kept.length > 1 ? `Send ${kept.length}` : "Send"),
				h("button", { class: "z-button z-button-small", type: "button", disabled: held.busy, onclick: () => void act(() => zimmo.call("assistant.drop", { plan: plan.id })) }, "Drop"),
				h("span", { class: "z-space" }),
				makesNew && h("span", { class: "z-plan-hint" }, "A new agent is made only when you send"),
			),
	);
}
