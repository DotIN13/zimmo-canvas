// Paths on the server and the file:/// URLs apps name them by (3.13, 3.23, D.13). A path is typed
// the server's way: /Users/me/Notes on macOS and Linux, C:\Notes or C:/Notes on Windows, or a
// file:/// URL as it is. The folder chooser walks folders by URL and shows their paths.

/** A folder typed as a path, as the file:/// URL kept; null when it is not a whole path from the top. */
export function placeOf(typed: string): string | null {
	const trimmed = typed.trim().replace(/[\\/]+$/, "");
	if (trimmed.startsWith("file:///")) return trimmed;
	// a Windows path, C:\Notes or C:/Notes, is file:///C:/Notes; the drive is kept as it is
	const drive = /^([A-Za-z]):[\\/]?(.*)$/.exec(trimmed);
	if (drive) return `file:///${drive[1]}:/${drive[2]!.split(/[\\/]+/).filter(Boolean).map(encodeURIComponent).join("/")}`;
	if (!trimmed.startsWith("/") || trimmed.length < 2) return null;
	return `file://${trimmed.split("/").map(encodeURIComponent).join("/")}`;
}

/** The path a file:/// URL names, as the server writes it: /Users/me/My Notes, or C:/Users/me. */
export function pathOf(url: string): string {
	const decoded = decodeURIComponent(url.replace(/^file:\/\//, ""));
	return /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded;
}

/** The URL of a folder's entry by its name. */
export function childOf(url: string, name: string): string {
	// the top of a disk keeps its slash (file:///, file:///C:/); any other folder gets one
	return url.endsWith("/") ? `${url}${encodeURIComponent(name)}` : `${url}/${encodeURIComponent(name)}`;
}

/** The folder a URL lies in; null at the top of a disk (file:/// or file:///C:/). */
export function parentOf(url: string): string | null {
	const path = url.replace(/^file:\/\//, "").replace(/\/+$/, "");
	if (!path || /^\/[A-Za-z]:$/.test(path)) return null;
	const cut = path.lastIndexOf("/");
	const up = path.slice(0, cut);
	if (!up) return "file:///";
	return /^\/[A-Za-z]:$/.test(up) ? `file://${up}/` : `file://${up}`;
}

/** The folders a URL goes through, from the top of its disk, each with its name and URL. */
export function crumbsOf(url: string): { name: string; url: string }[] {
	const out: { name: string; url: string }[] = [];
	for (let at: string | null = url; at; at = parentOf(at)) {
		const path = pathOf(at).replace(/[\\/]+$/, "");
		out.unshift({ name: path.split(/[\\/]/).pop() || (path || "/"), url: at });
	}
	return out;
}
