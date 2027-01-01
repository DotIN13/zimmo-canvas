import { expect, test } from "vitest";
import { deckPart, foldersTo, pathOf, projectOf, urlOf } from "./paths.ts";

const DECK = "/Users/me/deck";

test("a file goes by one path, and an asset keeps its own URL", () => {
	expect(pathOf("#asset/shop/a%20b.css", DECK)).toBe(`${DECK}/assets/shop/a b.css`);
	expect(pathOf("file:///code/a%20b.ts", DECK)).toBe("/code/a b.ts");
	expect(urlOf(`${DECK}/assets/shop/a b.css`, DECK)).toBe("#asset/shop/a%20b.css");
	expect(urlOf("/code/a b.ts", DECK)).toBe("file:///code/a%20b.ts");
});

test("the folders down to a file start at the project", () => {
	expect(foldersTo("/code/app/src/ui/a.ts", "/code/app")).toEqual(["/code/app", "/code/app/src", "/code/app/src/ui"]);
	expect(foldersTo("/code/app/a.ts", "/code/app")).toEqual(["/code/app"]);
});

test("a file's project is the folder git keeps, else one that names a project, else its own", async () => {
	const held: Record<string, string[]> = { "/Users/me/code/app": [".gitignore", "package.json"], "/Users/me/code/app/part": ["Cargo.toml"], "/Users/me/lone": ["package.json"] };
	const list = async (folder: string) => held[folder] ?? [];
	expect(await projectOf("/Users/me/code/app/part/src/a.rs", DECK, list)).toBe("/Users/me/code/app");
	expect(await projectOf("/Users/me/lone/src/a.ts", DECK, list)).toBe("/Users/me/lone");
	expect(await projectOf("/tmp/work/a.py", DECK, list)).toBe("/tmp/work");
	expect(await projectOf(`${DECK}/cards/seats/parts/a.js`, DECK, list)).toBe(`${DECK}/cards/seats`);
	expect(deckPart(`${DECK}/home.pen`, DECK)).toBe(DECK);
});
