// Open anything (spec 3.4): one search field over canvases, cards, apps, agents, items on any
// canvas, files and commands. Results are grouped by kind, each with where it lives; with nothing
// typed, what was opened lately comes first. Enter opens what is chosen; ⌘ Enter opens a card or
// an app in a window even where Enter alone would fly to it on the canvas.
//
// The same panel chooses things for other screens when it is opened with `pick`: the composer's
// agent, a subject to talk about, and a link's target (3.9), where it also takes the link's label
// and how it shows, and lists the values that cards and apps expose.

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { GitFork, History, Moon, PanelTop, Plus, Search, Shapes, Share2, SlidersHorizontal, UserPlus } from "lucide";
import type { IconNode } from "lucide";
import type { Found } from "../../api/gen/api.ts";
import { Face } from "../agents/Face.tsx";
import { newCanvas, newCard, openApp, openUrl, openWindow, recentUrls, setOverlay, toggleTheme, type LauncherRequest, type LinkShow } from "../core/actions.ts";
import { AppIcon, KIND_ICONS, appOf } from "../core/AppIcon.tsx";
import { HOME, agentById, call, deck, desktopName } from "../core/deck.ts";
import { Icon } from "../../look/Icon.tsx";
import { Kbd } from "../../look/Kbd.tsx";

/** The groups, in the order they are listed, with the kinds each holds. */
const GROUPS: [string, string[]][] = [["Recent", ["recent"]], ["Canvases", ["canvas"]], ["Cards and items", ["card", "item"]], ["Agents and apps", ["agent", "app"]], ["Conversations", ["conversation"]], ["Values", ["state"]], ["Files", ["asset"]], ["Commands", ["command"]]];
const SHOWS: [LinkShow, string][] = [["chip", "Chip"], ["none", "Hidden"]];

interface Row extends Found {
	/** The group it is listed in, when that is not its kind's own. */
	group?: string;
	run?: () => void;
	icon?: IconNode;
}

/** The commands, each matched by its words (3.4). */
function commands(typed: string): Row[] {
	const all: Row[] = [
		{ url: "", kind: "command", title: typed ? `New canvas called ${typed}` : "New canvas", where: "Command", run: () => void newCanvas(typed || undefined), icon: Plus },
		{ url: "", kind: "command", title: typed ? `New card called ${typed}` : "New card", where: "Command", run: () => void newCard(typed || undefined), icon: PanelTop },
		{ url: "", kind: "command", title: "New agent", where: "Command", run: () => void openApp("agents", { view: "new" }), icon: UserPlus },
		{ url: "", kind: "command", title: "Toggle theme", where: "Command", run: toggleTheme, icon: Moon },
		{ url: "", kind: "command", title: "Show history", where: "Command", run: () => void openApp("history", { subject: `#canvas/${desktopName()}` }), icon: History },
		...(desktopName() !== HOME ? [{ url: "", kind: "command", title: "Share this canvas", where: "Command", run: () => setOverlay({ kind: "share", canvas: desktopName() }), icon: Share2 } satisfies Row] : []),
		{ url: "", kind: "command", title: "Open a shared canvas", where: "Command", run: () => setOverlay({ kind: "fork" }), icon: GitFork },
	];
	const words = typed.toLowerCase();
	return all.filter((row, at) => (at < 2 && words) || !words || row.title.toLowerCase().includes(words));
}

/** Where a result lives, in the deck's own words: the core says its kind, the page knows the rest. */
function whereOf(row: Found): string {
	if (row.kind === "canvas") {
		const canvas = deck.canvases.find((known) => `#canvas/${known.name}` === row.url);
		return `Canvas${canvas?.group ? ` in ${canvas.group}` : ""}${canvas && canvas.name === desktopName() ? ", open now" : ""}`;
	}
	if (row.kind === "card") {
		const placed = deck.cards.find((known) => known.url === row.url)?.placements ?? 0;
		return placed === 0 ? "Card on no canvas yet" : placed === 1 ? "Card on one canvas" : `Card on ${placed} canvases`;
	}
	if (row.kind === "item") return `Item on ${row.where ?? "a canvas"}`;
	if (row.kind === "app") {
		const app = appOf(row.url);
		return app?.kind === "server" ? `App, its server is ${app.status ?? "stopped"}` : app?.builtin ? "App, built in" : "App";
	}
	if (row.kind === "agent") {
		const agent = agentById(decodeURIComponent(row.url.replace(/^#agent\//, "")));
		// what it is for, else what it is doing: never a kind and a comma with nothing after
		const busy = agent && agent.status !== "idle" ? (agent.line?.trim() || agent.status) : "";
		const words = busy || agent?.brief?.trim() || "Idle";
		return words.charAt(0).toUpperCase() + words.slice(1);
	}
	return row.where ?? "";
}

/** A group's heading for what it holds: "Agents and apps" with only agents in it is "Agents". */
function nameOf(name: string, rows: Row[]): string {
	const kinds = new Set(rows.map((row) => row.group ?? row.kind));
	if (name === "Agents and apps" && kinds.size === 1) return kinds.has("agent") ? "Agents" : "Apps";
	if (name === "Cards and items" && kinds.size === 1) return kinds.has("card") ? "Cards" : "Items";
	return name;
}

export function Launcher(props: { request: LauncherRequest; leaving: boolean }) {
	let input!: HTMLInputElement;
	const [found, setFound] = createSignal<Row[]>([]);
	const [chosen, setChosen] = createSignal(0);
	// a link's label and how it shows start as the request says, and are the person's from then on
	const [label, setLabel] = createSignal(() => props.request.link?.label ?? "");
	const [show, setShow] = createSignal<LinkShow>(() => props.request.link?.show ?? "chip");
	let typedNow = "";
	let asked = 0;

	/** The values cards and apps among the results expose, as things a link can point at (3.9). */
	const values = async (rows: Found[]): Promise<Row[]> => {
		const hosts = rows.filter((row) => row.kind === "card" || row.kind === "app").slice(0, 4);
		const lists = await Promise.all(hosts.map(async (host) => {
			const exposed = await call("exposure.read", { url: host.url }).catch(() => undefined);
			const keys = [...Object.keys((exposed?.state as Record<string, unknown> | undefined) ?? {}), ...Object.keys((exposed?.computed as Record<string, unknown> | undefined) ?? {})];
			return keys.slice(0, 6).map((key): Row => ({ url: `${host.url}/state/${encodeURIComponent(key)}`, kind: "state", title: `${host.title}: ${key}`, where: `A value this ${host.kind} exposes`, icon: SlidersHorizontal }));
		}));
		return lists.flat();
	};

	const search = async (query: string) => {
		const mine = ++asked;
		typedNow = query.trim();
		const rows: Row[] = await call("search.find", { query, limit: 40, ...(props.request.kinds ? { kinds: props.request.kinds } : {}) }).catch(() => [] as Found[]);
		const kept = rows.filter((row) => row.url !== "#agent/narrator" && (!props.request.kinds || props.request.kinds.includes(row.kind)));
		const extra = props.request.link ? await values(kept) : props.request.pick ? [] : commands(typedNow);
		if (mine !== asked) return;
		// with nothing typed, what was opened lately leads (3.4); each is listed once
		const recent = typedNow || props.request.kinds ? [] : recentUrls().map((url) => kept.find((row) => row.url === url)).filter((row): row is Row => row !== undefined).slice(0, 5);
		setFound([...recent.map((row) => ({ ...row, group: "recent" })), ...kept.filter((row) => !recent.includes(row)), ...extra]);
		setChosen(0);
	};
	onSettled(() => {
		input.focus();
		void search("");
	});

	/** The groups as listed, and the rows in the order the arrow keys walk them. */
	const grouped = createMemo(() => {
		let at = 0;
		return GROUPS.map(([name, kinds]) => ({ name, rows: found().filter((row) => kinds.includes(row.group ?? row.kind)) }))
			.filter((group) => group.rows.length > 0)
			// a group named for two kinds is named for the one it holds when it holds one alone
			.map((group) => ({ name: nameOf(group.name, group.rows), rows: group.rows.map((row) => ({ row, at: at++ })) }));
	});
	const ordered = createMemo(() => grouped().flatMap((group) => group.rows.map(({ row }) => row)));

	const close = () => setOverlay(null);
	// a row is chosen by the pointer only when the pointer itself moved, not when rows arrive under it
	let last = { x: -1, y: -1 };
	const moved = (event: PointerEvent) => {
		const did = last.x >= 0 && (event.clientX !== last.x || event.clientY !== last.y);
		last = { x: event.clientX, y: event.clientY };
		return did;
	};
	/** True for what ⌘ Enter opens in a window: a card or an app, or an item that places one. */
	const windowed = (row: Row | undefined) => !props.request.pick && row !== undefined && (row.kind === "card" || row.kind === "app" || row.kind === "item");
	const open = (row: Row | undefined, inWindow = false) => {
		if (!row) return;
		close();
		if (props.request.pick) return props.request.pick(row.url, props.request.link ? { ...(label().trim() ? { label: label().trim() } : {}), show: show() } : undefined);
		if (row.run) return row.run();
		if (inWindow && row.kind === "item") {
			// the card or app this item places opens whole; any other item is flown to
			const [, canvas = "", item = ""] = /^#item\/([^/]+)\/(.+)$/.exec(row.url) ?? [];
			return void call("canvas.read", { canvas: decodeURIComponent(canvas), item: decodeURIComponent(item), depth: 0 })
				.then((read) => {
					const placed = (read as { url?: unknown }).url;
					return typeof placed === "string" && /^#(card|app)\//.test(placed) ? void openWindow(placed) : void openUrl(row.url);
				})
				.catch(() => void openUrl(row.url));
		}
		void openUrl(row.url);
	};
	const key = (event: KeyboardEvent) => {
		const count = Math.max(1, ordered().length);
		if (event.key === "Escape") close();
		else if (event.key === "ArrowDown") setChosen((chosen() + 1) % count);
		else if (event.key === "ArrowUp") setChosen((chosen() - 1 + count) % count);
		else if (event.key === "Enter") open(ordered()[chosen()], event.metaKey || event.ctrlKey);
		else return;
		event.preventDefault();
	};
	return (
		<div class={["z-overlay z-veil", { "z-veil-light": !!props.request.link, "z-leaving": props.leaving }]} onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}>
			<div class={["z-panel z-launcher", { "z-launcher-link": !!props.request.link }]} role="dialog" aria-label={props.request.hint ?? "Open anything"}>
				<div class="z-launcher-field">
					<Icon icon={Search} size={18} class="z-muted" />
					<input ref={input} placeholder={props.request.hint ?? "Open anything"} onInput={(event) => void search(event.currentTarget.value)} onKeyDown={key} spellcheck={false} autocomplete="off" />
					<Kbd keys="esc" />
				</div>
				<div class="z-launcher-rows">
					<For each={grouped()}>
						{(group) => (
							<div class="z-launcher-group" role="group" aria-label={group.name}>
								<div class="z-label">{group.name}</div>
								<For each={group.rows}>
									{({ row, at }) => (
										<button class={["z-launcher-row", { "z-on": chosen() === at }]} data-kind={row.kind} onPointerMove={(event) => { if (moved(event)) setChosen(at); }} onClick={(event) => open(row, event.metaKey || event.ctrlKey)} ref={(element) => { if (chosen() === at) queueMicrotask(() => element.scrollIntoView?.({ block: "nearest" })); }}>
											<Show when={row.kind === "agent"} fallback={<Show when={row.kind === "app"} fallback={<span class="z-kind"><Icon icon={row.icon ?? KIND_ICONS[row.kind] ?? Shapes} /></span>}><AppIcon app={appOf(row.url)} size={30} /></Show>}>
												<Face agent={agentById(decodeURIComponent(row.url.replace(/^#agent\//, "")))} size={30} />
											</Show>
											<span class="z-launcher-words"><strong>{row.title}</strong><span class="z-muted">{whereOf(row)}</span></span>
											<Show when={chosen() === at}><Kbd keys="↵" /></Show>
										</button>
									)}
								</For>
							</div>
						)}
					</For>
					<Show when={found().length === 0}><div class="z-empty">Nothing matches. Try fewer letters.</div></Show>
				</div>
				<Show when={props.request.link}>
					<div class="z-launcher-link-fields">
						<label><span class="z-muted">Label</span><input class="z-input" placeholder="None" value={label()} onInput={(event) => setLabel(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); open(ordered()[chosen()]); } else if (event.key === "Escape") close(); }} /></label>
						<div><span class="z-muted">Shows as</span>
							<div class="z-seg z-seg-plain z-seg-small" role="group" aria-label="How the link shows">
								<For each={SHOWS}>{([value, name]) => <button class={{ "z-seg-on": show() === value }} onClick={() => setShow(value)}>{name}</button>}</For>
							</div>
						</div>
					</div>
				</Show>
				<div class="z-launcher-foot">
					<span><Kbd keys="↵" /> {props.request.pick ? "Choose" : "Open"}</span>
					<Show when={windowed(ordered()[chosen()])}><span class="z-launcher-hint-window"><Kbd keys="⌘↵" /> Open in a window</span></Show>
					<span><Kbd keys="↑↓" /> Move</span>
					<span><Kbd keys="esc" /> Close</span>
				</div>
			</div>
		</div>
	);
}
