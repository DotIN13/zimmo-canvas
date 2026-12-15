import { expect, test } from "vitest";
import { type Rules, sandboxGuide } from "../sandbox.ts";
import { confines, sandboxOptions } from "./sandbox.ts";

const rules: Rules = {
	deck: "/Users/me/ZimmoCanvas",
	temp: ["/var/folders/x/T", "/tmp"],
	home: "/Users/me",
	folders: [
		{ path: "/Users/me/Research", access: "read" },
		{ path: "/Users/me/Projects/site", access: "write" },
		{ path: "/Users/me/Projects/site/.env", access: "block" },
	],
};

test("the folder list becomes Claude Code's file-tool rules and the system's sandbox for commands (3.23)", () => {
	const { additionalDirectories, settings } = sandboxOptions(rules);
	// the deck is the working folder; the other writable folders join it
	expect(additionalDirectories).toEqual(["/Users/me/Projects/site", "/var/folders/x/T", "/tmp"]);
	const permissions = settings.permissions as Record<string, unknown>;
	expect(permissions).toEqual({
		blockReadsOutsideWorkingDirectories: true,
		blockWritesOutsideWorkingDirectories: true,
		blockReadsExemptPaths: ["/Users/me/Research"],
		workingDirectoriesExclude: ["/Users/me/Projects/site/.env"],
	});
	const sandbox = settings.sandbox as { enabled: boolean; failIfUnavailable: boolean; allowUnsandboxedCommands: boolean; filesystem: Record<string, string[]>; credentials: { files: { path: string; mode: string }[] } };
	expect([sandbox.enabled, sandbox.failIfUnavailable, sandbox.allowUnsandboxedCommands]).toEqual([true, true, false]);
	expect(sandbox.filesystem.allowWrite).toEqual(["/Users/me/ZimmoCanvas", "/Users/me/Projects/site", "/var/folders/x/T", "/tmp"]);
	expect(sandbox.filesystem.denyRead).toEqual(["/Users/me"]);
	expect(sandbox.filesystem.allowRead).toContain("/Users/me/Research");
	expect(sandbox.filesystem.denyWrite).toEqual(["/Users/me/Projects/site/.env"]);
	expect(sandbox.credentials.files).toEqual([{ path: "/Users/me/Projects/site/.env", mode: "deny" }]);
});

test("the agent is told its folders, and asked to stay inside", () => {
	const guide = sandboxGuide(rules, "darwin");
	expect(guide).toContain("/Users/me/Research: read only");
	expect(guide).toContain("Never read, write, list or search these");
	expect(guide).not.toContain("up to you");
	expect(sandboxGuide(rules, "win32")).toContain("keeping out of it is up to you");
});

test("an empty list opens the deck and the temporary folders alone", () => {
	const { additionalDirectories, settings } = sandboxOptions({ deck: "C:\\Users\\me\\ZimmoCanvas", temp: ["C:\\Users\\me\\AppData\\Local\\Temp"], home: "C:\\Users\\me", folders: [] });
	expect(additionalDirectories).toEqual(["C:\\Users\\me\\AppData\\Local\\Temp"]);
	expect(Object.keys(settings.permissions as object)).toEqual(["blockReadsOutsideWorkingDirectories", "blockWritesOutsideWorkingDirectories"]);
});

test("what each server confines is said plainly", () => {
	expect(confines("darwin")).toEqual({ files: true, commands: "all" });
	expect(confines("linux", () => true)).toEqual({ files: true, commands: "all" });
	expect(confines("linux", () => false).commands).toBe("none");
	expect(confines("win32").commands).toBe("folders");
});
