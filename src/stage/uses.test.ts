// What may use what (spec 5.3, C.9), as a test: it reads the imports under src/ and every
// Cargo.toml, and fails on a use the spec's list does not allow.
//
//   src/stage    imports nothing from src/canvas or src/cloud
//   src/bridge   imports nothing from src/stage, src/canvas or src/cloud
//   zimmo-core and zimmo-cloud never use each other (the core's tests may start a cloud)
//   zimmo-cloud uses none of the engine's crates
//   zimmo-logic uses zimmo-history and nothing else of ours

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

/** Every TypeScript file under a folder, but for what the engine's build writes. */
function files(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder).flatMap((name) => {
		const path = join(folder, name);
		if (name === "node_modules" || name === "pkg" || name === "pkg-gl") return [];
		if (statSync(path).isDirectory()) return files(path);
		return /\.(ts|tsx)$/.test(name) ? [path] : [];
	});
}

/** The parts of src/ a file reaches by its imports: "canvas", "bridge", "stage", "cloud" and the rest. */
function reaches(file: string): { part: string; line: string }[] {
	const found: { part: string; line: string }[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		const named = /(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/.exec(line)?.[1];
		if (!named) continue;
		const to = relative(SRC, resolve(file, "..", named));
		if (!to.startsWith("..")) found.push({ part: to.split("/")[0]!, line: line.trim() });
	}
	return found;
}

function uses(part: string, others: string[]): string[] {
	return files(join(SRC, part)).flatMap((file) => reaches(file).filter((use) => others.includes(use.part)).map((use) => `${relative(ROOT, file)}: ${use.line}`));
}

/** The crates of ours a crate names, by the section of its Cargo.toml they are named in. */
function crateUses(crate: string): { needs: string[]; tests: string[] } {
	const out = { needs: [] as string[], tests: [] as string[] };
	let section = "";
	for (const line of readFileSync(join(ROOT, "crates", crate, "Cargo.toml"), "utf8").split("\n")) {
		const head = /^\[([^\]]+)\]/.exec(line)?.[1];
		if (head) section = head;
		const path = /path\s*=\s*"\.\.\/([^"]+)"/.exec(line)?.[1];
		if (!path) continue;
		if (section === "dependencies" || section === "build-dependencies") out.needs.push(path);
		else if (section === "dev-dependencies") out.tests.push(path);
	}
	return out;
}

describe("what may use what", () => {
	it("the stage imports nothing from the shell or the viewer", () => {
		expect(uses("stage", ["canvas", "cloud"])).toEqual([]);
	});

	it("the bridge imports nothing from the stage, the shell or the viewer", () => {
		expect(uses("bridge", ["stage", "canvas", "cloud"])).toEqual([]);
	});

	it("the viewer imports nothing from the shell", () => {
		expect(uses("cloud", ["canvas"])).toEqual([]);
	});

	it("neither core uses the other, and the cloud uses no engine", () => {
		const core = crateUses("zimmo-core");
		const cloud = crateUses("zimmo-cloud");
		expect(core.needs).not.toContain("zimmo-cloud");
		expect([...cloud.needs, ...cloud.tests]).not.toContain("zimmo-core");
		expect([...cloud.needs, ...cloud.tests].filter((crate) => crate.startsWith("zimmo-engine"))).toEqual([]);
		// the core's tests start a real cloud, and nothing else of the core's names it
		expect(core.tests.filter((crate) => crate === "zimmo-cloud").length).toBeLessThanOrEqual(1);
	});

	it("the shared crates use only what is below them", () => {
		expect(crateUses("zimmo-history").needs).toEqual([]);
		expect(crateUses("zimmo-sync").needs).toEqual(["zimmo-history"]);
		if (existsSync(join(ROOT, "crates", "zimmo-logic"))) expect(crateUses("zimmo-logic").needs).toEqual(["zimmo-history"]);
	});
});
