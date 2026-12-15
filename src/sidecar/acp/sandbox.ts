// The agents' sandbox (spec E.9) for ACP agents. An ACP agent reads files, edits them and runs
// commands with tools of its own, which the client never sees, so the rules cannot be kept by the
// adapter's fs/* handlers alone. On macOS the whole agent process is started inside the system's
// sandbox (seatbelt.ts), and everything it runs inherits it. Elsewhere there is no such wrapper yet:
// on Linux and Windows `can.sandbox` says commands are not confined, and a sandboxed agent's turn
// stops with that reason rather than run unconfined (E.2).

import { isAbsolute, sep } from "node:path";
import { type Confines, realOf, type Rules } from "../sandbox.ts";

const inside = (path: string, folder: string, fold: boolean) => {
	const a = fold ? path.toLowerCase() : path;
	const b = (fold ? folder.toLowerCase() : folder).replace(/[\\/]+$/, "");
	return a === b || a.startsWith(b + sep) || a.startsWith(`${b}/`);
};

/**
 * What the rules let the agent do with a path: "write" (read and write), "read", or "none". With no
 * rules (the sandbox off) everything is "write". A blocked folder wins over any folder it lies in;
 * paths are judged where their links lead, letter case ignored on macOS and Windows (E.9).
 */
export function accessOf(rules: Rules | null, path: string, platform: NodeJS.Platform = process.platform, real: (path: string) => string = realOf): "write" | "read" | "none" {
	if (!rules) return "write";
	if (!isAbsolute(path)) return "none";
	const fold = platform === "darwin" || platform === "win32";
	const target = real(path);
	const folders = (list: string[]) => list.filter(Boolean).flatMap((one) => [one, real(one)]);
	if (folders(rules.folders.filter((one) => one.access === "block").map((one) => one.path)).some((one) => inside(target, one, fold))) return "none";
	const writable = folders([rules.deck, ...rules.temp, ...rules.folders.filter((one) => one.access === "write").map((one) => one.path)]);
	if (writable.some((one) => inside(target, one, fold))) return "write";
	if (folders(rules.folders.filter((one) => one.access === "read").map((one) => one.path)).some((one) => inside(target, one, fold))) return "read";
	return "none";
}

/** What the adapter can confine on this system, for `can.sandbox`. */
export function acpConfines(platform: NodeJS.Platform = process.platform): Confines {
	if (platform === "darwin") return { files: true, commands: "all" };
	return {
		files: false,
		commands: "none",
		why: "An ACP agent reads, writes and runs commands with tools of its own. ZimmoCanvas confines it with the system's sandbox on macOS only; on this server a sandboxed agent's turn stops rather than run unconfined.",
	};
}
