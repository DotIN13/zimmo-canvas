// @vitest-environment node

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { deckContextOf, endOf, keyProviderOf, needsLeave, providerOfKey, startOf } from "./events.ts";
import { piListed } from "./listing.ts";
import { piConfines } from "./sandbox.ts";
import { mcpConfigOf } from "./servers.ts";

describe("mapping", () => {
	test("a key goes to the provider its shape names", () => {
		expect(providerOfKey("sk-ant-api03-x")).toBe("anthropic");
		expect(providerOfKey("sk-or-v1-x")).toBe("openrouter");
		expect(providerOfKey("sk-proj-x")).toBe("openai");
		expect(providerOfKey("AIzaSy")).toBe("google");
		expect(providerOfKey("something")).toBeNull();
	});

	test("an account's key goes to its own provider only: its shape's, else the starting model's", () => {
		expect(keyProviderOf("sk-ant-x", "openai")).toBe("anthropic");
		expect(keyProviderOf("sk-proj-x", "anthropic")).toBe("openai");
		expect(keyProviderOf("plainkey", "mistral")).toBe("mistral");
		expect(keyProviderOf("plainkey", undefined)).toBeNull();
	});

	test("without the person's own set-up, the context read is the working folder's AGENTS.md alone", () => {
		const cwd = mkdtempSync(join(tmpdir(), "zc-pi-ctx-"));
		expect(deckContextOf(cwd)).toEqual([]);
		writeFileSync(join(cwd, "AGENTS.md"), "\uFEFFThe deck's own");
		expect(deckContextOf(cwd)).toEqual([{ path: join(cwd, "AGENTS.md"), content: "The deck's own" }]);
	});

	test("permissions: ask asks for changes and commands, edit for commands, auto for nothing; reading never", () => {
		expect(needsLeave("ask", "write")).toBe(true);
		expect(needsLeave("ask", "bash")).toBe(true);
		expect(needsLeave("ask", "read")).toBe(false);
		expect(needsLeave("ask", "mcp__zimmo__canvas_read", new Set(["mcp__zimmo__canvas_read"]))).toBe(false);
		expect(needsLeave("edit", "edit")).toBe(false);
		expect(needsLeave("edit", "bash")).toBe(true);
		expect(needsLeave("auto", "bash")).toBe(false);
	});

	test("a tool an extension adds is asked for under ask and edit, never under auto; only the deck's own named tools pass", () => {
		expect(needsLeave("ask", "deploy")).toBe(true);
		expect(needsLeave("edit", "deploy")).toBe(true);
		expect(needsLeave("auto", "deploy")).toBe(false);
		// a tool of the person's own that merely looks like the deck's is still asked for
		expect(needsLeave("ask", "mcp__zimmo__lookalike", new Set(["mcp__zimmo__canvas_read"]))).toBe(true);
		for (const reader of ["read", "grep", "find", "ls"]) expect(needsLeave("ask", reader)).toBe(false);
	});

	test("list offers pi without installing, with its key variable", async () => {
		const listed = await piListed();
		expect(listed.ready).toBe(true);
		expect(listed.auth.key).toBe("PI_API_KEY");
		expect(listed.auth.keyTitle).toBe("Any provider API key");
		expect(listed.can.sandbox).toEqual(piConfines());
		expect(listed.can).toMatchObject({ commands: true, rewind: true, fork: true, mcp: true, stream: true });
		expect(listed.can.steer).toBe("next-step");
		// pi compacts by itself
		expect(listed.can.compact).toBe("auto");
	});
});

describe("the / menu, rewind and fork, MCP servers", () => {
	test("a turn's mark is the entry of its words; its end is before the next turn's mark, labels left out", () => {
		const user = (id: string) => ({ id, type: "message", message: { role: "user" } });
		const reply = (id: string) => ({ id, type: "message", message: { role: "assistant" } });
		// u1: a1 b1 (b1 a steer: words inside the turn, unmarked); u2: a2 b2; then a label
		const branch = [user("a1"), reply("r1"), user("b1"), reply("r1b"), user("a2"), reply("r2"), { id: "l", type: "label" }];
		expect(startOf(branch, null)).toBe("a1");
		expect(startOf(branch, "r1b")).toBe("a2");
		expect(startOf(branch, "r2")).toBeNull();
		expect(startOf(branch, "gone")).toBeNull();
		const marked = new Set(["a1", "a2"]);
		expect(endOf(branch, "a1", marked)).toBe("r1b");
		expect(endOf(branch, "a2", marked)).toBe("r2");
		expect(endOf(branch, "elsewhere", marked)).toBeNull();
		expect(endOf(branch, undefined, marked)).toBeNull();
	});

	test("the person's MCP servers, as Claude Code or OpenCode write them, become pi's, declared directly", () => {
		const config = mcpConfigOf({
			files: { command: "npx", args: ["-y", "server"], env: { A: "1" } },
			docs: { type: "http", url: "https://docs/mcp", headers: { Authorization: "Bearer x" } },
			local: { type: "local", command: ["node", "s.js"], environment: { B: "2" } },
			remote: { type: "remote", url: "https://r/mcp" },
			old: { type: "sse", url: "https://old/sse" },
			off: { command: "x", enabled: false },
			zimmo: { type: "http", url: "https://deck" },
		});
		expect(config.servers).toEqual([
			{ name: "files", config: { command: "npx", args: ["-y", "server"], env: { A: "1" }, exposure: "direct" }, source: "zimmocanvas", scope: "extension" },
			{ name: "docs", config: { url: "https://docs/mcp", type: "http", headers: { Authorization: "Bearer x" }, exposure: "direct" }, source: "zimmocanvas", scope: "extension" },
			{ name: "local", config: { command: "node", args: ["s.js"], env: { B: "2" }, exposure: "direct" }, source: "zimmocanvas", scope: "extension" },
			{ name: "remote", config: { url: "https://r/mcp", exposure: "direct" }, source: "zimmocanvas", scope: "extension" },
		]);
		expect(config.autoEnableCodemode).toBe(false);
		expect(config.errors).toEqual(["old: pi reaches MCP servers over stdio or streamable HTTP, not SSE"]);
		expect(mcpConfigOf(null).servers).toEqual([]);
	});
});
