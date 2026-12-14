import { expect, test } from "vitest";
import { runtimeWords } from "./runtimes.ts";

test("each runtime's row says how it is kept, and offers what can be done (E.2)", () => {
	expect(runtimeWords({ runtime: "claude", ready: true })).toEqual({ says: "Comes with ZimmoCanvas" });
	expect(runtimeWords({ runtime: "codex", ready: true, install: { managed: true, installed: false, versions: {} } })).toEqual({ says: "Installs on first use", action: "install" });
	expect(runtimeWords({ runtime: "codex", ready: true, install: { managed: true, installed: true, versions: { "@openai/codex": "0.80.0" } } })).toEqual({ says: "Version 0.80.0", action: "update" });
	expect(runtimeWords({ runtime: "pi", ready: false, why: "No provider key", install: { managed: true, installed: true, versions: { a: "1", b: "2" } } })).toMatchObject({ says: "Versions 1, 2. No provider key", bad: true });
	expect(runtimeWords({ runtime: "x", ready: false, why: "Needs Node 24" })).toMatchObject({ says: "Needs Node 24", bad: true });
});
