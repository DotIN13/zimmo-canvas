// The agents' sandbox (spec 3.23, E.9): the rules the core starts a runtime with (the deck, the
// temporary folders, the person's folder list), what every runtime needs to keep them, and the words
// an agent is told them in. On Windows, where commands cannot be kept out of a path inside a folder
// they were given, those words are what keeps an agent out of a blocked one. Each runtime keeps the
// rules its own way, in the sandbox.ts of its folder.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export type Access = "read" | "write" | "block";

/** The rules as the core sends them in `start`. */
export interface Rules {
	deck: string;
	temp: string[];
	home: string | null;
	folders: { path: string; access: Access }[];
}

/** What the server's system can confine (`can.sandbox`, E.8): everything, all but blocked paths for commands, or nothing yet. */
export interface Confines {
	files: boolean;
	commands: "all" | "folders" | "none";
	why?: string;
}

/** Whether a program is on the PATH. */
export function onPath(program: string): boolean {
	try {
		execFileSync(process.platform === "win32" ? "where" : "which", [program], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

/** Paths once each, with the empty ones left out. */
export const unique = (paths: string[]) => [...new Set(paths.filter(Boolean))];

/** Where a path's links lead: the real path of the deepest part of it that exists, with the rest after it. */
export function realOf(path: string): string {
	const whole = resolve(path);
	try {
		return realpathSync(whole);
	} catch {
		const parent = dirname(whole);
		return parent === whole ? whole : join(realOf(parent), basename(whole));
	}
}

/** What an agent is told of its sandbox: its folders, and to stay inside them. */
export function sandboxGuide(rules: Rules, platform: NodeJS.Platform = process.platform): string {
	const blocked = unique(rules.folders.filter((one) => one.access === "block").map((one) => one.path));
	const list = [
		`- ${rules.deck} (the deck): read and write`,
		...rules.folders.filter((one) => one.access !== "block").map((one) => `- ${one.path}: ${one.access === "write" ? "read and write" : "read only"}`),
		"- the system's temporary folders: read and write",
	];
	return [
		"You work in a sandbox the person set up. Use only these folders on the server:",
		...list,
		...(blocked.length ? ["Never read, write, list or search these, even where they lie inside a folder above:", ...blocked.map((path) => `- ${path}`)] : []),
		"Anything else on the server is off limits: do not try to reach it another way. If a task needs a folder that is not listed, say so and ask the person to add it in Settings, under Agents.",
		...(platform === "win32" && blocked.length ? ["On this server shell commands are not stopped from reaching a blocked path inside a listed folder, so keeping out of it is up to you."] : []),
	].join("\n");
}
