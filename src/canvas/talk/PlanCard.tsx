// A personal assistant's routing card in its conversation (spec 3.21, E.7): one row for each
// separate task the person asked for, the agent that takes it whole, how it goes to them (started,
// added to its running work, or queued), why, and what the assistant learned first. While the plan
// waits, the person changes an agent, drops a task, names a proposed new agent, and sends or drops
// the whole plan. Once sent, each row says where its task is.

import { createMemo, createSignal, For, Show } from "solid-js";
import { Sparkles, UserPlus, X } from "lucide";
import { effortWord } from "../../api/words.ts";
import { Face } from "../agents/Face.tsx";
import { agentById, attempt, call, deck, type Agent } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { howWords, stateWords, type Plan, type PlanTask } from "./thread.ts";

/** What the person changed of one row before sending. */
interface Change {
	to?: string;
	drop?: boolean;
	new?: { name?: string; model?: string; effort?: string };
}

/** The agents a task may go to: neither the narrator nor an assistant. */
const workers = (): Agent[] => deck.agents.filter((agent) => !(agent.role && typeof agent.role === "object" && "narrates" in agent.role) && !(agent.assistant && typeof agent.assistant === "object"));

export function PlanCard(props: { plan: Plan }) {
	const [changes, setChanges] = createSignal<Record<number, Change>>({});
	const [busy, setBusy] = createSignal(false);
	const [models, setModels] = createSignal<{ id: string; title: string }[] | null>(null);
	const waiting = () => props.plan.state === "waiting";
	const assistant = () => agentById(props.plan.agent);
	const levels = () => (assistant()?.can?.effort ?? []) as string[];
	const change = (at: number, next: Change) => setChanges({ ...changes(), [at]: { ...changes()[at], ...next } });
	const dropped = (at: number, task: PlanTask) => task.state === "dropped" || changes()[at]?.drop === true;
	const kept = createMemo(() => props.plan.tasks.filter((task, at) => !dropped(at, task)));
	/** A proposed new agent is made when the plan is sent, unless another agent was chosen for its task. */
	const makesNew = () => props.plan.tasks.some((task, at) => task.new && !dropped(at, task) && !changes()[at]?.to);
	const loadModels = () => {
		if (models() !== null) return;
		setModels([]);
		void call("models.list", { runtime: assistant()?.runtime ?? "claude" })
			.then((list) => setModels((list as { id: string; title?: string }[]).filter((one) => one.id !== "default").map((one) => ({ id: one.id, title: one.title ?? one.id }))))
			.catch(() => undefined);
	};
	const send = async () => {
		setBusy(true);
		// a task given to a worker in place of its proposed new agent carries no new agent's fields: they would bring the new agent back
		const list = Object.entries(changes()).map(([at, one]) => ({ task: Number(at), ...(one.drop ? { drop: true } : {}), ...(one.to ? { to: one.to } : {}), ...(one.new && !one.to && Object.keys(one.new).length ? { new: one.new } : {}) }));
		await attempt(call("assistant.send", { plan: props.plan.id, ...(list.length ? { changes: list } : {}) }));
		setBusy(false);
	};
	const dropPlan = async () => {
		setBusy(true);
		await attempt(call("assistant.drop", { plan: props.plan.id }));
		setBusy(false);
	};
	const head = () => {
		const count = kept().length;
		const tasks = `${count} separate task${count === 1 ? "" : "s"}`;
		if (props.plan.state === "dropped") return "Plan dropped";
		if (waiting()) return count === 1 ? "One task, for your yes" : `${tasks}, for your yes`;
		return count === 1 ? "One task, sent" : `${tasks}, sent`;
	};
	return (
		<div class={["z-plan", { "z-plan-over": props.plan.state === "dropped" }]} role="group" aria-label={`${assistant()?.name ?? "The assistant"}'s plan`}>
			<div class="z-plan-head"><Icon icon={Sparkles} size={14} class="z-accent" /><span>{head()}</span></div>
			<For each={props.plan.learned ?? []}>
				{(one) => (
					<div class="z-plan-learned">
						<Face agent={agentById(one.from)} size={18} />
						<span><span class="z-muted">Asked {agentById(one.from)?.name ?? "an agent"} first:</span> {one.said}</span>
					</div>
				)}
			</For>
			<For each={props.plan.tasks}>
				{(task, at) => {
					const chosen = () => changes()[at()]?.to ?? task.agent ?? undefined;
					const proposed = () => !!task.new && !changes()[at()]?.to;
					// who does it, while the plan waits: any worker, or the new agent proposed for it
					const picker = () => (
						<select class="z-select z-plan-select" aria-label={`Who does ${task.title}`} onChange={(event) => change(at(), { to: event.currentTarget.value || undefined })}>
							<Show when={task.new}><option value="" selected={proposed()}>{`New agent: ${changes()[at()]?.new?.name ?? task.new?.name ?? ""}`}</option></Show>
							<For each={workers()}>{(one) => <option value={one.id} selected={!proposed() && one.id === chosen()}>{one.name}</option>}</For>
						</select>
					);
					return (
						<div class={["z-plan-row", { "z-plan-dropped": dropped(at(), task) }]}>
							<div class="z-plan-title">
								<strong>{task.title}</strong>
								<Show when={task.why && !proposed()}><span class="z-muted">{task.why}</span></Show>
							</div>
							<div class="z-plan-who">
								<Show
									when={!proposed()}
									fallback={
										<span class="z-plan-new">
											<Icon icon={UserPlus} size={14} class="z-accent" />
											<Show when={waiting()} fallback={<span>{task.new?.name}</span>}>
												<input class="z-input z-plan-new-name" aria-label="The new agent's name" value={changes()[at()]?.new?.name ?? task.new?.name ?? ""} onInput={(event) => change(at(), { new: { ...changes()[at()]?.new, name: event.currentTarget.value } })} />
												<Show when={workers().length > 0}>{picker()}</Show>
											</Show>
										</span>
									}
								>
									<Face agent={agentById(chosen() ?? "")} size={22} />
									<Show when={waiting()} fallback={<span>{agentById(chosen() ?? "")?.name ?? "An agent that is gone"}</span>}>
										{picker()}
									</Show>
								</Show>
							</div>
							<div class="z-plan-how">
								<Show when={waiting()} fallback={<span class={["z-plan-chip", `z-plan-${task.state}`]}>{stateWords(task.state)}</span>}>
									<span class={["z-plan-chip", `z-plan-${task.how}`]}>{proposed() ? "Made, then starts" : howWords(task)}</span>
								</Show>
								<Show when={waiting()}>
									<button class="z-icon-button z-plan-drop" title={dropped(at(), task) ? "Keep this task" : "Drop this task"} aria-pressed={dropped(at(), task) ? "true" : "false"} onClick={() => change(at(), { drop: !dropped(at(), task) })}><Icon icon={X} size={14} /></button>
								</Show>
							</div>
							<Show when={proposed() && waiting()}>
								<div class="z-plan-new-fields" onPointerEnter={loadModels} onFocusIn={loadModels}>
									<span class="z-muted">{task.new?.brief}</span>
									<select class="z-select" aria-label="The new agent's model" onChange={(event) => change(at(), { new: { ...changes()[at()]?.new, model: event.currentTarget.value } })}>
										<option value={task.new?.model ?? ""} selected>{models()?.find((one) => one.id === task.new?.model)?.title ?? task.new?.model ?? "Default"}</option>
										<For each={(models() ?? []).filter((one) => one.id !== task.new?.model)}>{(one) => <option value={one.id}>{one.title}</option>}</For>
									</select>
									<Show when={levels().length}>
										<select class="z-select" aria-label="The new agent's thinking level" onChange={(event) => change(at(), { new: { ...changes()[at()]?.new, effort: event.currentTarget.value } })}>
											<For each={levels()}>{(level) => <option value={level} selected={level === (task.new?.effort ?? "medium")}>{effortWord(level)}</option>}</For>
										</select>
									</Show>
								</div>
							</Show>
							<Show when={!waiting() && task.said}>
								<div class="z-plan-said">{task.said}</div>
							</Show>
						</div>
					);
				}}
			</For>
			<Show when={waiting()}>
				<div class="z-plan-actions">
					<button class="z-button z-button-primary z-button-small" disabled={busy() || kept().length === 0} onClick={() => void send()}>{makesNew() ? "Create and send" : kept().length > 1 ? `Send ${kept().length}` : "Send"}</button>
					<button class="z-button z-button-small" disabled={busy()} onClick={() => void dropPlan()}>Drop</button>
					<span class="z-space" />
					<Show when={makesNew()}><span class="z-plan-hint">A new agent is made only when you send</span></Show>
				</div>
			</Show>
		</div>
	);
}
