import { expect, test } from "vitest";
import { allowedOf, ANYTHING, approvalWithin, reviewerWithin, sandboxWithin, tightened } from "./rules.ts";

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

test("where the rules make an agent on Auto ask, Codex's Auto review decides in the person's place, if the rules allow it", () => {
	const reviewed = allowedOf({ requirements: { allowedApprovalPolicies: ["on-request", "untrusted"], allowedApprovalsReviewers: ["user", "auto_review"] } });
	expect(reviewerWithin("never", approvalWithin("never", reviewed), reviewed)).toBe("auto_review");
	// rules that say nothing of reviewers allow it too
	expect(reviewerWithin("never", approvalWithin("never", MANAGED), MANAGED)).toBe("auto_review");
	// an agent that was to ask the person still does
	expect(reviewerWithin("on-request", "on-request", reviewed)).toBe("user");
	expect(reviewerWithin("untrusted", "untrusted", reviewed)).toBe("user");
	// with no rules Auto never asks, so no one reviews
	expect(reviewerWithin("never", "never", ANYTHING)).toBe("user");
	// ZimmoCanvas's own sandbox is opened by the person alone, and a narrator or an assistant goes no further at all
	expect(reviewerWithin("never", "on-request", reviewed, true)).toBe("user");
	// the person alone allowed: asked as before; Auto review alone allowed: that one, whatever was wanted
	const person = allowedOf({ requirements: { allowedApprovalPolicies: ["on-request"], allowedApprovalsReviewers: ["user"] } });
	expect(reviewerWithin("never", "on-request", person)).toBe("user");
	const review = allowedOf({ requirements: { allowedApprovalPolicies: ["on-request"], allowedApprovalsReviewers: ["auto_review"] } });
	expect(reviewerWithin("on-request", "on-request", review)).toBe("auto_review");
});

test("the person is told what the rules changed, and who decides now", () => {
	const wanted = { sandbox: "danger-full-access" as const, approval: "never" };
	expect(tightened(wanted, { sandbox: "workspace-write", approval: "on-request", reviewer: "auto_review" })).toBe("This account's organisation limits what Codex may do, so here it can change files only inside the deck, and Codex's own Auto review decides before it goes further than that, in your place.");
	expect(tightened(wanted, { sandbox: "read-only", approval: "untrusted", reviewer: "auto_review" })).toBe("This account's organisation limits what Codex may do, so here it can read files but not change them, and Codex's own Auto review checks most commands before they run, in your place.");
	expect(tightened(wanted, { sandbox: "workspace-write", approval: "on-request", reviewer: "user" })).toBe("This account's organisation limits what Codex may do, so here it can change files only inside the deck, and it asks you before going further than that.");
	expect(tightened(wanted, { sandbox: "danger-full-access", approval: "never" })).toBeNull();
});
