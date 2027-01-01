// A shell command read for what a person wants to know of it (the Feed, spec 3.5): which files it
// wrote or changed and with what lines, which pictures it may have made, and what it did in a few
// plain words. Agents write files through the shell as often as through their own edit tools: a
// heredoc into a file, sed in place, a short Python or Node script that replaces one text by
// another. Those are read here; anything else a command does is left as the command it is. Nothing
// is run and nothing touches the page.

/** One change of one file: a text put in place of another, or the whole file written. */
export interface Change {
	path: string;
	/** The text taken away; undefined when the file was written whole. */
	before?: string;
	after: string;
	/** Added at the file's end. */
	added?: boolean;
}

export interface Reading {
	changes: Change[];
	/** Pictures its words name: whether it made them only the files themselves can tell. */
	pictures: string[];
	/** What it did, in a few words. */
	words: string;
	/** The folder the shell stands in after it. */
	folder: string;
}

interface Command {
	words: string[];
	/** What a heredoc hands it. */
	body?: string;
	/** The file its answer goes to. */
	out?: string;
	append?: boolean;
	folder: string;
}

const PICTURE = /\.(png|jpe?g|webp|gif|svg)$/i;
const PATHLIKE = /^[\w@~./+\-][\w@~./+\- ]*$/;
/** A word that could be a file: it holds a slash or ends as a file does. */
const isPath = (word: string) => PATHLIKE.test(word) && !word.startsWith("-") && (/\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(word) || /\/[^/]+$/.test(word)) && !/^\.+$/.test(word);

/** A path as it stands from a folder, with its "." and ".." worked out. */
export function resolved(path: string, folder: string, home = ""): string {
	const whole = path === "~" || path.startsWith("~/") ? home + path.slice(1) : path.startsWith("/") ? path : `${folder}/${path}`;
	const parts: string[] = [];
	for (const part of whole.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return `/${parts.join("/")}`;
}

/** The home folder a deck lies in, for "~". */
export const homeOf = (folder: string): string => /^\/(?:Users|home)\/[^/]+/.exec(folder)?.[0] ?? "";

/** The commands of a line, each with its words, quotes taken off and the variables set in it filled in. */
export function commandsOf(text: string, start: string, home = homeOf(start)): Command[] {
	const found: Command[] = [];
	const variables = new Map<string, string>([["HOME", home]]);
	let folder = start;
	let current: Command = { words: [], folder };
	let word: string | null = null;
	/** What the next word is: a file the answer goes to, one of its other outputs, or a word of the command. */
	let next: "word" | "out" | "append" | "other" = "word";
	const waiting: { tag: string; dash: boolean; command: Command }[] = [];
	const endWord = () => {
		if (word === null) return;
		if (next === "out" || next === "append") {
			current.out = word;
			current.append = next === "append";
		} else if (next === "word") {
			const set = current.words.length === 0 ? /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word) : null;
			if (set) variables.set(set[1]!, set[2]!);
			else current.words.push(word);
		}
		next = "word";
		word = null;
	};
	const endCommand = () => {
		endWord();
		if (current.words.length > 0 || current.out) {
			found.push(current);
			if (current.words[0] === "cd" && current.words[1] && !/[$*]/.test(current.words[1])) folder = resolved(current.words[1], folder, home);
		}
		current = { words: [], folder };
	};
	const variable = (at: number): [string, number] => {
		const name = /^\$(?:\{(\w+)\}|(\w+))/.exec(text.slice(at, at + 80));
		if (!name) return ["$", at + 1];
		return [variables.get(name[1] ?? name[2]!) ?? name[0], at + name[0].length];
	};
	let at = 0;
	while (at < text.length) {
		const sign = text[at]!;
		if (sign === "\\") {
			if (text[at + 1] !== "\n") word = (word ?? "") + (text[at + 1] ?? "");
			at += 2;
		} else if (sign === "'") {
			const end = text.indexOf("'", at + 1);
			word = (word ?? "") + text.slice(at + 1, end < 0 ? undefined : end);
			at = end < 0 ? text.length : end + 1;
		} else if (sign === '"') {
			word ??= "";
			at++;
			while (at < text.length && text[at] !== '"') {
				if (text[at] === "\\" && /["\\$`\n]/.test(text[at + 1] ?? "")) {
					word += text[at + 1] === "\n" ? "" : text[at + 1];
					at += 2;
				} else if (text[at] === "$") {
					const [value, end] = variable(at);
					word += value;
					at = end;
				} else word += text[at++];
			}
			at++;
		} else if (sign === "$" && text[at + 1] === "(") {
			// what another command answers is not known: it is kept as written, so its word is no path
			const from = at;
			let depth = 1;
			at += 2;
			while (at < text.length && depth > 0) {
				if (text[at] === "(") depth++;
				if (text[at] === ")") depth--;
				at++;
			}
			word = (word ?? "") + text.slice(from, at);
		} else if (sign === "$") {
			const [value, end] = variable(at);
			word = (word ?? "") + value;
			at = end;
		} else if (text.startsWith("<<", at) && text[at + 2] !== "<") {
			const tag = /^<<(-?)\s*(["']?)([\w.]+)\2/.exec(text.slice(at, at + 80));
			endWord();
			if (tag) waiting.push({ tag: tag[3]!, dash: tag[1] === "-", command: current });
			at += tag ? tag[0].length : 2;
		} else if (sign === ">") {
			const other = word === "2" || word === "&";
			if (other || word === "1") word = null;
			endWord();
			const append = text[at + 1] === ">";
			at += append ? 2 : 1;
			if (text[at] === "&") at += /^&[\d-]/.test(text.slice(at, at + 2)) ? 2 : 1;
			else next = other ? "other" : append ? "append" : "out";
		} else if (sign === "\n") {
			const ended = waiting.splice(0);
			endCommand();
			at++;
			for (const one of ended) {
				const end = new RegExp(`^${one.dash ? "\\t*" : ""}${one.tag.replace(/\./g, "\\.")}[ \\t]*$`, "m");
				const rest = text.slice(at);
				const stop = end.exec(rest);
				one.command.body = stop ? rest.slice(0, stop.index) : rest;
				at += stop ? stop.index + stop[0].length : rest.length;
			}
		} else if (sign === ";" || sign === "|" || sign === "&" || sign === "(" || sign === ")") {
			if (sign === "&" && text[at + 1] === ">") {
				endWord();
				at += 2;
				next = "other";
				continue;
			}
			endCommand();
			while (/[;|&]/.test(text[at + 1] ?? "")) at++;
			at++;
		} else if (/\s/.test(sign)) {
			endWord();
			at++;
		} else if (sign === "#" && word === null) {
			const end = text.indexOf("\n", at);
			at = end < 0 ? text.length : end;
		} else {
			word = (word ?? "") + sign;
			at++;
		}
	}
	endCommand();
	return found;
}

// ---- scripts handed to Python or Node

interface Literal {
	start: number;
	end: number;
	value: string;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", "\n": "" };

/** Every string written in a script, with where it stands. */
export function literalsOf(code: string): Literal[] {
	const found: Literal[] = [];
	let at = 0;
	while (at < code.length) {
		const sign = code[at]!;
		if (sign === "#" || (sign === "/" && code[at + 1] === "/" && code[at - 1] !== ":")) {
			// a comment, where one can start; "//" inside an expression is Python's division
			const before = code.slice(code.lastIndexOf("\n", at - 1) + 1, at);
			if (/^\s*$|\s$/.test(before)) {
				const end = code.indexOf("\n", at);
				at = end < 0 ? code.length : end;
				continue;
			}
		}
		if (sign !== "'" && sign !== '"' && sign !== "`") {
			at++;
			continue;
		}
		const raw = /(^|[^\w])[rR][bBfF]?$|(^|[^\w])[bBfF][rR]$/.test(code.slice(Math.max(0, at - 4), at));
		const quote = sign !== "`" && code.startsWith(sign.repeat(3), at) ? sign.repeat(3) : sign;
		const start = at;
		at += quote.length;
		let value = "";
		while (at < code.length && !code.startsWith(quote, at)) {
			if (code[at] === "\\" && !raw) {
				const next = code[at + 1] ?? "";
				value += ESCAPES[next] ?? next;
				at += 2;
			} else if (code[at] === "\n" && quote.length === 1 && quote !== "`") break;
			else value += code[at++];
		}
		at += quote.length;
		found.push({ start, end: at, value });
	}
	return found;
}

/** What a script changes: texts it replaces by others, and files it writes a written-out text to. */
function changesIn(code: string, folder: string, home: string): Change[] {
	const strings = literalsOf(code);
	const changes: Change[] = [];
	const variables = new Map<string, string>();
	// the script's own helpers that replace, by the name each is defined with
	const helpers = new Set<string>(["sub", "rep", "swap", "r"]);
	for (const [, name] of code.matchAll(/(?:def|function|const|let)\s+(\w+)\s*(?:=\s*)?\(/g)) helpers.add(name!);
	const replaces = /\.replace(?:All)?\(/.test(code) || strings.some((one) => one.value.length > 0 && helpers.size > 4);
	let file = "";
	const pathOf = (value: string) => resolved(value, folder, home);
	/** The strings and names joined before a place: R+"test/a.ts" is the whole path when R is known. */
	const joined = (one: Literal): string => {
		const name = /(\w+)\s*\+\s*$/.exec(code.slice(Math.max(0, one.start - 60), one.start))?.[1];
		return name && variables.has(name) ? variables.get(name)! + one.value : one.value;
	};
	/** A name used where a file is opened stands for the file it was last given. */
	let read = 0;
	const names = (until: number) => {
		for (const [, name] of code.slice(read, until).matchAll(/(?:open|Path|readFileSync|writeFileSync)\(\s*(\w+)\s*[),]/g)) if (variables.has(name!)) file = variables.get(name!)!;
		read = until;
	};
	for (let n = 0; n < strings.length; n++) {
		const one = strings[n]!;
		names(one.start);
		const before = code.slice(Math.max(0, one.start - 80), one.start);
		const after = code.slice(one.end, one.end + 40);
		const set = /(?:^|[\n;,(\s])(\w+)\s*=\s*(?:(?:pathlib\.)?Path\(\s*)?[rRfF]?$/.exec(before);
		if (set) {
			variables.set(set[1]!, one.value);
			if (/Path\(\s*[rRfF]?$/.test(before) && isPath(one.value)) file = one.value;
		}
		if (/(?:open|Path|readFileSync)\(\s*(?:\w+\s*\+\s*)?[rRfF]?$/.test(before) && isPath(one.value)) file = joined(one);
		if (/writeFileSync\(\s*[rRfF]?$/.test(before)) file = one.value;
		if (/(?:\bfor\s+\w+\s+in\s*[[(]|[[(]\s*)[rRfF]?$/.test(before) && isPath(one.value) && /^\s*,\s*[[(]/.test(after)) file = joined(one);
		const next = strings[n + 1];
		const between = next && code.slice(one.end, next.start);
		if (!next || between === undefined || !/^\s*,\s*[rRfFbB]?$/.test(between)) {
			// a text written out in the script and put into a file whole
			if (one.value.includes("\n") && /(?:write|write_text)\(\s*[rRfF]?$|writeFileSync\([^,()]+,\s*$/.test(before) && file) changes.push({ path: pathOf(file), after: one.value });
			continue;
		}
		const caller = /([\w.]+)\s*\(\s*[rRfFbB]?$/.exec(before)?.[1];
		const pair = /[([,]\s*\(\s*[rRfFbB]?$/.test(before) || /[[(]\s*\(\s*[rRfFbB]?$/.test(before);
		const last = caller?.split(".").at(-1) ?? "";
		const replacing = (caller && (/^replace(All)?$/.test(last) || (helpers.has(last) && !caller.includes(".") && replaces))) || (!caller && pair && replaces);
		if (!replacing || !file || !one.value || (one.value === next.value) || isPath(one.value)) continue;
		changes.push({ path: pathOf(file), before: one.value, after: next.value });
		n++;
	}
	return changes;
}

/** The texts a sed expression puts in place of others: s/a/b/, with any sign between. */
function sedPairs(expression: string): { before: string; after: string }[] {
	const pairs: { before: string; after: string }[] = [];
	const plain = (text: string) => text.replace(/^\^|(?<!\\)\$$/g, "").replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
	for (const found of expression.matchAll(/(?:^|[;\s\d$/])s([/|#,!@~])((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1[gpI\d]*/g)) pairs.push({ before: plain(found[2]!), after: plain(found[3]!) });
	return pairs;
}

const NAME = (path: string) => path.split("/").at(-1) || path;
/** Up to three names, and how many more. */
export function namesOf(paths: string[], most = 2): string {
	const names = [...new Set(paths.map(NAME))];
	return names.slice(0, most).join(", ") + (names.length > most ? ` and ${names.length - most} more` : "");
}

/** What a command did, in a few words, when it changed no file that can be read from it. */
function wordsOf(commands: Command[], text: string): string {
	const shown = commands.filter((one) => !(one.body !== undefined && one.out) && !/^(cd|export|set|source|\.|sleep|echo|true|mkdir|printf|wait|date|local|if|then|do|done|for|while|fi|else)$/.test(one.words[0] ?? ""));
	const says = (command: Command): string => {
		const words = command.words.filter((word) => !/^(npx|sudo|time|timeout|nohup|env|caffeinate|\d+)$/.test(word));
		const [first = "", ...rest] = words;
		const name = NAME(first);
		const files = rest.filter(isPath);
		const line = command.words.join(" ").replace(/\s+/g, " ");
		if (/^(vitest|pytest|jest)$/.test(name) || /^(npm|pnpm|yarn|cargo|bun) (run )?test/.test(`${name} ${rest.join(" ")}`) || (name === "node" && rest.includes("--test"))) return "Ran the tests";
		if (name === "tsc" || (name === "cargo" && /^(check|clippy)$/.test(rest[0] ?? ""))) return "Checked the code";
		if ((name === "vite" && rest[0] === "build") || /^(npm|pnpm|yarn|cargo|bun) (run )?build/.test(`${name} ${rest.join(" ")}`)) return "Built it";
		if (/^(cat|head|tail|less|bat|wc|nl|jq)$/.test(name) || (name === "sed" && rest.includes("-n"))) return files.length ? `Read ${namesOf(files)}` : "Read a file";
		if (/^(grep|rg|ag|egrep)$/.test(name)) return `Searched for ${short(rest.find((word) => !word.startsWith("-")) ?? "words", 50)}`;
		if (/^(ls|find|tree|du|stat|file)$/.test(name)) return files.length ? `Looked in ${namesOf(files)}` : "Looked through the folders";
		if (name === "git") return `Git: ${short(rest.filter((word) => !word.startsWith("-")).join(" "), 60)}`;
		if (name === "curl" || name === "wget") return `Fetched ${short(rest.find((word) => /:\/\//.test(word)) ?? "a page", 60)}`;
		if (/^(python3?|node|deno|bun|ruby|perl|bash|sh|zsh)$/.test(name)) {
			const script = files.find((file) => /\.\w+$/.test(file));
			return script ? `Ran ${NAME(script)}` : `Ran a ${{ python: "Python", python3: "Python", node: "Node", ruby: "Ruby", perl: "Perl", deno: "Deno", bun: "Bun" }[name] ?? "shell"} script`;
		}
		if (/^(rm|mv|cp|rsync|ln)$/.test(name)) return `${{ rm: "Removed", mv: "Moved", cp: "Copied", rsync: "Copied", ln: "Linked" }[name]} ${files.length ? namesOf(files) : "files"}`;
		if (/^(kill|pkill|killall)$/.test(name)) return "Stopped a program";
		return `Ran ${short(line.replace(first, name), 70)}`;
	};
	if (!shown.length) return commands.length ? `Ran ${short(commands[0]!.words.join(" "), 70)}` : short(text, 70);
	// tests, checks and builds say more than what was read on the way to them
	const told = shown.map(says);
	return told.find((one) => /^(Ran the tests|Checked the code|Built it)/.test(one)) ?? told[0]!;
}

export const short = (text: string, most: number): string => {
	const line = text.trim().split("\n")[0]!.replace(/\s+/g, " ");
	return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

/** A shell command, read: `folder` is where it starts. */
export function readShell(text: string, folder: string, home = homeOf(folder)): Reading {
	const commands = commandsOf(text, folder, home);
	const changes: Change[] = [];
	const pictures = new Set<string>();
	const at = (path: string, command: Command) => resolved(path, command.folder, home);
	const known = (path: string) => !/[$*?{}()<>|]/.test(path) && path !== "/dev/null";
	for (const command of commands) {
		const [name = "", ...rest] = command.words;
		for (const word of [...rest, ...(command.out ? [command.out] : [])]) {
			const path = word.replace(/^--?[\w-]+=/, "");
			if (PICTURE.test(path) && known(path) && !/^https?:|:\/\//.test(path)) pictures.add(at(path, command));
		}
		if (command.body !== undefined) {
			const target = command.out ?? (NAME(name) === "tee" ? rest.find((word) => !word.startsWith("-")) : undefined);
			if (target && (name === "cat" || name === "tee")) {
				if (known(target)) changes.push({ path: at(target, command), after: command.body, ...(command.append || rest.includes("-a") ? { added: true } : {}) });
			} else if (/^(python[\d.]*|node|deno|bun)$/.test(NAME(name))) {
				changes.push(...changesIn(command.body, command.folder, home).filter((one) => known(one.path)));
				for (const one of literalsOf(command.body)) if (PICTURE.test(one.value) && known(one.value) && isPath(one.value)) pictures.add(at(one.value, command));
			}
		} else if (/^(python[\d.]*|node)$/.test(NAME(name)) && (rest.includes("-c") || rest.includes("-e"))) {
			const code = rest[Math.max(rest.indexOf("-c"), rest.indexOf("-e")) + 1] ?? "";
			changes.push(...changesIn(code, command.folder, home).filter((one) => known(one.path)));
		}
		if (name === "sed" && rest.some((word) => /^-\w*i/.test(word))) {
			const words = rest.filter((word) => word !== "" && !/^-(?!e$)/.test(word) && word !== "-e");
			const files = words.filter((word) => isPath(word) && known(word) && !/^\d*,?\d*s?[/|#]/.test(word));
			const pairs = words.filter((word) => !files.includes(word)).flatMap(sedPairs);
			for (const file of files) for (const pair of pairs) changes.push({ path: at(file, command), ...pair });
		}
	}
	const written = [...new Set(changes.filter((one) => one.before === undefined && !one.added).map((one) => one.path))];
	const edited = [...new Set(changes.map((one) => one.path))].filter((path) => !written.includes(path));
	// a script kept in the temporary folder only served the command: what else it did comes first
	const lasting = (paths: string[]) => paths.filter((path) => !isScratch(path));
	const [mostEdited, mostWritten] = lasting([...edited, ...written]).length ? [lasting(edited), lasting(written)] : [edited, []];
	const words = [mostEdited.length && `Edited ${namesOf(mostEdited)}`, mostWritten.length && `Wrote ${namesOf(mostWritten)}`].filter(Boolean).join(", ");
	return { changes, pictures: [...pictures], words: words || (written.length && commands.length === 1 ? `Wrote ${namesOf(written)}` : wordsOf(commands, text)), folder: commands.length ? endFolder(commands, home) : folder };
}

/** Where the shell stands once its commands ran. */
function endFolder(commands: Command[], home: string): string {
	const last = commands.at(-1)!;
	return last.words[0] === "cd" && last.words[1] && !/[$*]/.test(last.words[1]) ? resolved(last.words[1], last.folder, home) : last.folder;
}

/** A file in a temporary folder, which an agent made only to work with. */
export const isScratch = (path: string): boolean => /^(\/private)?\/(tmp|var\/folders)\//.test(path);
