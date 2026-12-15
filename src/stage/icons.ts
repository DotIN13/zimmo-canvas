// Icons the engine draws: lucide's, from one data file kept in the repository (icons/lucide.json,
// made by icons/vendor.mjs from the lucide package, ISC licensed: icons/LUCIDE-LICENSE).
//
// The file is not in the wasm and not fetched until a canvas has an icon: the worker that paints
// the tiles asks for it the first time the engine wants one. Nothing here reaches the network
// beyond the page's own files.

import lucideUrl from "./icons/lucide.json?url";

/** The data file: each icon as SVG path data in a 24 by 24 box, and lucide's older names for some. */
interface IconFile {
	icons: Record<string, string[]>;
	aliases: Record<string, string>;
}

/** The libraries whose icons come from lucide's file. Feather's icons are lucide's forebears and keep their names there. */
const LUCIDE = new Set(["lucide", "feather"]);

let loading: Promise<IconFile> | undefined;

function lucide(): Promise<IconFile> {
	loading ??= fetch(lucideUrl).then((response) => {
		if (!response.ok) throw new Error(`The icons could not be fetched (${response.status})`);
		return response.json() as Promise<IconFile>;
	});
	// a failed fetch is tried again the next time an icon is asked for
	loading.catch(() => (loading = undefined));
	return loading;
}

/** The name an icon is filed under: lower case, words joined by dashes, as lucide writes them. */
const filed = (name: string) =>
	name
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.replace(/[\s_]+/g, "-")
		.toLowerCase();

/** An icon's paths from the file's contents, by the name a canvas gives it; none for a name it does not have. */
export function pathsIn(file: IconFile, name: string): string[] {
	const key = filed(name);
	return file.icons[key] ?? file.icons[file.aliases[key] ?? ""] ?? [];
}

/**
 * The paths of the icon the engine asked for by its key, `library|name|weight`. None for a library
 * there is no file for, or a name the file does not have: the engine then draws nothing for it and
 * does not ask again.
 */
export async function iconPaths(key: string): Promise<string[]> {
	const [library = "", name = ""] = key.split("|");
	if (!LUCIDE.has(library.trim().toLowerCase())) return [];
	return pathsIn(await lucide(), name);
}
