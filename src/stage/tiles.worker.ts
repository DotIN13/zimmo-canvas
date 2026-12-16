// The render worker: the engine's other half (`TilePainter`, in the same wasm), holding the same
// canvas as the page by the page's notes and painting it as tiles on its own device, off the
// page's thread (spec 6). It shows nothing itself: each tile goes to the page as a picture, and
// the page lays them down in its own frame, so the drawing and the cards over it cannot drift.
//
// It also fetches and decodes the pictures image fills name, so no image is decoded on the page's
// thread; finds the paths of the icons a canvas has (icons.ts); and paints the pictures of a canvas
// or an item that `Engine.picture` asks for (C.3).

import { addressOf } from "./addresses.ts";
import { start, type EngineModule } from "./backend.ts";
import { iconPaths } from "./icons.ts";
import type { FromWorker, ToWorker } from "./notes.ts";
import { smaller } from "./sizes.ts";
import { isSvg } from "./svg.ts";

type Painter = InstanceType<EngineModule["TilePainter"]>;

interface Scope {
	postMessage(message: FromWorker, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
}
const scope = self as unknown as Scope;

let painter: Painter | undefined;
/** The canvas's name, which a relative address in it is read against. */
let canvasName = "";
/** Where pictures named by a path beside the canvas are fetched from, when that is not the deck's own address. */
let filesBase: string | undefined;
/** Messages that came before the engine was up. */
const early: Exclude<ToWorker, { type: "start" }>[] = [];
let painting = false;
/** When the page last sent notes: while they keep coming (a gesture), tiles are painted one at a time. */
let notedAt = -Infinity;
/** Image fills' pictures to fetch, each with the longer side to keep of it in pixels: the newest size asked for, whatever was asked before. */
const toFetch = new Map<string, number>();
/** The ones being fetched now. A decoded screenshot is some 16 MB before it is made smaller, so only a few are held at once. */
const fetching = new Set<string>();
const MOST_FETCHES = 4;
/** The size each SVG given to the page to draw is wanted at. */
const svgSizes = new Map<string, number>();

/** Tiles painted in one turn: one while the page is busy sending notes, so each is painted for the newest camera; then a dozen. */
const BUSY_MS = 400;
const batch = () => (performance.now() - notedAt < BUSY_MS ? 1 : 12);

/**
 * Come back to paint once the messages that came meanwhile are taken: a camera that came while a
 * tile was painted is what the next tile is painted for. A message to itself, not a timer, which
 * the browser holds back 4 ms once timers nest.
 */
const next = new MessageChannel();
next.port1.onmessage = () => paint();
const paintNext = () => next.port2.postMessage(0);

scope.onmessage = (event) => {
	const message = event.data;
	if (message.type === "start") {
		void begin(message);
		return;
	}
	if (!painter) {
		early.push(message);
		return;
	}
	take(message);
};

async function begin(message: Extract<ToWorker, { type: "start" }>): Promise<void> {
	try {
		const module = await start(message.backend, message.module);
		const made = new module.TilePainter(message.canvas, message.dark);
		made.setDevice(await module.openWorker(new OffscreenCanvas(1, 1), message.backend, message.lowMemory));
		for (const font of message.fonts) made.addFont(font);
		canvasName = message.canvas;
		filesBase = message.files;
		painter = made;
		made.warm();
		for (const waiting of early.splice(0)) take(waiting);
	} catch (error) {
		scope.postMessage({ type: "lost", reason: String((error as Error)?.message ?? error) });
	}
}

function take(message: Exclude<ToWorker, { type: "start" }>): void {
	if (!painter) return;
	if (message.type === "notes") {
		notedAt = performance.now();
		// out of step: the page sends the whole document, and this worker goes on from that
		if (!painter.take(message.notes)) scope.postMessage({ type: "resend" });
		paintNext();
		return;
	}
	if (message.type === "font") {
		// everything is laid out and painted again with it, at the next paint
		painter.addScriptFont(message.script, message.bytes);
		paintNext();
		return;
	}
	if (message.type === "svg") {
		if (message.bitmap) void hold(message.url, message.bitmap, svgSizes.get(message.url) ?? Infinity);
		svgSizes.delete(message.url);
		return;
	}
	void picture(message);
}

/** Paints what the window needs, a few tiles at a time, and comes back for more once the page's newer notes are taken. */
function paint(): void {
	if (painting || !painter) return;
	painting = true;
	try {
		if (painter.lost()) {
			scope.postMessage({ type: "lost", reason: "The worker's graphics device went away" });
			return;
		}
		const tiles = painter.paint(batch()) as unknown as { scale: number; x: number; y: number; bitmap: ImageBitmap }[];
		if (tiles.length) scope.postMessage({ type: "tiles", tiles }, tiles.map((tile) => tile.bitmap));
		const said = painter.said();
		if (said) scope.postMessage({ type: "said", notes: said });
		for (const asked of painter.wanted()) {
			const space = asked.indexOf(" ");
			toFetch.set(asked.slice(space + 1), Number(asked.slice(0, space)));
		}
		fetchNext();
		const gone = painter.letGo();
		if (gone.length) scope.postMessage({ type: "gone", urls: gone });
		for (const key of painter.wantedIcons()) void findIcon(key);
		if (tiles.length) paintNext();
	} catch (error) {
		scope.postMessage({ type: "lost", reason: String((error as Error)?.message ?? error) });
	} finally {
		painting = false;
	}
}

/** Looks an icon up in the icon file (fetched the first time a canvas has an icon) and hands its paths to both halves of the engine. */
async function findIcon(key: string): Promise<void> {
	// an icon that cannot be found is handed no paths: the engine draws nothing for it and stops asking
	const paths = await iconPaths(key).catch(() => []);
	if (!painter) return;
	painter.putIcon(key, paths);
	scope.postMessage({ type: "icon", key, paths });
	paintNext();
}

/** Starts on the pictures waiting to be fetched, a few at a time, and never the same one twice at once. */
function fetchNext(): void {
	for (const [url, longer] of toFetch) {
		if (fetching.size >= MOST_FETCHES) return;
		if (fetching.has(url)) continue;
		toFetch.delete(url);
		fetching.add(url);
		void fetchImage(url, longer).finally(() => {
			fetching.delete(url);
			fetchNext();
		});
	}
}

/** Fetches and decodes one picture here, off the page's thread, and hands it to both halves of the engine. */
async function fetchImage(url: string, longer: number): Promise<void> {
	try {
		const response = await fetch(addressOf(url, canvasName, filesBase));
		if (!response.ok) return;
		const blob = await response.blob();
		// an SVG cannot be decoded here: the page draws it and sends it back (svg.ts)
		if (isSvg(blob.type, url, await blob.slice(0, 512).text())) {
			svgSizes.set(url, longer);
			scope.postMessage({ type: "svg", url, text: await blob.text() });
			return;
		}
		await hold(url, await createImageBitmap(blob, { premultiplyAlpha: "premultiply" }), longer);
	} catch {
		// a picture that cannot be fetched or decoded is left undrawn; the fill's other layers still show
	}
}

/** A decoded picture, made as small as it is wanted: to this worker's painter, then to the page's engine, and the tiles that show it are painted again. */
async function hold(url: string, whole: ImageBitmap, longer: number): Promise<void> {
	const { width, height } = whole;
	const bitmap = await smaller(whole, longer);
	if (!painter) return bitmap.close();
	painter.putImage(url, bitmap, width, height);
	scope.postMessage({ type: "image", url, bitmap, width, height }, [bitmap]);
	paintNext();
}

/** A picture of the canvas or of one item: painted as tiles, laid side by side on a 2D canvas, and sent as one picture. */
async function picture(message: Extract<ToWorker, { type: "picture" }>): Promise<void> {
	const none = () => scope.postMessage({ type: "picture", id: message.id, bitmap: null });
	if (!painter) return none();
	try {
		const painted = painter.picture(message.url, message.width, message.height) as { width: number; height: number; tile: number; tiles: { column: number; row: number; bitmap: ImageBitmap }[] } | null;
		if (!painted) return none();
		const whole = new OffscreenCanvas(painted.width, painted.height);
		const context = whole.getContext("2d");
		if (!context) return none();
		for (const tile of painted.tiles) {
			context.drawImage(tile.bitmap, tile.column * painted.tile, tile.row * painted.tile);
			tile.bitmap.close();
		}
		const bitmap = whole.transferToImageBitmap();
		scope.postMessage({ type: "picture", id: message.id, bitmap }, [bitmap]);
	} catch {
		none();
	}
}
