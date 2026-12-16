import { expect, test } from "vitest";
import type { Agent } from "../../api/gen/api.ts";
import type { Account, Runtime } from "./account-words.ts";
import { boxesOf, drawBox, payingAccounts, type Plans } from "./plans.ts";

const now = new Date(2026, 11, 15, 23, 0).getTime();
const resets = now + 5 * 86_400_000;
const runtimes = [
	{ runtime: "claude", title: "Claude", ready: true, limits: "asked", can: { usage: ["cost", "limits"] } },
	{ runtime: "codex", title: "Codex", ready: true, limits: "asked", can: { usage: ["limits"] } },
	{ runtime: "opencode", title: "OpenCode", ready: true, can: { usage: ["limits"] } },
	{ runtime: "antigravity", title: "Antigravity", ready: true, can: { usage: ["tokens"] } },
] as unknown as Runtime[];
const account = (id: string, runtime: string, more: object = {}): Account => ({ id, runtime, title: `${id} login`, kind: "login", agents: ["a"], ...more }) as Account;
const boxes = (more: Partial<Plans>) => boxesOf({ accounts: [], runtimes, known: [], month: [], now, ...more });

test("an account with limits is a box of them, under its plan's name, in the order of the runtimes", () => {
	const shown = boxes({
		accounts: [account("c1", "codex", { plan: "edu_plus" }), account("machine", "claude", { kind: "machine" })],
		known: [{ account: "machine", plan: "max", limits: [{ window: "seven_day", used: 0.2, resets }], at: now }, { account: "c1", limits: [{ window: "seven_day", used: 0.3, resets }], at: now }],
	}).boxes;
	expect(shown.map((one) => [one.title, one.tag, one.limits.length, one.resets])).toEqual([["Claude", "Max", 1, "Week resets Sunday, 11 PM"], ["Codex", "Edu plus", 1, "Week resets Sunday, 11 PM"]]);
});

test("a runtime that gave no answer says so with what was last known, and can be asked again", () => {
	const [box] = boxes({ accounts: [account("c1", "codex")], known: [{ account: "c1", limits: [{ window: "seven_day", used: 0.31, resets }], at: now - 30 * 3_600_000, failed: true }] }).boxes;
	expect(box!.words).toBe("Codex didn't answer. Last known yesterday: 31% of the week.");
	let asked = 0;
	const drawn = drawBox(box!, now, () => asked++);
	drawn.querySelector("button")!.click();
	expect([asked, drawn.querySelector(".s-meter")]).toEqual([1, null]);
	expect(boxes({ accounts: [account("c1", "codex")], known: [{ account: "c1", limits: [], failed: true }] }).boxes[0]!.words).toBe("Codex didn't answer.");
	expect(boxes({ accounts: [account("server-codex", "codex", { kind: "machine" })], known: [{ account: "server-codex", limits: [], failed: true }] }).boxes[0]!.words).toBe("Codex didn't answer. This login may not be signed in.");
});

test("a login on the server made elsewhere is shown when agents here use it", () => {
	const agents = [{ id: "x", name: "X", runtime: "codex" }, { id: "y", name: "Y", runtime: "claude", account: "machine" }, { id: "z", name: "Z", runtime: "codex", account: "c1" }] as Agent[];
	const listed = [account("machine", "claude", { kind: "machine" }), account("c1", "codex")];
	expect(payingAccounts(listed, agents, runtimes).slice(2)).toEqual([{ id: "server-codex", runtime: "codex", kind: "machine", title: "Server's Codex login", agents: ["x"] }]);
});
