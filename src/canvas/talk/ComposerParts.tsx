// The composer's parts for working with an agent while it works (spec 3.22): the queue of messages
// waiting for its turn to end, the menu of slash commands, the ring of how full its conversation is,
// the chip for its model and thinking level, and dictation. Each shows only for what the agent's
// runtime said it can do (E.8); what needs no runtime (the queue, ZimmoCanvas's own commands) shows
// for every agent.

import { ContextPanel, noContextWords } from "./ContextPanel.tsx";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Check, ChevronDown, Mic, Pencil, SendHorizontal, Sparkles, Trash2, X } from "lucide";
import type { Agent, Command, ModelChoice, Queued } from "../../api/gen/api.ts";
import { DEFAULT, effortWord, tokensWords } from "../../api/words.ts";
import { attempt, call } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";

/** Whether the agent's runtime takes words during a running turn. */
export const canSteer = (agent: Agent | undefined) => agent?.can?.steer === "next-step";

// ---- the queue

/** Messages waiting for the agent's turn to end: each one edited, removed or sent now; a queue Stop held is let go from here. */
export function QueueCard(props: { agent: Agent; onEdit(words: string): void; onDone(): void }) {
	const queue = () => (props.agent.queue ?? []) as Queued[];
	// the keyboard goes back to the field after each, as the button pressed may be gone with its row
	const act = async (action: "remove" | "now" | "release", turn?: string) => {
		const done = await attempt(call("agent.queue", { agent: props.agent.id, action, ...(turn ? { turn } : {}) }));
		props.onDone();
		return done;
	};
	const edit = async (one: Queued) => {
		// its words go back to the field to change, and it leaves the queue
		if (await act("remove", one.turn)) props.onEdit(one.message);
	};
	const nowTitle = () => (canSteer(props.agent) && props.agent.status === "working" ? "Add it to the turn now" : "Send it next");
	return (
		<Show when={queue().length > 0}>
			<div class="z-composer-queue" role="list" aria-label="Waiting messages">
				<Show when={props.agent.held}>
					<div class="z-composer-queue-held">
						<span>Held after Stop</span>
						<button class="z-button z-button-small z-button-primary" onClick={() => void act("release")}>{queue().length === 1 ? "Let it go" : "Let them go"}</button>
					</div>
				</Show>
				<For each={queue()}>
					{(one) => (
						<div class="z-composer-queued" role="listitem">
							<span class="z-composer-queued-words" title={one.message}>{one.message}</span>
							<button class="z-icon-button z-composer-small" title="Edit: back into the field" onClick={() => void edit(one)}><Icon icon={Pencil} size={14} /></button>
							<button class="z-icon-button z-composer-small" title={nowTitle()} onClick={() => void act("now", one.turn)}><Icon icon={SendHorizontal} size={14} /></button>
							<button class="z-icon-button z-composer-small" title="Remove" onClick={() => void act("remove", one.turn)}><Icon icon={Trash2} size={14} /></button>
						</div>
					)}
				</For>
			</div>
		</Show>
	);
}

// ---- slash commands

/** The command being typed: a slash at the start of the field and no space after it yet. */
export function typedCommand(text: string): string | null {
	const found = /^\/([\w:-]*)$/.exec(text);
	return found ? found[1]!.toLowerCase() : null;
}

/** The agent's commands, read when it changes and when its runtime lists new ones; the ones starting with what was typed. */
export function useCommands(agent: () => Agent | undefined, text: () => string) {
	const [all, setAll] = createSignal<Command[]>([]);
	const [chosen, setChosen] = createSignal(0);
	const id = createMemo(() => agent()?.id);
	createEffect(id, (agentId) => {
		setAll([]);
		if (!agentId) return;
		let stopped = false;
		const read = () => call("agent.commands", { agent: agentId }).then((list) => !stopped && setAll(list as Command[])).catch(() => undefined);
		void read();
		// switching to an agent starts its runtime with no turn, so its own commands (/compact) and how full
		// its conversation is show before the first message; its commands are read again once it is up
		void call("agent.wake", { agent: agentId }).then(() => !stopped && read()).catch(() => undefined);
		return () => { stopped = true; };
	});
	// a runtime lists its commands once it has started: read them again the first time / is typed
	const typing = createMemo(() => typedCommand(text()));
	createEffect(() => typing() === "", (started) => {
		const agentId = id();
		// an answer for an agent no longer in the composer is dropped
		if (started && agentId) void call("agent.commands", { agent: agentId }).then((list) => id() === agentId && setAll(list as Command[])).catch(() => undefined);
	});
	const matching = createMemo(() => {
		const typed = typing();
		return typed === null ? [] : all().filter((one) => one.name.toLowerCase().startsWith(typed)).slice(0, 8);
	});
	createEffect(matching, () => {
		setChosen(0);
	});
	return { matching, chosen, setChosen };
}

const FROM: Record<string, string> = { zimmo: "ZimmoCanvas", runtime: "Built in", skill: "Skill", user: "Yours" };

export function CommandMenu(props: { commands: Command[]; chosen: number; onPick(command: Command): void }) {
	return (
		<div class="z-glass z-menu z-pop z-mentions z-commands" role="listbox" aria-label="Commands">
			<For each={props.commands}>
				{(one, at) => (
					<button class={["z-menu-item", { "z-on": at() === props.chosen }]} role="option" aria-selected={at() === props.chosen ? "true" : "false"} onPointerDown={(event) => event.preventDefault()} onClick={() => props.onPick(one)}>
						<span class="z-menu-words">
							<span><b>/{one.name}</b>{one.args ? <span class="z-muted"> {one.args}</span> : null}</span>
							<span class="z-muted">{one.about}</span>
						</span>
						<span class="z-command-from">{FROM[one.from] ?? one.from}</span>
					</button>
				)}
			</For>
		</div>
	);
}

/** What the core said back for one of its own commands, over the field until it is put away. */
export function CommandAnswer(props: { words: string; onClose(): void }) {
	return (
		<div class="z-composer-answer" role="status">
			<span class="z-composer-answer-words">{props.words}</span>
			<button class="z-icon-button z-composer-small" title="Put away" onClick={() => props.onClose()}><Icon icon={X} size={13} /></button>
		</div>
	);
}

// ---- usage

/** How full the agent's conversation is, as a ring, always shown: empty, with the reason, when there are no figures. A press shows what fills it. */
export function UsageRing(props: { agent: Agent }) {
	const context = () => props.agent.usage?.context;
	const none = () => noContextWords(props.agent);
	const share = () => {
		const used = context()?.used;
		const max = context()?.max;
		return typeof used === "number" && typeof max === "number" && max > 0 ? Math.min(1, used / max) : null;
	};
	const title = () => none() ?? `The conversation is ${Math.round((share() ?? 0) * 100)}% full: ${tokensWords(context()?.used ?? 0)} of ${tokensWords(context()?.max ?? 0)} tokens. Show what fills it`;
	const r = 7;
	const around = 2 * Math.PI * r;
	// a press shows what fills the window, part by part (ContextPanel); a press anywhere else puts it away
	const [open, setOpen] = createSignal(false);
	let box: HTMLSpanElement | undefined;
	const away = (event: PointerEvent) => { if (open() && box && !box.contains(event.target as Node)) setOpen(false); };
	window.addEventListener("pointerdown", away);
	onCleanup(() => window.removeEventListener("pointerdown", away));
	return (
		<>
			<span class="z-usage-box" ref={box}>
				<button class={["z-icon-button z-usage-ring", { "z-usage-full": (share() ?? 0) >= 0.8, "z-usage-none": share() === null }]} title={title()} aria-label={title()} aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
					<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
						<circle cx="9" cy="9" r={r} fill="none" class="z-usage-track" stroke-width="2.5" />
						<circle cx="9" cy="9" r={r} fill="none" class="z-usage-used" stroke-width="2.5" stroke-linecap="round" stroke-dasharray={`${around * (share() ?? 0)} ${around}`} transform="rotate(-90 9 9)" />
					</svg>
				</button>
				<Show when={open()}><ContextPanel agent={props.agent} onClose={() => setOpen(false)} /></Show>
			</span>
		</>
	);
}

// ---- model and thinking level

/** The agent's model and thinking level, changed from a menu of what its account can use. */
export function ModelChip(props: { agent: Agent }) {
	const [open, setOpen] = createSignal(false);
	const [models, setModels] = createSignal<ModelChoice[]>([]);
	const chosen = () => (props.agent.model && props.agent.model !== "default" ? props.agent.model : null);
	/** The agent's model as the list names it: the runtime's own choice is "default". */
	const modelNow = () => models().find((one) => one.id === (chosen() ?? "default"));
	const effortLevels = createMemo(() => {
		const runtime = (props.agent.can?.effort ?? []) as string[];
		const model = modelNow()?.effort;
		return model && model.length ? runtime.filter((level) => model.includes(level)) : runtime;
	});
	/** The level it thinks at: its own, else the level its model runs at when none is asked for; never left unsaid once known. */
	const level = () => props.agent.effort ?? modelNow()?.effortDefault ?? null;
	const listed = createMemo(() => props.agent.can?.models === "listed");
	// read when the agent, its account or its model changes, and each time the menu opens; an answer
	// that comes after another agent, account or ask is dropped
	let asked = 0;
	let last = "";
	createEffect(() => [props.agent.id, props.agent.account, props.agent.model, open()] as const, ([agent, account, model, opened]) => {
		// the menu closing asks nothing new
		const now = JSON.stringify([agent, account, model]);
		if (!opened && now === last) return;
		last = now;
		const mine = ++asked;
		void call("models.list", { runtime: props.agent.runtime, ...(account ? { account } : {}) })
			.then((list) => mine === asked && setModels(list as ModelChoice[]))
			.catch(() => mine === asked && setModels([]));
	});
	const name = () => (chosen() ? (models().find((one) => one.id === chosen())?.title ?? chosen()!.replace(/^claude-/, "").replace(/-(\d)-(\d)$/, " $1.$2")) : DEFAULT);
	/** A model's name in the menu: the runtime's own choice is Default, whatever the runtime calls it. */
	const title = (one: ModelChoice) => (one.id === "default" ? DEFAULT : one.title);
	const set = async (fields: Record<string, unknown>) => {
		await attempt(call("agent.update", { agent: props.agent.id, set: fields }));
	};
	let box: HTMLSpanElement | undefined;
	const away = (event: PointerEvent) => { if (open() && box && !box.contains(event.target as Node)) setOpen(false); };
	window.addEventListener("pointerdown", away);
	onCleanup(() => window.removeEventListener("pointerdown", away));
	return (
		<Show when={listed() || effortLevels().length > 0}>
			<span class="z-model-chip-box" ref={box}>
				<button class="z-chip z-chip-press z-model-chip" title="Model and thinking level" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
					<Icon icon={Sparkles} size={13} class="z-muted" />
					<span>{name()}{level() ? `, ${effortWord(level()!)}` : ""}</span>
					<Icon icon={ChevronDown} size={12} class="z-faint" />
				</button>
				<Show when={open()}>
					<div class="z-glass z-menu z-pop z-model-menu" role="menu" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
						<Show when={listed()}>
							<For each={models()}>
								{(one) => (
									<button class="z-menu-item" role="menuitemradio" aria-checked={one.id === (props.agent.model ?? "default") ? "true" : "false"} onClick={() => void set({ model: one.id })}>
										<span class="z-menu-words">{title(one)}<Show when={one.about && one.id !== "default"}><span class="z-muted">{one.about}</span></Show></span>
										<Show when={one.id === (props.agent.model ?? "default")}><Icon icon={Check} size={14} class="z-accent" /></Show>
									</button>
								)}
							</For>
						</Show>
						<Show when={effortLevels().length > 0}>
							<div class="z-model-effort" role="group" aria-label="Thinking level">
								<span class="z-muted">Thinking</span>
								<For each={effortLevels()}>
									{(one) => <button class={["z-chip z-chip-press", { "z-on": level() === one }]} aria-pressed={level() === one ? "true" : "false"} onClick={() => void set({ effort: one })}>{effortWord(one)}</button>}
								</For>
							</div>
						</Show>
					</div>
				</Show>
			</span>
		</Show>
	);
}

// ---- dictation

interface Recognition {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	start(): void;
	stop(): void;
	onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
	onend: (() => void) | null;
	onerror: ((event: { error: string }) => void) | null;
}

/** The browser's speech recognition, when it has one. */
const Speech = (globalThis as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ?? (globalThis as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

/** Dictation into the field: on and off with the button or Ctrl+M; what is heard is added where the words end. */
export function useDictation(add: (words: string) => void) {
	const [listening, setListening] = createSignal(false);
	let recognition: Recognition | null = null;
	const stop = () => recognition?.stop();
	const start = () => {
		if (!Speech || recognition) return;
		recognition = new Speech();
		recognition.continuous = true;
		recognition.interimResults = false;
		recognition.lang = navigator.language || "en-US";
		recognition.onresult = (event) => {
			for (let at = event.resultIndex; at < event.results.length; at++) {
				const result = event.results[at]!;
				if (result.isFinal) add(result[0]!.transcript.trim());
			}
		};
		recognition.onend = () => { recognition = null; setListening(false); };
		recognition.onerror = () => { recognition = null; setListening(false); };
		recognition.start();
		setListening(true);
	};
	const toggle = () => (listening() ? stop() : start());
	onCleanup(stop);
	return { available: !!Speech, listening, toggle };
}

export function DictationButton(props: { listening: boolean; onToggle(): void }) {
	return (
		<button class={["z-icon-button", { "z-dictating": props.listening }]} title={props.listening ? "Stop dictating (Ctrl+M)" : "Dictate (Ctrl+M)"} aria-pressed={props.listening ? "true" : "false"} onClick={() => props.onToggle()}>
			<Icon icon={Mic} />
		</button>
	);
}
