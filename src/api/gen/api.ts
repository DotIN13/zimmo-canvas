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
	work?: Work;
	/** When it was made. */
	created?: number;
	/** True while it is still called after its runtime: at its first start it is told to give itself a name and a face, and this goes once it, or the person, has set either. */
	namesItself?: boolean;
	/** Its thinking level: low, medium, high, xhigh or max. An agent with none takes the level its runtime first runs at. */
	effort?: string;
	/** Whose skills it may load: ZimmoCanvas's own, and the person's own Claude Code skills and commands. */
	skills?: ("own" | "user")[];
	/** MCP servers of the person's own, by name, each as Claude Code takes them. */
	mcp?: Record<string, unknown>;
	can?: RuntimeCan;
	usage?: Usage;
	/** Messages waiting for its turn to end. */
	queue?: Queued[];
	/** Words added to its running turn that it has not read yet (a runtime with can.recall). They join the conversation when it reads them. */
	steers?: Steer[];
	/** True when Stop held its queue: nothing more starts until it is let go. */
	held?: boolean;
	/** null for an agent that is not a personal assistant; for one, { send: "ask" | "sure" | "always", answers: boolean } (3.21): whether it sends work without the person's yes, and whether it answers workers' questions for them. */
	assistant?: unknown;
	/** With the agents' sandbox on (3.23): the listed folders this agent may use, by path; null or left out for all of them. It narrows the person's list, never widens it. */
	folders?: string[];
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
	/** The agent that did it, when known. */
	agent?: Url;
	/** Its one picture. */
	picture?: Picture;
	/** When it was begun. */
	since?: number;
	/** When it was done. */
	at?: number;
}

/** What an agent was asked last and how far that is (spec E.1), whether or not it is a task: progress.read answers only tasks, which the narrator's reports make. Null for an agent never asked anything. */
export interface Work {
	/** The id of its task, or the one its task will have once a report is written on it. */
	id: string;
	/** What was asked, its first line. */
	asked: string;
	/** How far it got. */
	status: "working" | "done" | "stuck" | "dropped";
	/** When it started. */
	started?: number;
	/** When it last changed. */
	updated?: number;
}

/** A task and its report (spec E.4): what was asked, the agents on it, the finding, the steps with their pictures, what was made, and the open question. */
export interface Story {
	/** The task's id, "t_" and letters. */
	id: string;
	/** The agent the task is with now (its lead). */
	agent: Url;
	/** Every agent that has worked on it, first to last. */
	agents?: Url[];
	/** What was asked, as a title. */
	task: string;
	/** Its name: what it is for, in a few words (at most six, 40 characters), set by the narrator; null until then, when what was asked stands in. */
	title?: string;
	/** What the work found or did, in one short sentence, with its number when there is one; shown under the title. */
	finding?: string;
	/** The picture that shows the finding. */
	hero?: Picture;
	/** Where the work stands. */
	status: "working" | "done" | "stuck" | "dropped";
	/** The id of the step in hand. */
	current?: number;
	/** The steps. */
	steps: Step[];
	/** What the work made, kept by the core from what the agent did, the latest last. */
	made?: {
		url: Url;
		/** Its title. */
		title?: string;
		/** The newest picture of it the agent took. */
		still?: string;
	}[];
	/** null, or { text, ask } when the agent waits on an answer. */
	question?: unknown;
	/** How this work connects to other agents'. */
	relations?: {
		agent: Url;
		/** waits on, same canvas, … */
		relation: string;
	}[];
	/** When the story last changed. */
	updated?: number;
	/** Who told the story last: the narrator, the agent's own plan, or the person. */
	by?: "agent" | "narrator" | "person";
	/** What started it: { kind: message | agent | card | app, url? }. */
	from?: Record<string, unknown>;
	/** When it started. */
	started?: number;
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
	/** For an item inside others, the URL of the outermost: the one lying on the canvas itself. */
	inside?: string;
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
	/** A server app's state, or an app that builds (D.14): building while its build command runs, ready when its last build was good, failed with why. */
	status?: "stopped" | "starting" | "running" | "waiting" | "building" | "ready" | "failed";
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
	/** The page it draws in front of the canvas and its windows (D.16), as its app.json names it; left out when it has none. */
	layer?: string;
	/** When its last good build finished, in epoch milliseconds (D.14). */
	built?: number;
	/** Its repository (D.15), when it has one or is pinned. */
	git?: {
		/** Where it is kept, as the pin says; null when it is on this machine only. */
		repo?: unknown;
		/** The commit its files are at here. */
		commit?: unknown;
		/** The person's own, or someone else's. */
		from?: "mine" | "theirs";
		/** True when the commit here is the one the deck's pin names. */
		pinned?: boolean;
		/** What last went wrong fetching, merging or sending it, in words. */
		problem?: string;
	};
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

/** A picture for a step or a task (spec E.4). The work itself: item { url } (a canvas item or card); image { url } (a deck picture, or a screenshot by its file:/// address, which is copied in); compare { before, after } and gallery { items }, each of them an item, image or video; video { url } and audio { url } (files of the deck). Or free HTML, often begun from a template (progress.templates), shown by the page in a box of its own in the kit's look with scripts and outside addresses taken out; or data the page draws: checks { passed, runs }; diff { files: [{ path, added, removed }] }; chart { title, unit, labels, values }; sources { items: [{ title, url }] }; progress { done, of, left? }; quote { text }. Any may have a caption. */
export interface Picture {
	/** Which picture. */
	kind: "item" | "image" | "compare" | "gallery" | "video" | "audio" | "chart" | "checks" | "diff" | "sources" | "progress" | "quote" | "html";
	/** For html: the picture, up to 24 KB. An <img> of an #asset/ address loads that file, of an #item/ or #card/ address shows it as it is now; a link to a deck address opens it. */
	html?: string;
	/** For html: the template it began from, if any. */
	template?: string;
	/** Words under the picture, up to 300 characters. */
	caption?: string;
	/** For item, image, video and audio: what it shows. */
	url?: string;
	/** What that is called. */
	title?: string;
	/** The picture of it as it was then, kept by the core ("/pictures/<name>.webp"); without one it is drawn as it is now. */
	still?: string;
	/** True when the core chose it from what the agent made or looked at; it follows the work until the narrator sets one. */
	auto?: boolean;
}

/** One notification (spec B.9). */
export interface Notification {
	/** The core's id, "n_" and letters. */
	id: string;
	/** The sender's own key: sent again with the same key, it is changed, never repeated. */
	key?: string;
	/** What it is. */
	kind: "ask" | "approval" | "review" | "stopped" | "done" | "info";
	/** Who sent it. */
	from: Caller;
	/** The task it belongs to. */
	task?: string;
	/** The question or the finding, one line. */
	title: string;
	/** A line of why. */
	text?: string;
	/** A small picture. */
	picture?: Url;
	/** What Go there opens. */
	where: Url;
	/** Up to three. */
	answers?: {
		/** Its id. */
		id: string;
		/** Its words. */
		label: string;
		/** The likeliest answer. */
		main?: boolean;
		/** For an app or a card: the control pressing it runs. */
		control?: string;
		/** That control's arguments. */
		args?: Record<string, unknown>;
	}[];
	/** Where it stands. */
	state: "waiting" | "answered" | "done" | "withdrawn" | "expired";
	/** { id, label, by, at, on } once answered. */
	answer?: Record<string, unknown>;
	/** The person has seen it. */
	seen?: boolean;
	/** How many more of its sender's were folded into it. */
	folded?: number;
	/** When it was sent. */
	created: number;
	/** When it last changed. */
	updated: number;
	/** When it stops waiting. */
	expires?: number;
	/** The person set it aside: it leaves the center. */
	dismissed?: boolean;
}

/** What an agent's runtime can do beyond turns (spec E.8); a control shows only for what it declares. */
export interface RuntimeCan {
	/** Words added to a running turn: taken at its next step, or not at all (they queue). */
	steer?: "next-step" | "none";
	/** True when it says when it read words added to a turn, and gives them back before: until then they wait unread, and agent.recall takes them back. */
	recall?: boolean;
	/** It has slash commands of its own. */
	commands?: boolean;
	/** Whether the person can shorten its conversation with /compact. */
	compact?: "manual" | "auto" | "none";
	/** The usage figures it reports. */
	usage?: ("tokens" | "cost" | "context" | "limits")[];
	/** It can go back to an earlier message. */
	rewind?: boolean;
	/** It can start a second agent from an earlier message. */
	fork?: boolean;
	/** It picks its conversation up after a restart, on another account too. */
	resume?: boolean;
	/** Whether it lists the models its account can use. */
	models?: "listed" | "fixed";
	/** The thinking levels it takes; empty when none. */
	effort?: string[];
	/** Pictures attached are sent as pictures. */
	images?: boolean;
	/** Whose skills it can load: ZimmoCanvas's own, and the person's. */
	skills?: ("own" | "user")[];
	/** It can be given MCP servers of the person's. */
	mcp?: boolean;
	/** Settings it applies without a restart. */
	live?: ("model" | "effort" | "permission")[];
}

/** A slash command (spec 3.22). */
export interface Command {
	/** Its name, without the slash. */
	name: string;
	/** What it does. */
	about?: string;
	/** A hint of what it takes, if anything. */
	args?: string;
	/** Where it comes from: ZimmoCanvas, the runtime itself, a skill, or the person's own. */
	from: "zimmo" | "runtime" | "skill" | "user";
}

/** A message waiting for the turn in progress to end. */
export interface Queued {
	/** The turn it will be. */
	turn: string;
	/** The words. */
	message: string;
	/** What it is about. */
	subject?: string;
	/** Files and items sent along. */
	attachments?: Url[];
	/** Who sent it. */
	from?: Record<string, unknown>;
}

/** Words added to a running turn that the agent has not read yet: agent.recall takes them back until it has. */
export interface Steer {
	/** Its id, to take it back by. */
	steer: string;
	/** The turn it was added to. */
	turn: string;
	/** The words. */
	message: string;
	/** What it is about. */
	subject?: string;
	/** Files and items sent along. */
	attachments?: Url[];
	/** Who sent it. */
	from?: Record<string, unknown>;
}

/** One plan limit of an account. */
export interface Limit {
	/** Which window: five_hour, seven_day, monthly; seven_day_<model> for one model's own week. */
	window: string;
	/** How much of it is used, 0 to 1; null when its runtime has not said. */
	used?: number;
	/** When it resets, epoch ms. */
	resets?: number;
	/** Whether it still allows turns. */
	status?: "allowed" | "warning" | "rejected";
	/** The model a limit of its own is for, as its runtime names it. */
	title?: string;
}

/** How far an account's plan is used, as its runtime last said. */
export interface AccountLimits {
	/** The account's id. */
	account: string;
	/** Its plan, as its runtime names it, when known. */
	plan?: string;
	/** Its limits. */
	limits: Limit[];
	/** When its runtime said them, epoch ms. */
	at?: number;
	/** Its runtime was asked just now and gave no answer: the limits are the last known. */
	failed?: boolean;
}

/** What an agent's runtime last said of its usage. */
export interface Usage {
	/** Tokens of the last turn. */
	tokens?: number;
	/** Its cost in US dollars, when known. */
	cost?: number;
	context?: {
		/** Tokens in the conversation now. */
		used?: number;
		/** The most it holds. */
		max?: number;
	};
	/** The account's plan limits, when it has them. */
	limits?: Limit[];
	/** When this was said, epoch ms. */
	at?: number;
}

/** A model an account can use. */
export interface ModelChoice {
	/** What to set as the agent's model. */
	id: string;
	/** Its name. */
	title: string;
	/** A line on what it is good for. */
	about?: string;
	/** Thinking levels it takes. */
	effort?: string[];
	/** The thinking level it runs at when none is asked for, once a session has said it. */
	effortDefault?: string;
}

/** One separate task of an assistant's plan: it goes whole to one agent. */
export interface AssistantTask {
	/** The task in a few plain words. */
	title: string;
	/** What the agent is to do, whole. */
	brief: string;
	/** The agent it goes to; null for a new agent proposed. */
	agent?: string;
	/** A new agent proposed for it: { name, brief, model, effort, face?, account? }. */
	new?: Record<string, unknown>;
	/** How it goes: started now, added to the agent's running turn, or queued behind its work. */
	how: "start" | "steer" | "queue";
	/** For queue: how many wait before it. */
	ahead?: number;
	/** Why this agent, in a few words. */
	why?: string;
	/** Whether the assistant is sure of the choice. */
	sure?: boolean;
	/** Where it is. */
	state: "planned" | "sent" | "done" | "failed" | "stopped" | "dropped";
	/** The agent's turn it is, once sent. */
	turn?: string;
	/** The agent's closing words, once it ended. */
	said?: string;
	/** The agent it was with before, when moved. */
	movedFrom?: string;
}

/** A personal assistant's routing card (3.21): the separate tasks of one message of the person's, and who takes each. */
export interface AssistantPlan {
	/** The plan's id. */
	id: string;
	/** The assistant's id. */
	agent: string;
	/** When it was made. */
	at?: number;
	/** Waiting for the person, sent, or dropped. */
	state: "waiting" | "sent" | "dropped";
	/** What the assistant found out first: [{ from: agent id, said }]. */
	learned?: (Record<string, unknown>)[];
	/** One for each separate task the person asked for. */
	tasks: AssistantTask[];
	/** The assistant's rule when it was made: ask, sure or always. */
	send?: string;
	/** Whether it could go without the person. */
	alone?: boolean;
}

/** How sync between this machine and the cloud stands (spec B.7). */
export interface SyncStatus {
	/** Whether sync is on for this machine: on from signing in, false while the person has paused it. */
	on: boolean;
	/** Where sync stands: off; on with no account; waiting for the code to be typed; joining the line; everything sent and taken; changes still going; no line to the cloud; or something the person must look at. */
	state: "off" | "signed-out" | "waiting" | "joining" | "in-sync" | "sending" | "offline" | "problem";
	/** The cloud's address. */
	cloud?: unknown;
	/** The account this machine is signed in to: id, email, name. */
	account?: unknown;
	/** This machine as the account knows it: id, name. */
	machine?: unknown;
	/** The id of the account's deck, which this machine holds: the first machine's deck became it, and every machine signed in joins that one. */
	deck?: unknown;
	/** The name the account's deck goes by in the cloud; null until the cloud has said which deck is the account's. */
	name?: unknown;
	/** The last of the deck's changes this machine holds. */
	number?: number;
	/** How many histories hold changes the cloud has not confirmed. */
	waiting: number;
	/** What needs the person, in words. */
	problems: string[];
	/** While signing in: the code to type, the address to open, and until when. */
	code?: unknown;
	/** Bytes over which a file waits to be asked for, on this machine. */
	large?: number;
	/** Files another machine has that are too large to fetch unasked: each waits for sync.fetch. */
	files?: {
		url: Url;
		size: number;
	}[];
	/** The last comparison with the cloud: { at, compared, differed }, differed being the histories whose copy here was replaced; null before the first. */
	checked?: unknown;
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
		/** Its box on a canvas is always as tall as its contents, so nothing in it scrolls; true when left out. False keeps the size's height, for contents that are meant to scroll. */
		grow?: boolean;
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
	/** The page says how tall a card's contents are at a width. A placement that grows with them is made as tall: the item named, or with a url every one of that width. */
	"card.measured": { args: {
		/** The card, when no one placement of it was looked at. */
		url?: Url;
		/** The canvas of the item. */
		canvas?: string;
		/** The item showing the card. */
		item?: string;
		/** The width the contents are laid out in. */
		width: number;
		/** How tall they are. */
		height: number;
		/** How wide they would be on their own; more than width when they are too wide for the card. */
		across?: number;
		/** They fill whatever box they are given, so it is the box that says how tall they are. */
		follows?: boolean;
	}; answer: void };
	/** A card's or app's state, with its computed values; or, with at, its own state as it stood then. With since (and until), the deltas between two points instead. Nothing is pushed to an agent unless it subscribes (state.subscribe): reading is how an agent catches up to a point in time. */
	"state.read": { args: {
		/** The card or app, or an instance of one (its own state). */
		url: Url;
		/** A JSON pointer to one value. */
		pointer?: string;
		/** A point in time to read the whole state as it stood: a version (from card.history) or a time in milliseconds since 1970. A card's or an app's own state only; now when left out. */
		at?: Json;
		/** Read deltas instead of the whole state: the changes made after this point (a version or a time), oldest first, as { deltas: [{ version, time, by, key, before, after }] }. */
		since?: Json;
		/** With since, the last point to read deltas to (a version or a time); now when left out. */
		until?: Json;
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
	/** Follow a card's or app's state: the person's changes to it are told to you as deltas as they come (each changed key, before and after; never the whole state), one message for everything changed within three seconds, until state.unsubscribe. Answers the version the deltas follow from, and the whole state too with full. No agent is told of a state it does not follow. */
	"state.subscribe": { args: {
		/** The card or app, or an instance of one. */
		url: Url;
		/** Answer the whole state now too; only the version when left out. */
		full?: boolean;
	}; answer: {
		/** The state followed. */
		url: Url;
		/** Whether the agent follows it now. */
		subscribed: boolean;
		/** Its version now. */
		version?: string;
		/** The whole state now, when asked for with full. */
		state?: Json;
	} };
	/** Stop following a card's or app's state. */
	"state.unsubscribe": { args: {
		/** The card or app, or an instance of one. */
		url: Url;
	}; answer: {
		/** The state followed. */
		url: Url;
		/** Whether the agent follows it now. */
		subscribed: boolean;
		/** Its version now. */
		version?: string;
		/** Never given. */
		state?: Json;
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
		/** Only these kinds: canvas, app, agent, card, item, asset, conversation (words in agents' conversations). */
		kinds?: string[];
		/** How many; 24 when left out. */
		limit?: number;
	}; answer: Found[] };
	/** The person's workspace: the desktop in front, each canvas's camera and windows, and which agent's chat is open. */
	"workspace.read": { args: Record<string, unknown>; answer: Json };
	/** Change part of the workspace: a camera, or which agent's chat is open. */
	"workspace.update": { args: {
		/** { camera: { canvas, x, y, zoom } }, { home: Camera }, { composer: { agent, open, shown, minimized } } (open true opens the chat with that agent beside the others that are open, as a link to it does; false closes it; shown lists every agent whose chat is open, the one in front last; minimized lists the agents whose chats are in the tray). */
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
		can?: RuntimeCan;
	}[] };
	/** Installs a runtime ZimmoCanvas keeps for itself (its Descriptor's install.managed), or brings it up to date, into ZimmoCanvas's own folder; the person never installs one. Done on a runtime's first use and once a day unless Settings, Agents, turns updates off. Agents of a runtime that changed start anew between turns. */
	"runtime.install": { args: {
		/** The runtime's id: codex, opencode, pi, antigravity… */
		runtime: string;
	}; answer: {
		/** Its id. */
		runtime?: string;
		/** The packages installed, by name, with their versions. */
		versions?: Record<string, unknown>;
		/** Whether anything changed. */
		updated?: boolean;
	} };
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
		/** { color, emoji, svg }: a colour as #rrggbb, and one emoji or a drawing that starts with <svg. */
		face?: Record<string, unknown>;
		/** True when the name is only what it is called for now (its runtime's): at its first start the agent is told to give itself a name and a face. */
		namesItself?: boolean;
		/** What it may do without asking; edit when left out. */
		permission?: "ask" | "edit" | "auto";
		/** Its thinking level: low, medium, high, xhigh, max; the model's own when left out. */
		effort?: string;
		/** Whose skills it may load; ZimmoCanvas's own when left out. */
		skills?: ("own" | "user")[];
		/** MCP servers of the person's own, by name. */
		mcp?: Record<string, unknown>;
		/** Makes it a personal assistant: { send, answers }; sending when sure and answering when left out. An assistant needs no permission: it only reads and routes. The person's alone to set. */
		assistant?: unknown;
		/** With the agents' sandbox on (3.23): the listed folders this agent may use, by path; null or left out for all of them. It narrows the person's list, never widens it. */
		folders?: string[];
	}; answer: Agent };
	/** Change an agent's name, face, model, account, brief or permission; model, thinking level and permission apply at once when the runtime can, else at its next start. An agent may change its own name and face, and is told to at its first start when it was made with namesItself. */
	"agent.update": { args: {
		/** The agent's id. */
		agent: string;
		/** The fields to set: name, face ({ color: "#rrggbb", emoji, svg }, replaced whole), model, account, brief, permission, effort, skills, mcp, assistant ({ send, answers } or null), and folders (the listed folders it may use, or null for all). */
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
	/** Send an agent a message. During a turn it is added to the turn when the runtime can be steered and `when` is not "after"; else it queues behind the turn. From a card or an app it queues unless `when` says "now" outright, as a composer does for words the person typed in it. A message that starts with one of ZimmoCanvas's commands (/status, /usage, /model, /help) is answered by the core. */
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
		/** During a turn: now adds it to the running turn when the runtime can be steered; after queues it. Left out, it is now for the person and after for a card, an app or an agent. */
		when?: "now" | "after";
	}; answer: {
		/** The turn it started or queued. */
		turn?: string;
		/** True when it was added to the running turn. With a runtime that can recall, the words then wait in Agent.steers until the agent reads them. */
		steered?: boolean;
		/** What the core said back, for one of its own commands. */
		answer?: string;
		/** For /rewind: the words of the turn gone back past, to send again or change. */
		message?: string;
		/** For /context: the breakdown, as agent.context answers it. */
		context?: Record<string, unknown>;
	} };
	/** An agent's queue: list it, edit or remove one message, move one, send one now (added to the turn when the runtime can be steered), or let a held queue go on. */
	"agent.queue": { args: {
		/** The agent's id. */
		agent: string;
		/** What to do; list when left out. */
		action?: "list" | "edit" | "remove" | "move" | "now" | "release";
		/** The queued message's turn. */
		turn?: string;
		/** For edit: the new words. */
		message?: string;
		/** For move: its new place, from 0. */
		to?: number;
	}; answer: Queued[] };
	/** Take back words added to an agent's running turn that it has not read yet (Agent.steers): its runtime drops them, and they were never said. Answers the words, for the field they go back to. Refused as a conflict once the agent has read them. */
	"agent.recall": { args: {
		/** The agent's id. */
		agent: string;
		/** The id of the words, from Agent.steers. */
		steer: string;
	}; answer: {
		/** The words taken back. */
		message: string;
		/** What they were about. */
		subject?: string;
		/** Files and items sent along with them. */
		attachments?: Url[];
	} };
	/** The slash commands an agent takes: ZimmoCanvas's own and its runtime's. */
	"agent.commands": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: Command[] };
	/** A ZimmoCanvas skill's text (how to draw, make a card or an app, every canvas item, what cards are handed, every call, how to narrate or assist): read the one the job needs. With no name, each skill's name and what it is for. */
	"skill.read": { args: {
		/** The skill: drawing, card-authoring, app-authoring, canvas-items, bridge, api, narrating, assisting. Left out, the list. */
		name?: string;
	}; answer: Json };
	/** Start an agent's runtime with no turn, as the person switches to it, so its own commands (/compact) and how full its conversation is show before the first message. Answers once the runtime is ready and has listed its commands, having asked what fills its window when the runtime can say. Nothing is sent to the model. */
	"agent.wake": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: {
		/** Whether its runtime is running now. */
		running: boolean;
	} };
	/** Take an agent's conversation back to before one of its turns. With undo, the changes its turns made from there on are taken back too. */
	"agent.rewind": { args: {
		/** The agent's id. */
		agent: string;
		/** The turn to go back to before. */
		turn: string;
		/** Also take back what its turns changed from there on. */
		undo?: boolean;
	}; answer: {
		/** The words of that turn, to send again or change. */
		message?: string;
		/** How many turns' changes were taken back. */
		undone?: number;
	} };
	/** Start a second agent from one of an agent's turns: the same record, a copy of the conversation up to that turn. */
	"agent.fork": { args: {
		/** The agent's id. */
		agent: string;
		/** The turn to start from, included. */
		turn: string;
		/** The new agent's name; the old one's, with "(fork)", when left out. */
		name?: string;
	}; answer: Agent };
	/** An agent's conversation as Markdown. */
	"agent.export": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: {
		/** A file name for it. */
		name?: string;
		/** The conversation. */
		markdown?: string;
	} };
	/** What fills an agent's context window, part by part, as its runtime says it: the system prompt, built-in tools, ZimmoCanvas and MCP tools, skills, memory files, helper agents, the conversation, what is kept for compacting and what is free, each with its tokens and, for the larger ones, what is inside. The runtime is started for it when it is not running. Only a runtime whose can.context is true answers. */
	"agent.context": { args: {
		/** The agent's id. */
		agent: string;
	}; answer: {
		/** The model the window is the model's. */
		model?: string;
		/** Tokens in use. */
		used?: number;
		/** The window's size in tokens. */
		max?: number;
		/** [{ id, name, tokens, kind: used | free | reserve | deferred, items?: [{ name, tokens }] }], in the order the window holds them. */
		parts?: (Record<string, unknown>)[];
	} };
	/** What agents' turns used: tokens and cost, by agent, by day and by the account that paid, and each account's plan limits as last known. */
	"usage.read": { args: {
		/** Only this agent. */
		agent?: string;
		/** How many days back; 30 when left out. */
		days?: number;
		/** How many minutes the page's time zone is behind UTC, as getTimezoneOffset says, so days are the page's own; 0 when left out. */
		offset?: number;
	}; answer: {
		/** Totals by day, agent and account, newest first. */
		days?: {
			/** The day, YYYY-MM-DD, in the core's time zone. */
			day?: string;
			/** The agent's id. */
			agent?: string;
			/** The account that paid; null for turns from before turns said it. */
			account?: string;
			/** Turns. */
			turns?: number;
			/** Tokens. */
			tokens?: number;
			/** US dollars, when known. */
			cost?: number;
		}[];
		/** Plan limits by account. */
		accounts?: AccountLimits[];
	} };
	/** Ask each account's runtime how far its plan is used, with no turn and no cost, and answer what is then known. Takes a second or two. */
	"usage.limits": { args: Record<string, unknown>; answer: AccountLimits[] };
	/** The models an account can use, as its runtime last listed them, else the runtime's own list. */
	"models.list": { args: {
		/** The runtime; claude when left out. */
		runtime?: string;
		/** The account's id; the server's Claude login when left out. */
		account?: string;
	}; answer: ModelChoice[] };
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
	/** Tasks and their reports, newest first: one task, an agent's tasks, or all of them. */
	"progress.read": { args: {
		/** A task's id. */
		task?: string;
		/** An agent's id: the tasks it worked on. */
		agent?: string;
		/** At most this many; 100 when left out. */
		limit?: number;
	}; answer: Story[] };
	/** An agent says what it is about to do on its task, before it starts: the task and its steps with goal and expectation. */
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
	/** Change a task's report step by step; the narrator's call. */
	"progress.update": { args: {
		/** The task's id. */
		task?: string;
		/** Or an agent: the task it is on now. */
		agent?: string;
		/** With an agent: begin a new task for it, though it is on one. Say what was asked with setTask. */
		new?: boolean;
		/** The changes, applied in order. */
		changes: (Record<string, unknown>)[];
	}; answer: Story };
	/** The templates a task's picture may start from: free HTML with the page's t- classes, each with what it is for. */
	"progress.templates": { args: Record<string, unknown>; answer: {
		/** Its name, as a picture's template. */
		name: string;
		/** What it is for. */
		use: string;
		/** Its HTML, with example words and addresses to replace. */
		html: string;
	}[] };
	/** An agent says where it is working on a canvas. On Zimmo Cloud, the person at a page says it, for the others editing the canvas with them (C.9). */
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
		/** Where it is on the server. */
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
	/** Read a text file of the deck, or anywhere on the server by a file:/// URL (D.10). A picture (png, jpg, gif, webp, up to 5 MB) is handed to an agent to look at, answered as { picture, type, bytes }; a PDF is read with pdf.extract. */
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
	/** The files in a folder of the deck, or on the server by a file:/// URL. */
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
	/** Where a folder chooser starts (3.23): the person's own folders on the server (Home, Desktop, Documents, Downloads and the like) and its disks (C:, D: on Windows; / and mounted disks on macOS and Linux), each with its path and file:/// URL. */
	"file.places": { args: Record<string, unknown>; answer: {
		/** The home folder's file:/// URL. */
		home?: string;
		/** [{ name, path, url, kind }]. */
		places?: (Record<string, unknown>)[];
		/** [{ name, path, url, kind: "disk" }]. */
		drives?: (Record<string, unknown>)[];
	} };
	/** Makes a folder on the server by its file:/// URL: a folder chooser's New folder. */
	"file.folder": { args: {
		/** The new folder's file:/// URL. */
		url: string;
	}; answer: {
		/** Its URL. */
		url?: string;
		/** Its path on the server. */
		path?: string;
	} };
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
	/** Save a picture or another file into assets/, under a project: its bytes as base64, whole (up to 64 MB) or in parts (more, upload; up to 2 GB), or a file of the deck or the server copied in by its address (from; up to 64 MB). Answers its #asset/ address, which cards, apps and reports load. */
	"asset.put": { args: {
		/** The project's folder; shared when left out. */
		project?: string;
		/** The file's name; the copied file's own when left out. */
		name?: string;
		/** Its bytes, base64; or from. */
		base64?: string;
		/** A file to copy in instead of base64: a deck URL, a path inside the deck, or a file:/// URL. Its name is kept unless name says another. */
		from?: string;
		/** True when base64 is one part of the file and more follow: the answer names the upload and says how many bytes are in. A large file is sent this way, in order, so that how far it is can be shown; every part says the project and the name. */
		more?: boolean;
		/** The upload a first part was answered, on each part after it. The part without more is the last: the file is saved and its address answered. */
		upload?: string;
		/** True, with upload alone, to give that upload up: its parts are removed and nothing is saved. */
		stop?: boolean;
	}; answer: {
		url?: Url;
		/** After a part with more: what the next part names. */
		upload?: string;
		/** After a part with more: how many bytes of the file are in. */
		received?: number;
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
		/** For a card: the box it is laid out in, as where it is placed at another size than its own. Its own size when left out. */
		size?: {
			width: number;
			height: number;
		};
		/** Light or dark. */
		theme?: "light" | "dark";
	}; answer: {
		/** Where the picture is served. */
		url?: string;
		/** The content version it shows. */
		version?: string;
		/** True when a newer one is being made. */
		stale?: boolean;
		/** For a card: the size of what is in it, at the width of its card.json. */
		contents?: {
			/** How wide it is; more than the card's width when it is too wide for it. */
			width: number;
			/** How tall it is. */
			height: number;
		};
		/** What does not fit, and what to do about it. */
		note?: string;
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
	/** Build an app now with the command its app.json names (D.14), or once more after a build that runs; answers how it ended. */
	"app.build": { args: {
		/** The app's name. */
		app: string;
	}; answer: {
		/** True when it built. */
		ok: boolean;
		/** Why it did not: the last lines of its log. */
		error?: string;
	} };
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
	/** The person's settings: theme, accent colour, quiet hours, language, shortcuts, sync, screen reader support. */
	"settings.read": { args: Record<string, unknown>; answer: Json };
	/** Change settings, and answer them as they now are, with their version (one more with each change). What agents may reach (agents.sandbox: { on, folders: [{ path, access: read | write | block }] }) and the folders apps may open files from (filesystem) are the person's to change, by hand or through an app such as Settings; an agent or a card is refused. A list is better changed one entry at a time, with sandbox.update and filesystem.update. */
	"settings.update": { args: {
		/** The settings to set. */
		set: Record<string, unknown>;
	}; answer: Json };
	/** Change the agents' sandbox (agents.sandbox.folders in the settings): add a folder agents may use when the sandbox is on, change its access (read only, read and write, or blocked), or take it out (no access), on the list as it is now (3.23). The deck is always open and is never listed. Answers the settings, with their version. The person's alone: an agent or a card is refused. */
	"sandbox.update": { args: {
		/** The folder's, or a blocked path's, whole path on the server. */
		path: string;
		/** Read only, read and write, or blocked; left out or null, it is taken out of the list. */
		access?: "read" | "write" | "block" | null;
	}; answer: Json };
	/** Change what apps may open on the server's filesystem (filesystem in the settings): add a folder Documents and Preview may open files from (a place), or take it out (remove), on the list as it is now (3.13). It gives agents no access. Answers the settings, with their version. The person's alone: an agent or a card is refused. */
	"filesystem.update": { args: {
		/** The folder, as a file:/// URL. */
		url: Url;
		/** Take it out rather than add it. */
		remove?: boolean;
	}; answer: Json };
	/** The accounts agents can be paid by, per runtime. */
	"account.list": { args: Record<string, unknown>; answer: {
		/** The account. */
		id: string;
		/** Its runtime. */
		runtime: string;
		/** Its title. */
		title?: string;
		/** machine (the runtime's own login on the server: Claude's always, another runtime's once signed in from here, id server-<runtime>), login (a sign-in kept in its own folder), api (an API key) or folder (another Claude Code login). */
		kind?: string;
		/** The agents that use it. */
		agents?: string[];
	}[] };
	/** Add an API key for agents to be paid by. A Claude subscription or Console account is signed in with account.signin instead, into a folder ZimmoCanvas makes and keeps. */
	"account.add": { args: {
		/** A name to tell it from the others. */
		title: string;
		/** Its runtime; claude when left out. */
		runtime?: string;
		/** An API key. Kept on the server and never answered by any call. */
		key?: string;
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
	/** Signs in to an account of an agent runtime, the way the runtime's own CLI does, into a folder of its own: start answers the sign-in page to open (and, for a device code, the code to enter there); code hands the runtime the code the browser shows at the end and answers the account; status says where it is (a sign-in can finish in the browser alone, as a device code always does); cancel stops it. One at a time. ZimmoCanvas keeps no tokens: the runtime writes its credentials into the account's folder. */
	"account.signin": { args: {
		/** What to do. */
		action: "start" | "code" | "status" | "cancel";
		/** For start: the runtime to sign in to (claude when left out). */
		runtime?: string;
		/** For start: one of the ways the runtime's Descriptor lists in auth.login, such as Claude's subscription or api, Codex's chatgpt, or google. */
		method?: string;
		/** For code: what the browser showed. */
		code?: string;
	}; answer: {
		/** Where the sign-in is. */
		phase?: "none" | "starting" | "link" | "done" | "failed";
		/** The sign-in page to open. */
		url?: string;
		/** A device code to enter on the sign-in page, when the runtime signs in that way. */
		code?: string;
		/** Whether a code from the browser is handed back with code; false when the sign-in ends by itself. */
		paste?: boolean;
		/** The account made: { id, runtime, title, kind: "login", method, email?, org?, plan?, replaced? }; for a way that signs in the runtime's own login on the server (auth.login shared, Antigravity's), no account is kept and this is { id: "server", runtime, kind: "server", shared: true, title, email? }. */
		account?: Record<string, unknown>;
		/** The runtime's own words, when it failed. */
		message?: string;
	} };
	/** Remove an account. Agents it paid for go back to the server's Claude login. */
	"account.remove": { args: {
		/** The account's id. */
		account: string;
	}; answer: void };
	/** Send the person a notification (spec B.9): a question, something to review, or something to know. Sent again with the same key, the one already sent is changed. */
	"notify.send": { args: {
		/** Your own key for it. */
		key?: string;
		/** An agent sends info or review; an app or a card any of these. */
		kind: "ask" | "approval" | "review" | "done" | "info";
		/** The question or the finding, up to 80 characters. */
		title: string;
		/** A line of why, up to 200. */
		text?: string;
		/** A small picture: a deck URL. */
		picture?: Url;
		/** The exact place Go there opens. */
		where: Url;
		/** Up to three. */
		answers?: {
			/** Its id. */
			id: string;
			/** Its words. */
			label: string;
			/** The likeliest answer. */
			main?: boolean;
			/** For an app or a card: the control pressing it runs. */
			control?: string;
			/** That control's arguments. */
			args?: Record<string, unknown>;
		}[];
		/** The task it belongs to. */
		task?: string;
		/** When it stops waiting, epoch milliseconds. */
		expires?: number;
	}; answer: {
		/** Its id. */
		id: string;
	} };
	/** Change a notification you sent, by its id or your key. */
	"notify.update": { args: {
		/** Its id. */
		id?: string;
		/** Or your key. */
		key?: string;
		/** New words. */
		title?: string;
		/** A new line of why. */
		text?: string;
		/** A new picture. */
		picture?: Url;
		/** A new place. */
		where?: Url;
		/** Up to three. */
		answers?: {
			/** Its id. */
			id: string;
			/** Its words. */
			label: string;
			/** The likeliest answer. */
			main?: boolean;
			/** For an app or a card: the control pressing it runs. */
			control?: string;
			/** That control's arguments. */
			args?: Record<string, unknown>;
		}[];
		/** Settled: done, or not needed any more. */
		state?: "done" | "withdrawn";
	}; answer: Notification };
	/** Take back a notification you sent that is not needed any more. */
	"notify.withdraw": { args: {
		/** Its id. */
		id?: string;
		/** Or your key. */
		key?: string;
	}; answer: void };
	/** Notifications, newest first: every one for the person, a sender's own for anyone else. */
	"notify.list": { args: {
		/** Only these. */
		state?: "waiting" | "answered" | "done" | "withdrawn" | "expired";
		/** Only those changed after this. */
		since?: number;
		/** At most this many; 200 when left out. */
		limit?: number;
	}; answer: Notification[] };
	/** The person answers a notification with one of its answers. */
	"notify.answer": { args: {
		/** Its id. */
		id: string;
		/** The answer's id. */
		answer: string;
		/** Where it was answered. */
		on?: "center" | "banner" | "elsewhere";
	}; answer: Notification };
	/** The person has seen these notifications. */
	"notify.seen": { args: {
		/** Their ids. */
		ids: string[];
	}; answer: void };
	/** The person sets these aside: settled ones leave the center, and one that waited stops waiting. */
	"notify.dismiss": { args: {
		/** Their ids. */
		ids: string[];
	}; answer: void };
	/** Every agent a personal assistant may send work to (not the narrator, not an assistant): what it is for, its model and how costly it is, what it is doing now, how much waits for it, whether it can take words into a running turn, and its recent tasks. */
	"agent.roster": { args: Record<string, unknown>; answer: (Record<string, unknown>)[] };
	/** An assistant asks a worker a short question that starts no work: added to its running turn when it can be, else answered in a short turn. At most three out at once. The answer comes back to the assistant as a message. */
	"assistant.ask": { args: {
		/** The worker's id. */
		agent: string;
		/** The question. */
		question: string;
		/** What it is about. */
		about?: Url;
	}; answer: {
		/** The question's id. */
		asked?: string;
		/** The worker. */
		agent?: string;
		/** The worker's turn it went to. */
		turn?: string;
		/** True when it was added to a running turn. */
		steered?: boolean;
	} };
	/** An assistant's routing card: one row for each separate task the person asked for, never parts of one task. Each goes whole to one agent (to: its id), or to a new agent it proposes (to: { new: { name, brief, model, effort } }). Shown in the conversation for the person to send, unless the assistant's rule lets it go at once (always; or sure, with every row sure). A new agent always waits for the person. */
	"assistant.plan": { args: {
		/** The tasks: { title, brief, to, how: start | steer | queue, why, sure }. */
		tasks: (Record<string, unknown>)[];
		/** What was found out first: [{ from, said }]. */
		learned?: (Record<string, unknown>)[];
	}; answer: {
		plan?: AssistantPlan;
		/** Whether it went at once. */
		sent?: boolean;
		/** For a plan that went: [{ task, agent, turn, steered }]. */
		tasks?: (Record<string, unknown>)[];
	} };
	/** Sends a waiting plan: each task not dropped goes whole to its agent, a new agent is made first. The person sends from the card, with changes, in the page or in an app that shows the card; the assistant itself only a plan its rule lets go alone. */
	"assistant.send": { args: {
		/** The plan's id. */
		plan: string;
		/** The person's changes: [{ task: number, to?: agent id, how?, drop?: true, new?: { name, brief, model, effort } }]. */
		changes?: (Record<string, unknown>)[];
	}; answer: {
		plan?: AssistantPlan;
		/** True. */
		sent?: boolean;
		/** [{ task, agent, turn, steered }]. */
		tasks?: (Record<string, unknown>)[];
	} };
	/** Drops a waiting plan: nothing is sent. The person drops it from the card, in the page or in an app that shows the card. */
	"assistant.drop": { args: {
		/** The plan's id. */
		plan: string;
	}; answer: AssistantPlan };
	/** Hands a task an assistant sent to another worker: taken off the first (out of its queue, or its turn stopped), and sent to the other with where it stands. A task added to a running turn cannot be moved alone. */
	"assistant.move": { args: {
		/** The worker that has it. */
		agent: string;
		/** Its turn. */
		turn: string;
		/** The other worker. */
		to: string;
	}; answer: {
		plan?: AssistantPlan;
		/** The new worker. */
		agent?: string;
		/** Its turn. */
		turn?: string;
	} };
	/** Stops a task an assistant sent: out of its worker's queue, or its turn stopped. */
	"assistant.stop": { args: {
		/** The worker that has it. */
		agent: string;
		/** Its turn. */
		turn: string;
	}; answer: AssistantPlan };
	/** An assistant answers a worker's question for the person, on a task it sent, and says where the answer comes from. Never a permission: those are the person's. The person can change the answer. */
	"assistant.reply": { args: {
		/** The question's notification id. */
		id: string;
		/** The answer. */
		answer: string;
		/** Where it comes from: "your message at 10:02", an item. */
		from: string;
	}; answer: unknown };
	/** The person changes an answer an assistant gave a worker; the worker is told. */
	"assistant.overrule": { args: {
		/** The notification id. */
		id: string;
		/** The person's answer. */
		answer: string;
	}; answer: unknown };
	/** An assistant's plans, newest first. */
	"assistant.plans": { args: {
		/** The assistant's id; an assistant's own when it asks. */
		agent?: string;
	}; answer: AssistantPlan[] };
	/** How sync between this machine and the cloud stands (spec B.7): whether it is on, the account and machine, what is still waiting to be sent, and what needs the person. */
	"sync.status": { args: Record<string, unknown>; answer: SyncStatus };
	/** Sign this machine in to an account on the cloud. Answers a short code and an address: the person opens the address on any device, signs in there and types the code, and this machine is then a machine of that account. The password never reaches this machine. The person's alone. */
	"sync.signin": { args: {
		/** The cloud's address; the one already set when left out. */
		cloud?: string;
		/** What this machine is called in the account's list; the computer's own name when left out. */
		name?: string;
	}; answer: SyncStatus };
	/** Sign this machine out: its key is thrown away and the account forgets it. The deck stays as it is on this machine. The person's alone. */
	"sync.signout": { args: Record<string, unknown>; answer: SyncStatus };
	/** Pause sync or take it up again on this machine, or set the size over which a file waits to be asked for. Sync is on from signing in, and there is no deck to choose: an account has one. The person's alone. */
	"sync.set": { args: {
		/** False pauses sync on this machine; true takes it up again. */
		on?: boolean;
		/** Bytes over which a file stays on the machine that made it until it is asked for. */
		large?: number;
	}; answer: SyncStatus };
	/** The account, its machines and its one deck, as the cloud lists them: what Zimmo Cloud's own page shows. */
	"sync.machines": { args: Record<string, unknown>; answer: {
		/** The account: id, email, name. */
		account: Record<string, unknown>;
		/** Each machine signed in: id, name, made, seen, and here for the one asking. */
		machines: (Record<string, unknown>)[];
		/** The account's deck as the cloud holds it; null until a machine has signed in. Its number is 0 until a machine has synced something. */
		deck: unknown;
	} };
	/** Remove a machine from the account: its key stops working at once. The person's alone. */
	"sync.remove": { args: {
		/** The machine's id. */
		machine: string;
	}; answer: Json };
	/** Bring a file here that waited to be asked for because it is large: its bytes are asked of the machine that has them, and it arrives when that machine is next on the line. */
	"sync.fetch": { args: {
		/** The file: #asset/<project>/<path>. */
		url: Url;
	}; answer: Json };
	/** An app's versions, newest first: the commits of its repository (D.15), one for each agent's turn that changed it and for the person's own edits. */
	"app.versions": { args: {
		/** The app's name. */
		app: string;
		/** How many; 50 when left out. */
		limit?: number;
	}; answer: {
		/** The commit, all 40 characters. */
		commit: string;
		/** When, epoch milliseconds. */
		time: number;
		/** The agent or the person who made it. */
		by: string;
		/** What it was for. */
		message: string;
		/** True for the commit the deck's pin names. */
		pinned: boolean;
	}[] };
	/** Put an earlier version of an app back: a new commit that makes its files what they were at that one, so nothing after it is lost (D.15). */
	"app.restore": { args: {
		/** The app's name. */
		app: string;
		/** The version to put back, as app.versions lists it. */
		commit: string;
	}; answer: {
		/** The commit the app is at now. */
		commit?: unknown;
	} };
	/** Keep an app in a repository the person's other machines can fetch it from (D.15): what it holds is sent there, and the deck's pin names the repository from then on. The files about to leave are looked through for keys and passwords first. */
	"app.publish": { args: {
		/** The app's name. */
		app: string;
		/** The repository, as "github.com/you/notes" or a whole git address. It must be there already, and this machine's git must be able to send to it. */
		repo?: string;
		/** Kept for when ZimmoCanvas makes the repository itself; not used yet. */
		private?: boolean;
	}; answer: {
		/** Where it is kept. */
		repo?: string;
		/** The commit that was sent. */
		commit?: string;
	} };
	/** Add an app from a repository, at a commit (D.15). It is someone else's unless mine is true, and someone else's runs no command until the person allows exactly the commands it names. */
	"app.add": { args: {
		/** The repository, as "github.com/ada/notes" or a whole git address. */
		repo: string;
		/** The commit to install; the newest of its main branch when left out. */
		commit?: string;
		/** The app's name here; from the repository's when left out. */
		name?: string;
		/** True when the repository is the person's own. */
		mine?: boolean;
	}; answer: {
		app?: App;
	} };
	/** Move an app to a newer commit of its repository: the one given, or the newest of the branch it follows (D.15). For someone else's app this is how an update is taken; it is never taken by itself. */
	"app.update": { args: {
		/** The app's name. */
		app: string;
		/** The commit to move to. */
		commit?: string;
	}; answer: {
		/** The commit the app is at now. */
		commit?: string;
	} };
	/** Make the copy of a canvas that sharing it would send (B.10), and say what is in it: every file with its size, and what was left out and how much of it. Nothing leaves the machine. The copy holds no script, no history and nothing of who made what. */
	"share.preview": { args: {
		/** The canvas's name. */
		canvas: string;
		/** One frame of it, by its id, instead of the whole canvas. */
		frame?: string;
		/** True to send cards' own files along, for those who choose to run them (B.10); they are listed in the answer. */
		live?: boolean;
	}; answer: {
		/** The copy's title. */
		title?: string;
		/** Where the copy was written, inside the deck's own folder, for the page to draw from. */
		folder?: string;
		/** How many items are in it. */
		items?: number;
		/** How many cards and apps are in it, each as its picture and its still page. */
		cards?: number;
		files?: {
			/** The file's path in the copy. */
			path?: string;
			/** Its size in bytes. */
			size?: number;
		}[];
		/** The size of the whole copy. */
		bytes?: number;
		/** What was left out, by kind, with how many of each. */
		left?: Record<string, unknown>;
	} };
	/** Write the shared copy of a canvas (B.10) as a folder on this machine: the pen file, the pictures, the still pages. The person's own act: no agent, card or app may share. */
	"share.export": { args: {
		/** The canvas's name. */
		canvas: string;
		/** One frame of it, by its id, instead of the whole canvas. */
		frame?: string;
		/** True to send cards' own files along, for those who choose to run them (B.10); they are listed in the answer. */
		live?: boolean;
		/** Where to write it: a whole path, or one inside the deck. An empty folder, one not there yet, or an earlier copy, which is replaced. */
		folder: string;
	}; answer: {
		/** Where it was written. */
		folder?: string;
		/** How many files. */
		files?: number;
		/** Their size together. */
		bytes?: number;
		/** What was left out, by kind. */
		left?: Record<string, unknown>;
	} };
	/** Share a canvas through the cloud (B.10): the copy share.preview shows is sent, and the answer is the link. The copy holds no script, no history, no prompts and nothing of who made what. The person's own act: no agent, card or app may share. */
	"share.create": { args: {
		/** The canvas's name. */
		canvas: string;
		/** One frame of it, by its id, instead of the whole canvas. */
		frame?: string;
		/** Who may look: "link" for anyone who has the link (the default), or a list of people's addresses, who then sign in to look. */
		who?: unknown;
		/** False to let it be looked at but not forked; true when left out. */
		fork?: boolean;
		/** True to send cards' own files along, for those who choose to trust and run them (B.10). */
		live?: boolean;
		/** "published" (the default): the share changes when the person sends the canvas again. "current": it follows the canvas by itself. */
		follows?: string;
		/** A licence line shown with it. */
		licence?: string;
	}; answer: {
		/** The share's id. */
		id?: string;
		/** Its link. */
		address?: string;
		/** Its title. */
		title?: string;
		/** The canvas it is of, where this machine made it. */
		canvas?: unknown;
		/** The one frame of the canvas it is of, when it is not the whole canvas. */
		frame?: unknown;
		/** True when this machine made it and so can send it again. */
		here?: boolean;
		/** "link", or the addresses of the people who may look. */
		who?: unknown;
		/** Whether it may be forked. */
		fork?: boolean;
		/** Whether cards' own files go along. */
		live?: boolean;
		/** "published": sent when the person says. "current": sent again by itself once the canvas has rested. */
		follows?: string;
		/** Its licence line. */
		licence?: unknown;
		/** The version people are shown. */
		version?: number;
		/** The versions still kept. */
		versions?: number[];
		/** When it was made. */
		made?: number;
		/** When it last changed. */
		updated?: number;
		/** How often it was looked at: { count, days: { "2026-12-14": 3 } }. Counted by day and nothing else: who looked is never kept. */
		seen?: Record<string, unknown>;
		/** What was sent, when this call sent a copy: { files, bytes, left }. */
		sent?: Record<string, unknown>;
		/** True when whoever runs the cloud took it down: nobody is shown it. */
		down?: boolean;
		/** How many times it was reported. */
		reports?: number;
	} };
	/** Send a shared canvas as it is now, as the share's next version (B.10). Nothing is sent when the copy would show nothing new. Only on the machine that made the share. */
	"share.update": { args: {
		/** The share: its id or its link. */
		share: string;
	}; answer: {
		/** The share's id. */
		id?: string;
		/** Its link. */
		address?: string;
		/** Its title. */
		title?: string;
		/** The canvas it is of, where this machine made it. */
		canvas?: unknown;
		/** The one frame of the canvas it is of, when it is not the whole canvas. */
		frame?: unknown;
		/** True when this machine made it and so can send it again. */
		here?: boolean;
		/** "link", or the addresses of the people who may look. */
		who?: unknown;
		/** Whether it may be forked. */
		fork?: boolean;
		/** Whether cards' own files go along. */
		live?: boolean;
		/** "published": sent when the person says. "current": sent again by itself once the canvas has rested. */
		follows?: string;
		/** Its licence line. */
		licence?: unknown;
		/** The version people are shown. */
		version?: number;
		/** The versions still kept. */
		versions?: number[];
		/** When it was made. */
		made?: number;
		/** When it last changed. */
		updated?: number;
		/** How often it was looked at: { count, days: { "2026-12-14": 3 } }. Counted by day and nothing else: who looked is never kept. */
		seen?: Record<string, unknown>;
		/** What was sent, when this call sent a copy: { files, bytes, left }. */
		sent?: Record<string, unknown>;
		/** False when the canvas shows nothing new and nothing was sent. */
		changed?: boolean;
		/** True when whoever runs the cloud took it down: nobody is shown it. */
		down?: boolean;
		/** How many times it was reported. */
		reports?: number;
	} };
	/** Change how a share stands (B.10): who may look, whether it may be forked, whether cards' own files go along, how it follows its canvas. */
	"share.set": { args: {
		/** The share: its id or its link. */
		share: string;
		/** Who may look: "link" for anyone who has the link (the default), or a list of people's addresses, who then sign in to look. */
		who?: unknown;
		/** False to let it be looked at but not forked; true when left out. */
		fork?: boolean;
		/** True to send cards' own files along, for those who choose to trust and run them (B.10). */
		live?: boolean;
		/** "published" (the default): the share changes when the person sends the canvas again. "current": it follows the canvas by itself. */
		follows?: string;
		/** A licence line shown with it. */
		licence?: string;
	}; answer: {
		/** The share's id. */
		id?: string;
		/** Its link. */
		address?: string;
		/** Its title. */
		title?: string;
		/** The canvas it is of, where this machine made it. */
		canvas?: unknown;
		/** The one frame of the canvas it is of, when it is not the whole canvas. */
		frame?: unknown;
		/** True when this machine made it and so can send it again. */
		here?: boolean;
		/** "link", or the addresses of the people who may look. */
		who?: unknown;
		/** Whether it may be forked. */
		fork?: boolean;
		/** Whether cards' own files go along. */
		live?: boolean;
		/** "published": sent when the person says. "current": sent again by itself once the canvas has rested. */
		follows?: string;
		/** Its licence line. */
		licence?: unknown;
		/** The version people are shown. */
		version?: number;
		/** The versions still kept. */
		versions?: number[];
		/** When it was made. */
		made?: number;
		/** When it last changed. */
		updated?: number;
		/** How often it was looked at: { count, days: { "2026-12-14": 3 } }. Counted by day and nothing else: who looked is never kept. */
		seen?: Record<string, unknown>;
		/** What was sent, when this call sent a copy: { files, bytes, left }. */
		sent?: Record<string, unknown>;
		/** True when whoever runs the cloud took it down: nobody is shown it. */
		down?: boolean;
		/** How many times it was reported. */
		reports?: number;
	} };
	/** Take a share away (B.10): its link opens nothing from then on, at any version. Forks already made stay with whoever made them. */
	"share.revoke": { args: {
		/** The share: its id or its link. */
		share: string;
	}; answer: unknown };
	/** The shares of the account this machine is signed in to (B.10), newest first, each with its link, who may look and how often it was looked at. */
	"share.list": { args: {
		/** Only the shares of this canvas. */
		canvas?: string;
	}; answer: {
		shares?: {
			/** The share's id. */
			id?: string;
			/** Its link. */
			address?: string;
			/** Its title. */
			title?: string;
			/** The canvas it is of, where this machine made it. */
			canvas?: unknown;
			/** The one frame of the canvas it is of, when it is not the whole canvas. */
			frame?: unknown;
			/** True when this machine made it and so can send it again. */
			here?: boolean;
			/** "link", or the addresses of the people who may look. */
			who?: unknown;
			/** Whether it may be forked. */
			fork?: boolean;
			/** Whether cards' own files go along. */
			live?: boolean;
			/** "published": sent when the person says. "current": sent again by itself once the canvas has rested. */
			follows?: string;
			/** Its licence line. */
			licence?: unknown;
			/** The version people are shown. */
			version?: number;
			/** The versions still kept. */
			versions?: number[];
			/** When it was made. */
			made?: number;
			/** When it last changed. */
			updated?: number;
			/** How often it was looked at: { count, days: { "2026-12-14": 3 } }. Counted by day and nothing else: who looked is never kept. */
			seen?: Record<string, unknown>;
			/** What was sent, when this call sent a copy: { files, bytes, left }. */
			sent?: Record<string, unknown>;
			/** True when whoever runs the cloud took it down: nobody is shown it. */
			down?: boolean;
			/** How many times it was reported. */
			reports?: number;
		}[];
	} };
	/** Make a canvas of this deck from someone's shared canvas (B.10). Its items and pictures arrive as they are; each card arrives as its picture, with its still page to look inside, and runs nothing until the canvas is trusted. What arrives is checked file by file and taken in by the same allowlist a copy is made from. The fork is the forker's own from then on. */
	"canvas.fork": { args: {
		/** The share's link, or the whole path of an exported copy's folder on this machine. */
		address: string;
		/** What to call the fork; the share's title when left out. */
		title?: string;
		/** The Home group to put it in. */
		group?: string;
		/** True to trust it at once (canvas.trust), when its cards' own files came along. */
		trust?: boolean;
	}; answer: {
		/** The fork's name. */
		canvas?: string;
		/** Its title. */
		title?: string;
		/** Who shared it. */
		owner?: unknown;
		/** The version it was made from. */
		version?: number;
		/** How many items arrived. */
		items?: number;
		/** How many cards arrived, as pictures. */
		cards?: number;
		/** Whether the cards' own files came along, so the canvas can be trusted. */
		live?: boolean;
		/** Whether it was trusted at once. */
		trusted?: boolean;
	} };
	/** Where a forked canvas came from (B.10): the share, its owner, the version the fork holds, and what is trusted. */
	"canvas.origin": { args: {
		/** The canvas's name. */
		canvas: string;
		/** True to ask the share whether its owner has a newer version. */
		check?: boolean;
	}; answer: unknown };
	/** Bring the owner's newer version into a fork (B.10). Item by item and field by field: what the owner changed is taken where the forker left it alone, and what the forker changed stays. Cards that were trusted keep running the code that was trusted. */
	"canvas.take": { args: {
		/** The fork's name. */
		canvas: string;
	}; answer: {
		/** The fork's name. */
		canvas?: string;
		/** The version the fork now holds. */
		version?: number;
		/** False when the owner has nothing newer. */
		changed?: boolean;
		/** Items the owner added. */
		added?: number;
		/** Items the owner changed, taken. */
		updated?: number;
		/** Items the owner took off, taken off here. */
		removed?: number;
		/** Items the forker had changed, left as they are. */
		kept?: number;
		/** The version whose cards run here, when the canvas is trusted. */
		trusted?: unknown;
	} };
	/** Trust a forked canvas (B.10): its cards become cards of this deck and run their own code, with everything a card may do. Given to the version the fork holds; a newer version taken later runs nothing new until it is trusted too. The person's alone to give. */
	"canvas.trust": { args: {
		/** The fork's name. */
		canvas: string;
	}; answer: {
		/** The fork's name. */
		canvas?: string;
		/** The version that is trusted. */
		version?: number;
		cards?: {
			/** The item the card stands at. */
			item?: string;
			/** The card it now runs as. */
			card?: string;
			/** Its title. */
			title?: string;
		}[];
	} };
	/** Take back the trust given to a forked canvas (B.10): its cards go back to pictures, and their code is put in the trash. */
	"canvas.untrust": { args: {
		/** The fork's name. */
		canvas: string;
	}; answer: {
		/** The fork's name. */
		canvas?: string;
		/** How many cards were taken away. */
		cards?: number;
	} };
	/** Compare what this machine holds with what the cloud holds, now and not at the hour (B.7). For each history both have the same changes of, a short name of its state is compared; one held differently is damaged on one side: this machine's copy goes to the trash, the cloud's takes its place, and a notification says so. The answer comes in sync.status as checked. */
	"sync.check": { args: Record<string, unknown>; answer: unknown };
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
	/** A file in assets/ was written or removed; a card that loads it starts again. */
	"asset.changed": {
		url?: Url;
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
	/** Words of an agent's reply as they are written (E.2 delta): only the new words, not kept; the closing message holds them whole. */
	"agent.delta": {
		/** The agent's id. */
		agent?: string;
		/** The turn they belong to. */
		turn?: string;
		/** The new words. */
		text?: string;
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
	/** Where another person is working on a canvas edited together on Zimmo Cloud (C.9). Said to the other pages that follow the canvas; a time that has passed takes the mark away. */
	"person.presence": {
		/** Their page, by a name that lasts as long as it is open. */
		person?: string;
		/** The person's name. */
		name?: string;
		/** The colour they are drawn in. */
		color?: string;
		/** The canvas's name. */
		canvas?: string;
		/** The items they have selected. */
		items?: string[];
		position?: {
			/** x */
			x?: number;
			/** y */
			y?: number;
		};
		/** When the mark goes. */
		expires?: number;
	};
	/** A task or its report changed. */
	"progress.changed": {
		task?: Story;
	};
	/** A link's target is gone. */
	"link.broken": {
		item?: Url;
		href?: Url;
		/** The target's last known title. */
		lastTitle?: string;
	};
	/** A server app's state changed, or an app's build started, ended or failed. */
	"app.changed": {
		app?: App;
	};
	/** Settings changed: the settings as they now are, with their version. */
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
		/** For a card laid out in a box of another size than its own: that box. */
		size?: {
			width?: number;
			height?: number;
		};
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
	/** A notification was sent, changed, answered or settled. */
	"notify.changed": {
		notification: Notification;
	};
	/** The person answered a notification; for its sender. */
	"notify.answered": {
		/** Its id. */
		id: string;
		/** Its sender's key. */
		key?: string;
		from?: Caller;
		/** { id, label }. */
		answer: Record<string, unknown>;
	};
	/** An agent's queue changed. */
	"queue.changed": {
		/** The agent's id. */
		agent?: string;
		/** The queue now. */
		queue?: Queued[];
		/** Whether it is held. */
		held?: boolean;
	};
	/** An agent's runtime told its usage. */
	"agent.usage": {
		/** The agent's id. */
		agent?: string;
		usage?: Usage;
	};
	/** An assistant's plan was made or changed. */
	"assistant.planned": {
		/** The assistant's id. */
		agent?: string;
		plan?: AssistantPlan;
	};
	/** An assistant's plan was sent. */
	"assistant.sent": {
		/** The assistant's id. */
		agent?: string;
		plan?: AssistantPlan;
		/** [{ task, agent, turn, steered }]. */
		tasks?: (Record<string, unknown>)[];
	};
	/** A worker answered an assistant's question. */
	"assistant.answered": {
		/** The assistant's id. */
		agent?: string;
		/** The question's id. */
		asked?: string;
		/** The worker. */
		from?: string;
		/** Its words. */
		answer?: string;
	};
	/** A runtime ZimmoCanvas keeps for itself was installed or brought up to date. */
	"runtime.changed": {
		/** Its id. */
		runtime?: string;
		/** The packages installed, with their versions. */
		versions?: Record<string, unknown>;
	};
	/** Sync's state changed: it went on or off line, something was sent or taken, or something needs the person. */
	"sync.changed": SyncStatus;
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
	"card.measured": "deck",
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
	"file.folder": "deck",
	"file.move": "deck",
	"file.remove": "deck",
	"asset.put": "deck",
	"pdf.change": "deck",
	"pdf.rebase": "deck",
	"pdf.extract": "deck",
	"pdf.restore": "deck",
	"app.restore": "deck",
	"app.publish": "deck",
	"app.add": "deck",
	"app.update": "deck",
	"share.create": "deck",
	"share.update": "deck",
	"share.set": "deck",
	"share.revoke": "deck",
	"canvas.fork": "deck",
	"canvas.take": "document",
	"canvas.trust": "deck",
	"canvas.untrust": "deck"
};
