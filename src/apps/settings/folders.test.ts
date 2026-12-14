import { expect, test } from "vitest";
import { enforcedWords, ordered } from "./folders.ts";

test("blocked paths are shown after the folders, each in the order added (3.23)", () => {
	expect(ordered([{ path: "/b", access: "block" }, { path: "/a", access: "read" }, { path: "/c", access: "write" }]).map((one) => one.path)).toEqual(["/a", "/c", "/b"]);
});

test("what the server enforces is said in one line", () => {
	expect(enforcedWords({ files: true, commands: "all" }).tone).toBe("ok");
	expect(enforcedWords({ files: true, commands: "folders" }).words).toContain("asked, not enforced");
	expect(enforcedWords({ files: true, commands: "none", why: "Install bubblewrap" })).toEqual({ words: "Install bubblewrap", tone: "bad" });
	expect(enforcedWords(null).tone).toBe("warn");
});
