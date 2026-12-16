// @vitest-environment node
// What `node main.ts limits <runtime>` answers (3.22): each runtime asked, against its stand-in, how
// far the account's plan is used.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { planOf } from "./claude/limits.ts";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const asked = (runtime: string, env: Record<string, string> = {}) => {
	const run = spawnSync(process.execPath, [file("./main.ts"), "limits", runtime], {
		env: { ...process.env, ZIMMO_SIDECAR_SDK: file("./stand-ins/claude-sdk.mjs"), ZIMMO_CODEX_BIN: file("./stand-ins/codex-app-server.mjs"), ...env },
		encoding: "utf8",
		timeout: 20_000,
	});
	return JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null");
};

test("Claude says every limit its plan has, one model's own among them", () => {
	const said = asked("claude");
	expect(said).toMatchObject({
		type: "limits",
		plan: "max",
		limits: [
			{ window: "seven_day", used: 0.43, status: "allowed" },
			{ window: "seven_day_big_model", title: "Big Model", used: 1, status: "rejected" },
		],
	});
	expect(said.limits[0].resets).toBeGreaterThan(Date.now());
});

test("a Claude key has no plan and so no limits, and a Claude that does not say is an error, never an empty plan", () => {
	expect(asked("claude", { STAND_IN_PLAN: "none" })).toEqual({ type: "limits", plan: null, limits: [] });
	expect(asked("claude", { STAND_IN_PLAN: "silent" })).toMatchObject({ type: "failed", message: expect.stringContaining("did not say") });
	// a limit it names with no figure is left out: no bar is drawn for what is not known
	expect(planOf({ subscription_type: "pro", rate_limits: { five_hour: { utilization: null, resets_at: null }, seven_day: { utilization: 85, resets_at: null } } })).toEqual({ plan: "pro", limits: [{ window: "seven_day", used: 0.85, resets: null, status: "warning" }] });
});

test("Codex says its plan's limits, then a model's own by its name; signed out, it is an error", () => {
	expect(asked("codex")).toEqual({
		type: "limits",
		plan: "plus",
		limits: [
			{ window: "five_hour", used: 0.12, resets: 4_102_444_800_000, status: "allowed" },
			{ window: "seven_day", used: 0.85, resets: 4_102_444_800_000, status: "warning" },
			{ window: "seven_day_spark", title: "Spark", used: 0.4, resets: 4_102_444_800_000, status: "allowed" },
		],
	});
	expect(asked("codex", { CODEX_STANDIN_SIGNED_OUT: "1" })).toMatchObject({ type: "failed", message: expect.stringContaining("authentication") });
});
