// Words every runtime's events are told in: a line kept short, a path by its last two names, a long
// result cut to what a conversation shows, and a to-do list as E.2 says it.

import type { Json } from "./contract.ts";

/** The first line of a text, short enough to be a title. */
export const short = (text: unknown) => String(text ?? "").split("\n")[0]!.slice(0, 80);

/** A path by its last two names. */
export const fileName = (path: unknown) => String(path ?? "").split(/[\\/]/).slice(-2).join("/");

/** A result cut to what a conversation shows of it. */
export const cut = (text: string) => (text.length > 4000 ? `${text.slice(0, 4000)}…` : text);

/** The states of a to-do item, as Claude Code, OpenCode and the Agent Client Protocol all write them, in E.2's words. */
const TODO_STATES: Record<string, string> = { pending: "pending", in_progress: "active", completed: "done" };

/** A list of items, each with its words and how far it is, as the items of a `todo` event; an item with no words is left out. */
export function todosOf(list: unknown): { text: string; state: string }[] {
	return (Array.isArray(list) ? (list as Json[]) : []).filter((one) => typeof one?.content === "string" && one.content.trim()).map((one) => ({ text: one.content.trim(), state: TODO_STATES[String(one.status)] ?? "pending" }));
}
