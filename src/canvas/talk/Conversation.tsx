// The thread with one agent (spec 3.5), risen above the composer: what was said, the agent's tool
// calls folded to one line each with what came of them, links to what a turn made, and the agent's
// questions, answerable in place. It scrolls back through earlier turns and folds away again.

import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleHelp, FileText, PanelTop, PenLine, Search, SlidersHorizontal, SquareTerminal, Wrench } from "lucide";
import type { IconNode } from "lucide";
import { Face } from "../agents/Face.tsx";
import { openUrl } from "../core/actions.ts";
import { agentById, agentUrl, attempt, call, deck, socket, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { madeBy, type Said } from "./made.ts";

interface Did {
	seq: number;
	title: string;
	name: string;
	input: unknown;
	result?: string;
	failed?: boolean;
}

/** One thing the thread shows, made from one event or a run of them. */
type Row =
	| { kind: "mine" | "said" | "failed"; seq: number; text: string }
	| { kind: "did"; seq: number; calls: Did[] }
	| { kind: "made"; seq: number; urls: string[] }
	| { kind: "ask"; seq: number; ask: string; question: string; choices: string[]; answer?: string };

/** The icon of a tool call, by what its name says it touches. */
function toolIcon(name: string): IconNode {
	if (/control/i.test(name)) return SlidersHorizontal;
	if (/canvas|home/i.test(name)) return PenLine;
	if (/card/i.test(name)) return PanelTop;
	if (/bash|terminal|shell/i.test(name)) return SquareTerminal;
	if (/search|grep|glob|find/i.test(name)) return Search;
	if (/file|read|write|edit|asset/i.test(name)) return FileText;
	return Wrench;
}

/** What a URL is called, from what the deck knows; else its last part, as words. */
function titleOf(url: string, known: { url: string; title?: string }[] = []): string {
	const said = known.find((one) => one.url === url)?.title;
	if (said) return said;
	const name = decodeURIComponent(url.split("/")[1] ?? "");
	if (url.startsWith("#card/")) return deck.cards.find((card) => card.name === name)?.title ?? name;
	if (url.startsWith("#canvas/")) return titleOfCanvas(name);
	if (url.startsWith("#app/")) return deck.apps.find((app) => app.name === name)?.title ?? name;
	const last = decodeURIComponent(url.split("/").at(-1) ?? url).replace(/[-_]+/g, " ");
	return last.charAt(0).toUpperCase() + last.slice(1);
}

/** The thread as rows: calls that follow each other share one row, and each turn ends with what it made. */
function rowsOf(events: Said[], folder: string, storyMade: string[]): Row[] {
	const rows: Row[] = [];
	const turns = new Map<string, Said[]>();
	const calls = new Map<string, Did>();
	const asks = new Map<string, Extract<Row, { kind: "ask" }>>();
	/** Where each turn's last row is, so what it made goes right under it. */
	const lastRow = new Map<string, number>();
	for (const event of events) {
		const data = event.data ?? {};
		turns.set(event.turn, [...(turns.get(event.turn) ?? []), event]);
		const before = rows.length;
		if (event.kind === "message") rows.push({ kind: event.author === "person" ? "mine" : "said", seq: event.seq, text: String(data.text ?? "") });
		else if (event.kind === "tool.call") {
			const did: Did = { seq: event.seq, title: String(data.title ?? data.name ?? "Used a tool"), name: String(data.name ?? ""), input: data.input ?? {} };
			calls.set(String(data.id ?? ""), did);
			const run = rows.at(-1);
			if (run?.kind === "did" && lastRow.get(event.turn) === rows.length - 1) run.calls.push(did);
			else rows.push({ kind: "did", seq: event.seq, calls: [did] });
		} else if (event.kind === "tool.result") {
			const did = calls.get(String(data.use ?? ""));
			if (did) Object.assign(did, { result: String(data.content ?? ""), failed: data.error === true });
		} else if (event.kind === "ask") {
			const row: Extract<Row, { kind: "ask" }> = { kind: "ask", seq: event.seq, ask: String(data.ask ?? ""), question: String(data.question ?? ""), choices: Array.isArray(data.choices) && data.choices.length > 0 ? data.choices.map(String) : ["Yes", "No"] };
			asks.set(row.ask, row);
			rows.push(row);
		} else if (event.kind === "answer") {
			const row = asks.get(String(data.ask ?? ""));
			if (row) row.answer = String(data.value ?? "");
		} else if (event.kind === "status" && data.failed) rows.push({ kind: "failed", seq: event.seq, text: String(data.failed) });
		if (rows.length > before || event.kind === "tool.call") lastRow.set(event.turn, rows.length - 1);
	}
	// what each turn made goes under its last row; the newest turn also carries what the story lists
	const newest = events.at(-1)?.turn;
	const places = [...lastRow.entries()].sort((a, b) => b[1] - a[1]);
	for (const [turn, at] of places) {
		const made = madeBy(turns.get(turn) ?? [], folder);
		if (turn === newest) for (const url of storyMade) if (!made.includes(url)) made.push(url);
		const last = rows[at];
		if (made.length > 0 && last && last.kind !== "mine") rows.splice(at + 1, 0, { kind: "made", seq: last.seq + 0.5, urls: made });
	}
	return rows;
}

export function Conversation(props: { agent: string; canvas: string; leaving?: boolean; onFold(): void; onToggled?(): void }) {
	let scroller!: HTMLDivElement;
	const [events, setEvents] = createSignal<Said[]>([]);
	const [opened, setOpened] = createSignal<number | null>(null);
	onSettled(() => {
		const id = props.agent;
		let stopped = false;
		void call("agent.events", { agent: id }).then((list) => !stopped && setEvents(list as Said[])).catch(() => undefined);
		const stopWatch = socket.watch(`#agent/${id}`);
		const stopEvents = socket.on("agent.event", (data) => {
			const { agent, event } = data as { agent: string; event: Said };
			if (agent === id) setEvents((known) => (known.some((one) => one.seq === event.seq) ? known : [...known, event]));
		});
		return () => { stopped = true; stopWatch(); stopEvents(); };
	});
	const story = () => deck.stories[agentUrl(props.agent)];
	const rows = createMemo(() => rowsOf(events(), deck.settings.deck.folder, (story()?.made ?? []).map((one) => one.url)));
	// one line unless asked: what is happening now, on the composer's top edge, so the thread never
	// covers the canvas; the whole thread is a press away, and a new message brings it back to one line
	let atNewest = false;
	const [whole, setWhole] = createSignal(false);
	/** Opens or closes the whole thread; the keyboard goes back to the message, so typing and Escape still work. */
	const show = (open: boolean) => {
		if (open) atNewest = false;
		setWhole(open);
		props.onToggled?.();
	};
	// only the newest question can still be answered: an older one went with the turn that asked it
	const openAsk = createMemo(() => rows().filter((row) => row.kind === "ask").at(-1)?.seq);
	const waiting = (row: Extract<Row, { kind: "ask" }>) => row.answer === undefined && row.seq === openAsk() && agent()?.status === "asking";
	const turnStart = createMemo(() => rows().findLastIndex((row) => row.kind === "mine"));
	const earlier = () => Math.max(0, turnStart());
	/** What is happening now, as one line: the tool running, the reply's newest line, a question, what was made. */
	const latest = createMemo((): { words: string; icon?: IconNode; running: boolean; tool: boolean } => {
		const row = rows().at(-1);
		const working = agent()?.status === "working";
		if (!row || row.kind === "mine") return { words: working ? `${agent()?.name ?? "The agent"} is working on it` : "Sent", running: working, tool: true };
		if (row.kind === "did") {
			const call = row.calls.at(-1)!;
			return { words: call.title, icon: toolIcon(call.name), running: call.result === undefined && working, tool: true };
		}
		if (row.kind === "made") return { words: `Made ${row.urls.map((url) => titleOf(url, story()?.made)).join(", ")}`, icon: ArrowUpRight, running: false, tool: true };
		if (row.kind === "ask") return { words: `${agent()?.name ?? "The agent"} asks: ${row.question}`, icon: CircleHelp, running: false, tool: false };
		const lines = row.text.split("\n").map((line) => line.trim()).filter(Boolean);
		return { words: lines.at(-1) ?? "", running: working, tool: false };
	});
	const lastAsk = createMemo(() => { const row = rows().at(-1); return row?.kind === "ask" && waiting(row) ? row : undefined; });
	createEffect(turnStart, () => void setWhole(false));
	// it opens at its newest line, and stays there as lines arrive unless the person scrolled up to read
	createEffect(() => [rows().length, whole()] as const, ([count, open]) => {
		if (!open) return;
		if (!scroller || count === 0) return;
		if (!atNewest) {
			atNewest = true;
			return queueMicrotask(() => (scroller.scrollTop = scroller.scrollHeight));
		}
		if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 200) queueMicrotask(() => scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }));
	});
	const agent = () => agentById(props.agent);
	return (
		<Show when={rows().length > 0}>
			<Show when={whole()} fallback={
				// one line on the composer's top edge: what is happening now, and the way to the whole thread
				<div class={["z-conversation-line", { "z-leaving": props.leaving }]}>
					<button class="z-conversation-line-words" title="Show the whole conversation" onClick={() => show(true)}>
						<Show when={latest().running} fallback={latest().icon ? <Icon icon={latest().icon!} size={14} class="z-muted" /> : <Face agent={agent()} size={16} />}><span class="z-spinner z-conversation-line-spin" /></Show>
						<span class={["z-conversation-line-text", { "z-muted": latest().tool }]}>{latest().words}</span>
					</button>
					<Show when={lastAsk()}>
						{(row) => <For each={row().choices}>{(choice, at) => <button class={["z-button z-button-small", { "z-button-primary": at() === 0 }]} onClick={() => void attempt(call("agent.answer", { agent: props.agent, ask: row().ask, value: choice }))}>{choice}</button>}</For>}
					</Show>
					<button class="z-icon-button z-conversation-line-button" title={earlier() > 0 ? `Show the whole conversation (${earlier()} earlier)` : "Show the whole conversation"} aria-pressed="false" onClick={() => show(true)}><Icon icon={ChevronsUpDown} size={15} /></button>
				</div>
			}>
			<div class={["z-panel z-conversation", { "z-leaving": props.leaving }]}>
				<div class="z-conversation-head">
					<Face agent={agent()} size={22} />
					<strong>{agent()?.name}</strong>
					<span class="z-muted">on {titleOfCanvas(props.canvas)}</span>
					<span class="z-space" />
					<button class="z-icon-button" title="Back to one line" aria-pressed="true" onClick={() => show(false)}><Icon icon={ChevronsDownUp} /></button>
					<button class="z-icon-button" title="Fold the conversation away" onClick={() => props.onFold()}><Icon icon={ChevronDown} /></button>
				</div>
				<div class="z-conversation-rows" ref={scroller}>
					<For each={rows()} keyed={(row) => row.seq}>
						{(row) => (
							<>
								<Show when={row().kind === "mine" || row().kind === "said"}>
									<div class={["z-said", { "z-said-mine": row().kind === "mine" }]}>
										<Show when={row().kind === "said"}><Face agent={agent()} size={26} /></Show>
										<div class="z-said-words"><Words text={(row() as { text: string }).text} /></div>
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
		</Show>
	);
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
