// The log of a progress card (spec 3.7): an agent's events as lines a person reads. What an agent
// did and what came of it are one line, so each line says how far it got; the links and pictures
// a line names are picked out to be shown with it.
//
// `logLines` uses nothing outside itself: its own text is written into the card's module
// (card.ts), where it runs on a canvas with no code of ours beside it.

export interface LogLine {
	time: number;
	/** you: the person said or answered. said: the agent's words. did: something it ran. asked: its question. changed: a file it changed. */
	kind: "you" | "said" | "did" | "asked" | "changed";
	words: string;
	/** For something it ran: what came of it. */
	result?: string;
	/** For something it ran: true while nothing has come of it yet. */
	running?: boolean;
	/** Deck URLs and web addresses the line names. */
	links: string[];
	/** Pictures the line names: assets and web addresses that end as a picture does. */
	pictures: string[];
}

export function logLines(events: { kind: string; author?: string; time: number; turn?: string; data?: unknown }[]): LogLine[] {
	const lines: LogLine[] = [];
	const wordsOf = (data: unknown): string => {
		const said = (data ?? {}) as { line?: unknown; text?: unknown; question?: unknown };
		return String(said.line ?? said.text ?? said.question ?? "").trim();
	};
	const named = (text: string, pattern: RegExp): string[] => [...new Set(text.match(pattern) ?? [])];
	let waiting: LogLine | undefined;
	for (const event of events) {
		const words = wordsOf(event.data);
		if (event.kind === "usage" || event.kind === "status" || !words) continue;
		if (event.kind === "tool.result") {
			if (waiting) {
				waiting.result = words;
				waiting.running = false;
				waiting = undefined;
			}
			continue;
		}
		const kind = event.kind === "tool.call" ? "did" : event.kind === "ask" ? "asked" : event.kind === "file.changed" ? "changed" : event.kind === "answer" || event.author === "person" ? "you" : "said";
		const line: LogLine = { time: event.time, kind, words, links: [], pictures: [] };
		if (kind === "did") {
			line.running = true;
			waiting = line;
		} else waiting = undefined;
		lines.push(line);
	}
	for (const line of lines) {
		const text = `${line.words} ${line.result ?? ""}`;
		const pictures = named(text, /(?:#asset\/|https?:\/\/)[^\s"'()<>]+?\.(?:png|jpe?g|webp|gif|svg)\b/gi);
		line.pictures = pictures;
		line.links = named(text, /(?:#(?:canvas|card|app|item|agent|asset)\/|https?:\/\/)[^\s"'()<>,;]*[^\s"'()<>,;.:!?]/g).filter((link) => !pictures.includes(link));
	}
	return lines;
}

/** The word a line starts with, by its kind. */
export const LOG_WORD: Record<LogLine["kind"], string> = { you: "You", said: "Said", did: "Did", asked: "Asked", changed: "Changed" };
