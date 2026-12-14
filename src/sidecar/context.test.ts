import { expect, test } from "vitest";
import { breakdownOf } from "./context.ts";

test("Claude Code's context breakdown becomes the parts ZimmoCanvas shows, largest items first (3.22)", () => {
	const said = {
		model: "claude-opus-5-5",
		totalTokens: 52000,
		maxTokens: 400000,
		categories: [
			{ id: "system_prompt", name: "System prompt", tokens: 4000, kind: "used" },
			{ id: "system_tools", name: "System tools", tokens: 9000, kind: "used" },
			{ id: "mcp_tools", name: "MCP tools", tokens: 21000, kind: "used" },
			{ id: "messages", name: "Messages", tokens: 18000, kind: "used" },
			{ id: "memory_files", name: "Memory files", tokens: 0, kind: "used" },
			{ id: "autocompact_buffer", name: "Autocompact buffer", tokens: 45000, kind: "buffer" },
			{ id: "free_space", name: "Free space", tokens: 303000, kind: "free" },
		],
		systemPromptSections: [{ name: "Environment", tokens: 300 }, { name: "Guide", tokens: 3700 }],
		mcpTools: [
			...Array.from({ length: 14 }, (_, at) => ({ name: `tool${at}`, serverName: "zimmo", tokens: 1000 + at })),
			{ name: "later", serverName: "files", tokens: 500, isLoaded: false },
		],
	};
	const breakdown = breakdownOf(said);
	expect([breakdown.used, breakdown.max, breakdown.model]).toEqual([52000, 400000, "claude-opus-5-5"]);
	expect(breakdown.parts.map((one) => [one.name, one.kind])).toEqual([
		["System prompt", "used"],
		["Built-in tools", "used"],
		["ZimmoCanvas and MCP tools", "used"],
		["Conversation", "used"],
		["Kept for compacting", "reserve"],
		["Free", "free"],
	]);
	expect(breakdown.parts[0]!.items).toEqual([{ name: "Guide", tokens: 3700 }, { name: "Environment", tokens: 300 }]);
	const tools = breakdown.parts[2]!.items!;
	expect(tools).toHaveLength(12);
	expect(tools[0]).toEqual({ name: "tool13", tokens: 1013 });
	expect(tools.at(-1)!.name).toBe("and 3 more");
	// a tool loaded only when used is not counted among the loaded ones
	expect(tools.some((one) => one.name.includes("later"))).toBe(false);
});

test("ZimmoCanvas's tools go by their calls, another server's by server and tool", async () => {
	const { toolName } = await import("./context.ts");
	expect(toolName("zimmo", "mcp__zimmo__agent_create")).toBe("agent.create");
	expect(toolName("files", "mcp__files__read_dir")).toBe("files: read_dir");
});

test("an unknown part keeps Claude Code's own name", () => {
	expect(breakdownOf({ categories: [{ name: "Something new", tokens: 10, kind: "used" }] }).parts[0]).toMatchObject({ id: "something_new", name: "Something new", kind: "used" });
});
