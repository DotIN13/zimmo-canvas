// @vitest-environment node

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { routeOf } from "./echo.ts";

test("an echo assistant reads \"route <task> to <agent>\" from a message's first line (3.21)", () => {
	expect(routeOf("route Fix the typo in the handout to Ada")).toEqual({ task: "Fix the typo in the handout", to: "Ada" });
	expect(routeOf("Route the pricing slide to Bo Lee.\nthanks")).toEqual({ task: "the pricing slide", to: "Bo Lee" });
	expect(routeOf("please route this")).toBeUndefined();
});

test("a stop reaches a turn the sidecar was handed but had not begun: it ends as stopped and never runs", async () => {
	const child = spawn(process.execPath, [fileURLToPath(new URL("./main.ts", import.meta.url)), "echo"], { stdio: ["pipe", "pipe", "pipe"] });
	const lines: { type?: string; turn?: string; stopped?: boolean; kind?: string; data?: { text?: string } }[] = [];
	let buffer = "";
	child.stdout.on("data", (data: Buffer) => {
		buffer += data.toString();
		for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
			lines.push(JSON.parse(buffer.slice(0, at)));
			buffer = buffer.slice(at + 1);
		}
	});
	const send = (line: object) => child.stdin.write(`${JSON.stringify(line)}\n`);
	try {
		send({ type: "start", agent: "e1" });
		send({ type: "turn", turn: "u1", message: "slow one", context: {} });
		send({ type: "turn", turn: "u2", message: "hello", context: {} });
		send({ type: "stop" });
		for (const ends = Date.now() + 5000; Date.now() < ends && !lines.some((line) => line.type === "done" && line.turn === "u2"); ) await new Promise((resolve) => setTimeout(resolve, 50));
		expect(lines.find((line) => line.type === "done" && line.turn === "u2")?.stopped).toBe(true);
		expect(lines.some((line) => line.kind === "message" && line.data?.text?.includes("hello"))).toBe(false);
		// one done for the stopped turn, not one more for a turn that had ended
		expect(lines.filter((line) => line.type === "done" && line.turn === "u1")).toHaveLength(1);
	} finally {
		child.kill();
	}
});
