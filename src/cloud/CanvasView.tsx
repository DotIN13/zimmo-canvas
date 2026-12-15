// One canvas, edge to edge (spec 3.24, C.9): the stage, handed the cloud's holder, with the same
// bars as on a machine. Home is one too: a canvas whose items are the deck's canvases, each tile
// drawn from its canvas's outline. While it is open the page says where this person is at work,
// for the others on the canvas.

import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Plus } from "lucide";
import { Icon } from "../look/Icon.tsx";
import { lingering } from "../look/motion.ts";
import { ArrowBar } from "../stage/bars/ArrowBar.tsx";
import { Find } from "../stage/bars/Find.tsx";
import { ItemBar } from "../stage/bars/ItemBar.tsx";
import { ItemMenu, type MenuAt } from "../stage/bars/ItemMenu.tsx";
import { Tools, Zoom } from "../stage/bars/Tools.tsx";
import { onTheCanvas, useClipboard } from "../stage/clipboard.ts";
import type { Camera, Mode, Tool } from "../stage/face.ts";
import { Stage, type StageHandle } from "../stage/Stage.tsx";
import { HOME, call, canvases, here, holds, listed, notice, sayHere, socket } from "./deck.ts";
import { cloudHolder } from "./holder.ts";
import { Together } from "./Together.tsx";
import { setTogether, together, TopRow, type Guest } from "./TopRow.tsx";
import { goToList, keep, leftAs, makeCanvas } from "./where.ts";

export function CanvasView(props: { canvas: string; item?: string | undefined; onFailed?(): void; guest?: Guest | undefined }) {
	const home = props.canvas === HOME;
	const left = leftAs(props.canvas);
	// a canvas opens to be edited; Home, the deck's index of canvases, opens to be browsed
	const [mode, setMode] = createSignal<Mode>(left.mode ?? (home ? "browse" : "edit"));
	const [tool, setTool] = createSignal<Tool>("select");
	const [stage, setStage] = createSignal<StageHandle>();
	const [menu, setMenu] = createSignal<MenuAt | null>(null);
	const [finding, setFinding] = createSignal(false);
	const keepMode = (next: Mode) => {
		if (next === mode()) return;
		setMode(next);
		keep(props.canvas, { mode: next });
	};
	let cameraTimer: ReturnType<typeof setTimeout> | undefined;
	const keepCamera = (camera: Camera) => {
		clearTimeout(cameraTimer);
		cameraTimer = setTimeout(() => keep(props.canvas, { camera: { x: Math.round(camera.x * 100) / 100, y: Math.round(camera.y * 100) / 100, zoom: Math.round(camera.zoom * 10000) / 10000 } }), 300);
	};
	/** Goes to an item of this canvas: selected, and the camera on it. */
	const flyTo = (handle: StageHandle, item: string) => {
		handle.command("select", { ids: [item] });
		handle.command("zoom-selection");
	};
	// the card tool has no launcher to choose from here; the others are the stage's own
	const pickTool = (next: Tool) => (next === "card" ? notice("Cards are placed from one of your machines") : setTool(next));

	// ---- where this person is at work (C.9, E.5), said to the others on the canvas: what they
	// have selected, at once and every few seconds while they stay; and where their pointer is,
	// while somebody else is here to see it
	let pointer: { x: number; y: number } | undefined;
	let pointerSaid = 0;
	const sayWhere = () => { const handle = stage(); if (handle && !home) sayHere(props.canvas, handle.selection(), pointer); };
	createEffect(() => stage()?.selection(), () => sayWhere());
	const pointerMoved = (event: PointerEvent) => {
		const handle = stage();
		if (!handle || home || here(props.canvas).length === 0 || event.timeStamp - pointerSaid < 120) return;
		pointerSaid = event.timeStamp;
		const camera = handle.camera();
		pointer = { x: Math.round(camera.x + event.clientX / camera.zoom), y: Math.round(camera.y + event.clientY / camera.zoom) };
		sayWhere();
	};

	const hasKeys = (event: Event) => mode() === "edit" && stage() !== undefined && !finding() && onTheCanvas(event, stage()!);
	const clipboard = useClipboard({ stage, hasKeys, notice });

	// ---- Home's tiles (3.16, C.7): each is drawn by Home's engine from its canvas's outline, with
	// its title under it. On a machine the core works the outlines out; here the engine in this
	// page does, by the same rule, from each canvas as the cloud holds it.
	const outlined = new Set<string>();
	const waiting = new Map<string, ReturnType<typeof setTimeout>>();
	const canvasIn = (url: string) => { try { return decodeURIComponent(url.slice("#canvas/".length)); } catch { return url.slice("#canvas/".length); } };
	const outline = async (handle: StageHandle, url: string) => {
		const name = canvasIn(url);
		outlined.add(name);
		const pen = await call("canvas.read", { canvas: name }).catch(() => undefined);
		if (!handle.alive()) return;
		if (!pen) return void outlined.delete(name);
		handle.engine.setOutline(url, handle.engine.outlineOf(name, pen));
	};
	/** An app placed on a canvas is a tile here (rules/places.json): it says what it is and where it runs. */
	const appTiles = (handle: StageHandle) => {
		for (const host of handle.engine.hostInfo()) {
			if (host.kind !== "app") continue;
			const name = canvasIn(`#canvas/${host.url.replace(/^#app\//, "").split("/")[0] ?? ""}`).replace(/-/g, " ");
			handle.engine.setCaption(host.url, { title: `${name.charAt(0).toUpperCase()}${name.slice(1)} runs on your machines` });
		}
	};
	/** Gives every tile its words, and its outline when it has none yet (or `again` names its canvas). */
	const dress = (handle: StageHandle, again?: string) => {
		if (handle.alive()) appTiles(handle);
		if (!home || !handle.alive()) return;
		for (const host of handle.engine.hostInfo()) {
			if (host.kind !== "portal") continue;
			const name = canvasIn(host.url);
			const known = canvases().find((canvas) => canvas.name === name);
			if (known) handle.engine.setCaption(host.url, { title: known.title, detail: holds(known.items) });
			else if (listed()) handle.engine.setCaption(host.url, { title: "A canvas that is gone", detail: "Its tile can be removed" });
			if (known && (!outlined.has(name) || again === name)) void outline(handle, host.url);
		}
	};
	// the tiles' words follow the list of canvases: one renamed or made says so as soon as the list knows
	createEffect(() => [canvases(), listed(), stage()] as const, ([, , handle]) => { if (handle) dress(handle); });

	onSettled(() => {
		const keys = (event: KeyboardEvent) => {
			const command = event.metaKey || event.ctrlKey;
			if (command && event.key.toLowerCase() === "f" && stage()) { event.preventDefault(); setFinding(true); }
			else if (event.key === "Escape" && finding()) setFinding(false);
		};
		window.addEventListener("keydown", keys);
		const staying = home ? undefined : setInterval(sayWhere, 10_000);
		// a canvas that changed has a new outline a moment later: many changes close together are one
		const stop = home
			? socket.on("canvas.changed", (data) => {
					const name = (data as { canvas?: string }).canvas;
					if (!name || name === HOME) return;
					clearTimeout(waiting.get(name));
					waiting.set(name, setTimeout(() => { waiting.delete(name); const handle = stage(); if (handle) dress(handle, name); }, 500));
				})
			: () => undefined;
		return () => { window.removeEventListener("keydown", keys); clearInterval(staying); clearTimeout(cameraTimer); stop(); for (const timer of waiting.values()) clearTimeout(timer); };
	});

	const tools = lingering(() => mode() === "edit" || null);
	const findBar = lingering(() => finding() || null);
	const menuAt = lingering(menu);
	// a canvas the deck does not hold: the list is read and does not name it
	const missing = () => !home && listed() && !canvases().some((known) => known.name === props.canvas);
	return (
		<div class={["z-desktop", { "z-desktop-edit": mode() === "edit", "z-desktop-home": home }]} onContextMenu={(event) => { if (mode() === "edit" && !(event.target as Element).closest(".z-glass, .z-panel")) { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); } }} onPointerMove={pointerMoved} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (event.dataTransfer?.files.length) notice("Files are put on a canvas from one of your machines"); }}>
			<Show when={!missing()} fallback={<div class="z-stage-hint"><Show when={!props.guest} fallback={<><strong>This canvas is not there any more</strong><span>{props.guest!.owner} may have put it in the trash.</span></>}><strong>This canvas is not in your deck</strong><span>It may have been renamed or put in the trash on one of your machines.</span><button class="z-button z-button-primary" onClick={goToList}>Every canvas</button></Show></div>}>
				<Stage
					holder={cloudHolder}
					canvas={props.canvas}
					mode={mode()}
					tool={tool()}
					front={true}
					{...(left.camera && !props.item ? { camera: { ...left.camera } } : {})}
					onReady={(handle) => { setStage(handle); dress(handle); if (props.item) flyTo(handle, props.item); sayWhere(); }}
					onMode={keepMode}
					onTool={pickTool}
					onCamera={keepCamera}
					onLinkTarget={() => notice("Drag the dot onto an item of this canvas to link to it")}
					onHosts={() => { const handle = stage(); if (handle) dress(handle); }}
					onFailed={() => props.onFailed?.()}
				/>
			</Show>
			<TopRow canvas={props.canvas} mode={mode()} onMode={keepMode} guest={props.guest} />
			<Show when={!props.guest && together() === props.canvas}><Together canvas={props.canvas} onClose={() => setTogether(null)} /></Show>
			<Show when={tools.value()}>
				<Tools tool={tool()} leaving={tools.leaving()} onTool={pickTool} without={["card"]} />
			</Show>
			<Show when={stage()}>
				{(handle) => (
					<>
						<Show when={mode() === "edit"}><ItemBar stage={handle()} onCopy={() => clipboard.copy(false)} /><ArrowBar stage={handle()} /></Show>
						<div class="z-corner">
							<Zoom stage={handle()} />
							<Show when={home}><button class="z-glass z-bar z-home-new" onClick={() => void makeCanvas()}><Icon icon={Plus} /> New canvas</button></Show>
						</div>
						<Show when={findBar.value()}><Find stage={handle()} leaving={findBar.leaving()} onClose={() => setFinding(false)} /></Show>
						<Show when={menuAt.value()}>{(at) => <ItemMenu stage={handle()} at={at()} leaving={menuAt.leaving()} onClose={() => setMenu(null)} onCopy={clipboard.copy} onPaste={clipboard.paste} />}</Show>
					</>
				)}
			</Show>
			<Show when={home && listed() && canvases().length === 0}>
				<div class="z-stage-hint"><strong>No canvases yet</strong><span>A canvas is a desktop of its own: drawings, cards and notes. Make the first one here, or on one of your machines.</span><button class="z-button z-button-primary" onClick={() => void makeCanvas()}>Make a canvas</button></div>
			</Show>
		</div>
	);
}
