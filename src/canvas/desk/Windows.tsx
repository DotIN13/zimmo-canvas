// The windows of the desktop in front (spec 3.3, 3.11, C.5): apps and cards opened whole, each with
// its place, size and stacking order, dragged by the top row, resized by the edges, tucked into a
// tray at the bottom edge when minimized. An agent's chat (3.5) is one of them, by its face and name. On a phone one window fills the screen, and the inspector
// and the progress panel come up as sheets from the bottom (3.15).
//
// Where a window is belongs to the core's workspace. A drag is shown from the page at once and
// told to the core when it ends, so moving a window never waits on a call, and what the core sends
// meanwhile never moves it (core/held.ts). A minimized window
// stays on the page, hidden, so what runs in it goes on and it comes back as it was. A window left
// where this screen does not reach is drawn within the screen (reach.ts); the place it was left at
// is kept until the person moves it.

import { createEffect, createMemo, createSignal, flush, For, onSettled, Show } from "solid-js";
import { Check, Maximize2, Minus, PanelTop, Pin, RotateCw, SlidersHorizontal, SquareArrowOutUpRight, X } from "lucide";
import { mountApp, OPEN_HERE } from "../../bridge/app-host.ts";
import { instanceOpen, instanceSelf, instanceUrl } from "../../bridge/bridge.ts";
import { mountCard } from "../../bridge/card.ts";
import type { Mounted } from "../../bridge/host-face.ts";
import { needOf } from "../../bridge/refresh.ts";
import { assetIsNew } from "../../bridge/card-assets.ts";
import rules from "../../../rules/devices.json";
import { hostDeps, openApp, setOverlay, showDesktop } from "../core/actions.ts";
import { chatAgent, keepChatSize, setChatPage, spokenTo, takeOldChats } from "../core/chats.ts";
import { Face } from "../agents/Face.tsx";
import { AppIcon, appOf } from "../core/AppIcon.tsx";
import { frontWindow, setFrontWindow } from "../core/desk.ts";
import { attempt, call, canvasName, deck, holdWindow, moveHeldWindow, said, socket, windowsInFront, type StoredWindow } from "../core/deck.ts";
import { Icon } from "../../look/Icon.tsx";
import { glideFrom, placeOf, shrinkInto } from "../../look/motion.ts";
import { phone } from "../../look/device.ts";
import { withinReach } from "./reach.ts";

type Placed = StoredWindow & { desktop: string };

export { frontWindow, setFrontWindow };

function titleOf(url: string): string {
	// an app opened on a file is that file's window (D.10): its name, beside the app's icon
	const agent = chatAgent(url);
	if (agent) return deck.agents.find((one) => one.id === agent)?.name ?? "Chat";
	const open = instanceOpen(url);
	if (open) return decodeURIComponent(open.split(/[/#]/).filter(Boolean).pop() ?? open);
	const name = decodeURIComponent(url.replace(/^#(card|app)\//, ""));
	if (url.startsWith("#app/")) return deck.apps.find((app) => app.name === name)?.title ?? name;
	return deck.cards.find((card) => card.name === name)?.title ?? name;
}

/** The size of the screen the windows are drawn on: the browser's window, followed as it is resized. */
const [screen, setScreen] = createSignal({ width: window.innerWidth, height: window.innerHeight });

/** Where a window coming back from the minimized row starts from: the box of the chip that was pressed. */
const comingFrom = new Map<string, DOMRect>();

/** Where a window going into the minimized row ends: the row's own place, or the corner it will appear in. */
function rowPlace() {
	const row = document.querySelector(".z-minimized");
	const box = row?.getBoundingClientRect();
	return box && box.width > 0 ? { left: box.right - 60, top: box.top + 8, width: 120, height: 36 } : { left: window.innerWidth - 150, top: window.innerHeight - 52, width: 120, height: 36 };
}

export function Windows() {
	const windows = createMemo(windowsInFront);
	const open = () => windows().filter((window) => window.mode !== "minimized");
	const minimized = () => windows().filter((window) => window.mode === "minimized");
	// ⌘` goes round the windows of this desktop
	onSettled(() => {
		const cycle = (event: KeyboardEvent) => {
			if (event.key !== "`" || !(event.metaKey || event.ctrlKey)) return;
			const lowest = open()[0];
			if (!lowest) return;
			event.preventDefault();
			focus(lowest.id);
		};
		const resized = () => setScreen({ width: window.innerWidth, height: window.innerHeight });
		window.addEventListener("keydown", cycle);
		window.addEventListener("resize", resized);
		return () => { window.removeEventListener("keydown", cycle); window.removeEventListener("resize", resized); };
	});
	// The floating controls and the agents' indicators draw over windows (shell.css); a window filling the screen
	// (full screen, or any window on a phone but a sheet) hides them while it is open, as full screen on a Mac
	// hides the menu bar, so its own top row is never under them.
	const filling = createMemo(() => open().some((window) => window.mode === "full" || (phone() && !sheetApp(window.url))));
	createEffect(filling, (full) => void document.documentElement.classList.toggle("z-window-filling", full));
	// a window that opens in front, or was in front when the page loaded, is what the composer is about
	const focused = createMemo(() => deck.workspace.desktops[deck.workspace.desktop]?.focus ?? null);
	createEffect(focused, (id) => { if (id) isAbout(id); });
	createEffect(() => deck.ready, (ready) => { if (ready) void attempt(takeOldChats()); });
	const restore = (id: string, chip: HTMLElement) => {
		comingFrom.set(id, chip.getBoundingClientRect());
		const letGo = holdWindow(id, { mode: "open" });
		void attempt(call("window.mode", { window: id, mode: "open" })).then(letGo);
	};
	return (
		<div class="z-windows">
			<For each={windows()} keyed={(window) => window.id}>
				{(window) => <WindowFrame window={window()} top={open().at(-1)?.id === window().id} />}
			</For>
			<Show when={minimized().length > 0}>
				<div class="z-minimized" role="group" aria-label="Minimized">
					<For each={minimized()} keyed={(window) => window.id}>
						{(window) => (
							<button class="z-glass z-minimized-one z-rise" title={`Bring ${titleOf(window().url)} back`} onClick={(event) => restore(window().id, event.currentTarget)}>
								<WindowIcon url={window().url} size={20} /> <span>{titleOf(window().url)}</span>
							</button>
						)}
					</For>
				</div>
			</Show>
		</div>
	);
}

/** What a window shows: an app by its own icon on its colour, a card by the quiet card icon. */
function WindowIcon(props: { url: string; size: number }) {
	return (
		<Show when={chatAgent(props.url)} fallback={
			<Show when={props.url.startsWith("#app/")} fallback={<Icon icon={PanelTop} size={Math.round(props.size * 0.8)} class="z-muted" />}>
				<AppIcon app={appOf(props.url)} size={props.size} />
			</Show>
		}>
			{(agent) => <Face agent={deck.agents.find((one) => one.id === agent())} size={props.size + 2} />}
		</Show>
	);
}

/** The window in front is what a message is about, but for a chat: that is where the message is written, and it stays about what was in front before. */
function isAbout(id: string) {
	const url = windowsInFront().find((window) => window.id === id)?.url;
	const agent = url && chatAgent(url);
	if (agent) spokenTo(agent);
	else setFrontWindow(id);
}

function focus(id: string) {
	isAbout(id);
	const top = Math.max(0, ...windowsInFront().filter((window) => window.id !== id).map((window) => window.z));
	const one = windowsInFront().find((window) => window.id === id);
	// in front already, and the core knows it: a press in it changes nothing
	if (one && one.z > top && deck.workspace.desktops[deck.workspace.desktop]?.focus === id) return;
	const letGo = holdWindow(id, { z: top + 1 });
	void call("window.focus", { window: id }).then(letGo, letGo);
}

/** True for what comes up as a sheet on a phone (3.15): the inspector, Progress and an agent's chat. */
const sheetApp = (url: string) => url === "#app/inspector" || url === "#app/progress" || chatAgent(url) !== null;

/** The keys a chat hands on to the page when it took none of them: open anything, the chat's own key and the windows' round. */
const handsOn = (event: KeyboardEvent) => !event.defaultPrevented && (event.metaKey || event.ctrlKey ? ["k", "j", "`"].includes(event.key.toLowerCase()) : event.key === "/" && !(event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]"));

function WindowFrame(props: { window: Placed; top: boolean }) {
	let body!: HTMLDivElement;
	let frame!: HTMLDivElement;
	const [closing, setClosing] = createSignal(false);
	const [dragging, setDragging] = createSignal(false);
	// true once a drag has moved the window: from then on it is drawn where the drag puts it
	const [moved, setMoved] = createSignal(false);
	const [snap, setSnap] = createSignal<{ x: number; y: number; width: number; height: number } | null>(null);
	const [appState, setAppState] = createSignal<{ status?: string; error?: string; built?: number }>({});
	const [failed, setFailed] = createSignal<string | null>(null);
	const [menu, setMenu] = createSignal(false);
	const [pulled, setPulled] = createSignal(0);
	const isCard = () => props.window.url.startsWith("#card/");
	const app = () => appOf(props.window.url);
	/** A window on something that is gone stays, marked, until it is closed (C.4). */
	const chatWith = () => chatAgent(props.window.url);
	const gone = () => deck.ready && (chatWith() ? !deck.agents.some((one) => one.id === chatWith()) : isCard() ? !deck.cards.some((card) => card.url === props.window.url) : app() === undefined);
	const serverState = () => appState().status ?? app()?.status ?? "stopped";
	/** An app that builds (D.14): building, or a build that failed, with why. */
	const building = () => serverState() === "building";
	const buildFailed = () => serverState() === "failed" && (appState().error ?? app()?.error ?? "").startsWith("The build failed");
	const everBuilt = () => (appState().built ?? (app() as { built?: number } | undefined)?.built) !== undefined;
	const buildAgain = () => {
		const name = app()?.name;
		if (name) void call("app.build", { app: name }).catch(() => undefined);
	};
	// a good build is loaded at once: the window shows what was just built
	let lastStatus = "";
	createEffect(serverState, (status) => {
		if (lastStatus === "building" && (status === "ready" || status === "stopped" || status === "running")) mounted?.refresh("");
		lastStatus = status;
	});
	const hidden = () => props.window.mode === "minimized";
	const sheet = () => phone() && sheetApp(props.window.url);
	const full = () => !sheet() && (props.window.mode === "full" || phone());
	/** Where the window is drawn: where it was left, or within the screen when that is out of reach (3.11). */
	const drawnAt = createMemo(() => {
		const left = { x: props.window.x, y: props.window.y, width: props.window.width, height: props.window.height };
		return moved() ? { x: left.x, y: left.y } : withinReach(left, screen(), rules.windows);
	});
	let mounted: Mounted | undefined;

	onSettled(() => {
		const url = props.window.url;
		const made = (url.startsWith("#card/") ? mountCard : mountApp)(body, url, hostDeps);
		mounted = made;
		const agent = chatAgent(url);
		if (agent) setChatPage(agent, made);
		// a press or the keys inside an app's page bring its window to the front, as a press on its top row does
		const page = body.querySelector("iframe");
		const raise = () => { if (!props.top || (!agent && frontWindow() !== props.window.id)) focus(props.window.id); };
		const handOn = (event: KeyboardEvent) => {
			if (!handsOn(event)) return;
			const { key, code, metaKey, ctrlKey, shiftKey, altKey } = event;
			if (!window.dispatchEvent(new KeyboardEvent("keydown", { key, code, metaKey, ctrlKey, shiftKey, altKey, bubbles: true, cancelable: true }))) event.preventDefault();
		};
		const listen = () => {
			try {
				page?.contentWindow?.addEventListener("pointerdown", raise, true);
				if (agent) page?.contentWindow?.addEventListener("keydown", handOn);
			} catch {
				// a page that is not the app's own tells nothing
			}
		};
		page?.addEventListener("load", listen);
		void made.started.then((started) => setFailed(started.ok ? null : (started.error ?? "It did not start")));
		const sized = new ResizeObserver(() => made.setView({ width: body.clientWidth, height: body.clientHeight }));
		sized.observe(body);
		// the app asked to be opened on another file, or on nothing, here (D.10): this window becomes that one
		const openHere = (event: Event) => {
			event.preventDefault();
			const next = instanceUrl(instanceSelf(url), (event as CustomEvent<{ open: string | null }>).detail?.open ?? null);
			if (next === url) return;
			const { id, x, y, width, height } = props.window;
			void attempt(call("window.open", { url: next, x, y, width, height })).then(() => attempt(call("window.close", { window: id })));
		};
		body.addEventListener(OPEN_HERE, openHere);
		const stops = [
			socket.on("card.changed", (data) => {
				const changed = data as { url: string; files: string[]; version: string };
				if (changed.url === url) needOf(changed.files) === "restyle" ? made.restyle(changed.version) : made.refresh(changed.version);
			}),
			socket.on("asset.changed", (data) => { const { url: asset } = data as { url: string }; assetIsNew(asset); made.assetChanged?.(asset); }),
			socket.on("state.changed", (data) => {
				const changed = data as { url: string; keys: string[]; state: Record<string, never>; caller: never };
				if (changed.url === url || changed.url === instanceSelf(url)) made.stateChanged(changed.keys, changed.state, changed.caller, changed.url);
			}),
			socket.on("open.changed", (data) => {
				const changed = data as { url: string; version: string; caller: never };
				if (changed.url === instanceOpen(url)) made.openChanged?.(changed.version, changed.caller);
			}),
			socket.on("control.request", (data) => {
				const asked = data as { request: string; url: string; control: string; args: Record<string, never>; page?: number; caller?: never };
				if (asked.url !== url || asked.page !== socket.page()) return;
				made.runControl(asked.control, asked.args ?? {}, (fraction, message) => void call("control.report", { request: asked.request, fraction, ...(message ? { message } : {}) }).catch(() => undefined), asked.caller).then(
					(value) => void call("control.done", { request: asked.request, ok: true, value: (value ?? null) as never }),
					(error) => void call("control.done", { request: asked.request, ok: false, error: said(error) }),
				);
			}),
			socket.on("app.changed", (data) => {
				const changed = (data as { app: { name: string; status?: string; error?: string } }).app;
				if (`#app/${changed.name}` === url) setAppState(changed);
			}),
		];
		return () => {
			stops.forEach((stop) => stop());
			body.removeEventListener(OPEN_HERE, openHere);
			sized.disconnect();
			page?.removeEventListener("load", listen);
			if (agent) setChatPage(agent, null, made);
			made.dispose();
		};
	});
	// a minimized window is asleep; the one in front is the active one
	createEffect(() => [deck.theme, deck.settings.accent ?? null, props.top, hidden()] as const, ([theme, accent, top, away]) => mounted?.setView({ theme, accent, active: top && !away, awake: !away }));
	// coming back from the row, it grows out of the chip that was pressed
	createEffect(hidden, (away) => {
		const from = comingFrom.get(props.window.id);
		if (away || !from) return;
		comingFrom.delete(props.window.id);
		glideFrom(frame, from, 260, true);
	});

	const reload = () => {
		setFailed(null);
		const server = app()?.kind === "server" ? app() : undefined;
		const again = () => {
			mounted?.refresh("");
			void mounted?.started.then((started) => setFailed(started.ok ? null : (started.error ?? "It did not start")));
		};
		if (server) void attempt(call("app.restart", { app: server.name })).then(again);
		else again();
	};
	const close = () => {
		setClosing(true);
		setTimeout(() => void attempt(call("window.close", { window: props.window.id })), 130);
	};
	/** Changes the window's mode; the change of size glides, and minimizing plays the window into the row. */
	const setMode = async (mode: "open" | "minimized" | "full") => {
		const id = props.window.id;
		let letGo = () => {};
		if (mode === "minimized") {
			const played = await shrinkInto(frame, rowPlace());
			letGo = holdWindow(id, { mode });
			flush();
			played.clear();
		} else {
			const first = placeOf(frame);
			letGo = holdWindow(id, { mode });
			flush();
			glideFrom(frame, first);
		}
		void attempt(call("window.mode", { window: id, mode })).then(letGo);
	};

	/** Drags the window by its top row, or one of its edges; the core hears where it ended. */
	const drag = (edge: string) => (event: PointerEvent) => {
		if (event.button !== 0 || (event.target as Element).closest("button, .z-menu")) return;
		event.preventDefault();
		focus(props.window.id);
		if (sheet()) return pull(event);
		if (props.window.mode === "full" || phone()) return;
		// from where it is drawn: a window brought within reach is dragged from there, not from where it was left
		const start = { x: event.clientX, y: event.clientY, left: drawnAt().x, top: drawnAt().y, width: props.window.width, height: props.window.height };
		const target = event.currentTarget as HTMLElement;
		target.setPointerCapture(event.pointerId);
		setDragging(true);
		// where the drag has put it: kept here, since the store reads as it was until it has flushed
		let box = { x: start.left, y: start.top, width: start.width, height: start.height };
		let into: ReturnType<typeof snapBox> = null;
		let dragged = false;
		const id = props.window.id;
		// held from the first move until the core has where it ended
		let letGo: (() => void) | undefined;
		const move = (moved: PointerEvent) => {
			const [dx, dy] = [moved.clientX - start.x, moved.clientY - start.y];
			dragged = true;
			setMoved(true);
			box = { x: start.left, y: start.top, width: start.width, height: start.height };
			if (edge === "move") {
				box.x = start.left + dx;
				box.y = Math.max(0, start.top + dy);
			} else {
				if (edge.includes("e")) box.width = Math.max(rules.windows.minWidth, start.width + dx);
				if (edge.includes("s")) box.height = Math.max(rules.windows.minHeight, start.height + dy);
				if (edge.includes("w")) {
					box.width = Math.max(rules.windows.minWidth, start.width - dx);
					box.x = start.left + start.width - box.width;
				}
				if (edge.includes("n")) {
					box.height = Math.max(rules.windows.minHeight, start.height - dy);
					box.y = Math.max(0, start.top + start.height - box.height);
				}
			}
			const now = box;
			if (letGo) moveHeldWindow(id, now);
			else letGo = holdWindow(id, now);
			// near an edge of the screen: the half or quarter it would fill (3.11)
			into = edge === "move" ? snapBox(moved.clientX, moved.clientY) : null;
			setSnap(into);
		};
		const end = () => {
			target.removeEventListener("pointermove", move);
			setDragging(false);
			setSnap(null);
			setMoved(false);
			// pressed and let go without moving: it stays where it was left
			if (!dragged) return;
			const final = into ?? box;
			const first = placeOf(frame);
			moveHeldWindow(id, final);
			// let go at an edge, it glides into the half or quarter it fills
			if (into) {
				flush();
				glideFrom(frame, first);
			}
			if (edge !== "move" && chatWith()) keepChatSize(final.width, final.height);
			void attempt(call("window.move", { window: id, ...final })).then(letGo);
		};
		target.addEventListener("pointermove", move);
		target.addEventListener("pointerup", end, { once: true });
		target.addEventListener("pointercancel", end, { once: true });
	};
	/** A sheet is pulled down by its top row: far enough and it closes, else it comes back up. */
	const pull = (event: PointerEvent) => {
		const start = event.clientY;
		const target = event.currentTarget as HTMLElement;
		target.setPointerCapture(event.pointerId);
		let down = 0;
		const move = (moved: PointerEvent) => setPulled((down = Math.max(0, moved.clientY - start)));
		const end = () => {
			target.removeEventListener("pointermove", move);
			if (down > 90) close();
			else setPulled(0);
		};
		target.addEventListener("pointermove", move);
		target.addEventListener("pointerup", end, { once: true });
		target.addEventListener("pointercancel", end, { once: true });
	};

	const everywhere = () => props.window.desktop === "everywhere";
	const moveToDesktop = () =>
		setOverlay({
			kind: "launcher",
			hint: `Choose a desktop for ${titleOf(props.window.url)}`,
			kinds: ["canvas"],
			pick: (url) => void attempt(call("window.move", { window: props.window.id, desktop: canvasName(url) })),
		});
	onSettled(() => {
		const away = (event: PointerEvent) => { if (menu() && !(event.target as Element).closest?.(".z-window-menu, .z-window-menu-button")) setMenu(false); };
		window.addEventListener("pointerdown", away, true);
		return () => window.removeEventListener("pointerdown", away, true);
	});
	const place = () => (full() || sheet() ? { "z-index": props.window.z, ...(pulled() ? { transform: `translateY(${pulled()}px)`, transition: "none" } : {}) } : { left: `${drawnAt().x}px`, top: `${drawnAt().y}px`, width: `${props.window.width}px`, height: `${props.window.height}px`, "z-index": props.window.z });
	return (
		<>
			{/* where it would land, under the window being dragged and over the others */}
			<Show when={snap()}>{(box) => <div class="z-window-snap" style={{ left: `${box().x + 6}px`, top: `${box().y + 6}px`, width: `${box().width - 12}px`, height: `${box().height - 12}px`, "z-index": props.window.z }} />}</Show>
			<div
				ref={frame}
				class={["z-window", { "z-window-top": props.top, "z-window-full": full(), "z-window-sheet": sheet(), "z-window-chat": chatWith() !== null, "z-window-closing": closing(), "z-window-dragging": dragging(), "z-window-minimized": hidden() }]}
				style={place()}
				inert={hidden()}
				data-url={props.window.url}
				onPointerDown={() => focus(props.window.id)}
			>
				<div class="z-window-top-row" onPointerDown={drag("move")} onDblClick={(event) => { if (!(event.target as Element).closest("button") && !phone()) void setMode(props.window.mode === "full" ? "open" : "full"); }}>
					<Show when={sheet()}><span class="z-sheet-grabber" /></Show>
					<Show when={!phone()}>
						<div class="z-lights">
							<button class="z-light z-light-close" title="Close" aria-label="Close" onClick={close}><Icon icon={X} size={9} stroke={3} /></button>
							<button class="z-light z-light-min" title="Minimize" aria-label="Minimize" onClick={() => void setMode("minimized")}><Icon icon={Minus} size={9} stroke={3} /></button>
							<button class="z-light z-light-full" title={props.window.mode === "full" ? "Back to its size" : "Fill the screen"} aria-label={props.window.mode === "full" ? "Back to its size" : "Fill the screen"} onClick={() => void setMode(props.window.mode === "full" ? "open" : "full")}><Icon icon={Maximize2} size={8} stroke={3} /></button>
						</div>
					</Show>
					<span class="z-window-name"><WindowIcon url={props.window.url} size={20} /><span class="z-window-title">{titleOf(props.window.url)}</span></span>
					<Show when={building() || buildFailed()} fallback={
						<Show when={app()?.kind === "server"}>
							<span class={["z-chip z-window-state", { "z-chip-bad": serverState() === "failed" }]}>Server {serverState()}</span>
						</Show>
					}>
						<span class={["z-chip z-window-state", { "z-chip-bad": buildFailed() }]}>{building() ? "Building" : "Build failed"}</span>
					</Show>
					<span class="z-space" />
					<Show when={isCard()}>
						<PlacedOn url={props.window.url} />
					</Show>
					<Show when={!phone()}>
						<button class={["z-icon-button z-window-menu-button", { "z-on-soft": everywhere() || menu() }]} title="Desktop options" aria-haspopup="menu" onClick={() => setMenu(!menu())}><Icon icon={Pin} /></button>
					</Show>
					<button class="z-icon-button" title="State and controls" onClick={() => void openApp("inspector", { subject: props.window.url })}><Icon icon={SlidersHorizontal} /></button>
					<button class="z-icon-button" title={app()?.kind === "server" ? "Restart its server" : "Load again"} onClick={reload}><Icon icon={RotateCw} /></button>
					<Show when={phone()}>
						<button class="z-icon-button" title="Close" onClick={close}><Icon icon={X} /></button>
					</Show>
					<Show when={menu()}>
						<div class="z-glass z-menu z-pop z-window-menu" role="menu">
							<button class="z-menu-item" role="menuitemcheckbox" aria-checked={everywhere() ? "true" : "false"} onClick={() => { setMenu(false); void attempt(call("window.move", { window: props.window.id, everywhere: !everywhere() })); }}>
								<Icon icon={everywhere() ? Check : Pin} class="z-muted" /> Show on all desktops
							</button>
							<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(false); moveToDesktop(); }}><Icon icon={SquareArrowOutUpRight} class="z-muted" /> Move to desktop</button>
						</div>
					</Show>
				</div>
				<div class="z-window-body" ref={body} />
				{/* what the body cannot show for itself: a server still starting, one that failed, a page that did not start, a target that is gone */}
				<Show when={gone()} fallback={
					<Show when={!buildFailed()} fallback={
						<div class="z-window-cover z-window-build"><strong>Its build failed</strong><span>The last good build is behind this. Fix what the log says, and it builds again by itself.</span><pre>{appState().error ?? app()?.error}</pre><button class="z-button" onClick={buildAgain}><Icon icon={RotateCw} size={14} /> Build again</button></div>
					}>
					<Show when={!(building() && !everBuilt())} fallback={<div class="z-window-cover"><span class="z-spinner" /><span>Building</span></div>}>
					<Show when={app()?.kind === "server" && serverState() === "failed"} fallback={
						<Show when={failed()} fallback={
							<Show when={app()?.kind === "server" && serverState() === "starting"}>
								<div class="z-window-cover"><span class="z-spinner" /><span>Starting its server</span></div>
							</Show>
						}>
							{(why) => <div class="z-window-cover"><strong>This did not load</strong><span>{why()}</span><button class="z-button" onClick={reload}><Icon icon={RotateCw} size={14} /> Load again</button></div>}
						</Show>
					}>
						<div class="z-window-cover"><strong>Its server failed</strong><span>{appState().error ?? app()?.error ?? "It stopped as it started."}</span><button class="z-button" onClick={reload}><Icon icon={RotateCw} size={14} /> Restart</button></div>
					</Show>
					</Show>
					</Show>
				}>
					<div class="z-window-cover"><strong>This is gone</strong><span>{chatWith() ? "The agent this chat was with was removed." : isCard() ? "The card this window showed was removed." : "The app this window showed was removed."}</span><button class="z-button" onClick={close}>Close the window</button></div>
				</Show>
				<Show when={!full() && !sheet()}>
					<For each={["n", "e", "s", "w", "ne", "se", "sw", "nw"]}>{(edge) => <div class={["z-window-edge", `z-edge-${edge}`]} onPointerDown={drag(edge)} />}</For>
				</Show>
			</div>
		</>
	);
}

/** For a card in a window: the canvas it lives on, one press away (3.3). */
function PlacedOn(props: { url: string }) {
	const [canvas, setCanvas] = createSignal<string | null>(null);
	onSettled(() => {
		void call("link.incoming", { url: props.url }).then((links) => {
			const placed = links.find((link) => link.show === "placed");
			setCanvas(placed ? decodeURIComponent(/^#item\/([^/]+)\//.exec(placed.item)?.[1] ?? "") : null);
		}).catch(() => undefined);
	});
	return (
		<Show when={canvas()}>
			{(name) => <button class="z-chip z-chip-press z-window-on" title="Go to the canvas this card is on" onClick={() => showDesktop(name())}><Icon icon={SquareArrowOutUpRight} size={12} class="z-muted" />On {deck.canvases.find((known) => known.name === name())?.title ?? name()}</button>}
		</Show>
	);
}

/** The half or quarter of the screen a window let go at this point would fill; null away from the edges. */
function snapBox(x: number, y: number) {
	const [width, height, near] = [window.innerWidth, window.innerHeight, rules.windows.snap];
	const left = x < near;
	const right = x > width - near;
	const top = y < near;
	const bottom = y > height - near;
	if (!left && !right && !top) return null;
	if (top && !left && !right) return { x: 0, y: 0, width, height };
	const half = { x: left ? 0 : width / 2, width: width / 2 };
	if (top) return { ...half, y: 0, height: height / 2 };
	if (bottom) return { ...half, y: height / 2, height: height / 2 };
	return { ...half, y: 0, height };
}
