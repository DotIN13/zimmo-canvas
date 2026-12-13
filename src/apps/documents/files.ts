// The paths and names the Documents app works with: which files are markdown, a folder's entries
// in the order shown, the steps from a place's top folder down to where the person is, and the file
// name a new document's title becomes. No page in it.
//
// A place is a top folder the app never goes above: the deck's assets, and each folder of this
// device the person added in Settings (a file:/// URL, 3.13).

/** The folder the Documents app starts in: the deck's assets. */
export const TOP = "assets";

/** The place a path is in: the longest of the places it starts with, else the deck's assets. */
export function rootOf(path: string, roots: string[] = [TOP]): string {
	const bare = (root: string) => root.replace(/\/+$/, "");
	return [...roots].sort((a, b) => b.length - a.length).find((root) => path === bare(root) || path.startsWith(`${bare(root)}/`)) ?? TOP;
}

/** A place's name as shown: "Documents" for the deck's assets, else its folder's own name. */
export function placeName(root: string): string {
	if (root === TOP) return "Documents";
	return decodeURIComponent(root.replace(/^file:\/\//, "").split("/").filter(Boolean).pop() ?? root);
}

export interface Entry {
	name: string;
	folder?: boolean;
	size?: number;
	/** When it last changed, in epoch milliseconds. */
	changed?: number;
}

export const isMarkdown = (name: string): boolean => /\.(md|markdown)$/i.test(name);

export const join = (folder: string, name: string): string => `${folder.replace(/\/+$/, "")}/${name}`;

/** The folder a path is in; a place's top folder is its own parent. */
export function parent(path: string, roots: string[] = [TOP]): string {
	const root = rootOf(path, roots).replace(/\/+$/, "");
	const cut = path.replace(/\/+$/, "").lastIndexOf("/");
	return cut < root.length ? root : path.slice(0, cut);
}

/** The last part of a path. */
export const lastPart = (path: string): string => path.replace(/\/+$/, "").split("/").pop() ?? path;

/** The steps from a place's top folder down to a folder, each with the path it leads to. */
export function crumbs(folder: string, roots: string[] = [TOP]): { name: string; path: string }[] {
	const root = rootOf(folder, roots).replace(/\/+$/, "");
	const steps = [{ name: placeName(root), path: root }];
	let at = root;
	for (const part of folder.slice(root.length).split("/").filter(Boolean)) {
		at = `${at}/${part}`;
		steps.push({ name: decodeURIComponent(part), path: at });
	}
	return steps;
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
