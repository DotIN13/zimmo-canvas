import { expect, test } from "vitest";
import { allowedOf, ANYTHING, approvalWithin, sandboxWithin, tightened } from "./rules.ts";

const MANAGED = allowedOf({ requirements: { allowedSandboxModes: ["read-only", "workspace-write"], allowedApprovalPolicies: ["on-request", "untrusted"], network: { enabled: true } } });
const FINE = { granular: { sandbox_approval: false } };

test("with no rules, or a Codex that knows none, everything is as asked", () => {
	for (const said of [null, {}, { requirements: null }]) expect(allowedOf(said)).toEqual(ANYTHING);
	expect(sandboxWithin("danger-full-access", ANYTHING)).toBe("danger-full-access");
	expect(approvalWithin("never", ANYTHING)).toBe("never");
	expect(approvalWithin(FINE, ANYTHING)).toBe(FINE);
	// rules about other things change neither
	expect(allowedOf({ requirements: { allowedSandboxModes: null, network: { enabled: false } } })).toEqual({ ...ANYTHING, network: false });
});

test("what the rules do not allow becomes the nearest stricter setting they do, never a freer one", () => {
	expect(sandboxWithin("danger-full-access", MANAGED)).toBe("workspace-write");
	expect(sandboxWithin("read-only", MANAGED)).toBe("read-only");
	expect(approvalWithin("never", MANAGED)).toBe("on-request");
	expect(approvalWithin("untrusted", MANAGED)).toBe("untrusted");
	expect(approvalWithin(FINE, MANAGED)).toBe("on-request");
	const strict = allowedOf({ requirements: { allowedSandboxModes: ["read-only"], allowedApprovalPolicies: ["untrusted"] } });
	expect(sandboxWithin("workspace-write", strict)).toBe("read-only");
	expect(approvalWithin("never", strict)).toBe("untrusted");
	// nothing as strict is allowed: left as it is, so Codex says why it will not run
	expect(sandboxWithin("read-only", allowedOf({ requirements: { allowedSandboxModes: ["workspace-write"] } }))).toBe("read-only");
	expect(approvalWithin("untrusted", allowedOf({ requirements: { allowedApprovalPolicies: ["on-request"] } }))).toBe("untrusted");
	expect(approvalWithin(FINE, allowedOf({ requirements: { allowedApprovalPolicies: [{ granular: {} }] } }))).toBe(FINE);
});

test("the person is told what changed, and nothing when nothing did", () => {
	expect(tightened({ sandbox: "danger-full-access", approval: "never" }, { sandbox: "read-only", approval: "untrusted" })).toContain("it can read files but not change them, and it asks before most commands");
	expect(tightened({ sandbox: "workspace-write", approval: "on-request" }, { sandbox: "workspace-write", approval: "on-request" })).toBeNull();
});
