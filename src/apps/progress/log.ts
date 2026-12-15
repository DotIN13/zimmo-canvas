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
	/** For something it ran with nothing said of why: how to say it, "Ran a command" or "Used picture get". */
	verb?: "Ran" | "Used";
	/** How many times over it did the same thing; left out for once. */
	times?: number;
	/** For something it ran: what came of it, where that is words for a person and not a program's output. */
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
	// a call comes as its tool and what it was given, as data: a person reads what it was for, else which tool
	const plainly = (text: string): Pick<LogLine, "words" | "verb"> | undefined => {
		const [, tool, given] = /^(\S+)\s+(\{.*)$/s.exec(text) ?? [];
		if (!tool || !given) return undefined;
		const what = /"(?:description|title)":\s*"([^"\\]+)/.exec(given)?.[1];
		if (what) return { words: what };
		if (/^(Bash|shell|exec_command)$/.test(tool)) return { words: "a command", verb: "Ran" };
		return { words: tool.replace(/^mcp__\w+?__/, "").replace(/_/g, " "), verb: "Used" };
	};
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
	const told: LogLine[] = [];
	for (const line of lines) {
		const text = `${line.words} ${line.result ?? ""}`;
		line.pictures = named(text, /(?:#asset\/|https?:\/\/)[^\s"'()<>]+?\.(?:png|jpe?g|webp|gif|svg)\b/gi);
		line.links = named(text, /(?:#(?:canvas|card|app|item|agent|asset)\/|https?:\/\/)[^\s"'()<>,;]*[^\s"'()<>,;.:!?]/g).filter((link) => !line.pictures.includes(link));
		const plain = line.kind === "did" ? plainly(line.words) : undefined;
		if (plain) {
			// what came of it is the program's own output; the links and pictures in it are kept
			Object.assign(line, plain);
			delete line.result;
			// the same thing again, naming nothing new, is the line before it once more
			const before = told.at(-1);
			const known = [...(before?.links ?? []), ...(before?.pictures ?? [])];
			if (before?.kind === "did" && before.words === line.words && before.verb === line.verb && [...line.links, ...line.pictures].every((one) => known.includes(one))) {
				before.times = (before.times ?? 1) + 1;
				before.time = line.time;
				before.running = line.running;
				continue;
			}
		}
		told.push(line);
	}
	return told;
}
