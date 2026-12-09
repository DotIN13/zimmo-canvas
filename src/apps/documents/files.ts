// The paths and names the Documents app works with: which files are markdown, a folder's entries
// in the order shown, the steps from the top folder down to where the person is, and the file name
// a new document's title becomes. No page in it.

/** The folder the Documents app starts in and never goes above: the deck's assets. */
export const TOP = "assets";

export interface Entry {
	name: string;
	folder?: boolean;
	size?: number;
	/** When it last changed, in epoch milliseconds. */
	changed?: number;
}

export const isMarkdown = (name: string): boolean => /\.(md|markdown)$/i.test(name);

export const join = (folder: string, name: string): string => `${folder.replace(/\/+$/, "")}/${name}`;

/** The folder a path is in; the top folder is its own parent. */
export function parent(path: string): string {
	const cut = path.replace(/\/+$/, "").lastIndexOf("/");
	return cut < TOP.length ? TOP : path.slice(0, cut);
}

/** The last part of a path. */
export const lastPart = (path: string): string => path.replace(/\/+$/, "").split("/").pop() ?? path;

/** The steps from the top folder down to a folder, each with the path it leads to. */
export function crumbs(folder: string): { name: string; path: string }[] {
	const parts = folder.replace(/\/+$/, "").split("/");
	return parts.map((name, index) => ({ name: index === 0 ? "Documents" : name, path: parts.slice(0, index + 1).join("/") }));
}

/** A folder's entries as shown: folders first, then files, each by name; hidden files left out. */
export function shown(entries: Entry[]): Entry[] {
	return entries.filter((entry) => !entry.name.startsWith(".")).sort((a, b) => Number(b.folder === true) - Number(a.folder === true) || a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
}

/** The file a new document is saved as: its title in small letters with hyphens, ending in .md. */
export function fileName(title: string): string {
	const base = title
		.trim()
		.replace(/\.(md|markdown)$/i, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return `${base || "untitled"}.md`;
}

/** A name not yet taken in a folder: "notes.md", then "notes-2.md", "notes-3.md". */
export function freeName(wanted: string, taken: string[]): string {
	const names = new Set(taken.map((name) => name.toLowerCase()));
	if (!names.has(wanted.toLowerCase())) return wanted;
	const base = wanted.replace(/\.md$/i, "");
	for (let number = 2; ; number++) if (!names.has(`${base}-${number}.md`)) return `${base}-${number}.md`;
}

/** The name a document gets when it is renamed: what was typed, kept a markdown file, with nothing that would move it to another folder. */
export function renamed(typed: string, was: string): string {
	const ending = /\.(md|markdown)$/i.exec(was)?.[0] ?? ".md";
	const base = typed.trim().replace(/\.(md|markdown)$/i, "").replace(/[\\/]+/g, "-").replace(/^\.+/, "");
	return base ? `${base}${ending}` : was;
}
