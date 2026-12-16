// Codex's requests to its client, answered: whether a command may run, a file change, more access, its
// own questions and an MCP server's become asks for the person, and their answers go back in Codex's words.

import type { Json } from "../contract.ts";
import { cut, fileName, short } from "../words.ts";
import { choicesOf, commandOf, decisionOf } from "./events.ts";

/** Whoever the request is from: the agent, or one of its helpers. */
export interface Asker {
	/** A narrator, an assistant and an agent in ZimmoCanvas's sandbox never ask to go further; where the
	 *  organisation's rules make Codex ask all the same, the answer is no. */
	held: boolean;
	/** An item it started, by id: a file change's approval names its files from there. */
	item(id: string): Json;
	/** Asks the person; null when the question was taken back. */
	ask(question: string, choices: string[], detail?: Json): Promise<Json>;
}

export async function answerTo(method: string, params: Json, asker: Asker): Promise<Json> {
	if (asker.held && (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval")) {
		return { decision: decisionOf("deny", params.availableDecisions) };
	}
	if (method === "item/commandExecution/requestApproval") {
		const title = params.command ? `Running ${short(commandOf(params.command))}` : "Running a command";
		// only what Codex allows for this command is offered: it may leave out a session-wide yes
		const said = await asker.ask(`Allow ${title}?`, choicesOf(params.availableDecisions), { tool: "Bash", input: { command: params.command ? commandOf(params.command) : null, cwd: params.cwd ?? null, ...(params.reason ? { reason: params.reason } : {}) } });
		return { decision: decisionOf(said, params.availableDecisions) };
	}
	if (method === "item/fileChange/requestApproval") {
		const changes = (asker.item(String(params.itemId))?.changes ?? []).map((one: Json) => ({ path: one.path, kind: one.kind?.type ?? "update", diff: cut(String(one.diff ?? "")) }));
		const title = changes.length === 1 ? `Editing ${fileName(changes[0].path)}` : changes.length ? `Editing ${changes.length} files` : "a file change";
		// a file change's approval says no decisions of its own: Codex takes all of these for one
		const said = await asker.ask(`Allow ${title}?`, choicesOf(), { tool: "Edit", input: { changes, ...(params.reason ? { reason: params.reason } : {}), ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}) } });
		return { decision: decisionOf(said) };
	}
	if (method === "item/permissions/requestApproval") {
		// with the sandbox on, more access is never granted: the folder list is the person's, in Settings
		if (asker.held) return { permissions: {}, scope: "turn" };
		const said = await asker.ask(`Allow Codex more access${params.reason ? `: ${short(params.reason)}` : ""}?`, choicesOf(), { tool: "Permissions", input: params.permissions ?? {} });
		const decision = decisionOf(said);
		if (decision === "decline" || decision === "cancel") return { permissions: {}, scope: "turn" };
		const asked = params.permissions ?? {};
		return { permissions: { ...(asked.network ? { network: asked.network } : {}), ...(asked.fileSystem ? { fileSystem: asked.fileSystem } : {}) }, scope: decision === "acceptForSession" ? "session" : "turn" };
	}
	if (method === "item/tool/requestUserInput") {
		const answers: Record<string, Json> = {};
		for (const one of params.questions ?? []) {
			const said = await asker.ask(String(one.question ?? ""), (one.options ?? []).map((option: Json) => String(option.label ?? option)), { header: one.header ?? "" });
			answers[String(one.id)] = { answers: said === null || said === undefined ? [] : [String(said)] };
		}
		return { answers };
	}
	if (method === "mcpServer/elicitation/request") {
		// a form with fields to fill is declined: the person answers choices here, not forms
		const fields = Object.keys(params.requestedSchema?.properties ?? {});
		if (params.mode !== "url" && fields.length) return { action: "decline", content: null, _meta: null };
		const said = await asker.ask(String(params.message ?? `${params.serverName} asks to go on`), ["Accept", "Decline"], { tool: `mcp__${params.serverName}`, input: params.mode === "url" ? { url: params.url } : {} });
		if (said === null || said === undefined) return { action: "cancel", content: null, _meta: null };
		const yes = String(said).toLowerCase() === "accept";
		return { action: yes ? "accept" : "decline", content: yes && params.mode !== "url" ? {} : null, _meta: null };
	}
	throw new Error(`ZimmoCanvas does not answer ${method}`);
}
