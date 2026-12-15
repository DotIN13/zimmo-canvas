// What one turn of an agent made, as URLs to follow (spec 3.5: "links to what it made"). A turn's
// events do not say it outright, so it is read from them: the files the runtime wrote, and what
// the calls that make things answered. The core's story keeps a list too (E.4 `made`), but for
// the whole task, not per turn.

/** One event of a conversation, with its own fields as the core wrote them. */
export interface Said {
	seq: number;
	turn: string;
	time: number;
	kind: string;
	author?: "agent" | "person";
	data?: Record<string, unknown>;
}

const URL = /#(?:canvas|card|app|item|asset)\/[^\s"'<>)\],;]+/g;
/** A call makes something when its name ends this way, however the runtime writes the dot. */
const MAKES = /(create|insert|duplicate|write|put)$/i;

/** The URL a file in the deck goes by: a card's part is its card, a canvas's file its canvas. */
export function urlOfPath(path: string, folder = ""): string | undefined {
	const inDeck = folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path.replace(/^\.?\//, "");
	const [top, name, ...rest] = inDeck.split("/");
	if (!name) return undefined;
	if (top === "cards") return `#card/${name}`;
	if (top === "canvases") return `#canvas/${name}`;
	if (top === "apps") return `#app/${name}`;
	if (top === "assets" && rest.length > 0) return `#asset/${[name, ...rest].join("/")}`;
	return undefined;
}

/** What a turn's events show it made, each once, in the order made; at most `most`. */
export function madeBy(events: Said[], folder = "", most = 6): string[] {
	const made: string[] = [];
	const add = (url: string | undefined) => {
		if (url && !made.includes(url)) made.push(url);
	};
	const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
	for (const event of events) {
		const data = event.data ?? {};
		if (event.kind === "file.changed") add(urlOfPath(String(data.path ?? ""), folder));
		else if (event.kind === "tool.call") calls.set(String(data.id ?? ""), { name: String(data.name ?? ""), input: (data.input as Record<string, unknown> | undefined) ?? {} });
		else if (event.kind === "tool.result" && data.error !== true) {
			const call = calls.get(String(data.use ?? ""));
			if (!call || !MAKES.test(call.name)) continue;
			const content = String(data.content ?? "");
			let answer: Record<string, unknown> = {};
			try {
				const read: unknown = JSON.parse(content);
				if (read && typeof read === "object") answer = read as Record<string, unknown>;
			} catch {
				// not JSON: only the URLs written in it count
			}
			// an item put on a canvas is named by its id in the answer and its canvas in the call
			const canvas = typeof call.input.canvas === "string" ? call.input.canvas : undefined;
			const item = typeof answer.item === "string" ? answer.item : typeof answer.id === "string" ? answer.id : undefined;
			if (canvas && item && /insert$/i.test(call.name)) add(item.startsWith("#") ? item : `#item/${canvas}/${item}`);
			for (const url of content.match(URL) ?? []) add(url);
		}
	}
	return made.slice(0, most);
}
