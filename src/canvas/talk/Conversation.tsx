// The thread with one agent (spec 3.5), on the composer's top edge. At rest it is the status line:
// what is happening now, in one line, always there unless the person hid it. A press opens the whole
// thread above the composer: what was said, the agent's tool calls folded to one line each with
// what came of them, links to what a turn made, and the agent's questions, answerable in place.
// Whether the thread is open is the workspace's (composer.thread), so an app can open it too.
// A message of the person's has a menu to go back to before it, or to start a second agent from
// it, when the agent's runtime can (3.22); words added to a running turn are marked as such.
// The composer reads the thread and hands its rows and status here (thread.ts), since it shows the
// same status on its folded control.

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { ArrowUpRight, Bot, Check, ChevronDown, Circle, CircleDot, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleHelp, Ellipsis, GitFork, Undo2 } from "lucide";
import { Face } from "../agents/Face.tsx";
import { foundMessage, openUrl, setComposerThread, setFoundMessage } from "../core/actions.ts";
import { agentById, agentUrl, attempt, call, deck, notice, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { PlanCard } from "./PlanCard.tsx";
import { helperWords, openAsk, toolIcon, type AskRow, type HelperRow, type Row, type Status, type TodoItem } from "./thread.ts";

/** What a URL is called, from what the deck knows; else its last part, as words. */
export function titleOf(url: string, known: { url: string; title?: string }[] = []): string {
	const said = known.find((one) => one.url === url)?.title;
	if (said) return said;
	const name = decodeURIComponent(url.split("/")[1] ?? "");
	if (url.startsWith("#card/")) return deck.cards.find((card) => card.name === name)?.title ?? name;
	if (url.startsWith("#canvas/")) return titleOfCanvas(name);
	if (url.startsWith("#app/")) return deck.apps.find((app) => app.name === name)?.title ?? name;
	const last = decodeURIComponent(url.split("/").at(-1) ?? url).replace(/[-_]+/g, " ");
	return last.charAt(0).toUpperCase() + last.slice(1);
}

export function Conversation(props: { agent: string; canvas: string; rows: Row[]; status: Status; onHide(): void; onToggled?(): void; onRewound?(words: string): void }) {
	let scroller!: HTMLDivElement;
	const [opened, setOpened] = createSignal<number | null>(null);
	/** The message whose menu is open, by its place in the thread. */
	const [menu, setMenu] = createSignal<number | null>(null);
	/**
	 * The open menu: its message's turn and where it shows. It is drawn on the page itself, not in
	 * the thread, which would clip it as it scrolls: right-aligned to its button, below it, or above
	 * when the window has no room below, and kept inside the window.
	 */
	const [menuAt, setMenuAt] = createSignal<{ turn: string; right: number; top?: number; bottom?: number } | null>(null);
	const MENU_HEIGHT = 168;
	/** The button the open menu belongs to: the menu follows it as the thread scrolls. */
	let anchor: HTMLElement | null = null;
	const placeMenu = (turn: string) => {
		if (!anchor) return;
		const box = anchor.getBoundingClientRect();
		const view = scroller.getBoundingClientRect();
		// its message scrolled out of the thread's view: the menu has nothing to stand by
		if (box.bottom < view.top || box.top > view.bottom) return closeMenu();
		const right = Math.max(8, window.innerWidth - box.right);
		setMenuAt(window.innerHeight - box.bottom > MENU_HEIGHT + 12 ? { turn, right, top: box.bottom + 4 } : { turn, right, bottom: window.innerHeight - box.top + 4 });
	};
	const openMenu = (seq: number, turn: string, button: HTMLElement) => {
		if (menu() === seq) return closeMenu();
		anchor = button;
		setMenu(seq);
		placeMenu(turn);
	};
	const closeMenu = () => {
		anchor = null;
		setMenu(null);
		setMenuAt(null);
	};
	// a press anywhere but the menu and its button puts it away, and so does the window changing size
	const away = (event: PointerEvent) => { if (menu() !== null && !(event.target as Element | null)?.closest?.(".z-said-tools, .z-said-menu")) closeMenu(); };
	const resized = () => menu() !== null && closeMenu();
	window.addEventListener("pointerdown", away, true);
	window.addEventListener("resize", resized);
	onCleanup(() => {
		window.removeEventListener("pointerdown", away, true);
		window.removeEventListener("resize", resized);
	});
	const can = () => agentById(props.agent)?.can;
	const busy = () => ["working", "asking"].includes(agentById(props.agent)?.status ?? "");
	/** Back to before a message: its words come back to the composer, and with undo what its turns changed is taken back. */
	const rewind = async (turn: string, undo: boolean) => {
		closeMenu();
		const done = await attempt(call("agent.rewind", { agent: props.agent, turn, undo }));
		if (done?.message !== undefined) props.onRewound?.(done.message);
	};
	const fork = async (turn: string) => {
		closeMenu();
		const made = await attempt(call("agent.fork", { agent: props.agent, turn }));
		if (made?.id) notice(`${made.name} created from this message`);
	};
	const story = () => deck.stories[agentUrl(props.agent)];
	const rows = () => props.rows;
	// one line unless asked: what is happening now, on the composer's top edge, so the thread never
	// covers the canvas; the whole thread is a press away (here, or from an app such as Progress), and
	// a new message from the composer brings it back to one line
	let atNewest = false;
	const whole = () => deck.workspace.composer.thread === true;
	/** Opens or closes the whole thread; the keyboard goes back to the message, so typing and Escape still work. */
	const show = (open: boolean) => {
		setComposerThread(open);
		props.onToggled?.();
	};
	// only the newest question can still be answered: an older one went with the turn that asked it
	const waiting = (row: AskRow) => row === openAsk(rows(), agent()?.status);
	const turnStart = createMemo(() => rows().findLastIndex((row) => row.kind === "mine"));
	/** Whether Fork from here is offered on a message: any, or the newest alone for a runtime that copies its whole conversation (E.8 fork "latest"). */
	const forksFrom = (turn: string) => {
		const fork = (can() as { fork?: boolean | string } | undefined)?.fork;
		return fork === true || (fork === "latest" && rows().findLast((row) => row.kind === "mine")?.turn === turn);
	};
	const earlier = () => Math.max(0, turnStart());
	const latest = () => props.status;
	const lastAsk = () => props.status.ask;
	// it opens at its newest line, and stays there as lines arrive unless the person scrolled up to read
	createEffect(() => [rows().length, whole()] as const, ([count, open]) => {
		// closed, or its lines not read yet: the next time it shows, it starts at its newest line again
		if (!open || count === 0) return void (atNewest = false);
		if (!scroller) return;
		if (!atNewest) {
			atNewest = true;
			return queueMicrotask(() => (scroller.scrollTop = scroller.scrollHeight));
		}
		if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 200) queueMicrotask(() => scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }));
	});
	// a message found by search: brought into view and marked for a moment, once its row is there
	createEffect(() => [foundMessage(), whole(), rows().length] as const, ([seq, open]) => {
		if (seq === null || !open || !scroller) return;
		const row = scroller.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
		if (!row) return;
		setFoundMessage(null);
		queueMicrotask(() => row.scrollIntoView({ block: "center", behavior: "smooth" }));
		row.classList.add("z-said-found");
		setTimeout(() => row.classList.remove("z-said-found"), 2400);
	});
	const agent = () => agentById(props.agent);
	return (
		<Show when={whole() && rows().length > 0} fallback={
				// one line on the composer's top edge: what is happening now, the way to the whole thread, and the way to hide the line
				<div class="z-conversation-line" data-status={latest().running ? "working" : latest().ask ? "asking" : "resting"}>
					<button class="z-conversation-line-words" title={rows().length > 0 ? "Show the whole conversation" : undefined} disabled={rows().length === 0} onClick={() => show(true)}>
						<Show when={latest().running} fallback={latest().icon ? <Icon icon={latest().icon!} size={14} class={latest().ask ? "z-accent" : "z-muted"} /> : <Face agent={agent()} size={16} />}><span class="z-spinner z-conversation-line-spin" /></Show>
						<span class={["z-conversation-line-text", { "z-muted": latest().tool }]}>{latest().words}</span>
					</button>
					<Show when={lastAsk()}>
						{(row) => <For each={row().choices}>{(choice, at) => <button class={["z-button z-button-small", { "z-button-primary": at() === 0 }]} onClick={() => void attempt(call("agent.answer", { agent: props.agent, ask: row().ask, value: choice }))}>{choice}</button>}</For>}
					</Show>
					<Show when={rows().length > 0}><button class="z-icon-button z-conversation-line-button" title={earlier() > 0 ? `Show the whole conversation (${earlier()} earlier)` : "Show the whole conversation"} aria-pressed="false" onClick={() => show(true)}><Icon icon={ChevronsUpDown} size={15} /></button></Show>
					<button class="z-icon-button z-conversation-line-button z-conversation-line-hide" title="Hide this line" onClick={() => props.onHide()}><Icon icon={ChevronDown} size={15} /></button>
				</div>
			}>
			<div class="z-panel z-conversation">
				<div class="z-conversation-head">
					<Face agent={agent()} size={22} />
					<strong>{agent()?.name}</strong>
					<span class="z-muted">on {titleOfCanvas(props.canvas)}</span>
					<span class="z-space" />
					<button class="z-icon-button" title="Back to one line" aria-pressed="true" onClick={() => show(false)}><Icon icon={ChevronsDownUp} /></button>
					<button class="z-icon-button" title="Hide the conversation and its line" onClick={() => props.onHide()}><Icon icon={ChevronDown} /></button>
				</div>
				<Show when={menuAt()}>
					{(at) => (
						<Portal>
							<div
								class="z-glass z-menu z-pop z-said-menu"
								role="menu"
								style={{ right: `${at().right}px`, ...(at().top !== undefined ? { top: `${at().top}px` } : { bottom: `${at().bottom}px`, "transform-origin": "100% 100%" }) }}
								onKeyDown={(event) => event.key === "Escape" && closeMenu()}
							>
								<Show when={can()?.rewind}>
									<button class="z-menu-item" role="menuitem" onClick={() => void rewind(at().turn, false)}><Icon icon={Undo2} size={15} /><span class="z-menu-words">Rewind to here<span class="z-muted">Restore until this message</span></span></button>
									<button class="z-menu-item" role="menuitem" onClick={() => void rewind(at().turn, true)}><Icon icon={Undo2} size={15} /><span class="z-menu-words">Rewind and undo changes<span class="z-muted">{(can() as { rewindFiles?: boolean } | undefined)?.rewindFiles ? "Also revert canvas changes and files" : "Also revert canvas changes"}</span></span></button>
								</Show>
								<Show when={forksFrom(at().turn)}>
									<button class="z-menu-item" role="menuitem" onClick={() => void fork(at().turn)}><Icon icon={GitFork} size={15} /><span class="z-menu-words">Fork from here<span class="z-muted">Create a new agent from this point</span></span></button>
								</Show>
							</div>
						</Portal>
					)}
				</Show>
				<div class="z-conversation-rows" ref={scroller} onScroll={() => { const open = menuAt(); if (open) placeMenu(open.turn); }}>
					<For each={rows()} keyed={(row) => row.seq}>
						{(row) => (
							<>
								<Show when={row().kind === "mine" || row().kind === "said"}>
									<div class={["z-said", { "z-said-mine": row().kind === "mine", "z-said-streaming": row().streaming === true }]} data-seq={row().seq}>
										<Show when={row().kind === "said"}><Face agent={agent()} size={26} /></Show>
										<Show when={row().kind === "mine" && row().turn && (can()?.rewind || forksFrom(row().turn!))}>
											<div class="z-said-tools">
												<button class="z-icon-button z-said-more" title="Rewind or fork from this message" aria-expanded={menu() === row().seq ? "true" : "false"} disabled={busy()} onClick={(event) => openMenu(row().seq, row().turn!, event.currentTarget)}><Icon icon={Ellipsis} size={15} /></button>
											</div>
										</Show>
										<div class="z-said-words"><Words text={(row() as { text: string }).text} /><Show when={row().kind === "mine" && (row() as { steered?: boolean }).steered}><span class="z-said-steered">Added to the turn</span></Show></div>
									</div>
								</Show>
								<Show when={row().kind === "note"}><div class="z-said-note">{(row() as { text: string }).text}</div></Show>
								<Show when={row().kind === "relayed"}>
									<div class="z-said z-said-relayed" data-seq={row().seq}>
										<Show when={(row() as Extract<Row, { kind: "relayed" }>).from} fallback={<span class="z-said-from-core" aria-hidden="true" />}>{(from) => <Face agent={agentById(from())} size={22} />}</Show>
										<div class="z-said-words">
											<span class="z-said-from">{relayedFrom(row() as Extract<Row, { kind: "relayed" }>)}</span>
											<Words text={(row() as Extract<Row, { kind: "relayed" }>).text} />
										</div>
									</div>
								</Show>
								<Show when={row().kind === "plan"}>
									<div class="z-said z-said-plan" data-seq={row().seq}>
										<Face agent={agent()} size={26} />
										<PlanCard plan={(row() as Extract<Row, { kind: "plan" }>).plan} />
									</div>
								</Show>
								<Show when={row().kind === "failed"}><div class="z-said z-said-failed">{(row() as { text: string }).text}</div></Show>
								<Show when={row().kind === "did"}>
									<div class="z-did-run">
										<For each={(row() as Extract<Row, { kind: "did" }>).calls}>
											{(did) => (
												<button class={["z-did", { "z-did-open": opened() === did.seq, "z-did-failed": did.failed }]} aria-expanded={opened() === did.seq ? "true" : "false"} onClick={() => setOpened(opened() === did.seq ? null : did.seq)}>
													<span class="z-did-line">
														<Icon icon={toolIcon(did.name)} size={14} />
														<span class="z-did-title">{did.title}</span>
														<Show when={did.result}><span class="z-did-result">{did.failed ? "failed" : firstLine(did.result ?? "")}</span></Show>
														<Icon icon={ChevronRight} size={14} class="z-did-turn" />
													</span>
													<Show when={opened() === did.seq}><pre>{JSON.stringify(did.input, null, 1)}{did.result ? `\n\n${did.result}` : ""}</pre></Show>
												</button>
											)}
										</For>
									</div>
								</Show>
								<Show when={row().kind === "todo"}>
									<TodoRowView items={(row() as Extract<Row, { kind: "todo" }>).items} />
								</Show>
								<Show when={row().kind === "helper"}>
									<HelperRowView row={row() as HelperRow} open={opened() === row().seq} onToggle={() => setOpened(opened() === row().seq ? null : row().seq)} />
								</Show>
								<Show when={row().kind === "made"}>
									<div class="z-made-row">
										<For each={(row() as Extract<Row, { kind: "made" }>).urls}>
											{(url) => <button class="z-made" title={url} onClick={() => void openUrl(url)}><Icon icon={ArrowUpRight} size={12} />{titleOf(url, story()?.made)}</button>}
										</For>
									</div>
								</Show>
								<Show when={row().kind === "ask"}>
									<div class="z-ask">
										<div class="z-ask-words"><Icon icon={CircleHelp} /> <span>{agent()?.name} asks: {(row() as Extract<Row, { kind: "ask" }>).question}</span></div>
										<Show when={waiting(row() as Extract<Row, { kind: "ask" }>)} fallback={<div class="z-ask-answer z-muted">{(row() as Extract<Row, { kind: "ask" }>).answer !== undefined ? `You answered ${(row() as Extract<Row, { kind: "ask" }>).answer}` : "Not answered"}</div>}>
											<div class="z-ask-choices">
												<For each={(row() as Extract<Row, { kind: "ask" }>).choices}>
													{(choice, at) => <button class={["z-button z-button-small", { "z-button-primary": at() === 0 }]} onClick={() => void attempt(call("agent.answer", { agent: props.agent, ask: (row() as Extract<Row, { kind: "ask" }>).ask, value: choice }))}>{choice}</button>}
												</For>
											</div>
										</Show>
									</div>
								</Show>
							</>
						)}
					</For>
				</div>
			</div>
		</Show>
	);
}

/** The agent's to-do list: each item ticked, the one being done now marked (E.2 todo). */
function TodoRowView(props: { items: TodoItem[] }) {
	return (
		<div class="z-did-run">
			<ul class="z-todo" aria-label="To-do list">
				<For each={props.items}>
					{(item) => (
						<li class={`z-todo-${item.state}`}>
							<Icon icon={item.state === "done" ? Check : item.state === "active" ? CircleDot : Circle} size={13} />
							<span>{item.text}</span>
						</li>
					)}
				</For>
			</ul>
		</div>
	);
}

/** A helper agent's row: one line while it works or how it ended, opening to its steps and last words (E.2 helpers). */
function HelperRowView(props: { row: HelperRow; open: boolean; onToggle(): void }) {
	const ended = () => ({ running: "", done: "Done", failed: "Could not finish", stopped: "Stopped" })[props.row.state];
	return (
		<div class="z-did-run">
			<div class={["z-did z-helper", { "z-did-open": props.open, "z-did-failed": props.row.state === "failed", "z-helper-running": props.row.state === "running" }]}>
				<button class="z-did-line z-helper-line" type="button" aria-expanded={props.open ? "true" : "false"} onClick={() => props.onToggle()}>
					<Show when={props.row.state === "running"} fallback={<Icon icon={Bot} size={14} />}><span class="z-spinner z-helper-spinner" aria-hidden="true" /></Show>
					<span class="z-did-title">{props.row.state === "running" ? helperWords(props.row) : props.row.title}</span>
					<Show when={ended()}><span class="z-did-result">{ended()}{props.row.calls.length ? `, ${props.row.calls.length} step${props.row.calls.length === 1 ? "" : "s"}` : ""}</span></Show>
					<Icon icon={ChevronRight} size={14} class="z-did-turn" />
				</button>
				<Show when={props.open}>
					<div class="z-helper-steps">
						<For each={props.row.calls}>
							{(did) => (
								<div class="z-helper-step">
									<Icon icon={toolIcon(did.name)} size={13} />
									<span class="z-did-title">{did.title}</span>
									<Show when={did.result !== undefined} fallback={<span class="z-helper-now">working</span>}><span class="z-did-result">{did.failed ? "failed" : firstLine(did.result ?? "")}</span></Show>
								</div>
							)}
						</For>
						<Show when={props.row.summary ?? props.row.said}>{(words) => <p class="z-helper-said">{words()}</p>}</Show>
					</div>
				</Show>
			</div>
		</div>
	);
}

/** Who a relayed message is from, in words: another agent by name, or what came back from the work. */
function relayedFrom(row: Extract<Row, { kind: "relayed" }>): string {
	if (row.from) return `From ${agentById(row.from)?.name ?? "an agent"}`;
	return "News of the work";
}

/** The first line of what a tool answered, short enough to sit beside its title. */
function firstLine(text: string): string {
	const line = text.trim().split("\n")[0] ?? "";
	return line.startsWith("{") || line.startsWith("[") ? "" : line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

/** A message's words, with the deck URLs in them as links to follow. */
function Words(props: { text: string }) {
	const parts = () => props.text.split(/(#(?:canvas|card|app|item|agent|asset)\/[^\s)\],.;]+|https?:\/\/[^\s)\]]+)/g);
	return <For each={parts()}>{(part) => (/^(#(canvas|card|app|item|agent|asset)\/|https?:\/\/)/.test(part) ? <a class="z-link" href={part} onClick={(event) => { event.preventDefault(); void openUrl(part); }}>{part}</a> : <>{part}</>)}</For>;
}
