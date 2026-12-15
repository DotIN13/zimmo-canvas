// Where a picture a canvas names is fetched from.
//
// An image fill names its picture by a URL reference (spec B.1): `#asset/<project>/<path>`, which
// the core serves under /assets/; or a path relative to the canvas's own file in the deck
// (canvases/<name>/canvas.pen); or a full address, which is itself. A canvas that is not kept in a
// deck folder (a shared copy, spec B.10) says where its own files are: `files`, the address its
// paths are beside.

/** The address to fetch for an image fill's `url` on the canvas called `canvas`. */
export function addressOf(url: string, canvas: string, files?: string): string {
	if (url.startsWith("#asset/")) return `/assets/${url.slice("#asset/".length)}`;
	// a scheme (https:, data:, blob:) or a path from the root is already an address
	if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(url)) return url;
	if (files) return new URL(url, new URL(files.endsWith("/") ? files : `${files}/`, "http://deck/")).pathname;
	return new URL(url, `http://deck/canvases/${encodeURIComponent(canvas)}/canvas.pen`).pathname;
}
