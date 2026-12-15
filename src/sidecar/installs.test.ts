import { expect, test } from "vitest";
import { entryOf } from "./installs.ts";

test("a package's import entry is found however its manifest says it (E.2)", () => {
	expect(entryOf("/p", { exports: { ".": { import: "./dist/index.js", require: "./dist/index.cjs" } } })).toBe("/p/dist/index.js");
	expect(entryOf("/p", { exports: { ".": { types: "./a.d.ts", default: "./b.js" } } })).toBe("/p/b.js");
	expect(entryOf("/p", { exports: "./only.js" })).toBe("/p/only.js");
	expect(entryOf("/p", { module: "./m.js", main: "./c.js" })).toBe("/p/m.js");
	expect(entryOf("/p", { main: "m.js" })).toBe("/p/m.js");
	expect(entryOf("/p", {})).toBe("/p/index.js");
});
