// The agents' sandbox (spec E.9) for ACP agents. An ACP agent reads files, edits them and runs
// commands with tools of its own, which the client never sees, so the rules cannot be kept by the
// adapter's fs/* handlers alone. On macOS the whole agent process is started inside the system's
// sandbox (Seatbelt, through /usr/bin/sandbox-exec), and everything it runs inherits it:
//
//   - writes only in the deck, the read-and-write folders and the temporary folders (and the
//     agent's own state folder, where it keeps its sign-in and conversations);
//   - nothing of the home folder read but the listed folders, the agent's state and its program;
//   - blocked paths neither read nor written, even inside an open folder.
//
// Elsewhere there is no such wrapper yet: on Linux and Windows `can.sandbox` says commands are not
// confined, and a sandboxed agent's turn stops with that reason rather than run unconfined (E.2).

import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { realOf } from "./acp-map.ts";
import type { Confines, Rules } from "./sandbox.ts";

/** What the adapter can confine on this system, for `can.sandbox`. */
export function acpConfines(platform: NodeJS.Platform = process.platform): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	return {
		files: false,
		commands: "none",
		why: "An ACP agent reads, writes and runs commands with tools of its own. ZimmoCanvas confines it with the system's sandbox on macOS only; on this server a sandboxed agent's turn stops rather than run unconfined.",
	};
}

/** Folders an agent needs besides the rules: its own state (read and write) and its program (read). */
export interface Keep {
	state: string[];
	read: string[];
}

/** A path as a Seatbelt string. */
const quoted = (path: string) => `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const unique = (paths: string[]) => [...new Set(paths.filter(Boolean))];

/** The Seatbelt profile for the rules: every folder given both as written and where its links lead. */
export function seatbeltProfile(rules: Rules, keep: Keep, real: (path: string) => string = realOf, temp: string = tmpdir()): string {
	const both = (list: string[]) => unique(list.flatMap((one) => [one, real(one)]));
	// the per-user temporary folder's parent holds the system's caches (…/T, …/C), which programs expect to write
	const writable = both([rules.deck, ...rules.temp, temp, dirname(real(temp)), ...rules.folders.filter((one) => one.access === "write").map((one) => one.path), ...keep.state]);
	const readable = both([...rules.folders.filter((one) => one.access === "read").map((one) => one.path), ...keep.read]);
	const blocked = both(rules.folders.filter((one) => one.access === "block").map((one) => one.path));
	const subpaths = (list: string[]) => list.map((one) => `(subpath ${quoted(one)})`).join(" ");
	const lines = [
		"(version 1)",
		"(allow default)",
		// writes: only where the rules allow, and the devices every program writes to
		"(deny file-write*)",
		`(allow file-write* ${subpaths(writable)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/ptmx") (regex #"^/dev/tty") (regex #"^/dev/fd/"))`,
	];
	if (rules.home) {
		// reads: nothing inside the home folder but what is listed; a name can still be looked up on the way
		lines.push(`(deny file-read-data ${subpaths(both([rules.home]))})`);
		lines.push(`(allow file-read-data ${subpaths([...writable, ...readable])})`);
	}
	if (blocked.length) lines.push(`(deny file-read* file-write* ${subpaths(blocked)})`);
	return `${lines.join("\n")}\n`;
}

/** The command that starts the agent inside the sandbox, on a system that has one. */
export function confined(command: string, args: string[], rules: Rules, keep: Keep, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } | null {
	if (platform !== "darwin") return null;
	return { command: "/usr/bin/sandbox-exec", args: ["-p", seatbeltProfile(rules, keep), command, ...args] };
}
