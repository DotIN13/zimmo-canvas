// The agents' sandbox for the Claude adapter (spec 3.23): the rules the core starts a runtime with
// (the deck, the temporary folders, the person's folder list) as Claude Code's own settings.
//
//   - Claude's file tools (Read, Write, Edit, Glob, Grep): read-and-write folders are working
//     directories; read-only ones are let through for reading alone; blocked paths are taken out of
//     every working directory; reads and writes anywhere else are refused in every permission mode.
//   - Shell commands: the system's sandbox (Seatbelt on macOS, bubblewrap on Linux, a separate user
//     on Windows) writes only in the read-and-write folders, reads nothing of the home folder but the
//     listed folders, and blocked paths neither way. It fails rather than run unconfined, and a
//     command cannot ask to leave it.
//   - The agent is told its folders and asked to stay inside: on Windows, where commands cannot be
//     kept out of a path inside a folder they were given, this is what keeps them out of a blocked one.

import { execFileSync } from "node:child_process";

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

/** What this server can confine, for runtime.list. */
export function confines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "win32") return { files: true, commands: "folders", why: "On Windows, shell commands are kept to the listed folders, but not out of a path blocked inside one: the agent is asked to keep out of it." };
	if (has("bwrap") && has("socat")) return { files: true, commands: "all" };
	return { files: true, commands: "none", why: "Shell commands need bubblewrap and socat on the server (apt install bubblewrap socat). Until then a sandboxed agent's turn stops rather than run them unconfined." };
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

const unique = (paths: string[]) => [...new Set(paths.filter(Boolean))];

/** Claude Code's options for the rules: extra working directories, settings for the file tools and the sandbox, and the words for the agent. */
export function sandboxOptions(rules: Rules, platform: NodeJS.Platform = process.platform): { additionalDirectories: string[]; settings: Record<string, unknown>; guide: string } {
	const writable = unique([rules.deck, ...rules.folders.filter((one) => one.access === "write").map((one) => one.path), ...rules.temp]);
	const readOnly = unique(rules.folders.filter((one) => one.access === "read").map((one) => one.path));
	const blocked = unique(rules.folders.filter((one) => one.access === "block").map((one) => one.path));
	const settings = {
		permissions: {
			blockReadsOutsideWorkingDirectories: true,
			blockWritesOutsideWorkingDirectories: true,
			...(readOnly.length ? { blockReadsExemptPaths: readOnly } : {}),
			...(blocked.length ? { workingDirectoriesExclude: blocked } : {}),
		},
		sandbox: {
			enabled: true,
			// never run a command unconfined: a server that cannot confine stops the turn and says why
			failIfUnavailable: true,
			allowUnsandboxedCommands: false,
			filesystem: {
				allowWrite: writable,
				...(blocked.length ? { denyWrite: blocked } : {}),
				...(rules.home ? { denyRead: [rules.home] } : {}),
				allowRead: unique([...writable, ...readOnly]),
			},
			// a blocked path is kept from reads even inside a folder that is open
			...(blocked.length ? { credentials: { files: blocked.map((path) => ({ path, mode: "deny" as const })) } } : {}),
		},
	};
	const list = [
		`- ${rules.deck} (the deck): read and write`,
		...rules.folders.filter((one) => one.access !== "block").map((one) => `- ${one.path}: ${one.access === "write" ? "read and write" : "read only"}`),
		"- the system's temporary folders: read and write",
	];
	const words = [
		"You work in a sandbox the person set up. Use only these folders on the server:",
		...list,
		...(blocked.length ? ["Never read, write, list or search these, even where they lie inside a folder above:", ...blocked.map((path) => `- ${path}`)] : []),
		"Anything else on the server is off limits: do not try to reach it another way. If a task needs a folder that is not listed, say so and ask the person to add it in Settings, under Agents.",
		...(platform === "win32" && blocked.length ? ["On this server shell commands are not stopped from reaching a blocked path inside a listed folder, so keeping out of it is up to you."] : []),
	];
	return { additionalDirectories: writable.filter((path) => path !== rules.deck), settings, guide: words.join("\n") };
}
