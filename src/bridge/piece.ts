// A card's index.html read as a piece, not a page: its title, the old `<meta name="card">` if it
// has one, and its styles, stylesheet links and content with every address made whole. Its module
// scripts are taken out and listed in order, to be loaded and called with the bridge by `card.ts`.
//
// The HTML is parsed in a template, where nothing runs and nothing loads.

import { cssFromCard, fontFaces, fromCard, srcsetFromCard, versioned, type CardPlace } from "./card-addresses.ts";

export interface Piece {
	title: string;
	/** What `<meta name="card" content='{…}'>` held, as old cards wrote it; empty when there is none. */
	meta: Record<string, unknown>;
	/** Styles, stylesheet links and content in the order written. */
	content: DocumentFragment;
	/** The address of each module script, in the order written. */
	modules: string[];
	/** The `@font-face` rules of its styles, for the page to declare. */
	fonts: string[];
	/** How many scripts were left out because they are not modules. */
	skipped: number;
}

export interface PiecePlace extends CardPlace {
	/** The address of a file a link offers to download: the card itself does not load it. */
	downloadUrl?(name: string): string;
	/** The card's code version, put in the query of its own stylesheets and modules. */
	version: string;
}

/** Attributes that name something to load. A link's `href` is not among them: where a link goes is worked out when it is pressed. */
const LOADS = ["src", "poster", "data", "background"];
/** Elements whose `href` names something to load rather than somewhere to go. */
const LOADS_BY_HREF = new Set(["link", "image", "use", "feimage", "pattern", "lineargradient", "radialgradient", "textpath", "mpath"]);
/** A script type that is data for the card to read, and so stays in it. */
const DATA_SCRIPT = /json|^text\/(?!javascript)/i;

export function readPiece(html: string, place: PiecePlace): Piece {
	const template = document.createElement("template");
	template.innerHTML = html;
	const content = template.content;

	const title = content.querySelector("title")?.textContent?.trim() ?? "";
	let meta: Record<string, unknown> = {};
	try {
		const written = JSON.parse(content.querySelector('meta[name="card"]')?.getAttribute("content") ?? "{}");
		if (written && typeof written === "object" && !Array.isArray(written)) meta = written;
	} catch {
		// A meta that is not JSON says nothing.
	}

	const modules: string[] = [];
	let inline = 0;
	let skipped = 0;
	for (const script of [...content.querySelectorAll("script")]) {
		const type = (script.getAttribute("type") ?? "").trim().toLowerCase();
		if (type && type !== "module" && DATA_SCRIPT.test(type)) continue;
		script.remove();
		if (type !== "module") {
			skipped++;
			continue;
		}
		const src = script.getAttribute("src");
		// The core serves the nth inline module of index.html at index.html.m<n>.js.
		const address = src ? fromCard(src, place) : `${place.base.replace(/[?#].*$/, "")}.m${inline++}.js`;
		modules.push(versioned(address, place.version, place.base));
	}

	// What belongs to a page and not to a piece of one.
	for (const element of [...content.querySelectorAll("title, meta, base, link:not([rel~='stylesheet'])")]) element.remove();

	const fonts: string[] = [];
	wholeAddresses(content, place, fonts);
	return { title, meta, content, modules, fonts, skipped };
}

/** Every address in the fragment made whole against the card, and the font rules of its styles gathered. */
function wholeAddresses(fragment: DocumentFragment, place: PiecePlace, fonts: string[]): void {
	for (const element of fragment.querySelectorAll("*")) {
		const name = element.localName.toLowerCase();
		for (const attribute of [...element.attributes]) {
			const key = attribute.name.toLowerCase();
			const loads = LOADS.includes(key) || ((key === "href" || key === "xlink:href") && (LOADS_BY_HREF.has(name) || (name === "a" && element.hasAttribute("download"))));
			if (key === "srcset") element.setAttribute(attribute.name, srcsetFromCard(attribute.value, place));
			else if (loads) element.setAttribute(attribute.name, fromCard(attribute.value, name === "a" && place.downloadUrl ? { ...place, fileUrl: place.downloadUrl } : place));
			else if (key === "style" && /url\(/i.test(attribute.value)) element.setAttribute(attribute.name, cssFromCard(attribute.value, place));
		}
		if (name === "style") {
			const css = cssFromCard(element.textContent ?? "", place);
			element.textContent = css;
			fonts.push(...fontFaces(css));
		}
		if (name === "link") element.setAttribute("href", versioned(element.getAttribute("href") ?? "", place.version, place.base));
		// A template's content is a fragment of its own, which querySelectorAll does not enter; what is stamped from it is the card's too.
		if (element instanceof HTMLTemplateElement) wholeAddresses(element.content, place, fonts);
	}
}
