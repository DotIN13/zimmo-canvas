// The thread with one agent (spec 3.5), on the composer's top edge. At rest it is the status line:
// what is happening now, in one line, always there unless the person hid it. A press opens the whole
// thread above the composer: what was said, the agent's tool calls folded to one line each with
// what came of them, links to what a turn made, and the agent's questions, answerable in place.
// Whether the thread is open is the workspace's (composer.thread), so an app can open it too.
// The composer reads the thread and hands its rows and status here (thread.ts), since it shows the
// same status on its folded control.

import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleHelp } from "lucide";
import { Face } from "../agents/Face.tsx";
import { openUrl, setComposerThread } from "../core/actions.ts";
import { agentById, agentUrl, attempt, call, deck, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { openAsk, toolIcon, type AskRow, type Row, type Status } from "./thread.ts";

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

export function Conversation(props: { agent: string; canvas: string; rows: Row[]; status: Status; onHide(): void; onToggled?(): void }) {
	let scroller!: HTMLDivElement;
	const [opened, setOpened] = createSignal<number | null>(null);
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
