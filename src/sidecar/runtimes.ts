// Every runtime the sidecar can run (spec E.2), one module each. A module says what it is, whether
// it can run on this server (`listed`), how to make one agent's runtime (`make`), and, when
// ZimmoCanvas installs it for itself, what to install (`install`, installs.ts). A runtime is added
// by writing its module and listing it here; the core and the page fit themselves to what it declares.

import { CLAUDE_INSTALL, claude, claudeListed, claudeModels } from "./claude.ts";
import { login } from "./login.ts";
import { ECHO_CAN, echo } from "./echo.ts";
import { installed, isInstalled, type Install } from "./installs.ts";
import type { Json, Runtime, Wire } from "./main.ts";
import { acpModules } from "./acp.ts";
import { codexModule } from "./codex.ts";
import { opencodeModule } from "./opencode.ts";
import { piModule } from "./pi.ts";

/** What `list` says of a runtime (E.2's Descriptor). */
export interface Descriptor {
	runtime: string;
	title: string;
	ready: boolean;
	why?: string;
	models: { id: string; title: string; effort?: string[]; about?: string }[];
	can: Json;
	/** How it is paid for (runtime.list's `accounts` is the person's accounts for it, which the core adds):
	 *  key: the environment variable an API key goes in, and keyTitle what to call such a key;
	 *  login: the sign-ins ZimmoCanvas can run for it (the module's `login`), each into a folder of the account's own;
	 *  folderEnv: the variables that point the runtime at such an account's folder when an agent of it runs. */
	auth?: { key?: string; keyTitle?: string; login?: LoginMethod[]; folderEnv?: string[] };
	/** "shared": one sidecar process runs every agent of this runtime paid by one account under one set of
	 *  sandbox rules (the module's `shared`), each line naming its agent; else, left out, one process an agent. */
	process?: "shared";
	/** For debugging alone (echo): the core leaves it out of runtime.list unless it runs with ZIMMO_DEBUG. */
	debug?: boolean;
	/** For a runtime ZimmoCanvas installs for itself: whether it is installed, and at which versions. */
	install?: { managed: true; installed: boolean; versions: Record<string, string> };
}

/** One way to sign in to a runtime, as the Add account wizard offers it. */
export interface LoginMethod {
	method: string;
	title: string;
	sub?: string;
	/** It signs in the runtime's own login on the server, the one its CLI keeps for everyone (Antigravity's,
	 *  in the system keychain), not an account folder of ZimmoCanvas's: the core keeps no account for it, and
	 *  agents with no account of their own then use it. */
	shared?: boolean;
	/** It is billed by use, as a key is (Claude's Anthropic Console sign-in): the wizard offers it inside the
	 *  runtime's API choice, as the way to go without a key, rather than as a subscription. */
	api?: boolean;
}

export interface RuntimeModule {
	id: string;
	title: string;
	/** What ZimmoCanvas installs for it from npm; none for one installed another way (`selfInstall`) or needing nothing (echo). */
	install?: Install;
	/** A runtime installed some other way (a signed download, say): what is installed, and how to install or update it. */
	selfInstall?: { installed(): Record<string, string>; install(say: (line: object) => void): Promise<Record<string, string>> };
	/** Whether it can run here, its models and what it can do. Called without installing anything. */
	listed(): Promise<Omit<Descriptor, "install">>;
	make(wire: Wire): Runtime;
	/**
	 * One process runs many agents (`node main.ts <runtime> --shared`): `make` is called once per agent in the
	 * same process, each with its own wire, and the module shares what is costly among them (one Codex app-server,
	 * one OpenCode server, one loaded Pi SDK), keeping each agent's own session, tools key, model and permission.
	 * A Runtime's `close` ends that agent alone; `closeAll` is called once when the process ends. The core groups
	 * agents by runtime, account and sandbox rules, so every agent in a process has the same environment.
	 */
	shared?: boolean;
	closeAll?(): void | Promise<void>;
	/**
	 * Signs an account in, into `folder` (a new, empty folder of the account's own), for `node main.ts login <runtime> <method> <folder>`.
	 * It speaks JSON lines on stdout and stdin, and ends the process when it is over:
	 *   says  { type: "link", url, code?, paste? }   the page to open; with `code`, the code to enter there (a device code), and
	 *                                               `paste: false` when nothing comes back by hand; else the page shows a code to paste back
	 *   reads { type: "code", code }                 that code, when `paste` is not false
	 *   says  { type: "done", email?, org?, plan?, kind? } | { type: "failed", message }
	 */
	login?(method: string, folder: string): Promise<void>;
	/**
	 * The models the account in this process's environment can use, asked of the runtime itself with no turn
	 * and no cost, for `node main.ts models <runtime>`: the core runs it with an account's variables (its folder
	 * or key) when it knows no list for that account yet, so the model menu is the account's own from the start.
	 */
	models?(): Promise<Descriptor["models"]>;
}

export const MODULES: RuntimeModule[] = [
	{
		id: "claude",
		title: "Claude",
		// installed and kept up to date by ZimmoCanvas like the others; its agents share one sidecar, each with its own Claude Code program
		install: CLAUDE_INSTALL,
		shared: true,
		listed: claudeListed as () => Promise<Omit<Descriptor, "install">>,
		make: claude,
		login: (method, folder) => login(method === "api" ? "api" : "subscription", folder),
		models: claudeModels,
	},
	{
		id: "echo",
		title: "Echo",
		// for debugging and the checks: listed to the page only when the core runs with ZIMMO_DEBUG
		listed: async () => ({ runtime: "echo", title: "Echo", ready: true, why: "Says back what it is told. For debugging and the checks.", models: [], can: ECHO_CAN, debug: true }),
		make: echo,
		// it holds nothing costly, but runs its agents in one process so the checks exercise the shared way
		shared: true,
	},
	codexModule,
	opencodeModule,
	piModule,
	...acpModules,
];

export const moduleOf = (id: string): RuntimeModule | undefined => MODULES.find((one) => one.id === id);

/** A module's Descriptor, with its install state. A runtime not installed yet is offered all the same: it installs on first use. */
export async function describe(module: RuntimeModule): Promise<Descriptor> {
	let listed: Omit<Descriptor, "install">;
	try {
		listed = await module.listed();
	} catch (error) {
		listed = { runtime: module.id, title: module.title, ready: false, why: String((error as Error)?.message ?? error), models: [], can: {} };
	}
	if (module.shared) listed = { ...listed, process: "shared" };
	if (module.selfInstall) {
		const versions = module.selfInstall.installed();
		return { ...listed, install: { managed: true, installed: Object.keys(versions).length > 0, versions } };
	}
	if (!module.install) return listed;
	return { ...listed, install: { managed: true, installed: isInstalled(module.id, module.install), versions: installed(module.id, module.install) } };
}
