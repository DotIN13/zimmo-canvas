// First run (spec 3.14): open or make a deck, sign in to an agent account, make a first canvas,
// make a personal assistant (3.21). One screen each, each skippable. Shown once, until the person
// finishes or skips it. Every field starts filled, so Continue alone makes each thing.

import { createSignal, For, onSettled, Show } from "solid-js";
import { ArrowRight, Check, CircleCheck, FolderOpen, KeyRound, LayoutGrid } from "lucide";
import { effortWord } from "../../api/words.ts";
import { Face } from "../agents/Face.tsx";
import { newCanvas } from "../core/actions.ts";
import { attempt, call, deck, notice, said } from "../core/deck.ts";
import { Icon } from "../../look/Icon.tsx";

interface Runtime {
	runtime: string;
	title?: string;
	ready: boolean;
	why?: string;
	models?: { id: string; title?: string }[];
	can?: { effort?: string[] };
}

const STEPS = ["A deck", "An agent account", "A first canvas", "Your assistant"];

/** What a new assistant starts as (3.21): Opus 5.5 at the level it runs at by default, sending when sure. */
const ASSISTANT = { name: "Assistant", color: "#7c5cf5", model: "claude-opus-5-5", effort: "medium", sends: "sure" };
const COLOURS = ["#7c5cf5", "#2563eb", "#17a673", "#e59a0c", "#e5484d", "#0ea5a8"];
const SENDS: { value: string; label: string }[] = [
	{ value: "ask", label: "Ask first" },
	{ value: "sure", label: "When confident" },
	{ value: "always", label: "Always" },
];

export function FirstRun() {
	const [step, setStep] = createSignal(0);
	const [runtimes, setRuntimes] = createSignal<Runtime[]>([]);
	const [key, setKey] = createSignal("");
	const [title, setTitle] = createSignal("My first canvas");
	const [busy, setBusy] = createSignal(false);
	const [name, setName] = createSignal(ASSISTANT.name);
	const [color, setColor] = createSignal(ASSISTANT.color);
	const [emoji, setEmoji] = createSignal("");
	const [model, setModel] = createSignal(ASSISTANT.model);
	const [effort, setEffort] = createSignal(ASSISTANT.effort);
	const [sends, setSends] = createSignal(ASSISTANT.sends);
	onSettled(() => void call("runtime.list", {}).then((list) => setRuntimes(list as Runtime[])).catch(() => undefined));
	const done = () => void attempt(call("settings.update", { set: { firstRun: { done: true } } }));
	const next = () => (step() >= STEPS.length - 1 ? done() : setStep(step() + 1));
	const claude = () => runtimes().find((one) => one.runtime === "claude");
	/** The models Claude offers, the runtime's own default among them; the assistant's own first when listed. */
	const models = () => (claude()?.models ?? []).map((one) => ({ id: one.id, title: one.id === "default" ? "Default" : (one.title ?? one.id) }));
	const levels = () => claude()?.can?.effort ?? [];
	const makeAssistant = async () => {
		setBusy(true);
		try {
			const listed = models().some((one) => one.id === model());
			await call("agent.create", {
				name: name().trim() || ASSISTANT.name,
				runtime: "claude",
				face: { color: color(), ...(emoji().trim() ? { emoji: emoji().trim() } : {}) },
				...(listed && model() !== "default" ? { model: model() } : {}),
				...(levels().includes(effort()) ? { effort: effort() } : {}),
				brief: "Hands my work to my agents, follows it, and tells me what came back.",
				assistant: { send: sends(), answers: true },
			});
			done();
		} catch (error) {
			notice(said(error));
		}
		setBusy(false);
	};
	const addKey = async () => {
		if (!key().trim()) return next();
		setBusy(true);
		try {
			await call("account.add", { title: "API key", key: key().trim() });
			next();
		} catch (error) {
			notice(said(error));
		}
		setBusy(false);
	};
	const make = async () => {
		setBusy(true);
		await newCanvas(title().trim() || "My first canvas");
		setBusy(false);
		next();
	};
	return (
		<div class="z-overlay z-veil z-first-veil">
			<div class="z-panel z-first z-pop" role="dialog" aria-label="Welcome to ZimmoCanvas">
				<div class="z-first-head">
					<span class="z-first-logo" aria-hidden="true">Z</span>
					<div><h2>Welcome to ZimmoCanvas</h2><p>Four short steps. You can skip any of them.</p></div>
				</div>
				<ol class="z-first-steps">
					<For each={STEPS}>
						{(name, at) => (
							<li class={{ "z-on": at() === step(), "z-done": at() < step() }} aria-current={at() === step() ? "step" : undefined}>
								<span class="z-first-number"><Show when={at() < step()} fallback={at() + 1}><Icon icon={Check} size={12} stroke={3} /></Show></span>{name}
							</li>
						)}
					</For>
				</ol>
				{/* each step is made anew, so it rises into place as the one before leaves */}
				<Show when={step() === 0}>
					<div class="z-first-step z-rise">
						<h3>Your deck is a folder</h3>
						<div class="z-first-choice z-on">
							<Icon icon={FolderOpen} size={18} class="z-accent" />
							<span><strong>{deck.settings.deck.name || "This deck"}</strong><code>{deck.settings.deck.folder}</code></span>
							<Icon icon={CircleCheck} class="z-accent" />
						</div>
						<p>Everything you make lives there as ordinary files: canvases, cards, assets, apps and agents. To open another folder, start ZimmoCanvas with a different deck.</p>
					</div>
				</Show>
				<Show when={step() === 1}>
					<div class="z-first-step z-rise">
						<h3>Which account pays for agents?</h3>
						<div class={["z-first-choice", { "z-on": claude()?.ready }]}>
							<Icon icon={KeyRound} size={18} class={claude()?.ready ? "z-accent" : "z-muted"} />
							<span><strong>{claude()?.ready ? "Claude is ready on the server's login" : "Claude on the server"}</strong><span class="z-muted">{claude()?.ready ? "Add an API key only if agents should be paid by one instead" : (claude()?.why ?? "Checking which agent runtimes the server can run")}</span></span>
							<Show when={claude()?.ready}><Icon icon={CircleCheck} class="z-accent" /></Show>
						</div>
						<input class="z-input" type="password" placeholder="An Anthropic API key (optional)" aria-label="An Anthropic API key" value={key()} onInput={(event) => setKey(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && void addKey()} autocomplete="off" />
					</div>
				</Show>
				<Show when={step() === 2}>
					<div class="z-first-step z-rise">
						<h3>What should your first canvas be called?</h3>
						<div class="z-first-choice z-on">
							<Icon icon={LayoutGrid} size={18} class="z-accent" />
							<input class="z-first-title" aria-label="The canvas's title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && void make()} ref={(element) => queueMicrotask(() => element.select())} />
						</div>
						<p>A canvas is a desktop of its own. Draw on it, place cards and apps, and ask an agent to work there.</p>
					</div>
				</Show>
				<Show when={step() === 3}>
					<div class="z-first-step z-rise">
						<h3>Your personal assistant</h3>
						<p>Your assistant hands each task to the right agent and reports back.</p>
						<div class="z-first-assistant">
							<Face agent={{ name: name() || "?", face: { color: color(), ...(emoji().trim() ? { emoji: emoji().trim() } : {}) } }} size={44} />
							<input class="z-input" aria-label="Its name" value={name()} maxlength={60} onInput={(event) => setName(event.currentTarget.value)} />
							<input class="z-input z-first-emoji" aria-label="An emoji for its face" placeholder="😀" maxlength={4} value={emoji()} onInput={(event) => setEmoji(event.currentTarget.value)} />
						</div>
						<div class="z-first-swatches" role="radiogroup" aria-label="Face colour">
							<For each={COLOURS}>{(one) => <button type="button" class="z-first-swatch" role="radio" aria-checked={one === color() ? "true" : "false"} aria-label={`Colour ${one}`} style={{ "--swatch": one }} onClick={() => setColor(one)} />}</For>
						</div>
						<div class="z-first-grid">
							<label><span>Model</span><select class="z-select" aria-label="Model" onChange={(event) => setModel(event.currentTarget.value)}><For each={models()}>{(one) => <option value={one.id} selected={one.id === model()}>{one.title}</option>}</For></select></label>
							<Show when={levels().length}><label><span>Thinking</span><select class="z-select" aria-label="Thinking level" onChange={(event) => setEffort(event.currentTarget.value)}><For each={levels()}>{(level) => <option value={level} selected={level === effort()}>{effortWord(level)}</option>}</For></select></label></Show>
						</div>
						<div class="z-first-sends">
							<span>Send tasks</span>
							<div class="z-choice z-first-choice-plain" role="radiogroup" aria-label="How it sends work">
								<For each={SENDS}>{(one) => <button type="button" role="radio" data-label={one.label} aria-checked={one.value === sends() ? "true" : "false"} onClick={() => setSends(one.value)}>{one.label}</button>}</For>
							</div>
						</div>
					</div>
				</Show>
				<div class="z-first-actions">
					<button class="z-button" onClick={() => (step() === 0 ? done() : next())}>{step() === 0 ? "Skip all" : "Skip"}</button>
					<span class="z-space" />
					<Show when={step() === 0}><button class="z-button z-button-primary" onClick={next}>Continue <Icon icon={ArrowRight} size={14} /></button></Show>
					<Show when={step() === 1}><button class="z-button z-button-primary" disabled={busy()} onClick={() => void addKey()}>{key().trim() ? "Add the key" : "Continue"} <Icon icon={ArrowRight} size={14} /></button></Show>
					<Show when={step() === 2}><button class="z-button z-button-primary" disabled={busy()} onClick={() => void make()}>Make it <Icon icon={ArrowRight} size={14} /></button></Show>
					<Show when={step() === 3}><button class="z-button z-button-primary" disabled={busy() || !claude()?.ready} title={claude()?.ready ? undefined : claude()?.why} onClick={() => void makeAssistant()}>Make it <Icon icon={ArrowRight} size={14} /></button></Show>
				</div>
			</div>
		</div>
	);
}
