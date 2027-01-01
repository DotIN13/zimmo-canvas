// The engine in the page: `createEngine` (face.ts) for one open canvas.
//
// The engine is Rust (crates/zimmo-engine), built to wasm by `npm run wasm`. It runs as two
// halves of one module: `Engine` on the page, which owns the canvas's document, takes every
// gesture and draws every frame; and `TilePainter` in a worker (tiles.worker.ts), which paints the
// canvas as tiles off the page's thread. This file loads the wasm once for the page (backend.ts
// chooses WebGPU or WebGL 2), starts the worker, and joins the two into the one `Engine` the shell
// uses: every call goes straight to the wasm class, and what the two halves have to tell each
// other is carried across after it.
//
// The shell calls `frame(now)` once per animation frame, with the time `requestAnimationFrame`
// gives. When something to draw arrives while the shell is at rest (a tile from the worker), the
// engine asks for one frame of its own.

import { loadEngine } from "./backend.ts";
import { loadScriptFont } from "./fonts.ts";
import type { Camera, CreateEngine, Engine, EngineEvent, FrameOut, HostInfo, InputEvent, Match, Mode, Point, PortalOutline, PortalPlace, Presence, ReadingNode, TextLines, Tool } from "./face.ts";
import type { FromWorker, ToWorker } from "./notes.ts";
import { drawSvg } from "./svg.ts";

export const createEngine: CreateEngine = async (canvas, fonts, theme, snapshot, parts, files) => {
	const { module, name, compiled, lowMemory } = await loadEngine();

	/** Sizes both canvas elements in device pixels; true when that changed them. */
	const sizeCanvases = (width: number, height: number, pixelRatio: number): boolean => {
		const pixels = { width: Math.max(1, Math.round(width * pixelRatio)), height: Math.max(1, Math.round(height * pixelRatio)) };
		let changed = false;
		for (const element of [parts.drawing, parts.overlays]) {
			if (element.width === pixels.width && element.height === pixels.height) continue;
			element.width = pixels.width;
			element.height = pixels.height;
			changed = true;
		}
		return changed;
	};
	/**
	 * Gives back the pictures the browser keeps of both canvas elements: some 190 MB on a large
	 * screen. Made smaller or hidden, a canvas still keeps them until it is next drawn, and one taken
	 * off the page until its garbage is collected; letting go of its context gives them back at once.
	 * The engine sets the context up again when it next sizes the canvas.
	 */
	const dropPictures = () => {
		for (const element of [parts.drawing, parts.overlays]) {
			(element.getContext("webgpu") as { unconfigure(): void } | null)?.unconfigure();
			element.width = element.height = 1;
		}
	};
	const first = { width: parts.drawing.clientWidth || 1, height: parts.drawing.clientHeight || 1, pixelRatio: globalThis.devicePixelRatio || 1 };
	sizeCanvases(first.width, first.height, first.pixelRatio);

	const inner = new module.Engine(canvas, fonts, theme, snapshot);
	try {
		inner.setDevices(await module.openPage(parts.drawing, parts.overlays, parts.drawing.width, parts.drawing.height, name, lowMemory));
	} catch (error) {
		inner.free();
		throw error;
	}
	inner.resize(first.width, first.height, first.pixelRatio);

	const worker = new Worker(new URL("./tiles.worker.ts", import.meta.url), { type: "module", name: `tiles ${canvas}` });
	const post = (message: ToWorker) => worker.postMessage(message);
	post({ type: "start", canvas, dark: theme === "dark", backend: name, module: compiled, fonts, lowMemory, ...(files ? { files } : {}) });

	let freed = false;
	/** A reason the engine cannot go on, said to the shell with the next events. */
	let lost: string | undefined;
	/** Pictures asked of the worker and not yet answered. */
	const pictures = new Map<number, { resolve: (bitmap: ImageBitmap) => void; reject: (error: Error) => void }>();
	let nextPicture = 1;

	/** The scripts whose font file is being fetched, or could not be: none is fetched twice. */
	const fetchingFonts = new Set<string>();
	/** Fetches the font file for each script the canvas's words call for and the engine has no font for, and hands it to both halves. */
	const fetchFonts = () => {
		for (const script of inner.wantedFonts()) {
			if (fetchingFonts.has(script)) continue;
			fetchingFonts.add(script);
			loadScriptFont(script).then(
				(bytes) => {
					if (freed) return;
					// the worker's copy first: handing bytes to the wasm copies them, posting them does too
					post({ type: "font", script, bytes });
					inner.addFont(script, bytes);
					fetchingFonts.delete(script);
					wake();
				},
				(error: unknown) => console.warn(`engine: ${String((error as Error)?.message ?? error)}`),
			);
		}
	};

	/** Hands the worker the engine's notes since the last time, and sees to the fonts new words call for. */
	const tell = () => {
		const notes = inner.takeNotes();
		if (notes) post({ type: "notes", notes });
		fetchFonts();
	};
	/** After a call that may have changed something: the worker is told once the call has returned. */
	let telling = false;
	const tellSoon = () => {
		if (telling) return;
		telling = true;
		queueMicrotask(() => {
			telling = false;
			if (!freed) tell();
		});
	};

	/** One frame of the engine's own, for what arrived while the shell was at rest. */
	let waking = 0;
	/** Out of sight: nothing is drawn, and the canvas elements are one pixel large. */
	let asleep = false;
	/** The window's size, which the canvas elements have again when it wakes. */
	let size = first;
	/** When the shell last asked for a frame. */
	let framed = -Infinity;
	/** What the last of those frames said. */
	let drawn: FrameOut = { drew: false, moving: false, hosts: 0, whole: false };
	const wake = () => {
		if (waking || freed || asleep) return;
		waking = requestAnimationFrame((now) => {
			waking = 0;
			// the shell is drawing its own frames: what came is in its next one. Two in one would move an
			// edge pan twice, the second time after the cards were placed
			if (freed || asleep || now - framed < 100) return;
			inner.frame(now);
			tell();
		});
	};

	worker.onmessage = (event: MessageEvent<FromWorker>) => {
		if (freed) return;
		const message = event.data;
		switch (message.type) {
			case "tiles":
				for (const tile of message.tiles) inner.putTile(tile.scale, tile.x, tile.y, tile.bitmap);
				wake();
				break;
			case "said":
				inner.painterSaid(message.notes);
				wake();
				break;
			case "resend":
				inner.painterSaid('[{"type":"resend"}]');
				tell();
				break;
			case "image":
				inner.putImage(message.url, message.bitmap, message.width, message.height);
				wake();
				break;
			case "gone":
				for (const url of message.urls) inner.dropImage(url);
				break;
			case "icon":
				inner.putIcon(message.key, message.paths);
				wake();
				break;
			case "svg":
				// drawn here and sent back; the worker then hands it to both halves as any picture
				void drawSvg(message.text).then(
					(bitmap) => (freed ? bitmap.close() : worker.postMessage({ type: "svg", url: message.url, bitmap } satisfies ToWorker, [bitmap])),
					() => !freed && post({ type: "svg", url: message.url, bitmap: null }),
				);
				break;
			case "picture": {
				const asked = pictures.get(message.id);
				pictures.delete(message.id);
				if (message.bitmap) asked?.resolve(message.bitmap);
				else asked?.reject(new Error("The engine has nothing to picture for that URL on this canvas"));
				break;
			}
			case "lost":
				lost = message.reason;
				break;
		}
	};
	worker.onerror = (event) => {
		lost = event.message || "The worker that paints the canvas stopped";
	};

	// In idle time before the first gesture: what a zoom or a drag would otherwise make when it needs it.
	const idle = globalThis.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 200));
	let warmed = false;
	const warm = () => {
		if (freed || asleep || warmed) return;
		warmed = true;
		inner.warm();
	};
	idle(warm);

	// The space bar makes the pointer a hand while it is held. A window that loses focus never hears
	// the key let go, so the engine is told it was: otherwise the pointer stays a hand.
	let spaceHeld = false;
	const onBlur = () => {
		if (!spaceHeld || freed) return;
		spaceHeld = false;
		inner.input({ type: "keyup", key: " ", code: "Space", shift: false, alt: false, meta: false, ctrl: false });
		tellSoon();
	};
	globalThis.addEventListener("blur", onBlur);

	const live: Engine = {
		apply(update) {
			inner.apply(update);
			tellSoon();
		},
		takeChanges: () => inner.takeChanges() ?? null,
		input(event: InputEvent) {
			if (event.type === "keydown" && event.code === "Space") spaceHeld = true;
			if (event.type === "keyup" && event.code === "Space") spaceHeld = false;
			const taken = inner.input(event);
			tellSoon();
			return taken;
		},
		frame(now) {
			if (asleep) return drawn;
			framed = now;
			drawn = inner.frame(now) as FrameOut;
			tell();
			return drawn;
		},
		events() {
			const events = inner.events() as EngineEvent[];
			if (lost !== undefined) {
				events.push({ lost });
				lost = undefined;
			}
			return events;
		},
		hosts: () => inner.hosts(),
		setCamera(camera: Camera) {
			inner.setCamera(camera);
		},
		camera: () => inner.camera() as Camera,
		setMode(mode: Mode) {
			inner.setMode(mode);
			tellSoon();
		},
		setText(id, text) {
			inner.setText(id, text);
			tellSoon();
		},
		textAt: (x, y) => inner.textAt(x, y) ?? null,
		textLines: (item) => inner.textLines(item) as TextLines,
		textBetween: (startPoint: Point, endPoint: Point) => inner.textBetween(startPoint, endPoint),
		textRange: (item, offset, length) => inner.textRange(item, offset, length),
		find: (query) => inner.find(query) as Match[],
		readingCopy: () => inner.readingCopy() as ReadingNode[],
		picture(url, width, height) {
			if (freed) return Promise.reject(new Error("The engine was freed"));
			// the worker pictures the canvas as it is now: it hears of every change first
			tell();
			const id = nextPicture++;
			return new Promise<ImageBitmap>((resolve, reject) => {
				pictures.set(id, { resolve, reject });
				post({ type: "picture", id, url, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) });
			});
		},
		resize(width, height, pixelRatio) {
			size = { width, height, pixelRatio };
			if (!asleep) sizeCanvases(width, height, pixelRatio);
			inner.resize(width, height, pixelRatio);
		},
		setTheme(next) {
			inner.setTheme(next);
			tellSoon();
		},
		setTool(tool: Tool) {
			inner.setTool(tool);
			tellSoon();
		},
		command(commandName, args) {
			try {
				return inner.command(commandName, args);
			} finally {
				tellSoon();
			}
		},
		hostInfo: () => inner.hostInfo() as HostInfo[],
		setPicture(url, picture) {
			inner.setPicture(url, picture ?? undefined);
		},
		releasePicture(url) {
			inner.releasePicture(url);
		},
		sleep(next) {
			if (next === asleep) return;
			asleep = next;
			if (next) {
				inner.sleep();
				dropPictures();
				tell();
				return;
			}
			sizeCanvases(size.width, size.height, size.pixelRatio);
			inner.wake();
			live.frame(performance.now());
			idle(warm);
		},
		setCaption(url, caption) {
			inner.setCaption(url, caption);
			tellSoon();
		},
		setOutline(url, outline) {
			// drawn by the page's half itself, every frame: the worker has nothing to hear
			inner.setOutline(url, outline);
		},
		outlineOf: (canvas, pen) => inner.outlineOf(canvas, pen) as PortalOutline,
		portalPlace: (url) => (inner.portalPlace(url) as PortalPlace | null) ?? null,
		setZoomRange(min, max) {
			inner.setZoomRange(min, max);
		},
		setPresence(presence: Presence[]) {
			inner.setPresence(presence);
			// an agent's name may be in a script the engine has no font for yet
			tellSoon();
		},
		setBroken(hrefs) {
			inner.setBroken(hrefs);
			tellSoon();
		},
		showMatch(index) {
			inner.showMatch(index);
		},
		setCaller(caller) {
			inner.setCaller(caller);
		},
		free() {
			if (freed) return;
			freed = true;
			if (waking) cancelAnimationFrame(waking);
			globalThis.removeEventListener("blur", onBlur);
			worker.terminate();
			for (const asked of pictures.values()) asked.reject(new Error("The engine was freed"));
			pictures.clear();
			inner.free();
			dropPictures();
		},
	};
	// A page taking a canvas down may still have a call on its way (a picture that just arrived, a
	// frame already asked for). A freed engine answers such a call with nothing and does nothing,
	// where the wasm would throw.
	const still: Engine = {
		apply() {},
		takeChanges: () => null,
		input: () => false,
		frame: () => ({ drew: false, moving: false, hosts: 0, whole: false }),
		events: () => [],
		hosts: () => new Float32Array(0),
		setCamera() {},
		camera: () => ({ x: 0, y: 0, zoom: 1 }),
		setMode() {},
		setText() {},
		textAt: () => null,
		textLines: () => ({ matrix: [1, 0, 0, 1, 0, 0], font: "", lines: [] }),
		textBetween: () => [],
		textRange: () => "",
		find: () => [],
		readingCopy: () => [],
		picture: () => Promise.reject(new Error("The engine was freed")),
		resize() {},
		setTheme() {},
		setTool() {},
		command: () => "null",
		hostInfo: () => [],
		setPicture() {},
		releasePicture() {},
		sleep() {},
		setCaption() {},
		setOutline() {},
		outlineOf: () => ({ window: { x: -800, y: -500, width: 1600, height: 1000 }, boxes: [] }),
		portalPlace: () => null,
		setZoomRange() {},
		setPresence() {},
		setBroken() {},
		showMatch() {},
		setCaller() {},
		free() {},
	};
	const engine = {} as Record<string, unknown>;
	for (const name of Object.keys(live) as (keyof Engine)[]) {
		engine[name] = (...args: unknown[]) => ((freed ? still[name] : live[name]) as (...args: unknown[]) => unknown)(...args);
	}
	return engine as unknown as Engine;
};
