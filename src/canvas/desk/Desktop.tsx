// A desktop (spec 3.1, 3.2, 4): one canvas edge to edge with everything that floats over it. Home
// is a desktop too (3.16): a canvas whose items are the person's canvases, so the same pan and
// zoom moves around it, and pressing a tile goes in.
//
// More than one desktop can be on the page (C.7, Journey.tsx): the one in front takes the person's
// hands and shows its controls; one started unseen, or kept after it was left, only draws or sleeps.

import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { Plus } from "lucide";
import { instanceUrl } from "../../bridge/bridge.ts";
import { flight, newCanvas, overlay, setFlight, setOverlay } from "../core/actions.ts";
import { HOME, attempt, call, canvasUrl, deck, notice, setDeck, socket, type Workspace } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { lingering } from "../core/motion.ts";
import { Find } from "../chrome/Find.tsx";
import { Tools, TopBar, Zoom } from "../chrome/Chrome.tsx";
import { ItemBar } from "../chrome/ItemBar.tsx";
import { ArrowBar } from "../chrome/ArrowBar.tsx";
import { ItemMenu, type MenuAt } from "../chrome/ItemMenu.tsx";
import { HomeLayer } from "./Home.tsx";
import type { Camera, Mode, Tool } from "../stage/face.ts";
import { Stage, type StageHandle } from "../stage/Stage.tsx";
import type { Role } from "./journey.ts";
import { Composer } from "../talk/Composer.tsx";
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

	// ---- pictures: Home's tiles, and each card's for while its page element is not shown (C.2, C.3)

	/** Home's tiles: each canvas's title, when it changed and by whom, and its picture (3.16). */
	const showPictures = async (handle: StageHandle, only?: string) => {
		if (!handle.alive()) return;
		for (const host of handle.engine.hostInfo()) {
			if (host.kind === "app" || (only && host.url !== only)) continue;
			if (host.kind === "portal") {
				const known = deck.canvases.find((canvas) => canvasUrl(canvas.name) === host.url);
				if (!handle.alive()) return;
				handle.engine.setCaption(host.url, known ? { title: known.title, detail: changedWords(known) } : { title: "A canvas that is gone", detail: "Its tile can be removed" });
				// a tile is drawn as coloured boxes from its canvas's outline, never as a picture (C.7)
				continue;
			}
			const got = await call("picture.get", { url: host.url, width: 512, theme: deck.theme }).catch(() => undefined);
			if (!got?.url) continue;
			try {
				const bitmap = await createImageBitmap(await (await fetch(got.url)).blob());
				if (!handle.alive()) return;
				handle.engine.setPicture(host.url, bitmap);
			} catch {
				// the tile keeps its title until a picture arrives
			}
		}
	};

	onSettled(() => {
		const stops = [
			socket.on("picture.changed", (data) => { const changed = data as { url: string }; const handle = stage(); if (handle) void showPictures(handle, changed.url); }),
			// a tile's words and picture follow its canvas
			socket.on("canvas.changed", (data) => { const handle = stage(); if (home && handle) setTimeout(() => void showPictures(handle, canvasUrl((data as { canvas: string }).canvas)), 300); }),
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
			else if (event.key === "Escape" && overlay()) setOverlay(null);
		};
		window.addEventListener("keydown", keys);
		return () => {
			stops.forEach((stop) => stop());
			window.removeEventListener("keydown", keys);
			props.onStage(null);
		};
	});

	// Home's tile captions follow the list of canvases: a canvas renamed, trashed or brought back
	// from the trash says so on its tile as soon as the list knows it
	createEffect(() => [home ? deck.canvases.map((canvas) => `${canvas.name}\n${canvas.title}\n${canvas.changed}`).join("\n") : "", stage()] as const, ([, handle]) => {
		if (!home || !handle?.alive()) return;
		for (const host of handle.engine.hostInfo()) {
			if (host.kind !== "portal") continue;
			const known = deck.canvases.find((canvas) => canvasUrl(canvas.name) === host.url);
			handle.engine.setCaption(host.url, known ? { title: known.title, detail: changedWords(known) } : { title: "A canvas that is gone", detail: "Its tile can be removed" });
		}
	});

	// a link to something on this canvas flies the camera to it, with a way back (3.2)
	createEffect(() => [flight(), stage()] as const, ([to, handle]) => {
		if (!to || !handle || to.canvas !== props.canvas) return;
		setBack(handle.engine.camera());
		handle.command("select", { ids: [to.item] });
		handle.command("zoom-selection");
		setFlight(null);
	});

	// ---- the clipboard: items travel as the editor's own JSON, so they paste on any canvas (3.2)

	const ITEMS = "application/x-zimmo-items";
	/** True when the keys belong to the canvas: edit mode, nothing being typed, no words selected. */
	const canvasHasKeys = (event: Event) => {
		const target = event.target as Element | null;
		return front() && mode() === "edit" && stage() !== undefined && !overlay() && !target?.closest?.("input, textarea, select, [contenteditable], .zimmo-host, .z-window") && !stage()!.world.holdsFocus();
	};
	const copyItems = (event: ClipboardEvent, cut: boolean) => {
		if (!canvasHasKeys(event) || stage()!.selection().length === 0) return;
		const copied = stage()!.command(cut ? "cut" : "copy");
		if (!copied) return;
		event.clipboardData?.setData(ITEMS, JSON.stringify(copied));
		event.clipboardData?.setData("text/plain", JSON.stringify((copied as { items?: unknown }).items ?? [], null, "\t"));
		event.preventDefault();
	};
	const pasteFrom = (data: DataTransfer | null) => {
		const handle = stage();
		if (!handle || !data) return;
		const items = data.getData(ITEMS);
		if (items) return void handle.command("paste", JSON.parse(items));
		if (data.files.length > 0) return void insertFiles(data.files);
		const words = data.getData("text/plain").trim();
		if (!words) return;
		const camera = handle.engine.camera();
		handle.command("insert", { item: { type: "text", content: words, fontFamily: "Inter", fontSize: 16, lineHeight: 1.4, ...(words.length > 60 ? { textGrowth: "fixed-width", width: 360 } : {}) }, x: camera.x + window.innerWidth / 2 / camera.zoom, y: camera.y + window.innerHeight / 2 / camera.zoom });
	};
	onSettled(() => {
		const copy = (event: ClipboardEvent) => copyItems(event, false);
		const cut = (event: ClipboardEvent) => copyItems(event, true);
		const paste = (event: ClipboardEvent) => { if (canvasHasKeys(event)) { event.preventDefault(); pasteFrom(event.clipboardData); } };
		document.addEventListener("copy", copy);
		document.addEventListener("cut", cut);
		document.addEventListener("paste", paste);
		return () => { document.removeEventListener("copy", copy); document.removeEventListener("cut", cut); document.removeEventListener("paste", paste); };
	});
	/** The menu's Copy, Cut and Paste: the same clipboard, asked for by the page instead of by a key. */
	const menuCopy = (cut: boolean) => {
		const copied = stage()?.command(cut ? "cut" : "copy");
		if (copied) void navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([`${ITEMS}\n${JSON.stringify(copied)}`], { type: "text/plain" }) })]).catch(() => notice("The browser did not let the page write to the clipboard"));
	};
	const menuPaste = () =>
		void navigator.clipboard.readText().then(
			(text) => (text.startsWith(`${ITEMS}\n`) ? stage()?.command("paste", JSON.parse(text.slice(ITEMS.length + 1))) : text.trim() && pasteFrom(wordsAsData(text))),
			() => notice("The browser did not let the page read the clipboard. Paste with the keys instead."),
		);
	const wordsAsData = (text: string) => { const data = new DataTransfer(); data.setData("text/plain", text); return data; };

	/** A link let go over nothing: the launcher asks for its target, its label and how it shows (3.9). */
	// a side dot let go on nothing asks what to link to: an item of this canvas gets an arrow (the
	// link command makes one when no show is given), anything else a link (C.8)
	const chooseLinkTarget = (item: string) => setOverlay({ kind: "launcher", hint: "Link to what?", link: { show: "chip" }, pick: (href, how) => {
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
		for (const file of Array.from(files ?? [])) {
			const bytes = new Uint8Array(await file.arrayBuffer());
			let binary = "";
			for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			const saved = await attempt(call("asset.put", { project: props.canvas, name: file.name, base64: btoa(binary) }));
			if (!saved?.url) continue;
			const point = { x: start.x + across, y: start.y };
			let width = 200;
			if (file.type.startsWith("image/")) {
				const size = await createImageBitmap(file).then((bitmap) => ({ width: bitmap.width, height: bitmap.height })).catch(() => ({ width: 320, height: 240 }));
				const scale = Math.min(1, 480 / size.width);
				width = Math.round(size.width * scale);
				handle.command("insert", { item: { type: "rectangle", name: file.name, x: point.x, y: point.y, width, height: Math.round(size.height * scale), fill: { type: "image", url: saved.url, mode: "fill" } } });
			} else {
				const opener = ((await call("app.openers", { url: saved.url }).catch(() => [])) as { app: string; chosen: boolean }[]).find((one) => one.chosen);
				if (opener) {
					// a page of a PDF, upright; a document a little wider than tall
					const size = /\.pdf$/i.test(file.name) ? { width: 560, height: 760 } : { width: 640, height: 560 };
					width = size.width;
					handle.command("insert", { item: { type: "browser", name: file.name, url: instanceUrl(opener.app, saved.url), x: point.x, y: point.y, ...size } });
				} else handle.command("insert", { item: { type: "link", name: file.name, href: saved.url, label: file.name, x: point.x, y: point.y } });
			}
			across += width + 40;
		}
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
				canvas={props.canvas}
				mode={mode()}
				tool={tool()}
				front={front()}
				asleep={!props.awake}
				follow={props.follow}
				{...(startCamera ? { camera: { ...startCamera } } : {})}
				onReady={(handle) => { setStage(handle); props.onStage(handle); void showPictures(handle); }}
				onMode={keepMode}
				onTool={pickTool}
				onCamera={keepCamera}
				onLinkTarget={chooseLinkTarget}
				onHosts={() => { const handle = stage(); if (handle) void showPictures(handle); props.onHosts?.(); }}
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
						<Show when={finding.value()}><Find stage={handle()} leaving={finding.leaving()} /></Show>
						<Show when={menuAt.value()}>{(at) => <ItemMenu stage={handle()} at={at()} leaving={menuAt.leaving()} onClose={() => setMenu(null)} onCopy={menuCopy} onPaste={menuPaste} />}</Show>
					</Show>
				)}
			</Show>
			<Show when={home && front() && deck.canvases.length === 0}>
				<div class="z-stage-hint"><strong>No canvases yet</strong><span>A canvas is a desktop of its own: drawings, cards, apps and notes. Make the first one, or double press anywhere here.</span><button class="z-button z-button-primary" onClick={() => void newCanvas("My first canvas")}>Make a canvas</button></div>
			</Show>
			<Show when={front()}><Composer canvas={props.canvas} stage={stage()} /></Show>
		</div>
	);
}
