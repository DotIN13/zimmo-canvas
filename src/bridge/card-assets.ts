// Which of the deck's assets a card loads, so it starts again when one of them changes (spec D.9),
// whether its manifest lists it or not: what its HTML and CSS name, and what its code asks of
// `zimmo.file`. A folder asked for stands for everything under it.
//
// An asset that changed is asked for at a new address from then on: a picture already in the page
// would else be shown again from memory.

const PREFIX = "#asset/";

/** An asset's URL as one spelling: a name is written with or without its spaces encoded. */
function plain(url: string): string {
	try {
		return decodeURIComponent(url);
	} catch {
		return url;
	}
}

/** When each asset last changed while this page was open. */
const changed = new Map<string, string>();

/** Remembers that an asset changed; called before any card is told. */
export function assetIsNew(url: string): void {
	changed.set(plain(url), Date.now().toString(36));
}

/** The address of a file, new when it is an asset that changed. */
export function freshAddress(name: string, address: string): string {
	const time = changed.get(plain(name.trim()));
	return time ? `${address}${address.includes("?") ? "&" : "?"}changed=${time}` : address;
}

/** The assets one start of a card asked for. */
export class AssetsUsed {
	private readonly names = new Set<string>();

	add(name: string): void {
		if (name.trim().startsWith(PREFIX)) this.names.add(plain(name.trim()));
	}

	has(url: string): boolean {
		const name = plain(url);
		return this.names.has(name) || [...this.names].some((used) => used.endsWith("/") && name.startsWith(used));
	}
}
