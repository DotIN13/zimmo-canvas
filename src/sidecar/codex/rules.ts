// What an organisation allows Codex to do on its accounts (spec E.2). A ChatGPT workspace can hold
// every Codex signed in to it to rules of its own: which sandboxes it may run in, and whether it may
// go on without asking. Codex refuses a turn that asks for more, so what an agent's permission asks
// for is brought within the rules first: the same where they allow it, else the nearest stricter
// setting they do. The rules are never worked around.

import type { Json } from "../contract.ts";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

/** What the account's organisation allows; null for what it says nothing about. */
export interface Allowed {
	sandboxes: string[] | null;
	approvals: Json[] | null;
	network: boolean;
}

/** An account with no organisation's rules. */
export const ANYTHING: Allowed = { sandboxes: null, approvals: null, network: true };

/** The rules as Codex tells them (`configRequirements/read`). */
export function allowedOf(said: Json): Allowed {
	const rules = said?.requirements;
	if (!rules || typeof rules !== "object") return ANYTHING;
	return {
		sandboxes: Array.isArray(rules.allowedSandboxModes) ? rules.allowedSandboxModes.map(String) : null,
		approvals: Array.isArray(rules.allowedApprovalPolicies) ? rules.allowedApprovalPolicies : null,
		network: rules.network?.enabled !== false,
	};
}

// from the freest to the strictest
const SANDBOXES: SandboxMode[] = ["danger-full-access", "workspace-write", "read-only"];
const APPROVALS = ["never", "on-request", "untrusted"];

/** The sandbox asked for, or the nearest stricter one the rules allow. With none allowed it stays, for Codex to say why not. */
export function sandboxWithin(wanted: SandboxMode, allowed: Allowed): SandboxMode {
	if (!allowed.sandboxes) return wanted;
	return SANDBOXES.slice(SANDBOXES.indexOf(wanted)).find((mode) => allowed.sandboxes!.includes(mode)) ?? wanted;
}

/**
 * The approval policy asked for, or the nearest one the rules allow that asks more often. Codex's
 * finer policy (an object, sent under ZimmoCanvas's sandbox) is taken only where the rules name one.
 */
export function approvalWithin(wanted: Json, allowed: Allowed): Json {
	if (!allowed.approvals) return wanted;
	const fine = typeof wanted === "object";
	if (allowed.approvals.some((one) => (fine ? !!one && typeof one === "object" : one === wanted))) return wanted;
	const from = fine ? 1 : APPROVALS.indexOf(String(wanted));
	return APPROVALS.slice(from).find((policy) => allowed.approvals!.includes(policy)) ?? wanted;
}

/** What the rules changed of an agent's permission, for the person; null when nothing. */
export function tightened(wanted: { sandbox: SandboxMode | null; approval: Json }, given: { sandbox: SandboxMode | null; approval: Json }): string | null {
	const changes = [
		wanted.sandbox !== given.sandbox && (given.sandbox === "read-only" ? "it can read files but not change them" : "it can change files only inside the deck"),
		wanted.approval === "never" && given.approval !== "never" && (given.approval === "untrusted" ? "it asks before most commands" : "it asks you before going further than that"),
	].filter(Boolean);
	return changes.length ? `This account's organisation limits what Codex may do, so here ${changes.join(", and ")}.` : null;
}
