// @vitest-environment node

import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain module of the suite\'s, without types
import { serveMcp } from "../stand-ins/pi-mcp.mjs";
import { bridge, schemaOf, toolsOf } from "./servers.ts";

describe("the bridge from the deck's MCP endpoint", () => {
	test("an MCP schema becomes an object schema", () => {
		expect(schemaOf({})).toEqual({ type: "object", properties: {} });
		expect(schemaOf({ type: "object", properties: { a: { type: "string" } }, required: ["a"] })).toEqual({ type: "object", properties: { a: { type: "string" } }, required: ["a"] });
	});

	test("each tool becomes a pi custom tool that calls tools/call with the agent's key", async () => {
		const mcp = await serveMcp("k-1");
		try {
			const { tools, instructions } = await bridge({ url: mcp.url, key: "k-1" });
			expect(instructions).toBe("These tools are the deck.");
			expect(tools.map((tool) => tool.name)).toEqual(["mcp__zimmo__echo_say"]);
			expect(tools[0].parameters.required).toEqual(["text"]);
			const result = await tools[0].execute("c1", { text: "hello" }, undefined);
			expect(result.content).toEqual([{ type: "text", text: '{"said":"hello"}' }]);
			expect(mcp.calls).toEqual([{ name: "echo_say", arguments: { text: "hello" }, key: "Bearer k-1" }]);
			// a tool error comes back to the model as an error result
			const [missing] = toolsOf([{ name: "nope" }], { url: mcp.url, key: "k-1" });
			expect((await missing.execute("c2", {}, undefined)).isError).toBe(true);
		} finally {
			await mcp.close();
		}
	});

	test("a wrong key is refused, in the endpoint's words", async () => {
		const mcp = await serveMcp("k-1");
		try {
			await expect(bridge({ url: mcp.url, key: "wrong" })).rejects.toThrow(/401/);
		} finally {
			await mcp.close();
		}
	});
});
