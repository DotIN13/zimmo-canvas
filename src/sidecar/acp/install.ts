// Agents that are not on npm, installed by ZimmoCanvas for itself from the ACP registry
// (cdn.agentclientprotocol.com): the registry names, per system, the vendor's own archive, its
// SHA-256 and the program inside. Google Antigravity is one: its CLI ships as a signed binary from
// storage.googleapis.com/antigravity-public, not as an npm package.
//
// It is kept beside the npm runtimes (installs.ts), in <runtimes>/<runtime>/bin/<version>/, and
// <runtimes>/<runtime>/bin/current.json names the version in use. Nothing is installed by `list`.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Json } from "../contract.ts";
import { folderOf } from "../installs.ts";

const REGISTRY = process.env.ZIMMO_ACP_REGISTRY ?? "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** This system as the registry names it: darwin-aarch64, linux-x86_64, windows-x86_64… */
export function platformKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
	const os = platform === "win32" ? "windows" : platform;
	const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : arch;
	return `${os}-${cpu}`;
}

/** Systems the registry has a build for, when the agent's table lists them (checked without the network). */
export function hasBuild(platforms: string[] | undefined, key: string = platformKey()): boolean {
	return !platforms || platforms.includes(key);
}

/** The binary installed for a runtime, if any. */
export function installedBinary(runtime: string): { path: string; version: string } | undefined {
	try {
		const current = JSON.parse(readFileSync(join(folderOf(runtime), "bin", "current.json"), "utf8")) as { version: string; path: string };
		return existsSync(current.path) ? current : undefined;
	} catch {
		return undefined;
	}
}

/** Runs a program to its end, failing with what it said. */
function run(command: string, args: string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
		let said = "";
		child.stderr?.on("data", (data: Buffer) => (said += data.toString()));
		child.on("error", (error) => reject(error));
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(said.trim() || `${command} stopped with ${code}`))));
	});
}

/** The registry's entry for this system: the archive, its hash, the program and its version. */
export function buildOf(registry: Json, id: string, key: string = platformKey()): { archive: string; sha256?: string; cmd: string; version: string } {
	const agent = (registry?.agents ?? []).find((one: Json) => one?.id === id);
	if (!agent) throw new Error(`The ACP registry has no agent "${id}"`);
	const build = agent.distribution?.binary?.[key];
	if (!build?.archive || !build.cmd) throw new Error(`${agent.name ?? id} has no build for ${key}`);
	return { archive: String(build.archive), sha256: build.sha256 ? String(build.sha256) : undefined, cmd: String(build.cmd), version: String(agent.version ?? "latest") };
}

/** Downloads, checks and unpacks the agent's build for this system; answers the program's path. */
export async function installBinary(runtime: string, id: string, say: (line: Json) => void = () => undefined, fetcher: typeof fetch = fetch): Promise<{ path: string; version: string }> {
	const listing = await fetcher(REGISTRY);
	if (!listing.ok) throw new Error(`The ACP registry could not be read (${listing.status})`);
	const build = buildOf(await listing.json(), id);
	const bin = join(folderOf(runtime), "bin");
	const into = join(bin, build.version);
	const path = join(into, build.cmd);
	const current = installedBinary(runtime);
	if (current?.version === build.version) return current;
	say({ type: "installing", runtime, from: build.archive, version: build.version });
	mkdirSync(bin, { recursive: true });
	const got = await fetcher(build.archive);
	if (!got.ok) throw new Error(`The download of ${basename(build.archive)} failed (${got.status})`);
	const bytes = Buffer.from(await got.arrayBuffer());
	const hash = createHash("sha256").update(bytes).digest("hex");
	if (build.sha256 && hash !== build.sha256.toLowerCase()) throw new Error(`${basename(build.archive)} did not match the registry's SHA-256, so it was not installed`);
	const staging = `${into}.partial`;
	rmSync(staging, { recursive: true, force: true });
	mkdirSync(staging, { recursive: true });
	const file = join(staging, basename(new URL(build.archive).pathname));
	writeFileSync(file, bytes);
	if (/\.(tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar)$/i.test(file)) await run("tar", ["-xf", file, "-C", staging]);
	else if (/\.zip$/i.test(file)) await run(process.platform === "win32" ? "tar" : "unzip", process.platform === "win32" ? ["-xf", file, "-C", staging] : ["-q", "-o", file, "-d", staging]);
	else renameSync(file, join(staging, build.cmd));
	rmSync(file, { force: true });
	if (!existsSync(join(staging, build.cmd))) throw new Error(`${basename(build.archive)} has no ${build.cmd} inside`);
	if (process.platform !== "win32") chmodSync(join(staging, build.cmd), 0o755);
	rmSync(into, { recursive: true, force: true });
	renameSync(staging, into);
	const installed = { path, version: build.version };
	writeFileSync(join(bin, "current.json"), `${JSON.stringify(installed, null, 2)}\n`);
	return installed;
}
