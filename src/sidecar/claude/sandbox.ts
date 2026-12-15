// The agents' sandbox for Claude (spec 3.23, E.9): the rules as Claude Code's own settings.
//
//   - Claude's file tools (Read, Write, Edit, Glob, Grep): read-and-write folders are working
//     directories; read-only ones are let through for reading alone; blocked paths are taken out of
//     every working directory; reads and writes anywhere else are refused in every permission mode.
//   - Shell commands: the system's sandbox (Seatbelt on macOS, bubblewrap on Linux, a separate user
//     on Windows) writes only in the read-and-write folders, reads nothing of the home folder but the
//     listed folders, and blocked paths neither way. It fails rather than run unconfined, and a
//     command cannot ask to leave it.

import { type Confines, onPath, type Rules, unique } from "../sandbox.ts";

/** What this server can confine, for runtime.list. */
export function confines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "win32") return { files: true, commands: "folders", why: "On Windows, shell commands are kept to the listed folders, but not out of a path blocked inside one: the agent is asked to keep out of it." };
	if (has("bwrap") && has("socat")) return { files: true, commands: "all" };
	return { files: true, commands: "none", why: "Shell commands need bubblewrap and socat on the server (apt install bubblewrap socat). Until then a sandboxed agent's turn stops rather than run them unconfined." };
}

/** Claude Code's options for the rules: extra working directories, and settings for the file tools and the sandbox. */
export function sandboxOptions(rules: Rules): { additionalDirectories: string[]; settings: Record<string, unknown> } {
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
	return { additionalDirectories: writable.filter((path) => path !== rules.deck), settings };
}
