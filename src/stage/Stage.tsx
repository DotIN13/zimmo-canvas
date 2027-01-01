// One canvas on the page: the engine's drawing, the cards and apps over it, the engine's overlays
// over those, and everything that passes between the page and the engine (spec 6, C.1, C.2).
//
// The engine owns the document and every gesture. This component gives it pointer, wheel and key
// events as they arrive, calls frame() once per animation frame, places the hosts from its table,
// sends its changes to its holder and brings the holder's in, and hands whoever shows it what the
// engine says happened.
//
// It knows one thing outside itself: its holder, whoever keeps the canvas (holder.ts, spec C.9).
// A machine's core is one and Zimmo Cloud is one, so this file is the same on both.

import { cursorCss } from "./cursors.ts";
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { MousePointerClick } from "lucide";
import { Icon } from "../look/Icon.tsx";
import { said, type Holder } from "./holder.ts";
import { createEngine } from "./engine.ts";
import { HOST_NUMBERS, HostField, type Box, type Camera, type Engine, type InputEvent, type Mode, type ReadingNode, type Tool } from "./face.ts";
import { loadFonts } from "./fonts.ts";
import { createPressCounter } from "./presses.ts";
import { createText, type Text } from "./text.ts";
import { createWorld, createWorldOf, hostEntries, type World } from "./world.ts";
import { OPEN_HERE } from "../bridge/app-host.ts";
import { instanceSelf, instanceUrl } from "../bridge/bridge.ts";
import { assetIsNew } from "../bridge/card-assets.ts";

/** What the shell may ask of the canvas in front. */
export interface StageHandle {
	canvas: string;
	/** Whoever keeps the canvas: what the bars over it ask and tell. */
	holder: Holder;
	engine: Engine;
	world: World;
	/** False once the canvas has left the page: what was started for it stops. */
	alive(): boolean;
	/** A command of the editor by name; answers what it answers. */
	command(name: string, args?: unknown): unknown;
	zoomBy(factor: number): void;
	/** The camera as a signal, read each frame it changed. */
	camera(): Camera;
	selection(): string[];
	/** Where the one selected card or app is on the screen, each frame it moved; null for any other selection. */
	selectionBox(): Box | null;
	/** True once every part of the view has been drawn: a stage still starting up shows bare ground. */
	whole(): boolean;
}

export interface StageProps {
	/** Whoever keeps the canvas (C.9). */
	holder: Holder;
	canvas: string;
	mode: Mode;
	tool: Tool;
	/** True for the canvas in front: only it takes the pointer, the wheel and the keys. */
	front: boolean;
	/** True while it should draw nothing: a canvas kept after it was left, or Home under a canvas. */
	asleep?: boolean;
	/** While another canvas is in front: the camera that shows what that one shows, each frame (C.7). */
	follow?(): Camera | null;
	/** Whether a window of this page has a card or an app open: a control asked of it runs there. */
	windowed?(url: string): boolean;
	/** Where the camera starts; left out, the canvas is fitted. */
	camera?: Camera;
	onReady(handle: StageHandle): void;
	onMode(mode: Mode): void;
	onTool(tool: Tool): void;
	onCamera(camera: Camera): void;
	/** The link tool was let go over nothing: the shell asks what to link to. */
	onLinkTarget(item: string): void;
	/** The cards, apps and portals on the canvas changed. */
	onHosts?(): void;
	/** The canvas could not be drawn here (no way to draw in this browser, or the drawing was lost): whoever shows the stage may show the canvas another way. */
	onFailed?(why: string): void;
}

/** A text item being edited in place: the engine says where, the page gives a real field. */
interface Editing {
	id: string;
	box: Box;
	style: string;
	text: string;
}

/** How long after a stage was left it sleeps, past the fade it leaves with, and how long after its browser tab was, in milliseconds. */
const SLEEPS_AFTER = 1000;
const AWAY_AFTER = 20_000;

export function Stage(props: StageProps) {
	// a stage has one holder for as long as it is on the page
	const holder = props.holder;
	let frame!: HTMLDivElement;
	let drawing!: HTMLCanvasElement;
	let layer!: HTMLDivElement;
	let overlays!: HTMLCanvasElement;
	const [state, setState] = createSignal<"loading" | "ready" | "failed">("loading");
	const [failure, setFailure] = createSignal("");
	const [editing, setEditing] = createSignal<Editing | null>(null);
	const [camera, setCamera] = createSignal<Camera>({ x: 0, y: 0, zoom: 1 });
	const [selection, setSelection] = createSignal<string[]>([]);
	const [selectionBox, setSelectionBox] = createSignal<Box | null>(null);
	// the host number of the one selected card or app, looked up when the selection or the hosts change
	let selectedHost: number | null = null;
	let selectedIds: string[] = [];
	let selectedBoxKey = "";
	// the frames in view as an outline for screen readers, only when asked for (C.6)
	const [reading, setReading] = createSignal<ReadingNode[]>([]);
	// an empty canvas says what to do first (spec 3.2)
	const empty = () => holder.canvases().find((canvas) => canvas.name === props.canvas)?.items === 0;
	let engine: Engine | undefined;
	let world: World | undefined;
	// real text under the pointer, made only when asked for (C.6)
	let text: Text | undefined;
	let resting: ReturnType<typeof setTimeout> | undefined;
	/** A stage out of sight gives back what it keeps to draw its next frame: a moment after it was left, or once its browser tab has been away a while. Back in sight, it is drawn at once. */
	const restOrWake = () => {
		clearTimeout(resting);
		if (!props.asleep && !document.hidden) return engine?.sleep(false);
		resting = setTimeout(() => engine?.sleep(true), props.asleep ? SLEEPS_AFTER : AWAY_AFTER);
	};
	/** Which hosts run here (C.9): cards where the place has them live, apps where it runs them; the rest are drawn as their pictures. */
	const runs = (kind: string) => { const may = holder.may(props.canvas); return kind === "card" ? may.cards === "live" || !!holder.mounts : kind === "app" ? may.apps === "live" : false; };
	/** The cards and apps of the canvas in front are on the page; a canvas that is not in front shows their pictures (C.2, C.7). */
	const giveHosts = () => { if (engine && world) world.setHosts(hostEntries(props.front ? engine.hostInfo().filter((host) => runs(host.kind)) : [])); };

	onSettled(() => {
		const canvas = props.canvas;
		let ended = false;
		let raf = 0;
		// whether the view has been drawn whole, as the engine last said
		let whole = false;
		const waiting: Uint8Array[] = [];
		// the canvas as its holder has it arrives as the first update; later ones are changes
		const stopWatching = holder.watch(canvas, (bytes) => (engine ? engine.apply(bytes) : waiting.push(bytes)));
		// another history took this canvas's name: this machine joined its account's deck, and the deck's
		// own canvas stands here now (B.7). The engine holds the one that left, so the page starts again;
		// a moment later, since Home and a canvas are often replaced together
		const stopReplaced = holder.on("canvas.replaced", (data) => {
			if ((data as { canvas?: string }).canvas === canvas) reloadSoon();
		});
		const stopBroken = holder.on("link.broken", () => void markBroken());
		// a link added or a target removed changes what is broken; asked once the changes have settled
		let brokenSoon: ReturnType<typeof setTimeout> | undefined;
		const stopChanged = holder.on("canvas.changed", (data) => {
			if ((data as { canvas?: string }).canvas !== canvas) return;
			clearTimeout(brokenSoon);
			brokenSoon = setTimeout(() => void markBroken(), 500);
		});

		/**
		 * Tells the engine which targets are gone, so their chips and arrows are drawn as broken (3.9):
		 * the cards and apps placed here, and whatever the items' links point at outside this canvas,
		 * as the holder finds them. A link to an item of this canvas the engine judges itself.
		 */
		const markBroken = async () => {
			if (!engine) return;
			const broken = await holder.broken(canvas, engine.hostInfo().map((host) => host.url)).catch(() => [] as string[]);
			if (!ended) engine?.setBroken(broken);
		};

		/** Which host, if any, the selection is: its row of the table says where it is each frame. */
		const findSelectedHost = () => {
			selectedHost = selectedIds.length === 1 ? (engine?.hostInfo().find((host) => host.id === selectedIds[0] && host.kind !== "portal")?.host ?? null) : null;
			if (selectedHost === null && selectedBoxKey !== "") {
				selectedBoxKey = "";
				setSelectionBox(null);
			}
		};

		const start = async () => {
			const fonts = await loadFonts();
			// wait for the first update: the engine starts from the whole canvas
			for (let waited = 0; waiting.length === 0 && !ended; waited += 30) {
				if (waited > 15_000) throw new Error("This canvas was not sent");
				await new Promise((resolve) => setTimeout(resolve, 30));
			}
			if (ended) return;
			const made = await createEngine(canvas, fonts, holder.theme(), waiting.shift()!, { drawing, overlays }, holder.files?.(canvas));
			if (ended) return made.free();
			engine = made;
			for (const bytes of waiting.splice(0)) made.apply(bytes);
			made.setCaller(JSON.stringify({ kind: "person", id: holder.who() || "you" }));
			made.resize(frame.clientWidth, frame.clientHeight, devicePixelRatio || 1);
			made.setMode(props.mode);
			made.setTool(props.tool);
			// a place whose cards are not the deck's own mounts them itself: still, or live once trusted (B.10)
			world = (holder.mounts ? createWorldOf(holder.mounts) : createWorld)(layer, holder.hosts ?? noHosts, holder.measured && ((item, contents) => holder.measured!(canvas, item, contents)));
			// an app on the canvas asked to be opened on another file, or on nothing, where it is
			// (D.10): its item takes the instance's URL, one change the person can undo
			layer.addEventListener(OPEN_HERE, (event) => {
				const id = (event.target as Element).closest<HTMLElement>(".zimmo-host")?.dataset.item;
				const now = id ? made.hostInfo().find((info) => info.id === id)?.url : undefined;
				if (!id || !now) return;
				event.preventDefault();
				const next = instanceUrl(instanceSelf(now), (event as CustomEvent<{ open: string | null }>).detail?.open ?? null);
				if (next !== now) made.command("set", JSON.stringify({ ids: [id], fields: { url: next } }));
			});
			world.setTheme(holder.theme());
			world.setMode(props.mode);
			world.setTool(props.tool);
			giveHosts();
			text = createText(layer, made);
			if (props.camera) made.setCamera(props.camera);
			else made.command("zoom-fit", "{}");
			setCamera(made.camera());
			setState("ready");
			restOrWake();
			props.onReady({
				canvas,
				holder,
				engine: made,
				world,
				alive: () => !ended,
				command: (name, args) => {
					try {
						return JSON.parse(made.command(name, JSON.stringify(args ?? {})) || "null");
					} catch (error) {
						holder.notice(said(error));
						return undefined;
					}
				},
				zoomBy: (factor) => {
					const now = made.camera();
					const [cx, cy] = [frame.clientWidth / 2, frame.clientHeight / 2];
					const zoom = Math.min(8, Math.max(0.02, now.zoom * factor));
					made.setCamera({ zoom, x: now.x + cx / now.zoom - cx / zoom, y: now.y + cy / now.zoom - cy / zoom });
				},
				camera,
				selection,
				selectionBox,
				whole: () => whole,
			});
			void markBroken();
			raf = requestAnimationFrame(tick);
		};

		let lastCamera = "";
		let cameraRested = 0;
		let moving = false;
		const tick = (now: number) => {
			raf = requestAnimationFrame(tick);
			if (!engine || !world || props.asleep) return;
			// a canvas that is not in front shows what the one in front shows: its camera is that one's twin
			const lead = props.follow?.();
			if (lead) engine.setCamera(lead);
			const out = engine.frame(now);
			whole = out.whole;
			const table = engine.hosts();
			world.place(table);
			if (selectedHost !== null) {
				for (let offset = 0; offset + HOST_NUMBERS <= table.length; offset += HOST_NUMBERS) {
					if (table[offset + HostField.Id] !== selectedHost) continue;
					const box = { x: table[offset + HostField.Tx]!, y: table[offset + HostField.Ty]!, width: table[offset + HostField.Width]! * table[offset + HostField.A]!, height: table[offset + HostField.Height]! * table[offset + HostField.D]! };
					const key = `${box.x.toFixed(1)},${box.y.toFixed(1)},${box.width.toFixed(1)},${box.height.toFixed(1)}`;
					if (key !== selectedBoxKey) {
						selectedBoxKey = key;
						setSelectionBox(box);
					}
					break;
				}
			}
			if (out.moving !== moving) world.setMoving((moving = out.moving));
			for (const event of engine.events()) hear(event);
			const changes = engine.takeChanges();
			if (changes) {
				// a place that may not edit sends nothing: its holder would refuse it (C.9)
				if (holder.may(canvas).edit) holder.send(canvas, changes);
				text?.clear();
			}
			// the camera is the engine's; the shell reads it for the zoom control and keeps it once it rests
			const at = engine.camera();
			const key = `${at.x.toFixed(2)},${at.y.toFixed(2)},${at.zoom.toFixed(4)}`;
			if (key !== lastCamera) {
				lastCamera = key;
				cameraRested = now;
				setCamera(at);
				positionEditing();
				text?.cameraMoved();
			} else if (cameraRested && now - cameraRested > 600) {
				cameraRested = 0;
				props.onCamera(at);
				// the reading copy is rebuilt when the view rests
				setReading(holder.settings().screenReader ? engine.readingCopy() : []);
			}
		};

		const hear = (event: ReturnType<Engine["events"]>[number]) => {
			if ("selection" in event) { selectedIds = event.selection; findSelectedHost(); setSelection(event.selection); }
			else if ("follow" in event) holder.open(event.follow);
			else if ("open" in event) holder.open(event.open);
			else if ("mode" in event) props.onMode(event.mode);
			else if ("tool" in event) props.onTool(event.tool);
			else if ("cursor" in event) frame.style.cursor = cursorCss(event.cursor);
			else if ("hostsChanged" in event) { giveHosts(); findSelectedHost(); props.onHosts?.(); void markBroken(); }
			else if ("editText" in event) setEditing(event.editText);
			else if ("linkTarget" in event) props.onLinkTarget(event.linkTarget.item);
			else if ("entered" in event) world?.letIn(event.entered);
			else if ("lost" in event) { setFailure(event.lost); setState("failed"); props.onFailed?.(event.lost); }
		};

		// ---- input: everything the canvas itself is pressed with goes to the engine

		/** True when a press landed on a card or app that takes the pointer itself (C.2). */
		const onHost = (target: EventTarget | null) => target instanceof Element && target.closest(".zimmo-host") !== null && getComputedStyle(target.closest(".zimmo-host")!).pointerEvents !== "none";
		const point = (event: MouseEvent) => {
			const box = frame.getBoundingClientRect();
			return { x: event.clientX - box.left, y: event.clientY - box.top };
		};
		/** True when a press landed on real text made for selecting: the browser selects, the engine stays out. */
		const onText = (target: EventTarget | null) => target instanceof Element && !target.closest(".zimmo-host") && layer.contains(target) && target !== layer;
		/** How many presses the one held now makes: a release and the moves of a press carry the same count. */
		let clicks = 1;
		const countPress = createPressCounter();
		/** A mouse press in browse mode that is selecting words (C.6): its moves and release go to the text too. */
		let selecting = false;
		const pointer = (type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel") => (event: PointerEvent) => {
			if (!engine || !props.front) return;
			// inside a card or an app the press is the card's own: the engine is only told where the
			// pointer is, so it lights the card and, on a press, selects it (C.8, hostPointer)
			if (onHost(event.target)) {
				if (type === "pointerdown" || type === "pointermove") {
					engine.input({ type: "hostPointer", ...point(event), down: type === "pointerdown", shift: event.shiftKey, alt: event.altKey, meta: event.metaKey, ctrl: event.ctrlKey });
				}
				return;
			}
			if (props.mode === "browse" && event.pointerType !== "touch" && type === "pointermove" && event.buttons === 0) text?.pointerAt(point(event).x, point(event).y);
			// browse, with a mouse: selecting words is followed by the text (C.6), from wherever the press began
			if (selecting) {
				if (type === "pointermove") text?.drag(event);
				else if (type === "pointerup" || type === "pointercancel") (selecting = false), text?.release();
			}
			const mouseSelects = props.mode === "browse" && event.pointerType !== "touch" && event.button === 0 && type === "pointerdown" && !!text;
			if (mouseSelects && onText(event.target)) {
				// on the words themselves: the text selects, and the browser does not start its own
				event.preventDefault();
				frame.setPointerCapture(event.pointerId);
				clicks = event.detail || countPress(point(event).x, point(event).y, event.timeStamp, false);
				selecting = true;
				text!.press(event, clicks);
				return;
			}
			if (props.mode === "browse" && onText(event.target) && type !== "pointermove") return;
			if (type === "pointerdown") {
				if (editing() && event.target !== field) endEditing();
				if (event.target === field) return;
				frame.setPointerCapture(event.pointerId);
				// a press on the canvas takes the keyboard back from a card
				if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement !== field) document.activeElement.blur();
			}
			// the browser's own count where it gives one, else the page's (presses.ts)
			const at = point(event);
			if (type === "pointerdown") clicks = event.detail || countPress(at.x, at.y, event.timeStamp, event.pointerType === "touch");
			const taken = engine.input({ type, pointer: event.pointerId, ...at, button: event.button, clicks, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey, ctrl: event.ctrlKey, touch: event.pointerType === "touch" });
			if (taken && type !== "pointermove") event.preventDefault();
			// a press no link or portal took, beside the words or on empty canvas: selecting starts there
			if (mouseSelects && !taken) {
				event.preventDefault();
				selecting = true;
				text!.press(event, clicks);
			}
		};
		const wheel = (event: WheelEvent) => {
			if (!engine || !props.front) return;
			const zooming = event.ctrlKey || event.metaKey;
			// a wheel over a card scrolls the card; a pinch or a held key always moves the canvas
			// the element under the pointer inside the card, not the card's outer element the event is retargeted to
			const under = event.composedPath()[0];
			if (!zooming && onHost(event.target) && under instanceof Element && scrolls(under, event.deltaX, event.deltaY)) return;
			event.preventDefault();
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? frame.clientHeight : 1;
			engine.input({ type: "wheel", ...point(event), deltaX: event.deltaX * unit, deltaY: event.deltaY * unit, ctrl: event.ctrlKey, meta: event.metaKey, pinch: event.ctrlKey && !Number.isInteger(event.deltaY) });
		};
		const key = (type: "keydown" | "keyup") => (event: KeyboardEvent) => {
			if (!engine || !world || !props.front) return;
			// a card holding focus owns the keyboard, and so does any field of the shell
			const target = event.target as Element | null;
			const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
			// an overlay on its way out no longer has the keys: the next Escape is the canvas's
			if (typing || world.holdsFocus() || document.querySelector(".z-overlay:not(.z-leaving)")) return;
			const input: InputEvent = { type, key: event.key, code: event.code, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey, ctrl: event.ctrlKey };
			if (engine.input(input)) event.preventDefault();
		};
		const resized = new ResizeObserver(() => engine?.resize(frame.clientWidth, frame.clientHeight, devicePixelRatio || 1));
		resized.observe(frame);
		const stop = new AbortController();
		const on = { signal: stop.signal };
		frame.addEventListener("pointerdown", pointer("pointerdown"), on);
		frame.addEventListener("pointermove", pointer("pointermove"), on);
		frame.addEventListener("pointerup", pointer("pointerup"), on);
		frame.addEventListener("pointercancel", pointer("pointercancel"), on);
		frame.addEventListener("pointerleave", () => text?.pointerLeft(), on);
		frame.addEventListener("wheel", wheel, { signal: stop.signal, passive: false });
		// in edit mode a secondary press on a card, active or not, opens the canvas's menu for it (C.8)
		frame.addEventListener("contextmenu", (event) => { if (props.mode === "edit" || !onHost(event.target)) event.preventDefault(); }, on);
		window.addEventListener("keydown", key("keydown"), on);
		window.addEventListener("keyup", key("keyup"), on);
		// Safari's own pinch would zoom the whole page
		frame.addEventListener("gesturestart", (event) => event.preventDefault(), on);

		start().catch((error) => {
			if (ended) return;
			setFailure(said(error));
			setState("failed");
			props.onFailed?.(said(error));
		});

		return () => {
			ended = true;
			cancelAnimationFrame(raf);
			stop.abort();
			resized.disconnect();
			stopWatching();
			stopBroken();
			stopReplaced();
			stopChanged();
			clearTimeout(brokenSoon);
			if (engine) props.onCamera(engine.camera());
			text?.destroy();
			world?.destroy();
			engine?.free();
			engine = undefined;
			world = undefined;
		};
	});

	// what the shell changes reaches the engine and the world
	createEffect(() => props.mode, (mode) => { engine?.setMode(mode); world?.setMode(mode); if (mode === "browse") world?.letIn(null); else text?.clear(); });
	createEffect(() => props.tool, (tool) => { engine?.setTool(tool); world?.setTool(tool); });
	createEffect(() => props.front, giveHosts);
	createEffect(() => props.asleep, () => restOrWake());
	createEffect(() => holder.theme(), (theme) => { engine?.setTheme(theme); world?.setTheme(theme); });
	createEffect(() => holder.settings().accent, (accent) => world?.setAccent(accent));
	// agents at work here: their outlines and cursors (E.5)
	createEffect(() => holder.presence(props.canvas), (marks) => engine?.setPresence(marks));
	// cards and apps hear what the holder says of them
	onSettled(() => {
		document.addEventListener("visibilitychange", restOrWake);
		return () => { clearTimeout(resting); document.removeEventListener("visibilitychange", restOrWake); };
	});
	onSettled(() => {
		const stops = [
			holder.on("card.changed", (data) => { const { url, files, version } = data as { url: string; files: string[]; version: string }; world?.cardChanged(url, files, version); }),
			holder.on("asset.changed", (data) => { const { url } = data as { url: string }; assetIsNew(url); world?.assetChanged(url); }),
			holder.on("state.changed", (data) => { const { url, keys, state, caller } = data as { url: string; keys: string[]; state: Record<string, never>; caller: never }; world?.stateChanged(url, keys, state, caller); }),
			holder.on("open.changed", (data) => { const { url, version, caller } = data as { url: string; version: string; caller: never }; world?.openChanged(url, version, caller); }),
			holder.on("control.request", (data) => {
				const { request, url, control, args, page, caller } = data as { request: string; url: string; control: string; args: Record<string, never>; page?: number; caller?: never };
				if (page !== holder.page() || !world) return;
				const here = world;
				const run = () => here.runControl(url, control, args ?? {}, (fraction, message) => void holder.call("control.report", { request, fraction, ...(message ? { message } : {}) }).catch(() => undefined), caller);
				// a card that shows as its picture is woken to run it, unless a window of this page has it
				run().catch(async (error) => { if ((error as { code?: string }).code !== "not-found" || props.windowed?.(url) || !(await here.wake(url))) throw error; return run(); }).then(
					(value) => void holder.call("control.done", { request, ok: true, value: (value ?? null) as never }),
					// not mounted on this canvas: a window of this page may have it, and answers instead
					(error) => { if ((error as { code?: string }).code !== "not-found") void holder.call("control.done", { request, ok: false, error: said(error) }); },
				);
			}),
		];
		return () => stops.forEach((stop) => stop());
	});

	// ---- editing a text in place

	let field: HTMLTextAreaElement | undefined;
	const positionEditing = () => {
		const now = editing();
		if (!now || !field || !engine) return;
		const at = engine.camera();
		// a text that is as wide as its words grows as they are typed; one with a set width wraps in it
		const grows = now.box.width < 8;
		Object.assign(field.style, { left: `${(now.box.x - at.x) * at.zoom}px`, top: `${(now.box.y - at.y) * at.zoom}px`, width: grows ? "auto" : `${now.box.width}px`, whiteSpace: grows ? "pre" : "pre-wrap", minHeight: `${now.box.height}px`, transform: `scale(${at.zoom})` });
	};
	/** The words go back to the engine once, when the field is done with: that is one change. */
	const endEditing = () => {
		const now = editing();
		if (!now) return;
		const words = field?.value ?? now.text;
		setEditing(null);
		engine?.setText(now.id, words);
	};
	createEffect(editing, (now) => {
		if (!now || !field) return;
		field.value = now.text;
		// the field is kept between edits, so each edit's style replaces the last one's whole
		field.style.cssText = now.style;
		positionEditing();
		field.focus();
		field.select();
	});

	return (
		<div class={["z-stage", `z-stage-${props.mode}`]} ref={frame} data-canvas={props.canvas}>
			<canvas class="z-stage-drawing" ref={drawing} />
			<div class="z-stage-hosts" ref={layer} />
			<canvas class="z-stage-overlays" ref={overlays} />
			{/* always on the page, hidden between edits: made only while editing, it would not be there yet
			    when the engine's word to edit arrives, and the words would come back empty */}
			<textarea
				class="z-stage-field"
				ref={field}
				hidden={!editing()}
				spellcheck={false}
				onInput={(event) => { event.currentTarget.style.height = "auto"; event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`; }}
				onBlur={endEditing}
				onKeyDown={(event) => { if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) { event.preventDefault(); endEditing(); } event.stopPropagation(); }}
			/>
			<div class="z-reading" aria-label={`The canvas ${props.canvas}`}>
				<Show when={!holder.settings().screenReader}>
					<button onClick={() => holder.setScreenReader(true)}>Turn on screen reader support for this canvas</button>
				</Show>
				<For each={reading()}>
					{(node) => (node.role === "heading" ? <h2>{node.text}</h2> : node.role === "link" ? <a href={node.href ?? "#"} onClick={(event) => { event.preventDefault(); if (node.href) holder.open(node.href); }}>{node.text}</a> : node.role === "figure" ? <div role="img" aria-label={node.text} /> : <p>{node.text}</p>)}
				</For>
			</div>
			<Show when={state() === "loading"}>
				<div class="z-stage-note z-stage-loading"><span class="z-spinner" /> Opening the canvas</div>
			</Show>
			<Show when={state() === "failed"}>
				<div class="z-stage-note z-stage-failed">
					<strong>This canvas could not be drawn</strong>
					<span>{failure()}</span>
					<button class="z-button" onClick={() => location.reload()}>Open it again</button>
				</div>
			</Show>
			<Show when={state() === "ready" && empty() && props.canvas !== "home" && holder.may(props.canvas).edit}>
				<div class="z-stage-hint z-stage-empty">
					<Icon icon={MousePointerClick} size={22} class="z-faint" />
					<strong>An empty canvas</strong>
					<span>{holder.may(props.canvas).agents ? "Press E to draw or write, or ask an agent below to start it." : "Press E to draw or write."}</span>
				</div>
			</Show>
		</div>
	);
}

/** What a world is given where no card or app may run: it mounts none, so nothing here is ever asked. */
const noHosts = new Proxy({}, { get: () => () => { throw new Error("Nothing runs here"); } }) as never;

/** Starts the page again shortly: the canvases it shows were replaced under it (B.7). Asked many times, it happens once. */
let reloading: ReturnType<typeof setTimeout> | undefined;
function reloadSoon(): void {
	clearTimeout(reloading);
	reloading = setTimeout(() => location.reload(), 700);
}

/** True when something under the pointer, inside a card, can scroll the way the wheel turns. */
function scrolls(from: Element, deltaX: number, deltaY: number): boolean {
	// the way the gesture mostly goes: a sideways swipe asks about sideways scrolling only, so a card
	// that scrolls down but not across lets the canvas pan, and the same at either end of a scroll
	const across = Math.abs(deltaX) > Math.abs(deltaY);
	const delta = across ? deltaX : deltaY;
	if (delta === 0) return false;
	for (let node: Element | null = from; node && !node.classList.contains("zimmo-host"); node = node.parentElement ?? ((node.getRootNode() as ShadowRoot).host ?? null)) {
		const style = getComputedStyle(node);
		const [overflow, scrolled, size, room] = across ? [style.overflowX, node.scrollLeft, node.clientWidth, node.scrollWidth] : [style.overflowY, node.scrollTop, node.clientHeight, node.scrollHeight];
		if (/(auto|scroll)/.test(overflow) && room > size + 1) {
			if (delta < 0 ? scrolled > 0 : scrolled + size < room - 1) return true;
		}
	}
	return false;
}
