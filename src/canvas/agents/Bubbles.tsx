// Floating agents (spec 3.6): one bubble per agent, stacked along an edge. At work it shows its
// face in a ring of progress, its name and one line of what it is doing; idle it shrinks to its
// face; stopped or failed it says so; asking, it carries the question and its answers. The stack
// can be dragged anywhere, pinned open (idle agents keep their names), and tucked away to a count.
// Pressing a bubble opens its story in Progress, beside it.
//
// A bubble is two layers in one place, the face alone and the whole pill: going idle fades the
// pill into the face instead of swapping one for the other, and the bubbles under it glide up.

import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { ChevronsLeft, ChevronsRight, CircleHelp, Pin, PinOff, Plus } from "lucide";
import { openApp } from "../core/actions.ts";
import { agentUrl, attempt, call, deck, peopleAgents, progressOf, setDeck, type Agent } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { glidingList } from "../core/motion.ts";
import { phone, touch } from "../device/device.ts";
import { Face } from "./Face.tsx";
import type { Said } from "../talk/made.ts";
import { waitingAsk } from "../talk/thread.ts";

/** A question an agent is waiting on, as its conversation holds it. */
interface OpenAsk {
	ask: string;
	question: string;
	choices: string[];
}

export function Bubbles() {
	let column!: HTMLDivElement;
	let list: HTMLDivElement | undefined;
	const agents = createMemo(peopleAgents);
	// on a phone or a tablet agents are tucked to a count unless the person opens them (3.15)
	const small = () => phone() || touch();
	const [openedOnPhone, setOpenedOnPhone] = createSignal(false);
	const tucked = () => (small() ? !openedOnPhone() : deck.workspace.agents.tucked);
	const pinned = () => deck.workspace.agents.pinned === true;
	const keep = (set: { tucked?: boolean; pinned?: boolean; place?: { right: number; top: number } | null }) => {
		setDeck((d) => void Object.assign(d.workspace.agents, set));
		void attempt(call("workspace.update", { set: { agents: set } }));
	};
	const tuck = (value: boolean) => {
		setOpenedOnPhone(!value);
		if (!small()) keep({ tucked: value });
	};
	const atWork = () => agents().filter((agent) => agent.status === "working" || agent.status === "asking").length;

	// ---- the question an asking agent waits on, with its answers, so the bubble can take one (3.5)
	const [asks, setAsks] = createSignal<Record<string, OpenAsk>>({});
	// who is asking, held still in a memo: an effect runs again whenever what it reads is read anew, and
	// the questions must be read when an agent starts asking, not at every update about any agent
	const asking = createMemo(() => agents().filter((agent) => agent.status === "asking").map((agent) => agent.id).join(" "));
	createEffect(
		asking,
		(asking) => {
			const ids = asking ? asking.split(" ") : [];
			setAsks((known) => Object.fromEntries(Object.entries(known).filter(([id]) => ids.includes(id))));
			for (const id of ids) {
				void call("agent.events", { agent: id }).then((events) => {
					const open = waitingAsk(events as Said[]);
					if (open) setAsks((known) => ({ ...known, [id]: open }));
				}).catch(() => undefined);
			}
		},
	);

	// ---- when a bubble changes size, the others glide to their new places
	const gliding = glidingList(() => list);
	// what decides the bubbles' sizes, as one value held still: they glide when it changes, never on an update that leaves every size as it was
	const sizes = createMemo(() => [agents().map((agent) => `${agent.id}${agent.status === "idle" ? "" : "+"}`).join(" "), pinned(), tucked(), Object.keys(asks()).join(" ")].join("|"));
	createEffect(sizes, () => gliding.settle());

	// ---- dragging the stack: it follows the pointer, and stays where it is let go
	const [dragged, setDragged] = createSignal<{ x: number; y: number } | null>(null);
	// true from the end of a drag until the next press begins: the click that ends a drag opens nothing
	let justDragged = false;
	const drag = (event: PointerEvent) => {
		justDragged = false;
		if (event.button !== 0 || phone()) return;
		const start = { x: event.clientX, y: event.clientY };
		const box = column.getBoundingClientRect();
		let moved: { x: number; y: number } | null = null;
		const move = (now: PointerEvent) => {
			const [dx, dy] = [now.clientX - start.x, now.clientY - start.y];
			if (!moved && Math.hypot(dx, dy) < 6) return;
			// kept on the screen: a bubble can always be reached again
			moved = { x: Math.max(8 - box.left, Math.min(dx, window.innerWidth - 8 - box.right)), y: Math.max(8 - box.top, Math.min(dy, window.innerHeight - 56 - box.top)) };
			setDragged(moved);
		};
		const end = () => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", end);
			window.removeEventListener("pointercancel", end);
			if (!moved) return;
			justDragged = true;
			keep({ place: { right: Math.round(window.innerWidth - box.right - moved.x), top: Math.round(box.top + moved.y) } });
			setDragged(null);
		};
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", end);
		window.addEventListener("pointercancel", end);
	};
	const place = () => {
		const kept = phone() ? null : deck.workspace.agents.place;
		const moving = dragged();
		return { ...(kept ? { right: `${Math.max(8, kept.right)}px`, top: `${Math.max(8, kept.top)}px` } : {}), ...(moving ? { transform: `translate(${moving.x}px, ${moving.y}px)` } : {}) };
	};

	/** Opens the agent's story beside its bubble (3.6): to its left when there is room, else under the top row. */
	const openStory = (agent: Agent, bubble: HTMLElement) => {
		if (justDragged) return;
		// its task now: the agent asked for, and no task left over from before
		const subject = { task: null, agent: agentUrl(agent.id) };
		if (phone()) return void openApp("progress", subject);
		const app = deck.apps.find((known) => known.name === "progress");
		const [width, height] = [Math.min(app?.window?.width ?? 460, window.innerWidth - 32), Math.min(app?.window?.height ?? 620, window.innerHeight - 96)];
		const box = bubble.getBoundingClientRect();
		const x = box.left - width - 12 >= 8 ? box.left - width - 12 : Math.max(8, Math.min(box.right + 12, window.innerWidth - width - 8));
		void openApp("progress", subject, { x: Math.round(x), y: Math.round(Math.max(62, Math.min(box.top - 6, window.innerHeight - height - 16))), width, height });
	};

	return (
		<Show when={agents().length > 0}>
			<div class={["z-bubbles", { "z-bubbles-dragging": dragged() !== null, "z-bubbles-tucked": tucked() }]} ref={column} style={place()} onPointerDown={drag}>
				<Show
					when={!tucked()}
					fallback={
						<button class="z-glass z-bar z-bubble-tucked z-rise" onClick={() => !justDragged && tuck(false)} title="Show the agents">
							<span class="z-bubble-faces"><For each={agents().slice(0, phone() ? 1 : 3)}>{(agent) => <Face agent={agent} size={26} />}</For></span>
							<span class="z-bubble-count">{phone() ? agents().length : `${agents().length} ${agents().length === 1 ? "agent" : "agents"}`}</span>
							<Show when={atWork() > 0 && !phone()}><span class="z-bubble-working">{atWork()} at work</span></Show>
						</button>
					}
				>
					<div class="z-bubble-list" ref={list}>
						<For each={agents()} keyed={(agent) => agent.id}>
							{(agent) => {
								const story = () => deck.stories[agentUrl(agent().id)];
								const quiet = () => agent().status === "idle" && !pinned();
								const bad = () => agent().status === "failed";
								const ask = () => (agent().status === "asking" ? asks()[agent().id] : undefined);
								const line = () => (bad() ? `Failed: ${agent().line || "its turn did not end"}` : agent().status === "stopped" ? "Stopped" : agent().status === "asking" ? ask()?.question || (story()?.question as { text?: string } | undefined)?.text || "Asks a question" : agent().status === "idle" ? agent().brief || "Idle" : agent().line || story()?.task || "Working");
								return (
									<div class={["z-bubble-slot z-rise", { "z-bubble-quiet": quiet() }]} data-agent={agent().id} data-status={agent().status}>
										<button class="z-glass z-bubble-dot" inert={!quiet()} onClick={(event) => openStory(agent(), event.currentTarget)} title={`${agent().name} is idle. Open its progress`}>
											<Face agent={agent()} size={34} />
										</button>
										<button class={["z-glass z-bubble", { "z-bubble-bad": bad() }]} inert={quiet()} onClick={(event) => openStory(agent(), event.currentTarget)} title={`${agent().name}: open its progress`}>
											<span class="z-bubble-words">
												<strong>{agent().name}<Show when={agent().status === "asking"}><Icon icon={CircleHelp} size={13} class="z-accent" /></Show></strong>
												<span class={bad() ? "z-bad" : "z-muted"}>{line()}</span>
											</span>
											<Face agent={agent()} size={44} {...(bad() || agent().status === "idle" ? {} : { progress: progressOf(story()) })} pulse={agent().status === "working"} />
										</button>
										<Show when={ask()}>
											{(open) => (
												<div class="z-bubble-ask z-rise">
													<For each={open().choices}>
														{(choice, at) => <button class={["z-button z-button-small", { "z-button-primary": at() === 0 }]} onClick={() => void attempt(call("agent.answer", { agent: agent().id, ask: open().ask, value: choice }))}>{choice}</button>}
													</For>
												</div>
											)}
										</Show>
									</div>
								);
							}}
						</For>
					</div>
					<div class="z-glass z-bar z-bubble-tools" onDblClick={() => keep({ place: null })} title="Drag the agents anywhere. Double press here to put them back">
						<button class={["z-icon-button", { "z-on-soft": pinned() }]} aria-pressed={pinned() ? "true" : "false"} title={pinned() ? "Let idle agents shrink to their faces" : "Pin open: keep every agent's name showing"} onClick={() => keep({ pinned: !pinned() })}><Icon icon={pinned() ? PinOff : Pin} /></button>
						<button class="z-icon-button" title="New agent" onClick={() => void openApp("agents", { view: "new" })}><Icon icon={Plus} /></button>
						<button class="z-icon-button" title="Tuck the agents away" onClick={() => tuck(true)}><Icon icon={phone() ? ChevronsLeft : ChevronsRight} /></button>
					</div>
				</Show>
			</div>
		</Show>
	);
}
