// The agents' folder list in Settings (spec 3.23), without the page: adding a folder or a blocked
// path, changing a folder between read only and read and write, taking one away, and what the
// server's runtime says it can enforce, in words.

export type Access = "read" | "write" | "block";
export interface Folder {
	path: string;
	access: Access;
}

/** What a runtime said it can confine (`can.sandbox`). */
export interface Confines {
	files?: boolean;
	commands?: "all" | "folders" | "none";
	why?: string;
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");

/** The list with a path added, or its access changed when it is there already. The deck is always open, so it is not listed. */
export function withFolder(list: Folder[], path: string, access: Access, deck: string): Folder[] {
	if (!path.trim() || same(path, deck)) return list;
	const kept = list.filter((one) => !same(one.path, path));
	return [...kept, { path, access }];
}

/** The list with a path taken away. */
export function without(list: Folder[], path: string): Folder[] {
	return list.filter((one) => !same(one.path, path));
}

/** The folders first, in the order added, then the blocked paths. */
export function ordered(list: Folder[]): Folder[] {
	return [...list.filter((one) => one.access !== "block"), ...list.filter((one) => one.access === "block")];
}

/** What is enforced on this server, as one line and how to show it. */
export function enforcedWords(confines: Confines | null | undefined): { words: string; tone: "ok" | "warn" | "bad" } {
	if (!confines) return { words: "Checking what this server can enforce", tone: "warn" };
	if (confines.commands === "all") return { words: "Enforced on this server, for files and shell commands", tone: "ok" };
	if (confines.commands === "folders") return { words: "Shell commands keep to the listed folders; blocked paths are asked, not enforced, for them", tone: "warn" };
	return { words: confines.why ?? "Shell commands cannot be confined on this server: a sandboxed agent's turn stops rather than run them", tone: "bad" };
}
