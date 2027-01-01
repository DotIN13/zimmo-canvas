// An agent's work as a feed, drawn (spec 3.5): newest first, each thing it did an entry with its
// time, its own words, the pictures it made or looked at, the lines it changed, and the steps it
// took folded under it. A press on a picture or a file opens it to be looked at closely; each can
// be put with the message being written.
//
// What a conversation holds is gathered by feed.ts. A chat keeps only the newest events, so the
// feed reads the earlier ones itself, a stretch at a time. It draws only while it is shown, and a
// row again only when what it shows changed.
//
// A picture is what its file holds now. When the file last changed says whether it was made in the
// entry that names it, and whether it has changed since.

import { ArrowUp, Bot, Check, ChevronDown, ChevronRight, Circle, CircleDot, FileDiff, Images, Files, MessageSquarePlus, TriangleAlert } from "lucide";
import type { Bridge } from "../../bridge/face.ts";
import { h, icon, KEY, morphElement, type Child } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { clock, day, moment } from "../../apps/shared/time.ts";
import { KINDS, kindOf } from "../../look/kinds.ts";
import { feedOf, tally, type Entry, type FileEdit, type Line, type Step, type Touched } from "./feed.ts";
import type { Agents } from "./live.ts";
import type { Said } from "./made.ts";
import { markdown } from "./markdown.ts";
import type { Talk } from "./talk.ts";
import { thingLists } from "./things.ts";
import { toolIcon } from "./thread.ts";

export interface FeedDoes {
	/** Follows a URL pressed in it. */
	open(url: string): void;
	/** Puts a file with the message being written. */
	attach(url: string, name: string): void;
}

export interface Feed {
	readonly element: HTMLElement;
	/** Shown or put away with its tab; shown, it is drawn. */
	show(on: boolean): void;
	dispose(): void;
}

type Only = "all" | "edits" | "pictures" | "files";

/** How many entries show at first and are added at a time, and how many events are read at once. */
const PAGE = 15;
const STRETCH = 1500;
/** How many lines of a change show before the rest are asked for, and how many pictures: three rows of three. */
const LINES = 9;
const PICTURES = 9;
/** A file changed this near an entry's time was changed in it, in milliseconds. */
const NEAR = 4000;

/** What the core said of a picture: whether it can be shown, and when its file last changed. */
type Look = { state: "asked" | "there" | "gone" | "kept"; changed?: number };

export function feedView(zimmo: Bridge, agents: Agents, talk: Talk, does: FeedDoes): Feed {
	// the events it read itself go before the chat's own: with the newest part of those gone the two would no longer meet
	talk.mayForget(() => {
		if (on) return false;
		[older, first, readFrom] = [[], Number.POSITIVE_INFINITY, ""];
		return true;
	});
	const list = h("div", { class: "z-feed-list", role: "feed", "aria-label": "Feed" });
	const bar = h("div", { class: "z-feed-bar" });
	const news = h("button", { class: "z-feed-news", type: "button", hidden: true, onclick: () => list.scrollTo({ top: 0, behavior: "smooth" }) });
	const element = h("div", { class: "z-feed", role: "tabpanel", "aria-label": "Feed" }, bar, h("div", { class: "z-feed-hold" }, news, list));

	let on = false;
	let disposed = false;
	/** The events before those the chat keeps, and whether there are more before them. */
	let older: Said[] = [];
	let reading = false;
	let first = Number.POSITIVE_INFINITY;
	let most = PAGE;
	let only: Only = "all";
	let entries: Entry[] = [];
	let readFrom = "";
	let seen = 0;
	let timer = 0;
	let drawnAt = 0;
	/** What is opened: an entry's steps, one step's detail, a file's lines, more words, more pictures. */
	const opened = new Set<string>();
	/** A file's lines shown at first, folded by the person. */
	const folded = new Set<string>();
	const looks = new Map<string, Look>();
	const things = thingLists(zimmo, agents, { open: does.open, changed: () => soon() });
	const drawn = new Map<string, { from: string; element: Element }>();

	const toggle = (key: string, set = opened) => {
		if (!set.delete(key)) set.add(key);
		draw();
	};

	// ---- reading

	/** Reads earlier events until there are enough entries to show, or none are left. */
	async function readEarlier(): Promise<void> {
		if (reading || disposed) return;
		reading = true;
		const had = gather().length;
		try {
			for (let round = 0; round < 20 && first > 1; round++) {
				const from = Math.max(1, first - STRETCH);
				const more = (await zimmo.call("agent.events", { agent: talk.agent, range: [from, first - 1] })) as unknown as Said[];
				if (disposed) return;
				first = from;
				older = [...more, ...older];
				if (gather().length >= Math.max(PAGE, had + PAGE)) break;
			}
		} catch {
			// what is read already stays, and the button to read more with it
		}
		reading = false;
		draw();
	}

	function gather(): Entry[] {
		const now = talk.events();
		const from = `${older.length} ${older[0]?.seq ?? 0} ${now.length} ${now.at(-1)?.seq ?? 0} ${talk.folder()}`;
		if (from === readFrom) return entries;
		readFrom = from;
		const known = older.at(-1)?.seq ?? 0;
		entries = feedOf([...older, ...now.filter((event) => event.seq > known)], talk.folder());
		return entries;
	}

	// ---- pictures

	/** Where the page loads a picture from: one outside the deck is served for the event that names it. */
	const addressOf = (one: Touched): string => {
		if (one.url.startsWith("/")) return one.url;
		const address = zimmo.file(one.url);
		return /^file:/i.test(one.url) ? `${address}&agent=${encodeURIComponent(talk.agent)}&seq=${one.seq}` : address;
	};
	const lookOf = (one: Touched): Look => {
		const known = looks.get(one.url);
		if (known) return known;
		const look: Look = { state: "asked" };
		looks.set(one.url, look);
		void fetch(addressOf(one), { method: "HEAD" }).then(
			(answer) => {
				const changed = Number(answer.headers.get("x-changed"));
				look.state = answer.ok ? "there" : answer.status === 403 ? "kept" : "gone";
				if (changed > 0) look.changed = changed;
				soon();
			},
			() => ((look.state = "gone"), soon()),
		);
		return look;
	};
	/** What an entry can show of the pictures it names. One a command only named counts when its file is of that time. */
	const picturesOf = (entry: Entry): { shown: { one: Touched; word: string }[]; kept: Touched[]; gone: number } => {
		const shown: { one: Touched; word: string }[] = [];
		const kept: Touched[] = [];
		let gone = 0;
		for (const one of entry.pictures) {
			const look = lookOf(one);
			const here = look.changed !== undefined && look.changed >= entry.time - NEAR && look.changed <= entry.end + NEAR;
			if (one.maybe && !here) continue;
			if (look.state === "asked") continue;
			if (look.state === "gone") {
				gone++;
				continue;
			}
			// one the core does not serve can still be named
			if (look.state === "kept") {
				kept.push(one);
				continue;
			}
			const since = look.changed !== undefined && look.changed > entry.end + NEAR;
			shown.push({ one, word: here ? (one.again ? "Updated" : "Made") : since ? "Changed since" : "Opened" });
		}
		// what it made says more than what it looked at
		return { shown: shown.sort((a, b) => Number(a.word === "Opened" || a.word === "Changed since") - Number(b.word === "Opened" || b.word === "Changed since")), kept, gone };
	};

	// ---- opening

	/**
	 * Opens a file beside the chat: a PDF in its own app, a picture in Pictures with the others of its
	 * entry, anything else in Code with what the agent changed marked. Both are one window that shows
	 * what was pressed last, asked for through their state (apps/shared/asked.ts).
	 */
	async function openFile(entry: Entry, url: string, seq: number): Promise<void> {
		const kind = kindOf(url);
		if (kind === "pdf") return does.open(url);
		const looked = kind === "picture" || kind === "video" || kind === "sound";
		const edit = entry.edits.find((one) => one.url === url);
		const ask = {
			url,
			agent: talk.agent,
			seq,
			at: Date.now(),
			...(looked
				? { among: picturesOf(entry).shown.map(({ one }) => ({ url: one.url, seq: one.seq })) }
				: { lines: (edit?.lines ?? []).filter((one) => one.kind === "add").slice(0, 400).map((one) => one.text.slice(0, 500)), changed: entry.edits.slice(0, 100).map((one) => one.url) }),
		};
		const app = looked ? "#app/pictures" : "#app/code";
		await zimmo.call("state.set", { url: app, key: "ask", value: ask }).catch(() => undefined);
		// from a chat's window it opens in the room beside that, so both can be used at once
		const chat = zimmo.instance.open?.startsWith("#agent/") ? window.frameElement?.getBoundingClientRect() : undefined;
		const tall = window.parent.innerHeight;
		const room = chat ? chat.left - 28 : 0;
		if (!chat || room < 420) return does.open(app);
		// one already open stays where the person has it
		const open = ((await zimmo.call("window.list", {}).catch(() => [])) as { url: string }[]).some((one) => one.url === app);
		const [width, height] = [Math.min(room, looked ? 720 : 980), Math.min(tall - 160, 660)];
		const place = open ? {} : { x: Math.round(chat.left - 14 - width), y: Math.max(64, Math.min(Math.round(chat.top), tall - 90 - height)), width: Math.round(width), height: Math.round(height) };
		await zimmo.call("window.open", { url: app, ...place }).catch(() => does.open(app));
	}

	const addButton = (url: string, name: string) =>
		h("button", { class: "z-feed-add", type: "button", title: "Add to chat", "aria-label": `Add ${name} to chat`, onclick: (event: Event) => (event.stopPropagation(), does.attach(url, name)) }, icon(MessageSquarePlus, 14));

	// ---- the parts of an entry

	const pictureGrid = (entry: Entry, pictures: { one: Touched; word: string }[]): Child => {
		if (!pictures.length) return null;
		const key = `pictures ${entry.seq}`;
		const all = opened.has(key) || only === "pictures";
		const shown = all ? pictures : pictures.slice(0, PICTURES);
		const rest = pictures.length - shown.length;
		return h(
			"div",
			{ class: "z-feed-pictures", "data-count": String(Math.min(shown.length, PICTURES)) },
			shown.map(({ one, word }, at) => {
				const over = rest > 0 && at === shown.length - 1;
				const look = looks.get(one.url);
				return h(
					"div",
					{ class: "z-feed-picture", [KEY]: `${one.url} ${word} ${look?.state} ${look?.changed ?? ""} ${over ? rest : 0}` },
					h(
						"button",
						{ class: "z-feed-look", type: "button", title: over ? `Show ${rest} more` : `${word}: ${one.name}`, "aria-label": over ? `Show ${rest} more pictures` : `Open ${one.name}`, onclick: () => (over ? toggle(key) : void openFile(entry, one.url, one.seq)) },
						h("img", { alt: one.name, loading: "lazy", src: `${addressOf(one)}${look?.changed ? `${addressOf(one).includes("?") ? "&" : "?"}v=${look.changed}` : ""}` }),
						over ? h("span", { class: "z-feed-more" }, `+${rest}`) : (word === "Changed since" || (word !== "Opened" && [1, 2, 4].includes(shown.length))) && h("span", { class: "z-feed-word", "data-word": word }, word),
					),
					!over && addButton(one.url, one.name),
				);
			}),
		);
	};

	const line = (one: Line): Child => {
		if (one.kind === "skip") return h("div", { class: "z-feed-skip", "aria-hidden": "true" });
		const sign = one.kind === "add" ? "+" : one.kind === "remove" ? "−" : " ";
		let words: Child = one.text || " ";
		if (one.mark) {
			// a change far along a line is brought into view
			const from = one.mark[0] > 60 ? one.mark[0] - 32 : 0;
			words = [from > 0 && "…", one.text.slice(from, one.mark[0]), one.mark[1] > one.mark[0] && h("mark", null, one.text.slice(one.mark[0], Math.min(one.mark[1], one.mark[0] + 400))), one.text.slice(one.mark[1], one.mark[1] + 120)];
		} else if (one.text.length > 300) words = `${one.text.slice(0, 300)}…`;
		return h("div", { class: "z-feed-line", "data-line": one.kind }, h("span", { class: "z-feed-sign" }, sign), h("span", null, words));
	};

	const editCard = (entry: Entry, edit: FileEdit, foremost: boolean): Child => {
		const key = `lines ${entry.seq} ${edit.path}`;
		const has = edit.lines.length > 0;
		const open = has && (foremost ? !folded.has(key) : opened.has(key));
		const whole = opened.has(`all ${key}`);
		// one over is shown: a button in its place would take as much room
		const shown = whole || edit.lines.length <= LINES + 1 ? edit.lines : edit.lines.slice(0, LINES);
		const name = edit.path.split("/").at(-1)!;
		const folder = edit.path.split("/").at(-2) ?? "";
		return h(
			"div",
			{ class: "z-feed-edit", "data-open": open },
			h(
				"div",
				{ class: "z-feed-file" },
				has
					? h("button", { class: "z-feed-fold", type: "button", "aria-expanded": String(open), "aria-label": `${open ? "Hide" : "Show"} what changed in ${name}`, onclick: () => toggle(key, foremost ? folded : opened) }, icon(open ? ChevronDown : ChevronRight, 14))
					: h("span", { class: "z-feed-fold" }, icon(KINDS[kindOf(edit.url)].icon, 14)),
				h("button", { class: "z-feed-name", type: "button", title: edit.path, onclick: () => void openFile(entry, edit.url, entry.seq) }, h("b", null, name), h("span", null, folder)),
				edit.known ? h("span", { class: "z-feed-count" }, edit.plus > 0 && h("span", { class: "z-feed-plus" }, `+${edit.plus}`), edit.minus > 0 && h("span", { class: "z-feed-minus" }, `−${edit.minus}`)) : h("span", { class: "z-feed-count z-muted" }, edit.how === "written" ? "Written" : "Edited"),
				addButton(edit.url, name),
			),
			open && h("div", { class: "z-feed-lines" }, shown.map(line)),
			open && shown.length < edit.lines.length && h("button", { class: "z-feed-rest", type: "button", onclick: () => toggle(`all ${key}`) }, `Show all ${edit.lines.length} lines`),
		);
	};

	const editList = (entry: Entry): Child => {
		if (!entry.edits.length) return null;
		const key = `edits ${entry.seq}`;
		const lasting = entry.edits.filter((one) => !one.scratch);
		// files kept only to work with are left to the steps, unless they are all it changed
		const all = lasting.length ? lasting : entry.edits;
		const every = opened.has(key) || only === "edits" || all.length <= 4;
		return h("div", { class: "z-feed-edits" }, (every ? all : all.slice(0, 3)).map((edit, at) => editCard(entry, edit, at === 0 && !edit.scratch)), !every && h("button", { class: "z-feed-rest", type: "button", onclick: () => toggle(key) }, `Show ${all.length - 3} more files`));
	};

	/** The files of an entry, folded to one line: its words and pictures are read without them. */
	const fileFold = (entry: Entry, files: Touched[]): Child => {
		const lasting = entry.edits.filter((one) => !one.scratch);
		const edits = lasting.length ? lasting : entry.edits;
		const names = [...new Map([...edits.map((one) => [one.url, one.path.split("/").at(-1)!] as const), ...files.map((one) => [one.url, one.name] as const)]).values()];
		if (!names.length) return null;
		const key = `fold ${entry.seq}`;
		const open = opened.has(key);
		const [plus, minus] = [edits.reduce((sum, one) => sum + one.plus, 0), edits.reduce((sum, one) => sum + one.minus, 0)];
		return h(
			"div",
			{ class: "z-feed-work" },
			h(
				"button",
				{ class: "z-feed-filebar", type: "button", "aria-expanded": String(open), onclick: () => toggle(key) },
				icon(open ? ChevronDown : ChevronRight, 14),
				h("span", { class: "z-feed-title" }, names.length === 1 ? names[0] : `${names.length} files`),
				(plus > 0 || minus > 0) && h("span", { class: "z-feed-count" }, plus > 0 && h("span", { class: "z-feed-plus" }, `+${plus}`), minus > 0 && h("span", { class: "z-feed-minus" }, `−${minus}`)),
			),
			open && h("div", { class: "z-feed-folded" }, editList(entry), fileRow(entry, files)),
		);
	};

	const fileRow = (entry: Entry, files: Touched[]): Child => {
		if (!files.length) return null;
		const key = `files ${entry.seq}`;
		const every = opened.has(key) || only === "files" || files.length <= 4;
		return h(
			"div",
			{ class: "z-feed-files" },
			(every ? files : files.slice(0, 3)).map((one) => h("span", { class: "z-feed-chip" }, h("button", { type: "button", title: decodeURIComponent(one.url.replace(/^file:\/\//, "")), "aria-label": `Open ${one.name}`, onclick: () => void openFile(entry, one.url, one.seq) }, icon(KINDS[kindOf(one.url)].icon, 13), h("span", null, one.name)), addButton(one.url, one.name))),
			!every && h("button", { class: "z-feed-rest", type: "button", onclick: () => toggle(key) }, `${files.length - 3} more`),
		);
	};

	const stepRow = (step: Step, live: boolean): Child => {
		const key = `step ${step.seq}`;
		const open = opened.has(key);
		const running = live && (step.end === undefined || step.state === "running");
		const helper = step.steps !== undefined || step.state !== undefined;
		return h(
			"li",
			null,
			h(
				"button",
				{ class: "z-feed-step", type: "button", "aria-expanded": String(open), onclick: () => toggle(key) },
				running ? h("span", { class: "z-spinner z-did-spinner", role: "img", "aria-label": "Running" }) : icon(step.failed ? TriangleAlert : helper ? Bot : toolIcon(step.name), 13),
				h("span", { class: "z-feed-title" }, step.title),
				step.failed && h("span", { class: "z-feed-failed" }, "failed"),
				h("time", { title: moment(step.time) }, clock(step.time)),
			),
			open && step.detail && h("pre", { class: "z-feed-detail" }, step.detail.length > 6000 ? `${step.detail.slice(0, 6000)}…` : step.detail),
			open && step.result && h("pre", { class: "z-feed-detail z-feed-answer" }, step.result.length > 3000 ? `${step.result.slice(0, 3000)}…` : step.result),
			open && step.steps && h("ol", { class: "z-feed-steps" }, step.steps.map((one) => stepRow(one, live))),
		);
	};

	const steps = (entry: Entry, live: boolean): Child => {
		if (!entry.steps.length) return null;
		const key = `steps ${entry.seq}`;
		const open = opened.has(key);
		const count = tally(entry);
		const now = live ? entry.steps.at(-1) : undefined;
		const took = entry.end - entry.time;
		return h(
			"div",
			{ class: "z-feed-work" },
			h(
				"button",
				{ class: "z-feed-stepbar", type: "button", "aria-expanded": String(open), onclick: () => toggle(key) },
				icon(open ? ChevronDown : ChevronRight, 14),
				now && now.end === undefined ? [h("span", { class: "z-spinner z-did-spinner", "aria-hidden": "true" }), h("span", { class: "z-feed-title" }, now.title)] : h("span", null, count.steps === 1 ? "1 step" : `${count.steps} steps`),
				took >= 60_000 && h("span", { class: "z-feed-took" }, took >= 3_600_000 ? `${Math.floor(took / 3_600_000)} h ${Math.round((took % 3_600_000) / 60_000)} min` : `${Math.round(took / 60_000)} min`),
			),
			open && h("ol", { class: "z-feed-steps" }, entry.steps.map((step) => stepRow(step, live))),
		);
	};

	const body = (entry: Entry): Child => {
		if (!entry.body) return null;
		const key = `words ${entry.seq}`;
		const long = entry.body.length > (entry.result ? 700 : 260) || entry.body.split("\n").length > (entry.result ? 14 : 5);
		const open = !long || opened.has(key);
		return h(
			"div",
			{ class: "z-feed-body", "data-cut": !open, "data-result": entry.result },
			h("div", { class: "z-md", [KEY]: `${entry.seq} ${entry.body.length}` }, markdown(entry.body, { open: does.open, file: (url) => zimmo.file(url) })),
			long && h("button", { class: "z-feed-rest", type: "button", onclick: () => toggle(key) }, open ? "Show less" : "Read more"),
		);
	};

	const row = (entry: Entry, live: boolean): HTMLElement => {
		const pictures = picturesOf(entry);
		const sender = entry.from && entry.from !== "core" ? agents.get(entry.from) : undefined;
		const word = entry.kind === "asked" ? (entry.from ? (entry.from === "core" ? "ZimmoCanvas" : `From ${sender?.name ?? "another agent"}`) : "You asked") : entry.kind === "question" ? "Question" : entry.kind === "failed" ? "Failed" : entry.result ? "Result" : "";
		const full = only === "all";
		return h(
			"article",
			{ class: "z-feed-entry", "data-kind": entry.kind, "data-live": live, "data-result": entry.result, "aria-label": entry.headline },
			h("div", { class: "z-feed-when" }, live && h("span", { class: "z-feed-live" }, "Live"), h("time", { title: moment(entry.time) }, clock(entry.time)), word && h("span", { class: "z-feed-kind" }, sender && face(sender, 16), word)),
			h("h3", null, entry.headline),
			full && body(entry),
			entry.answer !== undefined && h("p", { class: "z-feed-said" }, icon(Check, 13), entry.answer),
			(full || only === "pictures") && pictureGrid(entry, pictures.shown),
			(full || only === "pictures") && pictures.gone > 0 && h("p", { class: "z-feed-gone" }, pictures.gone === 1 ? "1 picture is no longer there" : `${pictures.gone} pictures are no longer there`),
			full && entry.todo && h("ul", { class: "z-todo", "aria-label": "To-do list" }, entry.todo.map((item) => h("li", { class: `z-todo-${item.state}` }, icon(item.state === "done" ? Check : item.state === "active" ? CircleDot : Circle, 13), h("span", null, item.text)))),
			full && fileFold(entry, [...pictures.kept, ...entry.files]),
			only === "edits" && editList(entry),
			only === "files" && fileRow(entry, entry.files),
			only === "pictures" && fileRow(entry, pictures.kept),
			(full || only === "files") && entry.made.length > 0 && things.list(`feed ${entry.seq}`, entry.made),
			full && steps(entry, live),
		);
	};

	// ---- the list

	const has = (entry: Entry, what: Only): boolean => what === "all" || (what === "edits" ? entry.edits.length > 0 : what === "pictures" ? entry.pictures.some((one) => (one.maybe ? looks.get(one.url)?.changed !== undefined : looks.get(one.url)?.state !== "gone")) : entry.files.length + entry.made.length > 0);

	const drawBar = (all: Entry[], working: boolean) => {
		const chips: [Only, string, typeof Files | null][] = [["all", "All", null], ["edits", "Edits", FileDiff], ["pictures", "Pictures", Images], ["files", "Files", Files]];
		const made = h(
			"div",
			{ class: "z-feed-bar" },
			h("div", { class: "z-feed-chips", role: "radiogroup", "aria-label": "Show" }, chips.map(([what, name, drawing]) => h("button", { class: "z-feed-pick", type: "button", role: "radio", "aria-checked": String(only === what), disabled: what !== "all" && !all.some((entry) => has(entry, what)), onclick: () => ((only = what), (most = PAGE), (list.scrollTop = 0), draw()) }, drawing && icon(drawing, 13), name))),
			h("span", { class: "z-space" }),
			working && h("span", { class: "z-feed-live" }, "Live"),
		);
		morphElement(bar, made);
	};

	/** Draws within a moment: news comes in bursts while an agent works. */
	const soon = () => {
		if (!on || timer || disposed) return;
		timer = window.setTimeout(() => ((timer = 0), draw()), Math.max(30, 350 - (Date.now() - drawnAt)));
	};

	function draw(): void {
		if (!on || disposed) return;
		drawnAt = Date.now();
		if (first === Number.POSITIVE_INFINITY && talk.read()) {
			first = talk.events()[0]?.seq ?? 1;
			void readEarlier();
		}
		const all = gather();
		const working = talk.who()?.status === "working";
		drawBar(all, working);
		const newest = all.at(-1);
		const matching = all.filter((entry) => has(entry, only)).reverse();
		const shown = matching.slice(0, most);
		const wanted: Element[] = [];
		const kept = new Set<string>();
		const place = (key: string, from: string, make: () => HTMLElement) => {
			kept.add(key);
			const old = drawn.get(key);
			if (old?.from === from) return void wanted.push(old.element);
			const fresh = make();
			const now = old ? morphElement(old.element, fresh) : fresh;
			drawn.set(key, { from, element: now });
			wanted.push(now);
		};
		let lastDay = "";
		const today = day(Date.now());
		for (const entry of shown) {
			const on = day(entry.time);
			if (on !== lastDay) {
				const name = on === today ? "Today" : on === day(Date.now() - 86_400_000) ? "Yesterday" : on;
				place(`day ${on}`, name, () => h("h2", { class: "z-feed-day" }, name));
				lastDay = on;
			}
			const live = working && entry === newest;
			const state = [...opened, ...folded].filter((key) => key.split(" ")[key.startsWith("all ") ? 2 : 1] === String(entry.seq) || key.startsWith("step ")).join("|");
			place(String(entry.seq), JSON.stringify([only, live, entry.end, entry.headline, entry.body.length, entry.answer, entry.result, entry.todo, entry.steps.map((one) => [one.end, one.failed, one.state, one.title, one.steps?.length, one.steps?.at(-1)?.end]), entry.edits.map((one) => [one.path, one.plus, one.minus]), entry.pictures.map((one) => [one.url, one.maybe, looks.get(one.url)]), entry.files.length, entry.made.length ? things.drawnFrom(`feed ${entry.seq}`, entry.made) : "", state]), () => row(entry, live));
		}
		if (!shown.length) place("none", `${talk.read()} ${reading} ${only}`, () => (!talk.read() || reading ? h("div", { class: "z-feed-none" }, h("span", { class: "z-spinner", role: "status", "aria-label": "Reading" })) : h("div", { class: "z-feed-none" }, only === "all" ? "Nothing here yet. What this agent does shows up here as it works." : "Nothing of this kind yet.")));
		const more = matching.length > most || first > 1;
		if (more && !(reading && !shown.length)) {
			place("more", String(reading), () =>
				h("button", { class: "z-button z-button-small z-feed-earlier", type: "button", disabled: reading, onclick: () => {
					most += PAGE;
					if (matching.length < most && first > 1) void readEarlier();
					draw();
				} }, reading ? "Reading" : "Show earlier"),
			);
		}
		for (const key of [...drawn.keys()]) if (!kept.has(key)) drawn.delete(key);

		// what is read stays where it is while news comes in above it
		const from = list.scrollTop;
		const anchor = from > 40 ? ([...list.children] as HTMLElement[]).find((one) => one.offsetTop + one.offsetHeight > from && wanted.includes(one)) : undefined;
		const stood = anchor?.offsetTop ?? 0;
		wanted.forEach((one, at) => {
			if (list.children[at] !== one) list.insertBefore(one, list.children[at] ?? null);
		});
		while (list.children.length > wanted.length) list.lastElementChild!.remove();
		if (anchor) list.scrollTop = from + anchor.offsetTop - stood;
		const top = newest?.seq ?? 0;
		if (from <= 40 || seen === 0) seen = top;
		drawNews();
	}

	/** How many entries came above what is being read. */
	function drawNews(): void {
		const count = entries.filter((entry) => entry.seq > seen && (entry.kind !== "asked" || entry.from)).length;
		news.hidden = count === 0;
		if (count) news.replaceChildren(icon(ArrowUp, 13), count === 1 ? "1 new update" : `${count} new updates`);
	}
	list.addEventListener("scroll", () => {
		if (list.scrollTop <= 40 && !news.hidden) {
			seen = entries.at(-1)?.seq ?? 0;
			drawNews();
		}
	}, { passive: true });

	const stop = talk.on(soon);
	return {
		element,
		show(now) {
			if (now === on) return;
			on = now;
			if (on) draw();
		},
		dispose() {
			disposed = true;
			clearTimeout(timer);
			stop();
		},
	};
}
