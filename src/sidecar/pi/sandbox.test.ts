// @vitest-environment node

import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { bwrapArgs, confinedCommand, fileRefusal, piConfines, shellQuoted, toolPathOf } from "./sandbox.ts";

describe("the sandbox's rules for pi's tools", () => {
	const setUp = () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "zc-pi-rules-")));
		const deck = join(root, "deck");
		const other = join(root, "other");
		const reading = join(root, "reading");
		for (const one of [deck, other, reading, join(deck, "secret")]) mkdirSync(one, { recursive: true });
		const rules = { deck, temp: [], home: root, folders: [{ path: reading, access: "read" as const }, { path: join(deck, "secret"), access: "block" as const }] };
		return { root, deck, other, reading, rules };
	};

	test("pi's file tools keep to the folders: the deck read and written, a read-only folder read, nothing else", () => {
		const { deck, other, reading, rules } = setUp();
		// the system's temporary folder is always open, and these folders lie in it: it is left out here
		const refused = (tool: string, input: object) => fileRefusal(tool, input, deck, rules, [], "linux", "");
		expect(refused("read", { path: "notes.txt" })).toBeNull();
		expect(refused("write", { path: join(deck, "a/b.txt") })).toBeNull();
		expect(refused("read", { path: join(reading, "x") })).toBeNull();
		expect(refused("write", { path: join(reading, "x") })).toMatch(/outside the folders the sandbox lets this agent change/);
		expect(refused("ls", {})).toBeNull();
		expect(refused("read", { path: "/etc/hosts" })).toMatch(/outside the folders the sandbox lets this agent read/);
		expect(refused("edit", { path: "../other/x" })).toMatch(/outside/);
		expect(other).toBeTruthy();
	});

	test("a blocked path is refused even inside the deck; a search over it, or climbing out of its folder, too", () => {
		const { deck, rules } = setUp();
		const refused = (tool: string, input: object) => fileRefusal(tool, input, deck, rules, [], "linux");
		expect(refused("read", { path: "secret/key" })).toMatch(/blocked/);
		expect(refused("ls", { path: "secret" })).toMatch(/blocked/);
		expect(refused("grep", { pattern: "x" })).toMatch(/holds a folder the sandbox blocks/);
		expect(refused("find", { path: "cards", pattern: "../../*" })).toMatch(/inside their folder/);
		expect(refused("grep", { path: "cards", pattern: "x", glob: "*.ts" })).toBeNull();
	});

	test("a path is judged where its links lead, and as pi's tools read it (@, ~, unicode spaces, letter case)", () => {
		const { deck, other, rules } = setUp();
		symlinkSync(other, join(deck, "door"));
		expect(fileRefusal("read", { path: "door/x" }, deck, rules, [], "linux", "")).toMatch(/outside/);
		expect(fileRefusal("read", { path: "@secret/key" }, deck, rules, [], "linux")).toMatch(/blocked/);
		expect(fileRefusal("read", { path: "SECRET/key" }, deck, rules, [], "darwin")).toMatch(/blocked/);
		expect(toolPathOf("~/a", "/d", "/h")).toBe("/h/a");
		expect(toolPathOf("my\u00A0file", "/d")).toBe("/d/my file");
		expect(toolPathOf("file:///x/y", "/d")).toBe("/x/y");
	});

	test("commands are wrapped in the system's sandbox: Seatbelt on macOS, bubblewrap on Linux, none elsewhere", () => {
		const { deck, rules } = setUp();
		expect(shellQuoted("it's")).toBe(`'it'\\''s'`);
		const mac = confinedCommand("echo hi", deck, rules, "darwin")!;
		expect(mac).toMatch(/^exec \/usr\/bin\/sandbox-exec -p '\(version 1\)/);
		expect(mac.endsWith("/bin/bash -c 'echo hi'")).toBe(true);
		expect(confinedCommand("echo hi", deck, rules, "win32")).toBeNull();
		const args = bwrapArgs(rules, deck, () => true, () => true);
		expect(args.slice(0, 5)).toEqual(["--die-with-parent", "--new-session", "--ro-bind", "/", "/"]);
		// the home folder is emptied before the listed folders are bound back, and blocked paths emptied last
		const at = (flag: string, path: string) => args.findIndex((one, i) => one === flag && args[i + 1] === path);
		expect(at("--tmpfs", rules.home)).toBeLessThan(at("--ro-bind", rules.folders[0]!.path));
		expect(at("--bind", deck)).toBeGreaterThan(at("--tmpfs", rules.home));
		expect(at("--tmpfs", join(deck, "secret"))).toBeGreaterThan(at("--bind", deck));
		expect(args.slice(-2)).toEqual(["--chdir", deck]);
	});

	test("what is enforced is declared, per system", () => {
		expect(piConfines("darwin")).toEqual({ files: true, commands: "all" });
		expect(piConfines("linux", () => true)).toEqual({ files: true, commands: "all" });
		expect(piConfines("linux", () => false)).toMatchObject({ files: true, commands: "none", why: expect.stringMatching(/bubblewrap/) });
		expect(piConfines("win32")).toMatchObject({ commands: "none" });
	});
});
