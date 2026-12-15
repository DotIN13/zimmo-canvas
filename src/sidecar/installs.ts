// Runtimes ZimmoCanvas installs for itself (spec E.2): a runtime whose module declares `install`
// is not something the person sets up on the server. Its npm packages are installed into a folder
// of ZimmoCanvas's own, on first use and kept up to date (unless the person turned updates off),
// and the adapter loads its SDK or runs its program from there.
//
//   macOS    ~/Library/Application Support/ZimmoCanvas/runtimes/<runtime>
//   Linux    $XDG_DATA_HOME/zimmocanvas/runtimes/<runtime>, else ~/.local/share/zimmocanvas/runtimes/<runtime>
//   Windows  %LOCALAPPDATA%\ZimmoCanvas\runtimes\<runtime>
//   or ZIMMO_RUNTIMES, when set
//
// `node main.ts install <runtime> [--update]` runs it, printing JSON lines: { type: "installing" },
// then { type: "installed", versions } or { type: "failed", message }.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Json } from "./contract.ts";

/** What a runtime installs: npm packages, and the program among them it runs, if any. */
export interface Install {
	/** Packages, each installed at its latest version: "@openai/codex-sdk", "opencode-ai". */
	npm: string[];
	/** A program a package puts in node_modules/.bin, which the adapter runs: "codex", "opencode". */
	bin?: string;
}

/** Where a runtime's packages are kept, made when missing. */
export function folderOf(runtime: string): string {
	const base =
		process.env.ZIMMO_RUNTIMES ??
		(process.platform === "darwin"
			? join(homedir(), "Library", "Application Support", "ZimmoCanvas", "runtimes")
			: process.platform === "win32"
				? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ZimmoCanvas", "runtimes")
				: join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "zimmocanvas", "runtimes"));
	return join(base, runtime);
}

/** The versions installed, by package; empty when the runtime is not installed. */
export function installed(runtime: string, install: Install): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of install.npm) {
		try {
			const manifest = JSON.parse(readFileSync(join(folderOf(runtime), "node_modules", name, "package.json"), "utf8")) as { version?: string };
			if (manifest.version) out[name] = manifest.version;
		} catch {
			// not installed
		}
	}
	return out;
}

/** Whether every package of the runtime is there. */
export function isInstalled(runtime: string, install: Install): boolean {
	return Object.keys(installed(runtime, install)).length === install.npm.length;
}

/** The path of the program a runtime runs, from its own folder. */
export function binOf(runtime: string, install: Install): string | undefined {
	if (!install.bin) return undefined;
	const bin = join(folderOf(runtime), "node_modules", ".bin", process.platform === "win32" ? `${install.bin}.cmd` : install.bin);
	return existsSync(bin) ? bin : undefined;
}

/** The file `import` of a package's main entry opens: its `exports` "." (import, node, default), else `module`, else `main`. */
export function entryOf(folder: string, manifest: Json): string {
	const pick = (target: unknown): string | undefined => {
		if (typeof target === "string") return target;
		if (Array.isArray(target)) return target.map(pick).find(Boolean);
		if (target && typeof target === "object") {
			const fields = target as Record<string, unknown>;
			for (const key of ["import", "node", "default"]) {
				const found = pick(fields[key]);
				if (found) return found;
			}
		}
		return undefined;
	};
	const exports = manifest.exports;
	const main = typeof exports === "object" && exports && !Array.isArray(exports) && "." in exports ? pick((exports as Record<string, unknown>)["."]) : pick(exports);
	return join(folder, main ?? manifest.module ?? manifest.main ?? "index.js");
}

/** Loads a package of a runtime from its own folder, as `import` would: also a package that is ES modules only. */
export async function load<T = unknown>(runtime: string, name: string): Promise<T> {
	const folder = join(folderOf(runtime), "node_modules", name);
	try {
		const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Json;
		return (await import(pathToFileURL(entryOf(folder, manifest)).href)) as T;
	} catch (error) {
		// a package laid out some other way: as require would find it
		const require = createRequire(join(folderOf(runtime), "package.json"));
		try {
			return (await import(pathToFileURL(require.resolve(name)).href)) as T;
		} catch {
			throw error;
		}
	}
}

/** npm, beside the Node running the sidecar, so ZimmoCanvas needs nothing else on the PATH. */
function npm(): { command: string; args: string[] } {
	const beside = join(dirname(process.execPath), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
	if (existsSync(beside)) return { command: process.execPath, args: [beside] };
	return { command: process.platform === "win32" ? "npm.cmd" : "npm", args: [] };
}

/** Installs a runtime's packages, or updates them to their latest versions; answers what is installed. */
export async function installRuntime(runtime: string, install: Install, say: (line: object) => void = () => undefined): Promise<Record<string, string>> {
	const folder = folderOf(runtime);
	mkdirSync(folder, { recursive: true });
	if (!existsSync(join(folder, "package.json"))) writeFileSync(join(folder, "package.json"), `${JSON.stringify({ name: `zimmo-runtime-${runtime}`, private: true }, null, 2)}\n`);
	say({ type: "installing", runtime, packages: install.npm });
	const { command, args } = npm();
	await new Promise<void>((resolve, reject) => {
		const child = spawn(command, [...args, "install", "--prefix", folder, "--no-audit", "--no-fund", "--loglevel", "error", ...install.npm.map((name) => `${name}@latest`)], {
			cwd: folder,
			stdio: ["ignore", "ignore", "pipe"],
			shell: command.endsWith(".cmd"),
		});
		let said = "";
		child.stderr?.on("data", (data: Buffer) => (said += data.toString()));
		child.on("error", (error) => reject(new Error(`npm could not be started: ${error.message}`)));
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(said.trim().split(/\r?\n/).at(-1) || `npm stopped with ${code}`))));
	});
	return installed(runtime, install);
}
