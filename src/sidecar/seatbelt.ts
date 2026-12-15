// The system's sandbox on macOS (Seatbelt, through /usr/bin/sandbox-exec) for the runtimes that have
// none of their own (spec E.9): the rules as one profile. An ACP agent and OpenCode's server are started
// inside it whole, and everything they run inherits it; Pi wraps each command it runs. Under it a program:
//
//   - writes only in the deck, the read-and-write folders and the temporary folders (and the
//     agent's own state folder, where it keeps its sign-in and conversations);
//   - reads nothing of the home folder but the listed folders, the agent's state and its program;
//   - reaches blocked paths neither way, even inside an open folder.

import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { realOf, type Rules, unique } from "./sandbox.ts";

/** Folders an agent needs besides the rules: its own state (read and write) and its program (read). */
export interface Keep {
	state: string[];
	read: string[];
}

/** A path as a Seatbelt string. */
const quoted = (path: string) => `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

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
