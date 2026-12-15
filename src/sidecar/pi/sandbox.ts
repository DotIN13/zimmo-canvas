// The agents' sandbox for Pi (spec E.9), kept by its tools one by one: a file tool is refused a path
// outside the rules, and each command runs inside the system's sandbox.

import { existsSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Json } from "../contract.ts";
import { type Confines, onPath, realOf, type Rules } from "../sandbox.ts";
import { seatbeltProfile } from "../seatbelt.ts";

/** What a sandboxed pi agent is confined to on a system (`can.sandbox`): its file tools by the gate everywhere,
 *  its commands only where the system's sandbox can be wrapped around each one. */
export function piConfines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux" && has("bwrap")) return { files: true, commands: "all" };
	return {
		files: true,
		commands: "none",
		why: platform === "linux"
			? "Pi's shell commands are confined with bubblewrap, which this server lacks (apt install bubblewrap). Until then a sandboxed pi agent's turn stops rather than run them unconfined."
			: "Pi's shell commands can be confined only on macOS and Linux, so on this server a sandboxed pi agent's turn stops rather than run them unconfined.",
	};
}

/** Pi's file tools: confined by the gate while sandboxed. */
export const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);

/** Whether paths compare without letter case on a system, as its usual disks do. */
const folds = (platform: NodeJS.Platform) => platform === "darwin" || platform === "win32";

/** A path as pi's own tools resolve it: unicode spaces as spaces, a leading @ dropped, ~ and file:// URLs read,
 *  relative to the agent's folder. The gate must judge the very path the tool will open. */
export function toolPathOf(raw: string, cwd: string, home: string = homedir()): string {
	let path = raw.replace(/[  -   　]/g, " ");
	if (path.startsWith("@")) path = path.slice(1);
	if (path === "~") path = home;
	else if (path.startsWith("~/")) path = join(home, path.slice(2));
	if (/^file:\/\//.test(path)) path = fileURLToPath(path);
	return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

/** Whether a path lies in a folder (or is it). */
function within(path: string, folder: string, platform: NodeJS.Platform): boolean {
	const fold = (one: string) => (folds(platform) ? one.normalize("NFC").toLowerCase() : one.normalize("NFC"));
	const [inner, outer] = [fold(path), fold(folder)];
	return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
}

/** The folders a sandboxed agent may write in and read from: the rules', the temporary folders, and what else it reads (skills). */
function foldersOf(rules: Rules, extraReads: string[], systemTemp: string = tmpdir()): { writable: string[]; readable: string[]; blocked: string[] } {
	const writable = [rules.deck, ...rules.temp, ...(systemTemp ? [systemTemp] : []), ...rules.folders.filter((one) => one.access === "write").map((one) => one.path)];
	const readable = [...writable, ...rules.folders.filter((one) => one.access === "read").map((one) => one.path), ...extraReads];
	const blocked = rules.folders.filter((one) => one.access === "block").map((one) => one.path);
	const both = (list: string[]) => [...new Set(list.filter(Boolean).flatMap((one) => [resolve(one), realOf(one)]))];
	return { writable: both(writable), readable: both(readable), blocked: both(blocked) };
}

/** Why a sandboxed agent's call of one of pi's file tools may not run, or null when it keeps to the rules. A path is
 *  judged as written and where its links lead; a search (grep, find) is refused over a folder holding a blocked path,
 *  and with a pattern that climbs out of its folder. */
export function fileRefusal(tool: string, input: Json, cwd: string, rules: Rules, extraReads: string[] = [], platform: NodeJS.Platform = process.platform, systemTemp: string = tmpdir()): string | null {
	const raw = typeof input?.path === "string" && input.path ? input.path : tool === "read" || tool === "write" || tool === "edit" ? "" : ".";
	if (!raw) return null;
	const { writable, readable, blocked } = foldersOf(rules, extraReads, systemTemp);
	const literal = toolPathOf(raw, cwd);
	const forms = [literal, realOf(literal)];
	const shown = literal;
	if (forms.some((path) => blocked.some((folder) => within(path, folder, platform)))) return `${shown} is blocked by the sandbox the person set up.`;
	const searches = tool === "grep" || tool === "find";
	if (searches && forms.some((path) => blocked.some((folder) => within(folder, path, platform)))) return `${shown} holds a folder the sandbox blocks: search inside a folder that does not hold it.`;
	if (searches && [input?.pattern, input?.glob].some((one) => typeof one === "string" && (one.split(/[\\/]/).includes("..") || isAbsolute(one) || one.startsWith("~")))) {
		return "The sandbox keeps searches inside their folder: give the folder as the path and a pattern within it.";
	}
	const allowed = tool === "write" || tool === "edit" ? writable : readable;
	if (forms.every((path) => allowed.some((folder) => within(path, folder, platform)))) return null;
	return tool === "write" || tool === "edit"
		? `${shown} is outside the folders the sandbox lets this agent change. Ask the person to add its folder, read and write, in Settings > Agents.`
		: `${shown} is outside the folders the sandbox lets this agent read. Ask the person to add its folder in Settings > Agents.`;
}

/** A word for the shell, quoted so it is taken as it is. */
export function shellQuoted(word: string): string {
	return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Bubblewrap's arguments for the rules: everything read-only, the home folder empty but the listed folders, the
 *  writable folders writable, blocked paths empty, and the command run in the agent's folder. */
export function bwrapArgs(rules: Rules, cwd: string, exists: (path: string) => boolean = existsSync, isFolder: (path: string) => boolean = (path) => statSync(path).isDirectory()): string[] {
	const { writable, readable, blocked } = foldersOf(rules, []);
	const args = ["--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
	if (rules.home) args.push("--tmpfs", rules.home);
	for (const path of readable.filter((one) => !writable.includes(one) && exists(one))) args.push("--ro-bind", path, path);
	for (const path of writable.filter(exists)) args.push("--bind", path, path);
	for (const path of blocked.filter(exists)) args.push(...(isFolder(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]));
	args.push("--chdir", cwd);
	return args;
}

/** A shell command as one that runs it inside the system's sandbox for the rules; null where there is none to wrap. */
export function confinedCommand(command: string, cwd: string, rules: Rules, platform: NodeJS.Platform = process.platform): string | null {
	if (platform === "darwin") {
		const profile = seatbeltProfile(rules, { state: [], read: [] });
		return `exec /usr/bin/sandbox-exec -p ${shellQuoted(profile)} /bin/bash -c ${shellQuoted(command)}`;
	}
	if (platform === "linux") return `exec bwrap ${bwrapArgs(rules, cwd).map(shellQuoted).join(" ")} -- /bin/bash -c ${shellQuoted(command)}`;
	return null;
}
