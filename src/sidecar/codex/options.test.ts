// @vitest-environment node

import { expect, test } from "vitest";
import { approvalOf, configOf, inputOf, PROFILE, profileOf, reviewerOf, serversOf, threadParamsOf } from "./options.ts";
import { allowedOf } from "./rules.ts";
import { skillsOffOf } from "./skills.ts";
import { rules } from "./testing.ts";

// ---------------------------------------------------------------------------------------------
// The mapping, piece by piece

test("ZimmoCanvas's permission becomes Codex's approval policy; with the sandbox on nothing may ask to leave it", () => {
	expect(approvalOf("ask", false)).toBe("untrusted");
	expect(approvalOf("edit", false)).toBe("on-request");
	expect(approvalOf("auto", false)).toBe("never");
	expect(approvalOf("edit", false, true)).toBe("never");
	const sandboxed = approvalOf("ask", true);
	expect(sandboxed.granular).toEqual({ sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false });
	expect(approvalOf("auto", true)).toBe("never");
});

test("the sandbox's folder rules become a Codex permission profile (E.9)", () => {
	const config = profileOf(rules);
	expect(config.default_permissions).toBe(PROFILE);
	const filesystem = config.permissions[PROFILE].filesystem;
	expect(filesystem).toMatchObject({
		":root": "read",
		":minimal": "read",
		"/Users/me": "deny",
		"/Users/me/ZimmoCanvas": "write",
		":tmpdir": "write",
		":slash_tmp": "write",
		"/var/folders/x/T": "write",
		"/Users/me/Research": "read",
		"/Users/me/Projects/site": "write",
		"/Users/me/Projects/site/.env": "deny",
	});
	// a narrator or an assistant writes nowhere, sandbox or not
	expect(profileOf(rules, true).permissions[PROFILE].filesystem["/Users/me/ZimmoCanvas"]).toBe("read");
});

test("the deck's tools are an MCP server with the agent's own key in its thread's config; the person's own Codex servers are turned off", () => {
	const servers = serversOf({ url: "http://127.0.0.1:4747/mcp", key: "k" }, { notes: { type: "http", url: "https://notes.example/mcp", headers: { "X-A": "1" } }, local: { command: "node", args: ["s.js"] }, old: { type: "sse", url: "https://x" } }, ["pencil"]);
	expect(servers.zimmo).toEqual({ url: "http://127.0.0.1:4747/mcp", http_headers: { Authorization: "Bearer k" }, required: true, default_tools_approval_mode: "approve", startup_timeout_sec: 30 });
	// no key, no header: never an empty Bearer
	expect(serversOf({ url: "u" }, null, []).zimmo.http_headers).toBeUndefined();
	expect(servers.pencil).toEqual({ enabled: false });
	expect(servers.notes).toEqual({ url: "https://notes.example/mcp", http_headers: { "X-A": "1" } });
	expect(servers.local).toEqual({ command: "node", args: ["s.js"] });
	expect(servers.old).toBeUndefined();
	// a narrator gets the deck's tools alone
	expect(Object.keys(serversOf({ url: "u" }, { notes: { url: "n" } }, [], true))).toEqual(["zimmo"]);
});

test("a thread starts with the profile alone when sandboxed, and with Codex's sandbox modes when not", () => {
	const sandboxed = threadParamsOf({ cwd: "/deck", permission: "edit", mcp: { url: "u", key: "k" }, sandbox: rules, servers: { notes: { url: "n" } } }, [], {});
	expect(sandboxed.sandbox).toBeUndefined();
	expect(sandboxed.config.default_permissions).toBe(PROFILE);
	// the person's servers never come along while sandboxed
	expect(Object.keys(sandboxed.config.mcp_servers)).toEqual(["zimmo"]);
	expect(sandboxed.developerInstructions).toContain("You work in a sandbox");
	expect(sandboxed.config.skills).toBeUndefined();
	const open = threadParamsOf({ cwd: "/deck", permission: "auto", model: "gpt-stand", mcp: { url: "u" } }, [], {});
	expect(open).toMatchObject({ cwd: "/deck", model: "gpt-stand", approvalPolicy: "never", sandbox: "danger-full-access" });
	expect(open.config.default_permissions).toBeUndefined();
	expect(threadParamsOf({ permission: "edit", model: "default" }, [], {}).model).toBeUndefined();
	// ZimmoCanvas's skills are a root of the whole app-server: a narrator's thread turns each of them off
	const off = skillsOffOf();
	expect(off.length).toBeGreaterThan(0);
	expect(off.every((one) => one.enabled === false && one.path.endsWith("SKILL.md"))).toBe(true);
	expect(threadParamsOf({ permission: "edit", role: { narrates: true }, mcp: { url: "u" } }, [], {}).config.skills).toEqual({ config: off });
});

test("an API key goes through a model provider of ZimmoCanvas's own, read from OPENAI_API_KEY", () => {
	expect(configOf({ permission: "edit" }, [], {}).model_provider).toBeUndefined();
	const keyed = configOf({ permission: "edit" }, [], { OPENAI_API_KEY: "sk-x" });
	expect(keyed.model_provider).toBe("zimmocanvas_openai");
	expect(keyed.model_providers.zimmocanvas_openai).toEqual({ name: "OpenAI", base_url: "https://api.openai.com/v1", env_key: "OPENAI_API_KEY", wire_api: "responses" });
	expect(JSON.stringify(keyed)).not.toContain("sk-x");
});

test("a turn's input is its words with what it is about, and attached pictures as local images", () => {
	const input = inputOf("Make it blue", { subject: "#card/hero", attachments: ["#asset/p/x.png", "#asset/../escape.png"] }, "/nowhere");
	expect(input[0]).toEqual({ type: "text", text: "Make it blue\n\n<context>\nThis is about #card/hero.\nAttached: #asset/p/x.png, #asset/../escape.png.\n</context>", text_elements: [] });
	// a missing file, or one outside the deck's assets, is left to its address
	expect(input).toHaveLength(1);
});

test("on an organisation's account only an agent on Auto, free to go further, has Codex's Auto review decide for the person", () => {
	const managed = allowedOf({ requirements: { allowedApprovalPolicies: ["on-request", "untrusted"], allowedApprovalsReviewers: ["user", "auto_review"] } });
	expect(reviewerOf("auto", false, false, managed)).toBe("auto_review");
	expect(reviewerOf("edit", false, false, managed)).toBe("user");
	expect(reviewerOf("ask", false, false, managed)).toBe("user");
	// under ZimmoCanvas's sandbox, and for a narrator or an assistant, what Codex asks is refused: no reviewer opens it
	expect(reviewerOf("auto", true, false, managed)).toBe("user");
	expect(reviewerOf("auto", false, true, managed)).toBe("user");
	// with no rules Auto never asks
	expect(reviewerOf("auto", false)).toBe("user");
});
