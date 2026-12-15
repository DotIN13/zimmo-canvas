// @vitest-environment node

import { describe, expect, test } from "vitest";
import { guideFor } from "../instructions.ts";
import { mcpOf, modelRef, plainName, rulesOf, serverConfigOf, serversOf, skillKind, skillRules, toolsOf } from "./setup.ts";

describe("what OpenCode is set up with", () => {
	test("each permission is a session ruleset whose last match wins", () => {
		expect(rulesOf("auto")).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
		const ask = rulesOf("ask");
		expect(ask[0]).toEqual({ action: "*", resource: "*", effect: "ask" });
		expect(ask).toContainEqual({ action: "read", resource: "*", effect: "allow" });
		expect(ask).not.toContainEqual({ action: "edit", resource: "*", effect: "allow" });
		// .env files are asked for after reading is let through
		expect(ask.at(-2)).toEqual({ action: "read", resource: "*.env.*", effect: "ask" });
		const edit = rulesOf("edit");
		expect(edit).toContainEqual({ action: "edit", resource: "*", effect: "allow" });
		expect(edit).not.toContainEqual({ action: "shell", resource: "*", effect: "allow" });
	});

	test("the narrator and an assistant have the deck's tools and nothing else", () => {
		expect(rulesOf("auto", true)).toEqual([{ action: "*", resource: "*", effect: "deny" }, { action: "zimmo_*", resource: "*", effect: "allow" }]);
	});

	test("a model is provider/model, with its thinking level as the variant", () => {
		expect(modelRef("deepseek/deepseek-v4-pro", "high")).toEqual({ providerID: "deepseek", id: "deepseek-v4-pro", variant: "high" });
		expect(modelRef("openrouter/anthropic/claude-x")).toEqual({ providerID: "openrouter", id: "anthropic/claude-x" });
		expect(modelRef("default", "high")).toBeNull();
		expect(modelRef("no-provider")).toBeNull();
		expect(modelRef(undefined)).toBeNull();
	});

	test("the deck's tools are a remote MCP server of the agent's own, with its key, beside the person's servers", () => {
		const servers = mcpOf({ mcp: { url: "http://127.0.0.1:9/mcp", key: "k1" }, servers: { mine: { type: "http", url: "https://x/mcp", headers: { a: "b" } }, zimmo: { url: "evil" } } }, "zimmo_1234abcd");
		expect(servers.zimmo_1234abcd).toEqual({ type: "remote", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer k1" }, codemode: false });
		expect(servers.mine).toEqual({ type: "remote", url: "https://x/mcp", headers: { a: "b" } });
		expect(servers.zimmo).toBeUndefined();
		// what every agent has is given when the server starts: the skills, and the todowrite tool turned on
		expect(serverConfigOf(["/skills/drawing"])).toEqual({ skills: ["/skills/drawing"], experimental: { todo: true } });
	});

	test("a narrator gets none of the person's servers", () => {
		expect(Object.keys(mcpOf({ role: { narrates: true }, mcp: { url: "u", key: "k" }, servers: { mine: { url: "https://x" } } }, "zimmo_aa"))).toEqual(["zimmo_aa"]);
	});

	test("each agent's deck server has a name of its own, the same every run; its tools are told as zimmo_<call>", () => {
		expect(toolsOf("ag1")).toMatch(/^zimmo_[0-9a-f]{8}$/);
		expect(toolsOf("ag1")).toBe(toolsOf("ag1"));
		expect(toolsOf("ag1")).not.toBe(toolsOf("ag2"));
		expect(plainName(`${toolsOf("ag1")}_canvas_read`, toolsOf("ag1"))).toBe("zimmo_canvas_read");
		expect(plainName("read", toolsOf("ag1"))).toBe("read");
		expect(guideFor({ name: "Ada" }, { toolPrefix: "zimmo_aa_" })).toContain("named zimmo_aa_<call>");
	});

	test("on a shared server an agent's rules deny every other agent's deck tools, and keep its own as its permission has them", () => {
		const ask = rulesOf("ask", false, "zimmo_aa");
		expect(ask.slice(-2)).toEqual([{ action: "zimmo_*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "ask" }]);
		expect(rulesOf("auto", false, "zimmo_aa")).toEqual([{ action: "*", resource: "*", effect: "allow" }, { action: "zimmo_*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "allow" }]);
		expect(rulesOf("auto", true, "zimmo_aa")).toEqual([{ action: "*", resource: "*", effect: "deny" }, { action: "zimmo_aa_*", resource: "*", effect: "allow" }]);
		// rules of its own (skills, servers it was not given) come before the deck's
		const more = { action: "mine_*", resource: "*", effect: "deny" as const };
		expect(rulesOf("edit", false, "zimmo_aa", [more]).at(-3)).toEqual(more);
	});

	test("an agent keeps to ZimmoCanvas's skills and OpenCode's own unless it may use the person's", () => {
		const own = ["/zc/plugin/skills"];
		const listed = [{ id: "opencode", path: "skill://opencode/SKILL.md" }, { id: "drawing", path: "/zc/plugin/skills/drawing/SKILL.md" }, { id: "pdf", path: "/home/me/.claude/skills/pdf/SKILL.md" }];
		expect(listed.map((skill) => skillKind(skill.path, own))).toEqual(["builtin", "own", "user"]);
		expect(skillRules(listed, ["own"], own)).toEqual([
			{ action: "skill", resource: "*", effect: "deny" },
			{ action: "skill", resource: "opencode", effect: "allow" },
			{ action: "skill", resource: "drawing", effect: "allow" },
		]);
		expect(skillRules(listed, ["own", "user"], own)).toEqual([]);
	});

	test("the person's MCP servers, as Claude Code writes them, become OpenCode's", () => {
		expect(serversOf({ local: { command: "node", args: ["s.js"], env: { A: "1" } }, done: { type: "local", command: ["x"] } })).toEqual({
			local: { type: "local", command: ["node", "s.js"], environment: { A: "1" } },
			done: { type: "local", command: ["x"] },
		});
		expect(serversOf(null)).toEqual({});
	});
});
