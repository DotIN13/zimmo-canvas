// Where the core serves what a card or app names (docs/ARCHITECTURE.md, "What the core serves").
// The bridge in a plain browser tab uses this for `zimmo.file`, and the shell may use it as its
// `fileUrl`, so one place knows the addresses.

import type { Url } from "../api/gen/api.ts";

/**
 * The address the page can load for a name a card or app gives: one of its own files
 * ("data.json"), a file in the deck's assets ("#asset/launch/logo.png"), a file outside the deck
 * ("file:///Volumes/Media/cut.mp4"), or a web address, which stays as it is.
 */
export function fileAddress(self: Url, name: string): string {
	if (name.startsWith("#asset/")) return `/assets/${encodePath(name.slice("#asset/".length))}`;
	if (name.startsWith("#card/") || name.startsWith("#app/")) return folderOf(name);
	if (/^file:\/\//i.test(name)) return `/outside?path=${encodeURIComponent(decodeURIComponent(new URL(name).pathname))}`;
	if (/^[a-z][a-z0-9+.-]*:/i.test(name) || name.startsWith("//")) return name;
	// One of its own: read against its folder, so "../" and a query work as they do in a page.
	const resolved = new URL(name, `http://deck${folderOf(self)}`);
	return resolved.pathname + resolved.search + resolved.hash;
}

/** The card or app a page's own address belongs to, or null: "/app/notes/index.html" is "#app/notes". */
export function selfOfLocation(pathname: string): Url | null {
	const found = /^\/(app|cards)\/([^/]+)(?:\/|$)/.exec(pathname);
	if (!found) return null;
	return `#${found[1] === "app" ? "app" : "card"}/${decodeURIComponent(found[2]!)}`;
}

/** A card's or app's folder as the core serves it, with the slash at its end; a path inside it stays. */
function folderOf(url: Url): string {
	const found = /^#(card|app)\/([^/]+)(\/.*)?$/.exec(url);
	if (!found) throw new Error(`"${url}" is neither a card nor an app.`);
	return `/${found[1] === "card" ? "cards" : "app"}/${encodeURIComponent(found[2]!)}${found[3] ? encodePath(found[3]) : "/"}`;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
