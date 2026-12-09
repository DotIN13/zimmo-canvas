// Showing the values and the people of the deck in words: a JSON value on one line, who made a
// change, how big a file is.

import type { Agent, Caller, Json } from "../../api/gen/api.ts";

/** A JSON value on one line: words as they are, numbers and switches plainly, anything deeper as compact JSON cut to a length. */
export function showValue(value: Json | undefined, most = 160): string {
	if (value === undefined) return "not set";
	if (value === null) return "nothing";
	if (typeof value === "string") return value === "" ? "empty" : cut(value, most);
	if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6);
	if (typeof value === "boolean") return value ? "on" : "off";
	return cut(JSON.stringify(value), most);
}

/** What kind of value it is, in a word, for a small mark beside it. */
export function kindOf(value: Json | undefined): "text" | "number" | "switch" | "list" | "record" | "nothing" {
	if (value === null || value === undefined) return "nothing";
	if (typeof value === "string") return "text";
	if (typeof value === "number") return "number";
	if (typeof value === "boolean") return "switch";
	return Array.isArray(value) ? "list" : "record";
}

export function cut(words: string, most: number): string {
	return words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words;
}

/** Who made a change, as a person reads it: "You", an agent's name, the card itself, a hand edit of a file. */
export function who(caller: Caller | undefined, agents: Pick<Agent, "id" | "name">[]): string {
	if (!caller) return "Someone";
	if (caller.kind === "person") return "You";
	if (caller.kind === "agent") return agents.find((agent) => agent.id === caller.id)?.name ?? "An agent that is gone";
	if (caller.kind === "card") return "The card itself";
	if (caller.kind === "app") return caller.url ? `The app ${caller.url.replace(/^#app\//, "")}` : "An app";
	if (caller.kind === "file") return caller.path ? `A hand edit of ${caller.path}` : "A hand edit";
	return "ZimmoCanvas";
}

/** A size in bytes as "812 B", "4.2 kB", "1.3 MB". */
export function size(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(bytes < 10_000 ? 1 : 0)} kB`;
	return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** One or many, with the right word: count(1, "step") is "1 step", count(3, "step") is "3 steps". */
export function count(number: number, one: string, many = `${one}s`): string {
	return `${number} ${number === 1 ? one : many}`;
}

/** One key of a state as it was and as it is. */
export interface KeyChange {
	key: string;
	before?: Json;
	after?: Json;
}

/** What a change to a state did, as a sentence starts: "Set seats from 12 to 15", "Set plan to Team", "Removed yearly", "Set plan and seats". */
export function stateWords(keys: KeyChange[], names: string[] = []): string {
	const gone = (value: Json | undefined) => value === undefined || value === null;
	if (keys.length === 1) {
		const { key, before, after } = keys[0]!;
		if (gone(after)) return `Removed ${key}`;
		return gone(before) ? `Set ${key} to ${showValue(after, 40)}` : `Set ${key} from ${showValue(before, 40)} to ${showValue(after, 40)}`;
	}
	const named = keys.length ? keys.map((one) => one.key) : names;
	if (!named.length) return "Changed its state";
	if (named.length === 2) return `Set ${named[0]} and ${named[1]}`;
	return named.length === 1 ? `Set ${named[0]}` : `Set ${named.length} values`;
}

/** The same with a small first letter, to follow a name: "Ada set plan from Solo to Team". */
export const lowerFirst = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1);
