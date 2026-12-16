// The notification center (spec 3.20, B.9): a bell in the top bar that counts what needs the person,
// a panel that holds it, and banners for what is new. Each notification is answered where it is,
// and pressing it (or its arrow) takes the person to its exact place: an item on a canvas is flown
// to and outlined in its sender's colour, an app or a document opens, an agent's question opens its
// conversation. What is shown here is the core's: answers, seen and dismissed go back as calls, and
// the store follows `notify.changed`. What an agent asks or finished is said by its own face on the
// canvas when it can be (3.6), and comes in as a banner only when it cannot.

import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ArrowRight, Bell, BellOff, Check, X } from "lucide";
import type { Notification } from "../../api/gen/api.ts";
import { fileAddress } from "../../bridge/addresses.ts";
import { ago } from "../../apps/shared/time.ts";
import { Face } from "../agents/Face.tsx";
import { openUrl } from "../core/actions.ts";
import { AppIcon } from "../core/AppIcon.tsx";
import { agentById, attempt, call, deck, setDeck, socket, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../../look/Icon.tsx";
import { lingering } from "../../look/motion.ts";
import { runLayer } from "../core/layers.ts";
import { typing } from "./typing.ts";

/** The kinds that wait on the person, and count on the bell. */
const NEEDS = new Set(["ask", "approval", "review", "stopped"]);
/** How long a banner stays before it settles into the center. */
const BANNER_MS = 5000;
/** How long the place gone to stays outlined. */
const OUTLINE_MS = 3000;
/** In All, past this many, Needs you shows one fewer and a row for the rest. */
const FOLD_PAST = 4;

type Shown = Notification & { dismissed?: boolean };

const [centerOpen, setCenterOpen] = createSignal(false);

const waiting = (n: Shown) => n.state === "waiting" && NEEDS.has(n.kind);
/** What the center shows under Done: finished, answered, or only said; never what was withdrawn or set aside. */
const settled = (n: Shown) => !n.dismissed && !waiting(n) && (n.state === "answered" || n.state === "done" || (n.state === "waiting" && n.kind === "info"));

const needsYou = createMemo(() => (deck.notifications as Shown[]).filter(waiting));

/** Where a notification points, in a few words. */
function whereWords(where: string): string {
	const item = /^#item\/([^/]+)\//.exec(where);
	if (item) return titleOfCanvas(decodeURIComponent(item[1]!));
	if (where.startsWith("#canvas/")) return titleOfCanvas(decodeURIComponent(where.slice(8)));
	if (where.startsWith("#agent/")) return agentById(decodeURIComponent(where.slice(7)))?.name ?? "An agent";
	if (where.startsWith("#task/")) return "Progress";
	const app = /^#app\/([^/?]+)/.exec(where);
	if (app) return deck.apps.find((one) => one.name === app[1])?.title ?? app[1]!;
	if (where.startsWith("#card/")) return "A card";
	return "The web";
}

function quietNow(): boolean {
	const quiet = deck.settings.quiet;
	if (!quiet) return false;
	const now = new Date();
	const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
	return quiet.from <= quiet.to ? clock >= quiet.from && clock < quiet.to : clock >= quiet.from || clock < quiet.to;
}


/** Who sent it, as a face: an agent's own, an app's icon, else the bell. */
function Sender(props: { from: Notification["from"]; size?: number }) {
	const size = () => props.size ?? 28;
	const agent = () => (props.from.kind === "agent" && props.from.id ? agentById(props.from.id) : undefined);
	const app = () => (props.from.kind === "app" ? deck.apps.find((one) => `#app/${one.name}` === props.from.url) : undefined);
	return (
		<Show when={agent()} fallback={<Show when={app()} fallback={<span class="z-nc-bell-face" style={{ width: `${size()}px`, height: `${size()}px` }}><Icon icon={Bell} size={Math.round(size() * 0.5)} /></span>}>{(one) => <AppIcon app={one()} size={size()} />}</Show>}>
			{(one) => <Face agent={one()} size={size()} />}
		</Show>
	);
}

/** Goes where a notification points; an item on a canvas is outlined in its sender's colour for a moment. */
function goThere(n: Notification) {
	void openUrl(n.where);
	const item = /^#item\/([^/]+)\/(.+)$/.exec(n.where);
	const agent = n.from.kind === "agent" ? n.from.id : undefined;
	if (item && agent) {
		const key = `notify-${n.id}`;
		const expires = Date.now() + OUTLINE_MS;
		setDeck((d) => void (d.marks[key] = { agent, canvas: decodeURIComponent(item[1]!), items: [decodeURIComponent(item[2]!)], status: "", expires }));
		setTimeout(() => setDeck((d) => void delete d.marks[key]), OUTLINE_MS + 50);
	}
	if (!n.seen) void attempt(call("notify.seen", { ids: [n.id] }));
}

function answer(n: Notification, id: string, on: "center" | "banner") {
	void attempt(call("notify.answer", { id: n.id, answer: id, on }));
}

/** An answer as it was given: its words, and who gave it for the person when a personal assistant did (3.21). */
interface Given {
	label?: string;
	by?: { kind?: string; id?: string };
	from?: string;
	overruled?: { label?: string };
}

/** The answer an assistant gave, with where it came from, and the question's other choices to change it to. */
function AnsweredFor(props: { n: Shown; given: Given }) {
	const assistant = () => (props.given.by?.kind === "agent" && props.given.from ? agentById(props.given.by.id ?? "") : undefined);
	const others = () => ((props.n as { choices?: string[] }).choices ?? []).filter((one) => one !== props.given.label);
	return (
		<>
			<div class="z-nc-text">
				<Icon icon={Check} size={12} /> {props.given.label}
				<Show when={assistant()}>{(who) => <span class="z-muted">, answered by {who().name} from {props.given.from}</span>}</Show>
				<Show when={props.given.overruled}><span class="z-muted">, changed by you</span></Show>
			</div>
			<Show when={assistant() && others().length}>
				<div class="z-nc-change">
					<span class="z-muted">Change to</span>
					<For each={others()}>{(one) => <button type="button" class="z-button z-button-small" onClick={() => void attempt(call("assistant.overrule", { id: props.n.id, answer: one }))}>{one}</button>}</For>
				</div>
			</Show>
		</>
	);
}

/** One notification: who, what, where and when, its answers, a way there, and a way to set it aside. */
function Item(props: { n: Shown }) {
	const n = () => props.n;
	const picture = () => (n().picture?.startsWith("#asset/") ? fileAddress("#card/none", n().picture!) : undefined);
	return (
		<div class={["z-nc-item", `z-nc-${n().kind}`, { "z-nc-unseen": !n().seen, "z-nc-settled": !waiting(n()) }]} role="button" tabindex="0" onClick={(event) => { if (!(event.target as Element).closest("button")) goThere(n()); }} onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) goThere(n()); }}>
			<Sender from={n().from} />
			<div class="z-nc-body">
				<div class="z-nc-title">{n().title}</div>
				<Show when={n().state === "answered" && n().answer}>{(given) => <AnsweredFor n={n()} given={given() as Given} />}</Show>
				<Show when={n().state !== "answered" && n().text}>{(text) => <div class="z-nc-text">{text()}</div>}</Show>
				<Show when={picture()}>{(src) => <img class="z-nc-picture" src={src()} alt="" loading="lazy" />}</Show>
				<div class="z-nc-meta">
					<Show when={waiting(n()) && n().answers?.length}>
						<For each={n().answers}>{(one) => <button type="button" class={["z-button z-button-small", { "z-button-primary": one.main }]} onClick={() => answer(n(), one.id, "center")}>{one.label}</button>}</For>
					</Show>
					<span class="z-nc-where">{whereWords(n().where)}, {ago(n().updated)}</span>
				</div>
			</div>
			<div class="z-nc-actions">
				<button type="button" class="z-icon-button" title="Go there" aria-label="Go there" onClick={() => goThere(n())}><Icon icon={ArrowRight} size={15} /></button>
				<button type="button" class="z-icon-button z-nc-dismiss" title="Set aside" aria-label="Set aside" onClick={() => void attempt(call("notify.dismiss", { ids: [n().id] }))}><Icon icon={X} size={13} /></button>
			</div>
		</div>
	);
}

/** The bell in the top bar: what needs the person, counted. */
export function NotificationBell() {
	return (
		<button type="button" class={["z-icon-button z-nc-bell", { "z-nc-bell-open": centerOpen() }]} onClick={() => setCenterOpen(!centerOpen())} title={needsYou().length ? `${needsYou().length} need you` : "Notifications"} aria-label="Notifications" aria-expanded={centerOpen() ? "true" : "false"}>
			<Icon icon={Bell} />
			<Show when={needsYou().length > 0}><span class="z-nc-count">{needsYou().length > 99 ? "99+" : needsYou().length}</span></Show>
		</button>
	);
}

/** The center: Needs you, then Done, with filters; it stays open until closed or pressed away from. */
export function NotificationCenter() {
	const shown = lingering(() => centerOpen() || null);
	const [filter, setFilter] = createSignal<"all" | "needs" | "done">("all");
	const needs = () => needsYou() as Shown[];
	const done = () => (deck.notifications as Shown[]).filter(settled);
	// in All, a long Needs you shows a few and a row for the rest, and Done folds into one row
	const needsShown = () => (filter() === "all" && needs().length > FOLD_PAST ? needs().slice(0, FOLD_PAST - 1) : needs());
	let panel: HTMLElement | undefined;
	onSettled(() => {
		const away = (event: PointerEvent) => {
			const target = event.target as Element;
			if (centerOpen() && panel && !panel.contains(target) && !target.closest(".z-nc-bell, .z-nc-banner")) setCenterOpen(false);
		};
		const key = (event: KeyboardEvent) => { if (event.key === "Escape" && centerOpen()) setCenterOpen(false); };
		window.addEventListener("pointerdown", away, true);
		window.addEventListener("keydown", key);
		return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key); };
	});
	// what shows in the open center is seen
	createEffect((): string[] => (centerOpen() ? (deck.notifications as Shown[]).filter((n) => !n.seen && (waiting(n) || settled(n))).map((n) => n.id) : []), (ids) => {
		if (!ids.length) return;
		const timer = setTimeout(() => void attempt(call("notify.seen", { ids })), 600);
		return () => clearTimeout(timer);
	});
	return (
		<Show when={shown.value()}>
			<aside ref={panel} class={["z-glass z-panel z-nc", { "z-leaving": shown.leaving() }]} aria-label="Notifications">
				<header class="z-nc-head">
					<h2>Notifications</h2>
					<div class="z-nc-filters" role="group" aria-label="Show">
						<For each={[["all", "All"], ["needs", "Needs you"], ["done", "Done"]] as const}>{([id, label]) => <button type="button" aria-pressed={filter() === id ? "true" : "false"} onClick={() => setFilter(id)}>{label}</button>}</For>
					</div>
				</header>
				<div class="z-nc-list">
					<Show when={filter() !== "done"}>
						<Show when={needs().length > 0} fallback={<Show when={filter() === "needs"}><div class="z-nc-empty"><Icon icon={BellOff} size={18} /> Nothing needs you</div></Show>}>
							<div class="z-nc-group">Needs you</div>
							<For each={needsShown()}>{(n) => <Item n={n} />}</For>
							<Show when={needsShown().length < needs().length}><button type="button" class="z-nc-more" onClick={() => setFilter("needs")}>{needs().length - needsShown().length} more need you</button></Show>
						</Show>
					</Show>
					<Show when={filter() === "done"}>
						<div class="z-nc-group">Done</div>
						<For each={done()} fallback={<div class="z-nc-empty">Nothing yet</div>}>{(n) => <Item n={n} />}</For>
					</Show>
					<Show when={filter() === "all"}>
						<Show when={done().length > 0}><button type="button" class="z-nc-more" onClick={() => setFilter("done")}>{done().length} done</button></Show>
						<Show when={needs().length === 0 && done().length === 0}><div class="z-nc-empty"><Icon icon={BellOff} size={18} /> Nothing needs you</div></Show>
					</Show>
				</div>
			</aside>
		</Show>
	);
}

/**
 * What an agent's face says of a notification, or null when a face cannot say it: an edit to review
 * has a place to go to, and an agent that stopped may offer answers its face does not have.
 */
function faceWords(n: Shown): string | null {
	if (n.from.kind !== "agent" || !n.from.id) return null;
	if (n.kind === "ask" || n.kind === "approval") return n.title;
	if (n.kind === "stopped") return n.answers?.length ? null : n.text || "Stopped";
	return n.kind === "done" ? `Finished: ${n.title}` : null;
}

/** Has the agent's own face say it, and answers whether it did. A window filling the screen hides every face. */
async function saidByFace(n: Shown): Promise<boolean> {
	const words = faceWords(n);
	if (!words || document.documentElement.classList.contains("z-window-filling")) return false;
	return (await runLayer("agents", "say", { agent: `#agent/${n.from.id}`, words })) === true;
}

/** Banners: something new that needs the person and that no agent's face can say comes in for a moment, then settles into the center. */
export function NotificationBanners() {
	const [queue, setQueue] = createSignal<string[]>([]);
	const current = () => (deck.notifications as Shown[]).find((n) => n.id === queue()[0]);
	onSettled(() => {
		const known = new Set(deck.notifications.map((n) => n.id));
		const stop = socket.on("notify.changed", (data) => {
			const n = (data as { notification: Shown }).notification;
			const fresh = !known.has(n.id);
			known.add(n.id);
			if (!fresh || !(waiting(n) || n.kind === "done") || centerOpen() || quietNow() || typing()) return;
			void saidByFace(n).then((said) => {
				if (!said && waiting(n)) setQueue((q) => (q.includes(n.id) ? q : [...q, n.id]));
			});
		});
		return stop;
	});
	// each stays its time, or until it is answered or settled elsewhere, then the next comes in
	createEffect(() => current()?.id ?? null, (id) => {
		if (!id) return;
		const timer = setTimeout(() => setQueue((q) => q.filter((one) => one !== id)), BANNER_MS);
		return () => clearTimeout(timer);
	});
	createEffect(() => current() && !waiting(current()!), (gone) => {
		if (gone) setQueue((q) => q.slice(1));
	});
	createEffect(centerOpen, (open) => { if (open) setQueue([]); });
	const shown = lingering(() => current() ?? null);
	return (
		<Show when={shown.value()}>
			{(n) => (
				<div class={["z-glass z-nc-banner", { "z-leaving": shown.leaving() }]} role="status">
					<Sender from={n().from} />
					<div class="z-nc-body" onClick={(event) => { if (!(event.target as Element).closest("button")) { setQueue((q) => q.slice(1)); goThere(n()); } }}>
						<div class="z-nc-title">{n().title}</div>
						<Show when={n().text}>{(text) => <div class="z-nc-text">{text()}</div>}</Show>
						<div class="z-nc-meta">
							<For each={n().answers ?? []}>{(one) => <button type="button" class={["z-button z-button-small", { "z-button-primary": one.main }]} onClick={() => { answer(n(), one.id, "banner"); setQueue((q) => q.slice(1)); }}>{one.label}</button>}</For>
							<Show when={queue().length > 1}><span class="z-nc-where">and {queue().length - 1} more</span></Show>
						</div>
					</div>
					<button type="button" class="z-icon-button" title="Later" aria-label="Later" onClick={() => setQueue((q) => q.slice(1))}><Icon icon={X} size={13} /></button>
				</div>
			)}
		</Show>
	);
}
