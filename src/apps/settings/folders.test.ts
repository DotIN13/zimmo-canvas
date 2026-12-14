import { expect, test } from "vitest";
import { enforcedWords, ordered, withFolder, without, type Folder } from "./folders.ts";

const deck = "/Users/me/ZimmoCanvas";

test("folders are added once, changed in place, and taken away; the deck is never listed (3.23)", () => {
	let list: Folder[] = [];
	list = withFolder(list, "/Users/me/Research", "read", deck);
	list = withFolder(list, "/Users/me/Projects/site", "write", deck);
	list = withFolder(list, "/Users/me/Projects/site/.env", "block", deck);
	expect(list.map((one) => one.access)).toEqual(["read", "write", "block"]);
	// the same path again changes its access, even written with a trailing separator
	list = withFolder(list, "/Users/me/Research/", "write", deck);
	expect(list.filter((one) => one.path.startsWith("/Users/me/Research"))).toEqual([{ path: "/Users/me/Research/", access: "write" }]);
	expect(withFolder(list, deck, "read", deck)).toBe(list);
	expect(withFolder(list, "  ", "read", deck)).toBe(list);
	expect(without(list, "/Users/me/Projects/site").map((one) => one.path)).not.toContain("/Users/me/Projects/site");
	expect(ordered([{ path: "/b", access: "block" }, { path: "/a", access: "read" }]).map((one) => one.path)).toEqual(["/a", "/b"]);
});

test("what the server enforces is said in one line", () => {
	expect(enforcedWords({ files: true, commands: "all" }).tone).toBe("ok");
	expect(enforcedWords({ files: true, commands: "folders" }).words).toContain("asked, not enforced");
	expect(enforcedWords({ files: true, commands: "none", why: "Install bubblewrap" })).toEqual({ words: "Install bubblewrap", tone: "bad" });
	expect(enforcedWords(null).tone).toBe("warn");
});
