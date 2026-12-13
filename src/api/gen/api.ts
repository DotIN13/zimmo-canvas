// Generated from api/zimmo.api.json by tools/gen-api.mjs. Do not edit: change the schema and run the tool.

export const API_VERSION = 1;

/** Points at anything: a deck URL (#canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>, with /state/<key> or /control/<name> under a card or app), a path relative to the file it is written in, or a web URL. */
export type Url = string;

/** Any JSON value. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A canvas item: type, id, name, x, y, width, height, and the fields of its type; a frame has children. Every type and field is in the canvas-items skill (.zc/skills/canvas-items/SKILL.md). */
export interface Item {
	/** frame, text, rectangle, ellipse, path, note, icon, card, link, browser, ref and pen's other types. */
	type: string;
	/** Unique on its canvas; made from the name when left out. */
	id?: string;
}

/** Who made a call or a change. */
export interface Caller {
	/** What kind of caller. */
	kind: "person" | "agent" | "card" | "app" | "file" | "core";
	/** The person's or agent's id. */
	id?: string;
	/** The agent's turn. */
	turn?: string;
	/** The card or app. */
	url?: Url;
	/** The file edited by hand. */
	path?: string;
}

/** Where a canvas is looked at from. */
export interface Camera {
	/** The canvas point at the screen's left edge. */
	x: number;
	/** The canvas point at the screen's top edge. */
	y: number;
	/** Screen pixels per canvas unit. */
	zoom: number;
}

/** A box in canvas units. */
export interface Box {
	/** Left. */
	x: number;
	/** Top. */
	y: number;
	/** Width. */
	width: number;
	/** Height. */
	height: number;
}

/** A canvas in the deck. */
export interface Canvas {
	/** Its folder's name; never changes. */
	name: string;
	/** What the person sees. */
	title: string;
	/** The Home group it sits in. */
	group?: string;
	/** When it last changed, in epoch milliseconds. */
	changed?: number;
	changedBy?: Caller;
	/** How many items it holds. */
	items?: number;
}

/** A window on a desktop. */
export interface Window {
	/** The window's id. */
	window: string;
	/** The app or card it shows. */
	url: Url;
	/** Its title. */
	title?: string;
	/** The canvas whose desktop it is on, or "everywhere". */
	desktop: string;
	/** Left, in screen pixels. */
	x: number;
	/** Top. */
	y: number;
	/** Width. */
	width: number;
	/** Height. */
	height: number;
	/** Its place in the pile; the highest is in front. */
	z: number;
	/** Open, minimized or filling the screen. */
	mode: "open" | "minimized" | "full";
	/** True when its URL no longer resolves. */
	broken?: boolean;
}

/** An agent. */
export interface Agent {
	/** Never changes. */
	id: string;
	/** What it is called. */
	name: string;
	/** How it looks. */
	face?: {
		/** Its colour. */
		color?: string;
		/** An emoji face. */
		emoji?: string;
		/** A drawn face. */
		svg?: string;
	};
	/** The runtime that runs it: claude, echo. */
	runtime: string;
	/** The model it uses. */
	model?: string;
	/** The account that pays. */
	account?: string;
	/** What it is for. */
	brief?: string;
	/** What it may do without asking. */
	permission?: "ask" | "edit" | "auto";
	/** null, or { narrates: "deck" } for the narrator. */
	role?: unknown;
	/** What it is doing. */
	status: "idle" | "working" | "asking" | "stopped" | "failed";
	/** One line on what it is doing now. */
	line?: string;
	/** When it was made. */
	created?: number;
}

/** One event of an agent's conversation. */
export interface AgentEvent {
	/** Its place in the conversation. */
	seq: number;
	/** The turn it belongs to. */
	turn: string;
	/** When. */
	time: number;
	/** What happened. */
	kind: "message" | "tool.call" | "tool.result" | "ask" | "answer" | "file.changed" | "usage" | "status";
	/** Who said it. */
	author?: "agent" | "person";
	/** The event's own fields. */
	data?: unknown;
}

/** One step of a progress story. */
export interface Step {
	/** Kept when the story changes. */
	id: number;
	/** What the step does. */
	title: string;
	/** Why. */
	goal?: string;
	/** How. */
	method?: string;
	/** What was expected. */
	expect?: string;
	/** What came of it. */
	result?: string;
	/** Whether it held. */
	verdict?: "held" | "failed";
	/** Where it stands. */
	status: "todo" | "active" | "done";
}

/** The progress story of one agent's task. */
export interface Story {
	agent: Url;
	/** The task's title. */
	task: string;
	/** Where the work stands. */
	status: "working" | "done" | "stuck";
	/** The id of the step in hand. */
	current?: number;
	/** The steps. */
	steps: Step[];
	/** What the work made. */
	made?: {
		url: Url;
		/** Its title. */
		title?: string;
	}[];
	/** null, or { text, ask } when the agent waits on an answer. */
	question?: unknown;
	/** How this work connects to other agents'. */
	relations?: {
		agent: Url;
		/** waits on, same canvas, … */
		relation: string;
	}[];
	/** True when the agent stated no plan and the narrator worked the steps out. */
	inferred?: boolean;
	/** When the story last changed. */
	updated?: number;
	/** Who told the story last: the core from what it saw (inferred), the agent's own plan, the narrator, or the person. */
	by?: "core" | "agent" | "narrator" | "person";
}

/** One entry in a history. */
export interface Revision {
	/** The version after this change. */
	version: string;
	/** canvas, code or state; created for the first change of a history. */
	kind: "canvas" | "code" | "state" | "created";
	caller: Caller;
	/** The agent's turn, if any. */
	turn?: string;
	/** When. */
	time: number;
	/** A name the person gave it. */
	label?: string;
	/** What changed, in words. */
	summary?: string;
	/** For code: the files changed. */
	files?: {
		/** The file. */
		path: string;
		/** Lines added. */
		added?: number;
		/** Lines removed. */
		removed?: number;
	}[];
	/** For state: the keys changed. */
	keys?: string[];
	/** For code: whether the card started with it. */
	started?: "ok" | "failed";
}

/** A link from an item. */
export interface Link {
	href: Url;
	/** Its label. */
	label?: string;
	/** How it is drawn: a chip, or nothing (the item itself is the way to follow it). An arrow is an item of its own. */
	show?: "chip" | "none";
}

/** What a URL points at. */
export interface Resolved {
	/** False for a broken URL. */
	exists: boolean;
	/** canvas, item, card, app, asset, agent, state, control, web. */
	kind?: string;
	/** Its title, or its last known one. */
	title?: string;
	/** The canvas it is on. */
	canvas?: string;
	box?: Box;
	/** For a state URL, its value. */
	value?: Json;
	/** For a broken URL, the title its target last had. */
	lastTitle?: string;
	/** For a broken URL, why: missing, or missing-key for a state value or control that is not there. */
	reason?: string;
	/** Where it now is, when it moved. */
	movedTo?: string;
	/** For an item, its pen type. */
	type?: string;
}

/** One result of open anything. */
export interface Found {
	url: Url;
	/** canvas, card, item, app, agent, asset, command. */
	kind: string;
	/** Its title. */
	title: string;
	/** Where it lives, in words. */
	where?: string;
}

/** What a card or app exposes. */
export interface Exposure {
	/** The card's or app's own title. */
	title?: string;
	/** Its saved state. */
	state?: Json;
	/** Values worked out from its state. */
	computed?: Json;
	/** Its controls by name: { label, args, progress }. */
	controls?: Record<string, unknown>;
}

/** An app. */
export interface App {
	/** Its folder's name. */
	name: string;
	/** Its title. */
	title: string;
	/** A folder of pages, or a server the core starts. */
	kind: "static" | "server";
	/** True for ZimmoCanvas's own apps. */
	builtin?: boolean;
	/** A lucide icon's name, or a file in the app's folder. */
	icon?: string;
	/** A server app's state. */
	status?: "stopped" | "starting" | "running" | "failed";
	/** Why it failed. */
	error?: string;
	/** Its window's first size. */
	window?: {
		/** Width. */
		width?: number;
		/** Height. */
		height?: number;
	};
	/** The colour its icon is shown on, as a hex. */
	color?: string;
}

/** A card in the deck. */
export interface Card {
	url: Url;
	/** Its folder's name. */
	name: string;
	/** Its title. */
	title: string;
	/** Where a new placement starts. */
	size?: {
		/** Width. */
		width?: number;
		/** Height. */
		height?: number;
	};
	/** How many times it is placed on canvases. */
	placements?: number;
}

/** One item of a canvas as a box of its outline: [x, y, width, height, kind, hue]. */
export type OutlineBox = [x: number, y: number, width: number, height: number, kind: "card" | "app" | "note" | "text" | "image" | "shape" | "frame" | "line", hue: number];

/** A canvas as Home draws its tile: its window (everything drawn on it plus 5%, at least 1,600 by 1,000, shaped 16:10) and a box per item. */
export interface Outline {
	/** The canvas's name. */
	canvas: string;
	/** The canvas's version the outline was made from. */
	version: string;
	window: Box;
	/** A box per item, two levels deep, in the order they are drawn. */
	boxes: OutlineBox[];
}

/** What is put on the PDF: marks by id, fields (form values) by name, turns by page, gone (annotations of the PDF taken away) by object number. */
export interface PdfState {
	/** Each mark by its id (D.13's Mark). */
	marks?: Record<string, unknown>;
	/** Form values by the field's whole name. */
	fields?: Record<string, unknown>;
	/** Quarter turns added, in degrees, by the page's object number. */
	turns?: Record<string, unknown>;
	/** Annotations the PDF came with that were taken away, by object number. */
	gone?: Record<string, unknown>;
}

/** Every call: its arguments and what it answers. */
export interface Calls {
	/** The deck: its name, its folder and what it holds. */
	"deck.read": { args: Record<string, unknown>; answer: {
		/** The deck's id. */
		id?: string;
		/** Its name. */
		name?: string;
		/** Where it is on disk. */
		folder?: string;
		/** The deck format's version. */
		version?: number;
	} };
	/** Every canvas in the deck, with its Home group and when it last changed. */
	"canvas.list": { args: Record<string, unknown>; answer: Canvas[] };
	/** Make a canvas. */
	"canvas.create": { args: {
		/** What the person sees. */
		title: string;
		/** The Home group to put it in; "New" when left out. */
		group?: string;
	}; answer: Canvas };
	/** Change a canvas's title; its name and every URL stay. */
	"canvas.rename": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The new title. */
		title: string;
	}; answer: Canvas };
	/** Move a whole canvas to the trash, where it waits 30 days (canvas.untrash brings it back). To take an item off a canvas, use canvas.delete. */
	"canvas.remove": { args: {
		/** The canvas's name. */
		canvas: string;
	}; answer: void };
	/** Bring a canvas trashed with canvas.remove back out of the trash, with its history, its tile back where it stood on Home (in New when its group is gone). The last one trashed under that name comes back. */
	"canvas.untrash": { args: {
		/** The canvas's name, as it was before it was trashed. */
		canvas: string;
	}; answer: Canvas };
	/** A canvas's items as a pen tree, or one item of it. */
	"canvas.read": { args: {
		/** The canvas's name. */
		canvas: string;
		/** An item's id; the whole canvas when left out. */
		item?: string;
		/** How many levels of children to answer; all when left out. */
		depth?: number;
	}; answer: Item };
	/** Add an item to a canvas. */
	"canvas.insert": { args: {
		/** The canvas's name. */
		canvas: string;
		item: Item;
		/** A frame to put it in. */
		parent?: string;
		/** Its place among the frame's children. */
		index?: number;
	}; answer: Item };
	/** Change fields of an item. */
	"canvas.update": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The item's id. */
		item: string;
		/** The fields to set; a field set to null is removed. */
		set: Record<string, unknown>;
	}; answer: Item };
	/** Take an item, and what is in it, off a canvas. To trash the whole canvas, use canvas.remove. */
	"canvas.delete": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The item's id. */
		item: string;
	}; answer: void };
	/** Move an item to another frame, or to another place among its siblings. */
	"canvas.move": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The item's id. */
		item: string;
		/** The frame to move it into; the canvas itself when left out. */
		parent?: string;
		/** Its place among the children. */
		index?: number;
	}; answer: void };
	/** A canvas's changes, newest first. */
	"canvas.history": { args: {
		/** The canvas's name. */
		canvas: string;
		/** How many; 50 when left out. */
		limit?: number;
	}; answer: Revision[] };
	/** Bring a canvas back to an earlier version, as a new change on top. */
	"canvas.restore": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The version to go back to. */
		version: string;
	}; answer: void };
	/** Take back one agent's turn everywhere it reached: canvases, cards' code and state. */
	"turn.undo": { args: {
		/** The agent's id. */
		agent: string;
		/** The turn. */
		turn: string;
	}; answer: {
		/** Canvases changed back. */
		canvases?: string[];
		/** Cards changed back. */
		cards?: string[];
		/** Later work that was kept instead. */
		clashes?: string[];
	} };
	/** Home's layout: the groups, and where each canvas's tile sits. */
	"home.read": { args: Record<string, unknown>; answer: Item };
	/** Move or regroup tiles on Home. */
	"home.update": { args: {
		/** A tile's or group's id. */
		item: string;
		/** The fields to set. */
		set: Record<string, unknown>;
	}; answer: void };
	/** The outline of every canvas, which Home draws its tiles from: each canvas's window and a coloured box per item. outline.changed says when one was remade. */
	"home.outlines": { args: Record<string, unknown>; answer: Outline[] };
	/** Every card in the deck. */
	"card.list": { args: Record<string, unknown>; answer: Card[] };
	/** Make a card: its folder, its manifest and a first index.html. */
	"card.create": { args: {
		/** The card's title, said as a finding. */
		title: string;
		/** Its folder's name; made from the title when left out. */
		name?: string;
		/** Its index.html; a starting page when left out. */
		html?: string;
		/** Where a new placement starts. */
		size?: {
			/** Width. */
			width?: number;
			/** Height. */
			height?: number;
		};
	}; answer: Card };
	/** A card's manifest, parts and state, now or at an earlier version. */
	"card.read": { args: {
		/** The card. */
		url: Url;
		/** An earlier version; the current one when left out. */
		version?: string;
	}; answer: {
		manifest?: Json;
		/** Each part's text by path. */
		files?: Record<string, string>;
		state?: Json;
		/** The version read. */
		version?: string;
		/** The version of its newest change to code: what a page asks its parts by. */
		codeVersion?: string;
	} };
	/** A card's changes to its code and its state, newest first. */
	"card.history": { args: {
		/** The card. */
		url: Url;
		/** Only one kind; both when left out. */
		kind?: "code" | "state";
		/** How many; 50 when left out. */
		limit?: number;
	}; answer: Revision[] };
	/** What differs between two versions of a card. */
	"card.diff": { args: {
		/** The card. */
		url: Url;
		/** The later version. */
		version: string;
		/** The earlier one; the version before when left out. */
		base?: string;
	}; answer: {
		/** Per file. */
		files?: {
			/** The file. */
			path: string;
			/** Lines added. */
			added?: number;
			/** Lines removed. */
			removed?: number;
			/** The changed lines, as a unified diff. */
			lines?: string;
		}[];
		/** Per key. */
		state?: {
			/** The key. */
			key: string;
			before?: Json;
			after?: Json;
		}[];
	} };
	/** Bring a card's code, its state or both back to an earlier version, as a new change on top. */
	"card.restore": { args: {
		/** The card. */
		url: Url;
		/** The version to go back to. */
		version: string;
		/** What to bring back. */
		include: ("code" | "state")[];
	}; answer: {
		/** The version after. */
		version?: string;
	} };
	/** Name a version, so it is kept for good. */
	"card.label": { args: {
		/** The card. */
		url: Url;
		/** The version. */
		version: string;
		/** Its name. */
		label: string;
	}; answer: void };
	/** A separate copy of a card, with a history of its own. */
	"card.duplicate": { args: {
		/** The card. */
		url: Url;
		/** The copy's title. */
		title?: string;
	}; answer: Card };
	/** Move a card to the trash. */
	"card.remove": { args: {
		/** The card. */
		url: Url;
	}; answer: void };
	/** The page says whether a card started with its newest code. */
	"card.started": { args: {
		/** The card. */
		url: Url;
		/** The code version it ran. */
		version?: string;
		/** Whether it started. */
		ok: boolean;
		/** Why not. */
		error?: string;
	}; answer: void };
	/** A card's or app's state, with its computed values. */
	"state.read": { args: {
		/** The card or app, or an instance of one (its own state). */
		url: Url;
		/** A JSON pointer to one value. */
		pointer?: string;
	}; answer: Json };
	/** Set one key of a card's or app's state, or of one instance's (D.12): the URL says whose. */
	"state.set": { args: {
		/** The card or app, or an instance of one. */
		url: Url;
		/** The key. */
		key: string;
		/** Its new value. */
		value: Json;
		/** Saved, kept and heard by other pages, but told to no agent: where the person left something. */
		quiet?: boolean;
	}; answer: {
		/** The version after. */
		version?: string;
	} };
	/** Remove one key of a card's or app's state. */
	"state.delete": { args: {
		/** The card or app, or an instance of one. */
		url: Url;
		/** The key. */
		key: string;
	}; answer: {
		/** The version after. */
		version?: string;
	} };
	/** The instances of a card or app (D.12): each URL it was opened on, when it was last shown, and whether it shows now; newest first. */
	"state.instances": { args: {
		/** The card or app. */
		url: Url;
	}; answer: {
		/** The URL it is opened on. */
		open: string;
		/** The instance's own URL. */
		url: string;
		/** When it was last shown, in epoch milliseconds. */
		used?: number;
		/** Whether a window or a page shows it now. */
		shown?: boolean;
	}[] };
	/** Drops one instance's own state (D.12). */
	"state.forget": { args: {
		/** The instance: #app/<name>?open=<URL>. */
		url: Url;
	}; answer: {
		/** Whether it had any. */
		forgotten?: boolean;
	} };
	/** What a card or app exposes: its title, state, computed values and controls. */
	"exposure.read": { args: {
		/** The card or app. */
		url: Url;
	}; answer: Exposure };
	/** A card or app tells the core what it exposes; sent by its bridge. */
	"exposure.report": { args: {
		/** The card or app. */
		url: Url;
		exposure: Exposure;
	}; answer: void };
	/** Run a control a card or app exposes. It must be open in a page. */
	"control.run": { args: {
		/** The card or app. */
		url: Url;
		/** The control's name. */
		control: string;
		/** Its arguments. */
		args?: Record<string, unknown>;
	}; answer: {
		/** Whether it ran. */
		ok?: boolean;
		/** What it answered. */
		value?: Json;
	} };
	/** The page answers a control the core asked it to run. */
	"control.done": { args: {
		/** The request's id. */
		request: string;
		/** Whether it ran. */
		ok: boolean;
		value?: Json;
		/** Why not. */
		error?: string;
	}; answer: void };
	/** The page says how far a running control has got; everyone watching hears control.progress. */
	"control.report": { args: {
		/** The request being run. */
		request: string;
		/** From 0 to 1. */
		fraction: number;
		/** What it is doing. */
		message?: string;
	}; answer: void };
	/** What a URL points at, and whether it still exists. */
	"link.resolve": { args: {
		url: Url;
	}; answer: Resolved };
	/** The links that leave an item. */
	"link.outgoing": { args: {
		/** The item. */
		item: Url;
	}; answer: Link[] };
	/** What points at a URL. */
	"link.incoming": { args: {
		url: Url;
	}; answer: {
		item: Url;
		/** The item's title. */
		title?: string;
		/** The link's label. */
		label?: string;
		/** How it is drawn. */
		show?: string;
	}[] };
	/** Point a broken link somewhere else. */
	"link.repair": { args: {
		/** The item that holds the link. */
		item: Url;
		/** Where it points now. */
		href: Url;
		/** Where it should point. */
		newHref: Url;
	}; answer: void };
	/** Open anything: canvases, cards, items, apps, agents, assets and commands that match. */
	"search.find": { args: {
		/** What was typed; recent things when empty. */
		query?: string;
		/** Only these kinds. */
		kinds?: string[];
		/** How many; 24 when left out. */
		limit?: number;
	}; answer: Found[] };
	/** The person's workspace: the desktop in front, each canvas's camera and windows, the composer, the agents' bubbles. */
	"workspace.read": { args: Record<string, unknown>; answer: Json };
	/** Change part of the workspace: a camera, the composer, whether agents are tucked. */
	"workspace.update": { args: {
		/** { camera: { canvas, x, y, zoom } }, { home: Camera }, { composer: { open, agent, line, thread } } (line false hides the open composer's status line; thread true opens the whole conversation above it), { agents: { tucked } }. */
		set: Record<string, unknown>;
	}; answer: void };
	/** Switch to a canvas's desktop, or to Home. */
	"desktop.show": { args: {
		/** The canvas's name; "home" for Home. */
		canvas: string;
	}; answer: void };
	/** Open an app or a card in a window, or a file in the app set for its kind (D.10); one already open on that desktop comes forward instead. */
	"window.open": { args: {
		/** The app or card, an instance of one (#app/preview?open=<URL>), or a file's URL (#asset/… or file:///…). */
		url: Url;
		/** Left. */
		x?: number;
		/** Top. */
		y?: number;
		/** Width. */
		width?: number;
		/** Height. */
		height?: number;
		/** A canvas's name, or "everywhere"; the desktop in front when left out. */
		desktop?: string;
		/** Put a new window behind the others, without focus; one already open stays where it is. */
		behind?: boolean;
	}; answer: Window };
	/** Close a window. */
	"window.close": { args: {
		/** The window's id. */
		window: string;
	}; answer: void };
	/** Move or resize a window, or move it to another desktop. */
	"window.move": { args: {
		/** The window's id. */
		window: string;
		/** Left. */
		x?: number;
		/** Top. */
		y?: number;
		/** Width. */
		width?: number;
		/** Height. */
		height?: number;
		/** A canvas's name, or "everywhere". */
		desktop?: string;
		/** True shows it on every desktop; false brings it back to the desktop in front. */
		everywhere?: boolean;
	}; answer: Window };
	/** Bring a window to the front. */
	"window.focus": { args: {
		/** The window's id. */
		window: string;
	}; answer: void };
	/** Open, minimize or fill the screen. */
	"window.mode": { args: {
		/** The window's id. */
		window: string;
		/** The mode. */
		mode: "open" | "minimized" | "full";
	}; answer: Window };
	/** The windows of a desktop. */
	"window.list": { args: {
		/** A canvas's name; the desktop in front when left out. */
		desktop?: string;
	}; answer: Window[] };
	/** The agent runtimes this core can run, with their models and accounts. */
	"runtime.list": { args: Record<string, unknown>; answer: {
		/** Its name. */
		runtime: string;
		/** Its title. */
		title?: string;
		/** Whether it can run now. */
		ready: boolean;
		/** Why not. */
		why?: string;
		/** Its models. */
		models?: {
			/** The model. */
			id: string;
			/** Its title. */
			title?: string;
		}[];
		/** Its accounts. */
		accounts?: {
			/** The account. */
			id: string;
			/** Its title. */
			title?: string;
			/** How it pays: Max, Enterprise, API. */
			kind?: string;
		}[];
	}[] };
	/** Every agent. */
	"agent.list": { args: Record<string, unknown>; answer: Agent[] };
	/** Make an agent. */
	"agent.create": { args: {
		/** Its name. */
		name: string;
		/** The runtime; claude when left out. */
		runtime?: string;
		/** The model; the runtime's own default when left out. */
		model?: string;
		/** The account that pays. */
		account?: string;
		/** What it is for. */
		brief?: string;
		/** { color, emoji, svg }. */
		face?: Record<string, unknown>;
		/** What it may do without asking; ask when left out. */
		permission?: "ask" | "edit" | "auto";
	}; answer: Agent };
	/** Change an agent's name, face, model, account, brief or permission. */
	"agent.update": { args: {
		/** The agent's id. */
		agent: string;
		/** The fields to set. */
		set: Record<string, unknown>;
	}; answer: Agent };
	/** Forget an agent's conversations and its runtime's session; keep the agent. */
	"agent.reset": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: void };
	/** Delete an agent. */
	"agent.remove": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: void };
	/** Send an agent a message; it starts a turn, or queues behind the one running. */
	"agent.send": { args: {
		/** The agent's id. */
		agent: string;
		/** The words. */
		message: string;
		/** What the message is about: the window in front, or the canvas. */
		subject?: Url;
		/** The items selected on it. */
		selection?: string[];
		/** Files and items sent along. */
		attachments?: Url[];
	}; answer: {
		/** The turn it started or queued. */
		turn?: string;
	} };
	/** Stop an agent's turn. */
	"agent.stop": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: void };
	/** Answer a question an agent's runtime asked. */
	"agent.answer": { args: {
		/** The agent's id. */
		agent: string;
		/** The ask's id. */
		ask: string;
		/** The answer. */
		value: Json;
	}; answer: void };
	/** The events of an agent's conversation, in a range. */
	"agent.events": { args: {
		/** The agent's id. */
		agent: string;
		/** [first, last] by seq; the last 200 when left out. */
		range?: number[];
		/** True cuts each event to one line. */
		brief?: boolean;
	}; answer: AgentEvent[] };
	/** One agent's progress story, or every agent's. */
	"progress.read": { args: {
		/** The agent's id; all when left out. */
		agent?: string;
	}; answer: Story[] };
	/** An agent says what it is about to do, before it starts: the task and its steps with goal and expectation. */
	"progress.plan": { args: {
		/** The task's title. */
		task: string;
		/** The steps. */
		steps: {
			/** What the step does. */
			title: string;
			/** Why. */
			goal?: string;
			/** How. */
			method?: string;
			/** What is expected. */
			expect?: string;
		}[];
	}; answer: Story };
	/** Change a progress story step by step; the narrator's call. */
	"progress.update": { args: {
		/** The agent whose story it is. */
		agent: string;
		/** The changes, applied in order. */
		changes: (Record<string, unknown>)[];
	}; answer: Story };
	/** An agent says where it is working on a canvas. */
	"presence.set": { args: {
		/** The canvas's name. */
		canvas: string;
		/** The items it is changing. */
		items?: string[];
		/** Where its cursor is. */
		position?: {
			/** x */
			x: number;
			/** y */
			y: number;
		};
		/** One line on what it is doing. */
		status?: string;
	}; answer: void };
	/** Open a markdown file as a document (D.11): its words and where it stands. A file over 8 MB or not text is refused; one that cannot be written is readOnly. The file is watched from now on; its words are kept in a history the pages share, reached with document.sync, and a change made while the core was not looking comes in there as edits to review. */
	"document.open": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
	}; answer: {
		/** Its URL as kept: #asset/… or file:///… */
		url?: string;
		/** Where it is on this device. */
		path?: string;
		/** Its file name. */
		title?: string;
		/** It cannot be written. */
		readOnly?: boolean;
		/** Its words. */
		content?: string;
		/** A hash of them. */
		hash?: string;
		/** The words as last kept, when the file changed since. */
		before?: string;
		/** Who made that change: an agent's caller, or the file. */
		by?: Json;
	} };
	/** A page's typing merged into the document's shared Loro history (D.11) and written to its file, and what the page is missing answered as pieces in the order they happened: each a Loro update, with by set when it was a write the pages did not make (an agent's or another program's), to show as edits to review. Two windows typing at once merge here. */
	"document.sync": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
		/** The base64 of a Loro update: what the page typed since it last synced. */
		update?: string;
		/** The base64 of the page's version vector, after its update; empty for a page that has nothing yet. */
		version?: string;
	}; answer: {
		pieces?: {
			/** The base64 of a Loro update. */
			update?: string;
			/** Who made it, when the pages did not; null for a page's own typing. */
			by?: Json;
		}[];
		/** The base64 of the history's version vector. */
		version?: string;
		/** A hash of the text. */
		hash?: string;
		/** The file cannot be written. */
		readOnly?: boolean;
		/** The file is not there any more. */
		gone?: boolean;
	} };
	/** Put a document's words, whole, into its shared history as the caller and write its file (made again when it was gone). An agent's write is marked with its name, so open pages show it as edits to review. A version is kept once writing has paused for a second. */
	"document.write": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
		/** All of its words. */
		content: string;
	}; answer: {
		/** A hash of what was written. */
		hash?: string;
	} };
	/** A version of a document, or its file as it is now with who made it so. Given the hash already held, an unchanged file answers same. */
	"document.read": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
		/** A version's number, from document.history. */
		version?: number;
		/** The hash already held. */
		hash?: string;
	}; answer: {
		/** The words. */
		content?: string;
		/** A hash of them. */
		hash?: string;
		/** Unchanged since the hash given. */
		same?: boolean;
		/** Who made the file as it is: an agent's caller, the person's, or the file. */
		by?: Json;
		/** It cannot be written. */
		readOnly?: boolean;
	} };
	/** The versions kept of a document, newest first: one when typing pauses for a second, and one on each side of a write from outside or a version put back. */
	"document.history": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
	}; answer: {
		version?: number;
		time?: number;
		caller?: Json;
		why?: string;
		/** Words added since the version before. */
		added?: number;
		/** Words taken out. */
		removed?: number;
	}[] };
	/** Put a version of a document back, as one write by the caller, kept as versions on both sides. */
	"document.restore": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
		/** The version's number. */
		version: number;
	}; answer: {
		/** The version kept after. */
		version?: number;
	} };
	/** Say that the person accepted or rejected an agent's edit to a document. The agent is told once its edits there have stood settled for three seconds: accepted so many, rejected so many. */
	"document.settle": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
		/** The agent whose edit it was. */
		agent: string;
		/** Accepted, or rejected. */
		accept: boolean;
	}; answer: {
		/** The agent will be told. */
		told?: boolean;
	} };
	/** Read a text file of the deck, or anywhere on this device by a file:/// URL (D.10). */
	"file.read": { args: {
		/** A deck URL, a path inside the deck, or a file:/// URL. */
		url: string;
	}; answer: {
		/** Its text. */
		content?: string;
		/** A hash of it. */
		hash?: string;
	} };
	/** Write a text file of the deck. A card's part written this way is taken into its history. */
	"file.write": { args: {
		/** A deck URL or a path inside the deck. */
		url: string;
		/** Its text. */
		content: string;
	}; answer: {
		/** A hash of it. */
		hash?: string;
	} };
	/** The files in a folder of the deck, or of this device by a file:/// URL. */
	"file.list": { args: {
		/** A path inside the deck, or a file:/// URL of a folder. */
		path: string;
	}; answer: {
		/** Its name. */
		name: string;
		/** Whether it is a folder. */
		folder?: boolean;
		/** Its size in bytes. */
		size?: number;
		/** When it last changed, in epoch milliseconds. */
		changed?: number;
	}[] };
	/** Move or rename a file of the deck. A moved asset leaves a line in .zc/moves.json, so URLs written before still resolve. */
	"file.move": { args: {
		/** The file, as file.read names it. */
		url: string;
		/** Where it goes, the same way. */
		to: string;
	}; answer: {
		/** Where it now is. */
		url?: string;
	} };
	/** Move a file of the deck to the trash, where it waits 30 days. */
	"file.remove": { args: {
		/** The file, as file.read names it. */
		url: string;
	}; answer: void };
	/** Save a picture or another file into assets/, under a project. */
	"asset.put": { args: {
		/** The project's folder; shared when left out. */
		project?: string;
		/** The file's name. */
		name: string;
		/** Its bytes, base64. */
		base64: string;
	}; answer: {
		url?: Url;
	} };
	/** Opens a PDF for Preview (D.13): what it is, and what is put on it. The page then hears pdf.changed for its URL. */
	"pdf.open": { args: {
		/** The PDF: #asset/… or file:///…. */
		url: string;
	}; answer: {
		/** Its name. */
		title: string;
		/** How many pages it has. */
		pages?: number;
		/** The file cannot be written: marks are kept here, beside it. */
		readOnly?: boolean;
		/** It asks for a password. */
		locked?: boolean;
		/** A locked PDF whose password is known here. */
		opened?: boolean;
		/** It carries a signature. */
		signed?: boolean;
		/** The history's version. */
		version?: string;
		/** The address of the PDF as it came, for the page to read. */
		base?: string;
		/** The size of the PDF as it came. */
		bytes?: number;
		state: PdfState;
		/** How many times its pages were rewritten here (versions kept): a page that knew fewer reads the PDF again. */
		versions?: number;
	} };
	/** Changes what is put on a PDF as one change: each key given is set, a null removes it. The core writes the file within 300 ms. */
	"pdf.change": { args: {
		/** The PDF. */
		url: string;
		set: PdfState;
		/** The change in words: "Highlight added". */
		summary?: string;
	}; answer: {
		/** The version after. */
		version?: string;
	} };
	/** Hands the core the password that opened a locked PDF; it is kept in .zc/, never in the file, its state or its history. */
	"pdf.unlock": { args: {
		/** The PDF. */
		url: string;
		/** Its password. */
		password: string;
	}; answer: {
		/** Whether it opens the PDF. */
		opened?: boolean;
	} };
	/** The page rewrote the PDF's pages: these bytes are now the PDF as it came, and the old file is kept as a version. */
	"pdf.rebase": { args: {
		/** The PDF. */
		url: string;
		/** The new PDF, as base64. */
		bytes: string;
	}; answer: {
		/** The version after. */
		version?: string;
		/** The number of the version the old file is kept as. */
		kept?: number;
	} };
	/** Takes pages out as a PDF of their own, without what is put on them. */
	"pdf.extract": { args: {
		/** The PDF. */
		url: string;
		/** The pages, counted as they now stand, 1 for the first. */
		pages: number[];
		/** Where the new PDF goes: #asset/… or file:///…. */
		newUrl: string;
	}; answer: {
		/** The new PDF. */
		url?: string;
	} };
	/** The files a PDF was before its pages were rewritten, newest first. */
	"pdf.versions": { args: {
		/** The PDF. */
		url: string;
	}; answer: {
		/** The version's number. */
		number: number;
		/** When it was kept, in epoch milliseconds. */
		time?: number;
		/** Its size. */
		bytes?: number;
		caller?: Caller;
	}[] };
	/** Puts a kept version of a PDF back; the file as it is now is kept as a version first. */
	"pdf.restore": { args: {
		/** The PDF. */
		url: string;
		/** The version's number. */
		number: number;
	}; answer: {
		/** The version after. */
		version?: string;
	} };
	/** The person's signature, as Preview keeps it in .zc/apps/preview/ (D.13): never in state, never exposed. Null when none was drawn. */
	"signature.read": { args: Record<string, unknown>; answer: {
		/** The signature, or null. */
		signature?: unknown;
	} };
	/** Keeps the person's signature for Preview, or forgets it with null. Only the person, or Preview at the person's press. */
	"signature.keep": { args: {
		/** The signature; null or left out forgets it. */
		signature?: unknown;
	}; answer: void };
	/** A picture of a canvas, an item of one or a card at a size, kept current. Until a newer one is drawn the last is answered with stale true, and picture.changed says when it is ready; with wait, the answer waits for it. An agent is given the picture itself, to look at what it made. */
	"picture.get": { args: {
		url: Url;
		/** Width in pixels. */
		width: number;
		/** Wait up to 20 seconds for the picture of what is there now, instead of answering the last one. True for an agent unless it says false. */
		wait?: boolean;
		/** Height; from its shape when left out. */
		height?: number;
		/** Light or dark. */
		theme?: "light" | "dark";
	}; answer: {
		/** Where the picture is served. */
		url?: string;
		/** The content version it shows. */
		version?: string;
		/** True when a newer one is being made. */
		stale?: boolean;
	} };
	/** Every app, built in and the person's own. */
	"app.list": { args: Record<string, unknown>; answer: App[] };
	/** The apps that open a file, the one chosen for its kind first (D.10): "Open with". */
	"app.openers": { args: {
		/** The file's URL: #asset/… or file:///…. */
		url: string;
	}; answer: {
		/** The app. */
		app: string;
		/** Its title. */
		title: string;
		/** The kind it calls the file. */
		kind?: string;
		/** Whether it is the one the file opens in. */
		chosen: boolean;
	}[] };
	/** Stop and start a server app. */
	"app.restart": { args: {
		/** The app's name. */
		app: string;
	}; answer: void };
	/** The last lines a server app wrote. */
	"app.logs": { args: {
		/** The app's name. */
		app: string;
		/** How many; 200 when left out. */
		lines?: number;
	}; answer: {
		/** The lines. */
		text?: string;
	} };
	/** The person's settings: theme, accent colour, language, shortcuts, sync, screen reader support. */
	"settings.read": { args: Record<string, unknown>; answer: Json };
	/** Change settings. */
	"settings.update": { args: {
		/** The settings to set. */
		set: Record<string, unknown>;
	}; answer: void };
	/** The accounts agents can be paid by, per runtime. */
	"account.list": { args: Record<string, unknown>; answer: {
		/** The account. */
		id: string;
		/** Its runtime. */
		runtime: string;
		/** Its title. */
		title?: string;
		/** machine (this Mac's own login), api (an API key) or folder (another Claude Code login). */
		kind?: string;
		/** The agents that use it. */
		agents?: string[];
	}[] };
	/** Add an account for agents to be paid by: an API key, or the folder of another Claude Code login. */
	"account.add": { args: {
		/** A name to tell it from the others. */
		title: string;
		/** Its runtime; claude when left out. */
		runtime?: string;
		/** An API key. Kept on this machine and never answered by any call. */
		key?: string;
		/** The folder of a Claude Code login (its CLAUDE_CONFIG_DIR). */
		folder?: string;
	}; answer: {
		/** The account. */
		id: string;
		/** Its runtime. */
		runtime: string;
		/** Its title. */
		title?: string;
		/** api or folder. */
		kind?: string;
	} };
	/** Remove an account. Agents it paid for go back to this Mac's own login. */
	"account.remove": { args: {
		/** The account's id. */
		account: string;
	}; answer: void };
}

/** Every event: what it carries. */
export interface Events {
	/** The list of canvases, cards or apps changed. */
	"deck.changed": {
		/** Which list. */
		what?: "canvases" | "cards" | "apps" | "home";
	};
	/** A canvas changed. */
	"canvas.changed": {
		/** The canvas's name. */
		canvas?: string;
		/** The version after. */
		version?: string;
		caller?: Caller;
		/** What changed, in words. */
		summary?: string;
		/** The page the change came from, when a page made it. */
		page?: unknown;
	};
	/** A card's code changed; the page refreshes or restyles it. */
	"card.changed": {
		url?: Url;
		/** The parts that changed. */
		files?: string[];
		/** The version after. */
		version?: string;
		caller?: Caller;
	};
	/** A card's or app's state changed; the card hears it. */
	"state.changed": {
		url?: Url;
		/** The keys that changed. */
		keys?: string[];
		/** The version after. */
		version?: string;
		caller?: Caller;
		/** The state after. */
		state?: Json;
		/** Set quietly: told to no agent (D.12). */
		quiet?: boolean;
	};
	/** What a card or app exposes changed. */
	"exposure.changed": {
		url?: Url;
		exposure?: Exposure;
	};
	/** The core asks the page to run a control on a card or app it has open. */
	"control.request": {
		/** The request's id. */
		request?: string;
		url?: Url;
		/** The control. */
		control?: string;
		args?: Json;
		/** The page asked to run it: the one that has the card or app running. Other pages leave it. */
		page?: number;
		/** Who asked for it: an agent's marks carry its name (D.13). */
		caller?: Caller;
	};
	/** A running control says how far it has got. */
	"control.progress": {
		url?: Url;
		/** The control. */
		control?: string;
		/** 0 to 1. */
		fraction?: number;
		/** In words. */
		message?: string;
	};
	/** A window opened, closed, moved, came forward or changed mode. */
	"window.changed": {
		window?: Window;
		/** What happened. */
		change?: "opened" | "closed" | "moved" | "focused" | "mode";
		caller?: Caller;
	};
	/** The desktop in front changed. */
	"desktop.changed": {
		/** The canvas's name, or "home". */
		canvas?: string;
		caller?: Caller;
	};
	/** The workspace changed on another device. */
	"workspace.changed": {
		workspace?: Json;
		/** The page that made the change, which already shows it. */
		page?: unknown;
		/** Who made the change: a camera an agent, a card or an app sets is followed by the page showing that canvas. */
		caller?: Caller;
	};
	/** An agent was made, changed or removed, or its status changed. */
	"agent.changed": {
		agent?: Agent;
		/** True when it was removed. */
		removed?: boolean;
	};
	/** One more event of an agent's conversation. */
	"agent.event": {
		/** The agent's id. */
		agent?: string;
		event?: AgentEvent;
	};
	/** Where an agent is working on a canvas. */
	"agent.presence": {
		/** The agent's id. */
		agent?: string;
		/** The canvas's name. */
		canvas?: string;
		/** The items it is changing. */
		items?: string[];
		position?: {
			/** x */
			x?: number;
			/** y */
			y?: number;
		};
		/** One line. */
		status?: string;
		/** When the mark goes. */
		expires?: number;
	};
	/** A progress story changed. */
	"progress.changed": {
		story?: Story;
	};
	/** A link's target is gone. */
	"link.broken": {
		item?: Url;
		href?: Url;
		/** The target's last known title. */
		lastTitle?: string;
	};
	/** A server app's state changed. */
	"app.changed": {
		app?: App;
	};
	/** Settings changed. */
	"settings.changed": {
		settings?: Json;
	};
	/** A newer picture of a canvas, a card or a frame is ready. */
	"picture.changed": {
		url?: Url;
		/** Light or dark. */
		theme?: string;
		/** The size it was made at. */
		width?: number;
		/** Where it is served. */
		picture?: string;
	};
	/** A canvas's outline was remade, at most every 500 ms for one canvas: the canvas changed, or the colour of a card on it did. */
	"outline.changed": Outline;
	/** What is put on a PDF changed, or the PDF was rewritten; pages showing it hear it. */
	"pdf.changed": {
		/** The PDF. */
		url?: string;
		state?: PdfState;
		/** The version after. */
		version?: string;
		caller?: Caller;
		/** The PDF itself was rewritten: read it again. */
		rebased?: boolean;
	};
	/** A file an app or card is opened on changed (D.10): written by a page, an agent or another program. Every page showing an instance on it hears on("open"). */
	"open.changed": {
		/** The file's URL, as instances name it: #asset/… or file:///…. */
		url?: string;
		/** The file's history's version after. */
		version?: string;
		caller?: Caller;
	};
}

export type CallName = keyof Calls;
export type Args<N extends CallName> = Calls[N]["args"];
export type Answer<N extends CallName> = Calls[N]["answer"];
export type EventName = keyof Events;

/** The calls that change something, by what they change. */
export const CHANGES: Partial<Record<CallName, "document" | "deck">> = {
	"canvas.create": "deck",
	"canvas.rename": "deck",
	"canvas.remove": "deck",
	"canvas.untrash": "deck",
	"canvas.insert": "document",
	"canvas.update": "document",
	"canvas.delete": "document",
	"canvas.move": "document",
	"canvas.restore": "document",
	"turn.undo": "document",
	"home.update": "deck",
	"card.create": "deck",
	"card.restore": "deck",
	"card.label": "deck",
	"card.duplicate": "deck",
	"card.remove": "deck",
	"state.set": "deck",
	"state.delete": "deck",
	"state.forget": "deck",
	"link.repair": "document",
	"agent.create": "deck",
	"agent.update": "deck",
	"agent.reset": "deck",
	"agent.remove": "deck",
	"document.sync": "deck",
	"document.write": "deck",
	"document.restore": "deck",
	"file.write": "deck",
	"file.move": "deck",
	"file.remove": "deck",
	"asset.put": "deck",
	"pdf.change": "deck",
	"pdf.rebase": "deck",
	"pdf.extract": "deck",
	"pdf.restore": "deck"
};
