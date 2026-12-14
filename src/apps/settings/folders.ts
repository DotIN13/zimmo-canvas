// The agents' folder list in Settings (spec 3.23), without the page: the order it is shown in, and
// what the server's runtime says it can enforce, in words. Adding, changing and taking out a folder
// is the core's, one entry at a time (sandbox.update), on the list as it then is.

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
