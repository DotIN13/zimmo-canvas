// Every runtime the sidecar can run (spec E.2), one module each. A module says what it is, whether
// it can run on this server (`listed`), how to make one agent's runtime (`make`), and, when
// ZimmoCanvas installs it for itself, what to install (`install`, installs.ts). A runtime is added
// by writing its module and listing it here; the core and the page fit themselves to what it declares.

import { acpModules } from "./acp/acp.ts";
import { claude } from "./claude/claude.ts";
import { CLAUDE_INSTALL, claudeListed, claudeModels } from "./claude/listing.ts";
import { claudeLimits } from "./claude/limits.ts";
import { login } from "./claude/login.ts";
import { codexModule } from "./codex/codex.ts";
import type { Descriptor, RuntimeModule } from "./contract.ts";
import { echo, ECHO_CAN } from "./echo.ts";
import { installed, isInstalled } from "./installs.ts";
import { opencodeModule } from "./opencode/opencode.ts";
import { piModule } from "./pi/pi.ts";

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
		limits: claudeLimits,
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
	if (module.limits) listed = { ...listed, limits: "asked" };
	if (module.selfInstall) {
		const versions = module.selfInstall.installed();
		return { ...listed, install: { managed: true, installed: Object.keys(versions).length > 0, versions } };
	}
	if (!module.install) return listed;
	return { ...listed, install: { managed: true, installed: isInstalled(module.id, module.install), versions: installed(module.id, module.install) } };
}
