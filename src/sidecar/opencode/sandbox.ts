// The agents' sandbox for OpenCode (spec E.9): its server is started whole inside the system's sandbox,
// Seatbelt on macOS and bubblewrap on Linux, so its own tools and every command it runs are confined.

import { statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { folderOf } from "../installs.ts";
import { type Confines, onPath, realOf, type Rules } from "../sandbox.ts";
import { confined, type Keep } from "../seatbelt.ts";
import { PLUGIN_SKILLS } from "./setup.ts";

/**
 * What the shared server can be confined with on this system (`can.sandbox`): everything where it can be
 * started inside the system's sandbox (Seatbelt on macOS, bubblewrap on Linux when installed), else null,
 * and `can.sandbox` is left out.
 */
export function opencodeConfines(platform: NodeJS.Platform = process.platform, has: (program: string) => boolean = onPath): Confines | null {
	if (platform === "darwin") return { files: true, commands: "all" };
	if (platform === "linux" && has("bwrap")) return { files: true, commands: "all" };
	return null;
}

/** Why a sandboxed agent's turns are refused where the server cannot be confined. */
export const UNCONFINED =
	"OpenCode cannot keep an agent to the sandbox's folders on this server: it has no sandbox of its own for shell commands, and ZimmoCanvas confines it with the system's sandbox on macOS, and on Linux with bubblewrap (apt install bubblewrap). Turn the sandbox off in Settings, under Agents, or give this agent a runtime that can confine it, such as Claude.";

export const SANDBOX = opencodeConfines();

/**
 * The folders OpenCode needs besides the sandbox's rules: its own state (written: its data with the
 * sign-ins, snapshots and tool output, its cache, its state, and the folder of the agents' database) and
 * what it reads (its configuration, its program, the program that runs a script in its place, ZimmoCanvas's
 * skills, and git's configuration, which the snapshots a rewind puts files back from are made with).
 */
export function keepOf(program: string, db: string, env: Record<string, string | undefined> = process.env, home: string = homedir()): Keep {
	const xdg = (name: string, fallback: string) => (env[name] && isAbsolute(env[name]!) ? env[name]! : join(home, fallback));
	return {
		state: [join(xdg("XDG_DATA_HOME", ".local/share"), "opencode"), join(xdg("XDG_CACHE_HOME", ".cache"), "opencode"), join(xdg("XDG_STATE_HOME", ".local/state"), "opencode"), dirname(db)],
		read: [join(xdg("XDG_CONFIG_HOME", ".config"), "opencode"), folderOf("opencode"), dirname(program), dirname(realOf(program)), dirname(process.execPath), PLUGIN_SKILLS, join(home, ".gitconfig"), join(xdg("XDG_CONFIG_HOME", ".config"), "git")],
	};
}

/**
 * bubblewrap's arguments for the rules on Linux: the system read-only, the home folder empty but for the
 * listed folders and OpenCode's own, writes only in the read-and-write folders, the temporary folders and
 * OpenCode's state, blocked paths hidden (a folder behind an empty one, a file behind /dev/null). Later
 * mounts lie over earlier ones, so the order is the rules' precedence. `kind` says what a path is, null
 * when there is nothing there.
 */
export function bubblewrapArgs(rules: Rules, keep: Keep, real: (path: string) => string = realOf, kind: (path: string) => "dir" | "file" | null = kindOf, temp: string = tmpdir()): string[] {
	const both = (list: string[]) => [...new Set(list.filter(Boolean).flatMap((one) => [one, real(one)]))];
	const writable = both([rules.deck, ...rules.temp, temp, ...rules.folders.filter((one) => one.access === "write").map((one) => one.path), ...keep.state]);
	const readable = both([...rules.folders.filter((one) => one.access === "read").map((one) => one.path), ...keep.read]);
	const blocked = both(rules.folders.filter((one) => one.access === "block").map((one) => one.path));
	const args = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
	if (rules.home) args.push("--tmpfs", rules.home);
	for (const path of readable) args.push("--ro-bind-try", path, path);
	for (const path of writable) args.push("--bind-try", path, path);
	for (const path of blocked) {
		const what = kind(path);
		if (what === "dir") args.push("--tmpfs", path);
		else if (what === "file") args.push("--ro-bind", "/dev/null", path);
	}
	return args;
}

function kindOf(path: string): "dir" | "file" | null {
	try {
		return statSync(path).isDirectory() ? "dir" : "file";
	} catch {
		return null;
	}
}

/** The server's command inside the system's sandbox: Seatbelt on macOS, bubblewrap on Linux; null where there is none. */
export function confinedCommand(command: string[], rules: Rules, keep: Keep, platform: NodeJS.Platform = process.platform): string[] | null {
	if (platform === "darwin") {
		const wrapped = confined(command[0]!, command.slice(1), rules, keep, platform);
		return wrapped ? [wrapped.command, ...wrapped.args] : null;
	}
	if (platform === "linux") return ["bwrap", ...bubblewrapArgs(rules, keep), "--", ...command];
	return null;
}
