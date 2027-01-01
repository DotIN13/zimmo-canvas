// Paths as the Code app keeps them: every file by its whole path on the server, whichever way it
// was named, so a file of the deck and one beside it stand in one tree. Nothing touches the page.

import { fileUrlOf } from "../../kit/agents/feed.ts";

/** The path a URL names: an asset's and a file:/// one's; `deck` is the deck's folder. */
export function pathOf(url: string, deck: string): string {
	if (url.startsWith("#asset/")) return `${deck}/assets/${decodeURIComponent(url.slice("#asset/".length))}`;
	return decodeURIComponent(url.replace(/^file:\/\//, "").split(/[?#]/)[0]!);
}

/** The URL calls take for a path: an asset's own, so what is written to one goes through the deck. */
export const urlOf = (path: string, deck: string): string => fileUrlOf(path, deck);

export const nameOf = (path: string): string => path.split("/").at(-1) || path;
export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

/** The folders from a root down to the one a file is in, the root first. */
export function foldersTo(path: string, root: string): string[] {
	const found: string[] = [];
	for (let folder = folderOf(path); folder.length >= root.length && folder.startsWith(root); folder = folderOf(folder)) {
		found.unshift(folder);
		if (folder === "/" || folder === root) break;
	}
	return found;
}

/** Files a project's own folder holds: the first it is known by, then those a part of one may hold too. */
const TOP = [".gitignore", ".gitattributes"];
const PART = ["package.json", "Cargo.toml", "pyproject.toml", "go.mod", "Makefile", "requirements.txt", "tsconfig.json"];

/** The folder of the deck a path is in as a thing of its own: a card, an app, an asset project. */
export function deckPart(path: string, deck: string): string | undefined {
	if (!deck || !path.startsWith(`${deck}/`)) return undefined;
	const [top, name, ...rest] = path.slice(deck.length + 1).split("/");
	return top && name && rest.length ? `${deck}/${top}/${name}` : `${deck}${rest.length || name ? `/${top}` : ""}`;
}

/**
 * The project a file belongs to, by what the folders above it hold: the nearest that is kept by git,
 * else the nearest that names a project, else the file's own folder. It never goes up to a home folder.
 */
export async function projectOf(path: string, deck: string, list: (folder: string) => Promise<string[]>): Promise<string> {
	const own = deckPart(path, deck);
	if (own) return own;
	let named: string | undefined;
	for (let folder = folderOf(path), steps = 0; steps < 12 && !/^(\/(Users|home)(\/[^/]+)?|\/(private\/)?tmp|\/)$/.test(folder); folder = folderOf(folder), steps++) {
		const names = await list(folder);
		if (TOP.some((one) => names.includes(one))) return folder;
		if (!named && PART.some((one) => names.includes(one))) named = folder;
	}
	return named ?? folderOf(path);
}
