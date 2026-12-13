import { describe, expect, it, test } from "vitest";
import { crumbs, placeName, rootOf, fileName, freeName, isMarkdown, join, lastPart, parent, renamed, shown } from "./files.ts";

test("which files are markdown", () => {
	expect(["notes.md", "Plan.MD", "long.markdown"].every(isMarkdown)).toBe(true);
	expect(["logo.png", "data.json", "md", "notes.md.bak"].some(isMarkdown)).toBe(false);
});

test("paths are joined and climbed, never above the top folder", () => {
	expect(join("assets/launch", "notes.md")).toBe("assets/launch/notes.md");
	expect(join("assets/", "notes.md")).toBe("assets/notes.md");
	expect(parent("assets/launch/drafts")).toBe("assets/launch");
	expect(parent("assets/launch")).toBe("assets");
	expect(parent("assets")).toBe("assets");
	expect(lastPart("assets/launch/notes.md")).toBe("notes.md");
});

test("the steps down to a folder", () => {
	expect(crumbs("assets/launch/drafts")).toEqual([
		{ name: "Documents", path: "assets" },
		{ name: "launch", path: "assets/launch" },
		{ name: "drafts", path: "assets/launch/drafts" },
	]);
	expect(crumbs("assets")).toEqual([{ name: "Documents", path: "assets" }]);
});

test("a folder's entries: folders first, then files, by name, hidden ones left out", () => {
	const entries = [{ name: "notes-10.md" }, { name: "shared", folder: true }, { name: ".DS_Store" }, { name: "notes-2.md" }, { name: "Launch", folder: true }, { name: "logo.png" }];
	expect(shown(entries).map((entry) => entry.name)).toEqual(["Launch", "shared", "logo.png", "notes-2.md", "notes-10.md"]);
});

test("a new document's title becomes a file name", () => {
	expect(fileName("Launch notes")).toBe("launch-notes.md");
	expect(fileName("  Q4: Plan & budget!  ")).toBe("q4-plan-budget.md");
	expect(fileName("notes.md")).toBe("notes.md");
	expect(fileName("笔记 一")).toBe("笔记-一.md");
	expect(fileName("   ")).toBe("untitled.md");
});

test("a name already taken gets a number", () => {
	expect(freeName("notes.md", ["plan.md"])).toBe("notes.md");
	expect(freeName("notes.md", ["Notes.md"])).toBe("notes-2.md");
	expect(freeName("notes.md", ["notes.md", "notes-2.md"])).toBe("notes-3.md");
});

test("a renamed document stays a markdown file in its folder", () => {
	expect(renamed("Interview notes", "notes.md")).toBe("Interview notes.md");
	expect(renamed("plan.md", "notes.md")).toBe("plan.md");
	expect(renamed("plan", "notes.markdown")).toBe("plan.markdown");
	expect(renamed("../secrets/plan", "notes.md")).toBe("-secrets-plan.md");
	expect(renamed("   ", "notes.md")).toBe("notes.md");
});

describe("places of this device", () => {
	const roots = ["assets", "file:///Users/me/My%20Notes"];
	it("know the place a path is in, and never go above it", () => {
		expect(rootOf("file:///Users/me/My%20Notes/a/b.md", roots)).toBe("file:///Users/me/My%20Notes");
		expect(parent("file:///Users/me/My%20Notes/b.md", roots)).toBe("file:///Users/me/My%20Notes");
		expect(parent("file:///Users/me/My%20Notes", roots)).toBe("file:///Users/me/My%20Notes");
		expect(parent("assets/x/y.md", roots)).toBe("assets/x");
	});
	it("name a place by its folder, and step down from it", () => {
		expect(placeName("file:///Users/me/My%20Notes")).toBe("My Notes");
		expect(crumbs("file:///Users/me/My%20Notes/drafts", roots)).toEqual([
			{ name: "My Notes", path: "file:///Users/me/My%20Notes" },
			{ name: "drafts", path: "file:///Users/me/My%20Notes/drafts" },
		]);
		expect(crumbs("assets/launch", roots).map((step) => step.name)).toEqual(["Documents", "launch"]);
	});
});
