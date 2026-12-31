// A desktop (spec 3.1, 3.2, 4): one canvas edge to edge with everything that floats over it. Home
// is a desktop too (3.16): a canvas whose items are the person's canvases, so the same pan and
// zoom moves around it, and pressing a tile goes in.
//
// More than one desktop can be on the page (C.7, Journey.tsx): the one in front takes the person's
// hands and shows its controls; one started unseen, or kept after it was left, only draws or sleeps.

import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Plus } from "lucide";
import { instanceUrl } from "../../bridge/bridge.ts";
import { askFirst, flight, newCanvas, overlay, setFlight, setOverlay, talkTo } from "../core/actions.ts";
import { setFrontStage } from "../core/desk.ts";
import { HOME, attempt, call, canvasUrl, deck, following, notice, setDeck, socket, windowsInFront, type Workspace } from "../core/deck.ts";
import { PART, filesToSend, putFile } from "../../apps/shared/upload.ts";
import { Icon } from "../../look/Icon.tsx";
import { lingering } from "../../look/motion.ts";
import { Find } from "../../stage/bars/Find.tsx";
import { TopBar } from "../chrome/Chrome.tsx";
import { Tools, Zoom } from "../../stage/bars/Tools.tsx";
import { coreHolder } from "../core/holder.ts";
import { ItemBar } from "../../stage/bars/ItemBar.tsx";
import { ArrowBar } from "../../stage/bars/ArrowBar.tsx";
import { ItemMenu, type MenuAt } from "../../stage/bars/ItemMenu.tsx";
import { HomeLayer } from "./Home.tsx";
import type { Camera, Mode, Tool } from "../../stage/face.ts";
import { Stage, type StageHandle } from "../../stage/Stage.tsx";
import { createCardPictures, pageParts, type CardPictures } from "../../stage/pictures.ts";
import { fileAddress } from "../../bridge/addresses.ts";
import { onTheCanvas, useClipboard } from "../../stage/clipboard.ts";
import type { Role } from "./journey.ts";
import { HostBar } from "../chrome/HostBar.tsx";
import { setFrontWindow } from "./Windows.tsx";

/** When a canvas last changed and who changed it, in a few words. */
function changedWords(canvas: { changed?: number; changedBy?: { kind: string; id?: string } }): string {
	if (!canvas.changed) return "";
	const minutes = Math.round((Date.now() - canvas.changed) / 60000);
	const when = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 60 * 24 ? `${Math.round(minutes / 60)} h ago` : new Date(canvas.changed).toLocaleDateString(undefined, { month: "short", day: "numeric" });
	const by = canvas.changedBy;
	const who = by?.kind === "agent" ? (deck.agents.find((agent) => agent.id === by.id)?.name ?? "an agent") : by?.kind === "person" ? "you" : by?.kind === "file" ? "a file edit" : "";
	return who ? `Changed ${when} by ${who}` : `Changed ${when}`;
}

export interface DesktopProps {
	canvas: string;
	/** In front, started but not shown yet (or fading away), or kept and hidden. */
	role: Role;
	/** False while its stage should draw nothing. */
	awake: boolean;
	/** The camera to take while another desktop is in front: the twin of that one's. */
	follow(): Camera | null;
	/** Its stage, once ready; null when it leaves the page. */
	onStage(handle: StageHandle | null): void;
	onHosts?(): void;
}

export function Desktop(props: DesktopProps) {
	const url = canvasUrl(props.canvas);
	const home = props.canvas === HOME;
	// a canvas opens as a whiteboard (3.2); Home, the deck's index of canvases, opens to be browsed
	// each canvas opens in the mode it was left in (C.4): for the first time a canvas is in edit mode, Home in browse
	const [mode, setMode] = createSignal<Mode>((home ? deck.workspace.home.mode : deck.workspace.desktops[canvasUrl(props.canvas)]?.mode) ?? (home ? "browse" : "edit"));
	/** The mode changed, by the control, the E key or the engine: it is kept for this canvas. */
	const keepMode = (next: Mode) => {
		if (next === mode()) return;
		setMode(next);
		setDeck((d) => {
			if (home) d.workspace.home.mode = next;
			else (d.workspace.desktops[url] ??= {}).mode = next;
		});
		void call("workspace.update", { set: home ? { home: { mode: next } } : { desktops: { [url]: { mode: next } } } }).catch(() => undefined);
	};
	const [tool, setTool] = createSignal<Tool>("select");
	const [stage, setStage] = createSignal<StageHandle>();
	const [back, setBack] = createSignal<Camera | null>(null);
	const [menu, setMenu] = createSignal<MenuAt | null>(null);
	const front = () => props.role === "front";
	let picker: HTMLInputElement | undefined;
	// a canvas started from Home begins at the twin of Home's camera; one opened for the first time has no camera kept and is fitted (C.4)
	const startCamera = props.follow() ?? (home ? deck.workspace.home.camera : deck.workspace.desktops[url]?.camera);

	const keepCamera = (camera: Camera) => {
		// only the desktop in front is where the person left it: one that follows another keeps what it had
		if (!front()) return;
		const rounded = { x: Math.round(camera.x * 100) / 100, y: Math.round(camera.y * 100) / 100, zoom: Math.round(camera.zoom * 10000) / 10000 };
		setDeck((d) => {
			if (home) d.workspace.home.camera = rounded;
			else (d.workspace.desktops[url] ??= {}).camera = rounded;
		});
		void call("workspace.update", { set: home ? { home: { camera: rounded } } : { desktops: { [url]: { camera: rounded } } } }).catch(() => undefined);
	};

	// ---- what is drawn for a canvas's tile on Home (3.16), and for a card that is not running (C.2, C.3)

	/** Home's tiles: each canvas's title, when it changed and by whom. A tile is drawn as coloured boxes from its canvas's outline, never as a picture (C.7). */
	const captionTiles = () => {
		const handle = stage();
		if (!home || !handle?.alive()) return;
		for (const host of handle.engine.hostInfo()) {
			if (host.kind !== "portal") continue;
			const known = deck.canvases.find((canvas) => canvasUrl(canvas.name) === host.url);
			handle.engine.setCaption(host.url, known ? { title: known.title, detail: changedWords(known) } : { title: "A canvas that is gone", detail: "Its tile can be removed" });
		}
	};

	let pictures: CardPictures | undefined;
	createEffect(stage, (handle) => {
		if (!handle) return;
		const made = (pictures = createCardPictures({
			...pageParts,
			engine: handle.engine,
			address: async (card, width, size) => (await call("picture.get", { url: card, width, size, theme: deck.theme })).url ?? null,
			still: (app) => (app.startsWith("#app/") ? fileAddress(app.split("?")[0]!, "still.jpg") : null),
		}));
		made.look();
		return () => made.stop();
	});
	createEffect(() => stage()?.camera(), () => pictures?.look());
	createEffect(() => deck.theme, () => pictures?.forget());

	onSettled(() => {
		const stops = [
			socket.on("picture.changed", (data) => { const changed = data as { url: string; theme: string }; if (changed.theme === deck.theme) pictures?.ready(changed.url); }),
			// a card's picture is of its code and its state: either may have moved on
			socket.on("card.changed", (data) => pictures?.changed((data as { url: string }).url)),
			socket.on("state.changed", (data) => pictures?.changed((data as { url: string }).url)),
			// a tile's words follow its canvas
			socket.on("canvas.changed", () => { if (home) setTimeout(captionTiles, 300); }),
			// an agent, a card or an app that sets this canvas's camera shows the person what it means
			// to; the person's own other screens keep their own views
			socket.on("workspace.changed", (data) => {
				const { workspace, caller } = data as { workspace: Workspace; caller?: { kind: string } };
				const handle = stage();
				const camera = home ? workspace.home?.camera : workspace.desktops?.[url]?.camera;
				if (!handle || !camera || !caller || caller.kind === "person") return;
				const now = handle.engine.camera();
				if (Math.abs(now.x - camera.x) > 0.5 || Math.abs(now.y - camera.y) > 0.5 || Math.abs(now.zoom - camera.zoom) > 0.0005) handle.engine.setCamera(camera);
			}),
		];
		const keys = (event: KeyboardEvent) => {
			if (!front()) return;
			const command = event.metaKey || event.ctrlKey;
			if (command && event.key.toLowerCase() === "k") { event.preventDefault(); setOverlay(overlay()?.kind === "launcher" ? null : { kind: "launcher" }); }
			else if (command && event.key.toLowerCase() === "f" && stage()) { event.preventDefault(); setOverlay({ kind: "find" }); }
			// the chat of the agent spoken to last, from anywhere on the canvas (3.5)
			else if ((command && event.key.toLowerCase() === "j") || (event.key === "/" && !command && !(event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]"))) { event.preventDefault(); talkTo(undefined, { toggle: true }); }
			else if (event.key === "Escape" && overlay()) setOverlay(null);
		};
		window.addEventListener("keydown", keys);
		return () => {
			stops.forEach((stop) => stop());
			window.removeEventListener("keydown", keys);
			props.onStage(null);
			setFrontStage(props.canvas, null);
		};
	});

	// the desktop in front says which stage is in front: what cards and apps read as the desk (D.16)
	createEffect(() => [front(), stage()] as const, ([isFront, handle]) => {
		if (isFront && handle) setFrontStage(props.canvas, handle);
	});

	// Home's tile captions follow the list of canvases: a canvas renamed, trashed or brought back
	// from the trash says so on its tile as soon as the list knows it
	createEffect(() => [home ? deck.canvases.map((canvas) => `${canvas.name}\n${canvas.title}\n${canvas.changed}`).join("\n") : "", stage()] as const, captionTiles);

	// a link to something on this canvas flies the camera to it, with a way back (3.2)
	createEffect(() => [flight(), stage()] as const, ([to, handle]) => {
		if (!to || !handle || to.canvas !== props.canvas) return;
		setBack(handle.engine.camera());
		handle.command("select", { ids: [to.item] });
		handle.command("zoom-selection");
		setFlight(null);
	});

	// ---- the clipboard: items travel as the editor's own JSON, so they paste on any canvas (3.2)

	/** True when the keys belong to the canvas: edit mode, nothing being typed, no words selected. */
	const canvasHasKeys = (event: Event) => front() && mode() === "edit" && stage() !== undefined && !overlay() && onTheCanvas(event, stage()!);
	const clipboard = useClipboard({ stage, hasKeys: canvasHasKeys, files: (files) => void insertFiles(files), notice: (text) => void notice(text) });
	const menuCopy = clipboard.copy;
	const menuPaste = clipboard.paste;

	/** A link let go over nothing: the launcher asks for its target, its label and how it shows (3.9). */
	// a side dot let go on nothing asks what to link to: an item of this canvas gets an arrow (the
	// link command makes one when no show is given), anything else a link (C.8)
	const chooseLinkTarget = (item: string) => setOverlay({ kind: "launcher", hint: "Choose a link target", link: { show: "chip" }, pick: (href, how) => {
		const here = href.startsWith(`#item/${props.canvas}/`);
		stage()?.command("link", here ? { item, href, ...(how?.label ? { label: how.label } : {}) } : { item, href, ...how });
	} });

	/** Puts files on the canvas, saved in assets/ under this canvas (3.2): a picture drawn; a file an app opens as that app opened on it, live on the canvas (a PDF in Preview, markdown in Documents, D.10); anything else as a link chip. */
	const insertFiles = async (files: FileList | File[] | null, at?: { x: number; y: number }) => {
		const handle = stage();
		if (!handle) return notice("The canvas is still starting: drop the files again in a moment");
		// several files stand side by side, in a row from the middle of the screen (or where they were dropped)
		const camera = handle.engine.camera();
		const start = at ?? { x: camera.x + window.innerWidth / 2 / camera.zoom - 160, y: camera.y + window.innerHeight / 2 / camera.zoom - 120 };
		let across = 0;
		// one too large for the deck is not sent, and a large one only when the person says so
		const list = await filesToSend(Array.from(files ?? []), askFirst, (words) => void notice(words));
		if (list.length === 0) return;
		// how far the files are, all of them as one: said only when there is something to wait for
		const whole = list.reduce((sum, file) => sum + file.size, 0);
		const stop = new AbortController();
		const words = (place: number) => (list.length === 1 ? `Uploading ${list[0]!.name}` : `Uploading ${place + 1} of ${list.length}: ${list[place]!.name}`);
		const told = whole > PART ? following(words(0), () => stop.abort()) : undefined;
		let before = 0;
		for (const [place, file] of list.entries()) {
			if (stop.signal.aborted) break;
			const url = await attempt(putFile((name, args) => call(name, args as never), file, props.canvas, (sent) => told?.tell((before + sent) / whole, words(place)), stop.signal));
			before += file.size;
			if (!url) continue;
			const point = { x: start.x + across, y: start.y };
			let width = 200;
			if (file.type.startsWith("image/")) {
				const size = await createImageBitmap(file).then((bitmap) => ({ width: bitmap.width, height: bitmap.height })).catch(() => ({ width: 320, height: 240 }));
				const scale = Math.min(1, 480 / size.width);
				width = Math.round(size.width * scale);
				handle.command("insert", { item: { type: "rectangle", name: file.name, x: point.x, y: point.y, width, height: Math.round(size.height * scale), fill: { type: "image", url, mode: "fill" } } });
			} else {
				const opener = ((await call("app.openers", { url }).catch(() => [])) as { app: string; chosen: boolean }[]).find((one) => one.chosen);
				if (opener) {
					// a page of a PDF, upright; a document a little wider than tall
					const size = /\.pdf$/i.test(file.name) ? { width: 560, height: 760 } : { width: 640, height: 560 };
					width = size.width;
					handle.command("insert", { item: { type: "browser", name: file.name, url: instanceUrl(opener.app, url), x: point.x, y: point.y, ...size } });
				} else handle.command("insert", { item: { type: "link", name: file.name, href: url, label: file.name, x: point.x, y: point.y } });
			}
			across += width + 40;
		}
		told?.end();
	};

	/** The card tool places a card or an app the person chooses (3.2, 7.2, 7.4). */
	const placeCard = () =>
		setOverlay({
			kind: "launcher",
			hint: "Place which card or app?",
			kinds: ["card", "app"],
			pick: (picked) => {
				const handle = stage();
				if (!handle) return;
				if (!/^#(card|app)\//.test(picked)) return notice("Choose a card or an app to place on the canvas");
				const camera = handle.engine.camera();
				const card = deck.cards.find((known) => known.url === picked);
				const size = { width: card?.size?.width ?? 480, height: card?.size?.height ?? 320 };
				handle.command("insert", { item: { type: picked.startsWith("#card/") ? "card" : "browser", url: picked, x: camera.x + (window.innerWidth / 2) / camera.zoom - size.width / 2, y: camera.y + (window.innerHeight / 2) / camera.zoom - size.height / 2, ...size } });
				setTool("select");
			},
		});

	const pickTool = (next: Tool) => (next === "card" ? placeCard() : setTool(next));
	// what leaves gets a moment to leave: the tools when edit mode ends, the find bar, the menu
	const tools = lingering(() => mode() === "edit" || null);
	const finding = lingering(() => overlay()?.kind === "find" || null);
	const menuAt = lingering(menu);
	return (
		<div class={["z-desktop", `z-desktop-${props.role}`, { "z-desktop-home": home, "z-desktop-edit": mode() === "edit" }]} inert={!front()} onContextMenu={(event) => { if (mode() === "edit" && !(event.target as Element).closest(".z-glass, .z-panel")) { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); } }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void insertFiles(event.dataTransfer?.files ?? null); }} onPointerDown={(event) => { if ((event.target as Element).closest(".z-stage")) setFrontWindow(null); }}>
			<Stage
				holder={coreHolder}
				canvas={props.canvas}
				mode={mode()}
				tool={tool()}
				front={front()}
				asleep={!props.awake}
				follow={props.follow}
				{...(startCamera ? { camera: { ...startCamera } } : {})}
				onReady={(handle) => { setStage(handle); props.onStage(handle); }}
				onMode={keepMode}
				onTool={pickTool}
				onCamera={keepCamera}
				onLinkTarget={chooseLinkTarget}
				onHosts={() => { captionTiles(); pictures?.look(); props.onHosts?.(); }}
				windowed={(url) => windowsInFront().some((window) => window.url === url)}
			/>
			{/* what floats over the canvas is there only for the desktop in front; the stage, once ready, stays */}
			<Show when={home ? stage() : undefined}>{(handle) => <Show when={front()}><HomeLayer stage={handle()} mode={mode()} /></Show>}</Show>
			<Show when={front()}><TopBar canvas={props.canvas} mode={mode()} onMode={keepMode} /></Show>
			<Show when={front() && tools.value()}>
				<Tools tool={tool()} leaving={tools.leaving()} onTool={pickTool} onInsert={() => picker?.click()} />
			</Show>
			<input ref={picker} type="file" multiple hidden onChange={(event) => { void insertFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
			<Show when={stage()}>
				{(handle) => (
					<Show when={front()}>
						<Show when={mode() === "edit"} fallback={<HostBar stage={handle()} />}><ItemBar stage={handle()} onCopy={() => menuCopy(false)} /><ArrowBar stage={handle()} /></Show>
						<div class="z-corner">
							<Zoom stage={handle()} back={back() ? () => { handle().engine.setCamera(back()!); setBack(null); } : undefined} />
							<Show when={home}>
								<button class="z-glass z-bar z-home-new" onClick={() => void newCanvas()}><Icon icon={Plus} /> New canvas</button>
							</Show>
						</div>
						<Show when={finding.value()}><Find stage={handle()} leaving={finding.leaving()} onClose={() => setOverlay(null)} /></Show>
						<Show when={menuAt.value()}>{(at) => <ItemMenu stage={handle()} at={at()} leaving={menuAt.leaving()} onClose={() => setMenu(null)} onCopy={menuCopy} onPaste={menuPaste} />}</Show>
					</Show>
				)}
			</Show>
			<Show when={home && front() && deck.canvases.length === 0}>
				<div class="z-stage-hint"><strong>No canvases yet</strong><span>A canvas is a desktop of its own: drawings, cards, apps and notes. Make the first one, or double press anywhere here.</span><button class="z-button z-button-primary" onClick={() => void newCanvas("My first canvas")}>Make a canvas</button></div>
			</Show>
		</div>
	);
}
