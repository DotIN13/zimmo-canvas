// The addresses a card writes, read against the card's own folder. In a shadow root an element's
// address resolves against the page it is in, not the file it came from: "style.css" beside a card
// would be asked of the shell's own address. So every address in a card's HTML and CSS is made
// whole before the card is placed, and a link pressed in it is worked out here too.
//
// Plain functions on strings: no page is needed to test them.

/** Where a card's addresses are read from. */
export interface CardPlace {
	/** The whole address of the card's index.html. */
	base: string;
	/** Where the core serves an "#asset/…" or a "file:///…" the card names. */
	fileUrl(name: string): string;
}

/** A deck URL: "#canvas/…", "#card/…" and the rest, as against a plain "#section" inside the card. */
const DECK_URL = /^#(?:canvas|item|card|app|asset|agent)\//;

/** An address of something to load (a picture, a stylesheet, a script), made whole. "#…", "data:" and web addresses stay as they are. */
export function fromCard(value: string, place: CardPlace): string {
	const trimmed = value.trim();
	if (!trimmed) return value;
	if (trimmed.startsWith("#asset/") || /^file:\/\//i.test(trimmed)) return place.fileUrl(trimmed);
	if (trimmed.startsWith("#") || trimmed.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return value;
	try {
		return new URL(trimmed, place.base).href;
	} catch {
		return value;
	}
}

/** A `srcset`, each of its addresses made whole. */
export function srcsetFromCard(value: string, place: CardPlace): string {
	return value
		.split(",")
		.map((part) => part.trim().replace(/^(\S+)/, (address) => fromCard(address, place)))
		.join(", ");
}

/** CSS with the addresses in its `url()`s and `@import`s made whole. */
export function cssFromCard(css: string, place: CardPlace): string {
	return css
		.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (_all, quote: string, address: string) => `url(${quote}${fromCard(address, place)}${quote})`)
		.replace(/@import\s+(["'])([^"']+)\1/gi, (_all, quote: string, address: string) => `@import ${quote}${fromCard(address, place)}${quote}`);
}

/** The `@font-face` rules in CSS. A shadow root's own are not used by the browser, so the card host says them in the page. */
export function fontFaces(css: string): string[] {
	return css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
}

/** An address with the card's version in its query, when it is one of the card's own parts: a refresh then gets the new one. */
export function versioned(address: string, version: string, base: string): string {
	if (!version) return address;
	try {
		const url = new URL(address, base);
		if (!url.href.startsWith(new URL(".", base).href)) return address;
		url.searchParams.set("version", version);
		return url.href;
	} catch {
		return address;
	}
}

/**
 * What a link pressed inside a card opens, or null when it opens nothing outside the card. A deck
 * URL goes as written; a link to another card's folder ("../sales/index.html") becomes that card's
 * URL; anything else goes as a whole address. A plain "#section" and a "javascript:" open nothing.
 */
export function linkTarget(href: string, base: string): string | null {
	const trimmed = href.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("#")) return DECK_URL.test(trimmed) ? trimmed : null;
	let url: URL;
	try {
		url = new URL(trimmed, base);
	} catch {
		return null;
	}
	if (url.protocol === "javascript:") return null;
	// The folder that holds every card: two levels above this card's index.html.
	const cards = new URL("..", base);
	if (url.origin === cards.origin && url.pathname.startsWith(cards.pathname)) {
		const [name, ...rest] = url.pathname.slice(cards.pathname.length).split("/");
		if (name && (rest.length === 0 || (rest.length === 1 && /^(?:index\.html)?$/i.test(rest[0]!)))) return `#card/${decodeURIComponent(name)}`;
	}
	return url.href;
}
