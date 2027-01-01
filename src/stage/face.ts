// The engine as the shell sees it: the spec's C.1, "The engine boundary", written as TypeScript.
// The engine is Rust (crates/zimmo-engine) built to wasm; `web` is its face in the page and exports
// the class declared here, one per open canvas. The shell uses only what is in this file.
//
// What the spec says of it:
// - One frame() call per animation frame; input goes in as it arrives.
// - Host placements are read from shared memory every frame without copying.
// - Text is measured and shaped inside the engine from the fonts it was given; the shell never measures.
// - The engine draws its own overlays; the shell only reads the settled selection.
// - Browse mode: input goes to links, cards and the real text made on demand (C.6); the engine draws
//   no text selection of its own. Edit mode: to hover, selection and tools. Hover and selection
//   outlines are square, 1 px and 1.5 px, in the accent colour.
//
// Members marked "addition" are not in C.1: the spec is silent on them and the editor needs them.

/** Where a canvas is looked at from: the canvas point at the screen's top-left corner, and screen pixels per canvas unit. */
export interface Camera {
	x: number;
	y: number;
	zoom: number;
}

export interface Point {
	x: number;
	y: number;
}

/** A box in canvas units. */
export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

export type Mode = "browse" | "edit";

/** The tools of edit mode (spec 3.2). */
export type Tool = "select" | "hand" | "frame" | "text" | "note" | "rectangle" | "ellipse" | "arrow" | "link" | "card";

/** A press, a move, a release, a wheel step or a key, in screen pixels from the canvas's top-left corner. */
export type InputEvent =
	| { type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel"; pointer: number; x: number; y: number; button: number; clicks: number; shift: boolean; alt: boolean; meta: boolean; ctrl: boolean; touch: boolean }
	| { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number; ctrl: boolean; meta: boolean; pinch: boolean }
	| { type: "keydown" | "keyup"; key: string; code: string; shift: boolean; alt: boolean; meta: boolean; ctrl: boolean }
	/** The pointer inside a card or an app, which has it in both modes: where it is, and whether it was pressed there (C.8). */
	| { type: "hostPointer"; x: number; y: number; down: boolean; shift: boolean; alt: boolean; meta: boolean; ctrl: boolean };

/** What one frame did. */
export interface FrameOut {
	/** True when anything was drawn. */
	drew: boolean;
	/** True while the camera or an animation is still moving: the shell keeps asking for frames. */
	moving: boolean;
	/** How many hosts the table from hosts() holds. */
	hosts: number;
	/** True when every tile the view needs at this camera has been drawn: nothing the view shows is still waiting on the worker. */
	whole: boolean;
}

/** One drawn text as lines, for the real text the page makes on demand (C.6). */
export interface TextLines {
	/** A CSS matrix(a, b, c, d, tx, ty) that takes the lines from the item's own space to canvas units (its place and its turn). The camera is not in it: the page puts the lines in a layer that moves by the camera's one transform (C.6). */
	matrix: number[];
	/** A CSS font shorthand that draws these lines as the engine does. */
	font: string;
	lines: { text: string; offset: number; x: number; y: number; width: number; height: number }[];
}

/** One place the find bar's words were found. */
export interface Match {
	item: string;
	offset: number;
	length: number;
	box: Box;
}

/** One node of the reading copy for screen readers: the frames in view as an outline. */
export interface ReadingNode {
	role: "heading" | "text" | "link" | "group" | "figure";
	text: string;
	href?: string;
	box: Box;
}

export type EngineEvent =
	| { selection: string[] }
	| { follow: string }
	| { editText: { id: string; box: Box; style: string; text: string } }
	| { cursor: string }
	| { open: string }
	| { textReady: string }
	| { textGone: string }
	| { mode: Mode }
	// additions
	| { tool: Tool }
	/** The set of hosts on the canvas changed: read hostInfo() again. */
	| { hostsChanged: true }
	/** The link tool was released away from any item: the shell asks for a target, then runs the `link` command. */
	| { linkTarget: { item: string; point: Point } }
	/** A card or app was double pressed in edit mode (its id), or Escape ended it (null). */
	| { entered: string | null }
	/** The engine met something it could not go on from; the shell opens the canvas again. */
	| { lost: string };

/** One row of the table hosts() gives, as numbers (spec C.2). */
export const HOST_NUMBERS = 12;
/** [ id, state, a, b, c, d, tx, ty, width, height, zIndex, _ ] */
export const enum HostField {
	Id = 0,
	State = 1,
	A = 2,
	B = 3,
	C = 4,
	D = 5,
	Tx = 6,
	Ty = 7,
	Width = 8,
	Height = 9,
	ZIndex = 10,
}
/** 0 far, or a card drawn too small to read: no DOM, the engine draws the picture. 1 near: mounted, asleep, hidden behind its picture. 2 shown: awake and visible. 3 active: selected or opened. */
export const enum HostState {
	Far = 0,
	Near = 1,
	Shown = 2,
	Active = 3,
}

/** What the number in a host row's first place stands for. */
export interface HostInfo {
	/** The number in the table. */
	host: number;
	/** The item's id in the document. */
	id: string;
	kind: "card" | "app" | "portal";
	/** #card/<name>, #app/<name>, or #canvas/<name> for a portal on Home. */
	url: string;
	/** Addition: its corners in canvas units (top-left, top-right, bottom-right, bottom-left), as its frame is drawn: the item's cornerRadius, else 12. */
	radii: [number, number, number, number];
}

/** One item of a canvas in its outline (spec C.7): [x, y, width, height, kind, hue]. x and width are in 1/65535 of the window's width from its left edge, y and height in 1/65535 of its height from its top edge; hue is an OKLCH hue 0 to 359, or -1 for none. */
export type OutlineBox = [x: number, y: number, width: number, height: number, kind: "card" | "app" | "note" | "text" | "image" | "shape" | "frame" | "line", hue: number];

/** What a tile on Home is drawn from (spec C.7): the window its canvas is seen through, in that canvas's units, and a box for each item in it, in the order they are drawn. */
export interface PortalOutline {
	window: Box;
	boxes: OutlineBox[];
}

/** Where the window of a portal's canvas lies on this canvas: its top-left corner in this canvas's units, and how many of them one unit of that canvas takes. */
export interface PortalPlace {
	x: number;
	y: number;
	scale: number;
}

/** An agent at work on this canvas (spec E.5). */
export interface Presence {
	agent: string;
	name: string;
	color: string;
	items: string[];
	position?: Point;
}

export interface Engine {
	// ---- spec C.1
	/** Changes from the core: a Loro update for this canvas. */
	apply(update: Uint8Array): void;
	/** The editor's own changes since the last call, as a Loro update to send; null when there are none. */
	takeChanges(): Uint8Array | null;
	/** Pointer, wheel, key. True when the engine took it. */
	input(event: InputEvent): boolean;
	/** Once per animation frame. */
	frame(now: number): FrameOut;
	/** What happened since the last call; drained after frame(). */
	events(): EngineEvent[];
	/** A view on wasm memory, 12 numbers per host, no copy. Read it at once: it is not valid after the next call into the engine. */
	hosts(): Float32Array;
	setCamera(camera: Camera): void;
	camera(): Camera;
	/** Browse is the default. */
	setMode(mode: Mode): void;
	/** After editing in a text field. */
	setText(id: string, text: string): void;
	/** The text item under a screen point. */
	textAt(x: number, y: number): string | null;
	textLines(item: string): TextLines;
	/** The text items a drag sweeps, in reading order. */
	textBetween(startPoint: Point, endPoint: Point): string[];
	/** The words Copy takes, from the document. */
	textRange(item: string, offset: number, length: number): string;
	/** Every drawn text holding the words; the engine draws them as highlights until find("") clears them. */
	find(query: string): Match[];
	/** Only with screen reader support on. */
	readingCopy(): ReadingNode[];
	/** A picture of a canvas, a frame or an item (by URL), drawn by the engine. */
	picture(url: string, width: number, height: number): Promise<ImageBitmap>;

	// ---- additions
	/** The canvas element's size in CSS pixels and the screen's pixel ratio. */
	resize(width: number, height: number, pixelRatio: number): void;
	setTheme(theme: "light" | "dark"): void;
	setTool(tool: Tool): void;
	/** An editor command by name with its arguments as JSON text; answers JSON text. docs/ENGINE.md lists them: delete, duplicate, group, ungroup, order, align, distribute, undo, redo, copy, cut, paste, insert, set, link, unlink, select, fit and the rest. */
	command(name: string, args: string): string;
	/** What each host number in the table stands for. Read again after a hostsChanged event. */
	hostInfo(): HostInfo[];
	/** A picture to draw in a host's box while its page element is not shown; it is copied, and is the caller's to close. Null takes it away and says the host has none, so it is shown live however small it is drawn. A portal shows no picture: one given for a #canvas/ URL is not kept. */
	setPicture(url: string, picture: ImageBitmap | null): void;
	/** A card or an app is on the canvas no more: its picture's memory is given back, and nothing is said of the host. */
	releasePicture(url: string): void;
	/** Out of sight for a while (true): no frame is drawn, and what is kept for the next one is let go of, the canvas elements' own pictures with it. False brings it all back and draws a frame at once. */
	sleep(asleep: boolean): void;
	/** Words the engine draws with a host, by its URL: a portal's title and when its canvas changed. null takes them away. */
	setCaption(url: string, caption: { title?: string; detail?: string } | null): void;
	/** The outline of the canvas a portal (#canvas/<name>) points at: the portal is drawn as its boxes, the window laid whole in the middle of the tile above its foot. null takes it away. */
	setOutline(url: string, outline: PortalOutline | null): void;
	/** The outline of a canvas from its pen document, by the rule a machine's core makes one with (C.7): what a page gives `setOutline` where there is no core to ask. A card and an app are their kinds, with no hue. */
	outlineOf(canvas: string, pen: unknown): PortalOutline;
	/** Where that portal's window lies on this canvas, exactly as its boxes are painted; null with no such portal here or no outline for it. */
	portalPlace(url: string): PortalPlace | null;
	/** The least and the greatest zoom of this engine, in place of the rules' (rules/devices.json); null is the rule again. */
	setZoomRange(min: number | null, max: number | null): void;
	/** Agents at work here: their outlines and cursors. */
	setPresence(presence: Presence[]): void;
	/** Link targets that no longer exist; their chips and arrows are drawn as broken. */
	setBroken(hrefs: string[]): void;
	/** Which find match is the current one. */
	showMatch(index: number): void;
	/** Who is making the changes the editor commits: the person, as the API writes a caller. */
	setCaller(caller: string): void;
	/** Frees the engine's memory and its surfaces. */
	free(): void;
}

/** What the page gives an engine to draw on. */
export interface EngineParts {
	/** The canvas itself, under the cards. */
	drawing: HTMLCanvasElement;
	/** The engine's overlays (outlines, handles, guides, cursors, find matches), over the cards. */
	overlays: HTMLCanvasElement;
}

/**
 * Makes the engine for one canvas, as the spec's constructor does: the canvas's name, the fonts as
 * bytes, the theme. `snapshot` is the canvas as the core sent it (a Loro update holding everything).
 * The engine loads its wasm once for the page and starts the worker that paints tiles.
 * `files` is where a picture named by a path beside the canvas is fetched from, when that is not the deck's own address for it (C.9).
 */
export type CreateEngine = (canvas: string, fonts: Uint8Array[], theme: "light" | "dark", snapshot: Uint8Array, parts: EngineParts, files?: string) => Promise<Engine>;
