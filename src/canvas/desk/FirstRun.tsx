// First run (spec 3.14): open or make a deck, sign in to an agent account, make a first canvas.
// One screen each, each skippable. Shown once, until the person finishes or skips it.

import { createSignal, For, onSettled, Show } from "solid-js";
import { ArrowRight, Check, CircleCheck, FolderOpen, KeyRound, LayoutGrid } from "lucide";
import { newCanvas } from "../core/actions.ts";
import { attempt, call, deck, notice, said } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";

interface Runtime {
	runtime: string;
	title?: string;
	ready: boolean;
	why?: string;
}

const STEPS = ["A deck", "An agent account", "A first canvas"];

export function FirstRun() {
	const [step, setStep] = createSignal(0);
	const [runtimes, setRuntimes] = createSignal<Runtime[]>([]);
	const [key, setKey] = createSignal("");
	const [title, setTitle] = createSignal("My first canvas");
	const [busy, setBusy] = createSignal(false);
	onSettled(() => void call("runtime.list", {}).then((list) => setRuntimes(list as Runtime[])).catch(() => undefined));
	const done = () => void attempt(call("settings.update", { set: { firstRun: { done: true } } }));
	const next = () => (step() >= 2 ? done() : setStep(step() + 1));
	const claude = () => runtimes().find((one) => one.runtime === "claude");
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
		done();
	};
	return (
		<div class="z-overlay z-veil z-first-veil">
			<div class="z-panel z-first z-pop" role="dialog" aria-label="Welcome to ZimmoCanvas">
				<div class="z-first-head">
					<span class="z-first-logo" aria-hidden="true">Z</span>
					<div><h2>Welcome to ZimmoCanvas</h2><p>Three short steps. You can skip any of them.</p></div>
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
							<span><strong>{claude()?.ready ? "Claude is ready on this Mac's own login" : "Claude on this Mac"}</strong><span class="z-muted">{claude()?.ready ? "Add an API key only if agents should be paid by one instead" : (claude()?.why ?? "Checking which agent runtimes this machine can run")}</span></span>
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
				<div class="z-first-actions">
					<button class="z-button" onClick={() => (step() === 0 ? done() : next())}>{step() === 0 ? "Skip all" : "Skip"}</button>
					<span class="z-space" />
					<Show when={step() === 0}><button class="z-button z-button-primary" onClick={next}>Continue <Icon icon={ArrowRight} size={14} /></button></Show>
					<Show when={step() === 1}><button class="z-button z-button-primary" disabled={busy()} onClick={() => void addKey()}>{key().trim() ? "Add the key" : "Continue"} <Icon icon={ArrowRight} size={14} /></button></Show>
					<Show when={step() === 2}><button class="z-button z-button-primary" disabled={busy()} onClick={() => void make()}>Make it <Icon icon={ArrowRight} size={14} /></button></Show>
				</div>
			</div>
		</div>
	);
}
