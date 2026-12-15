// A card that runs nothing (spec B.10): what a person sees of a card on a canvas they have not
// trusted. It is the card's picture, as its owner's machine last drew it, and behind "Look inside"
// its still page: the card's own HTML and styles as they stood, with nothing that runs and nothing
// that reaches out. The still page is placed in a shadow root of this page, as a running card is;
// there is no frame around it.
//
// Three things keep it still, and this file is the last of them. The machine that made the copy
// wrote the page from an allowlist (share/still.rs); the cloud refuses a copy whose page holds
// anything that runs (shares.rs); and what is placed here is cleaned again by `cleanStill`, by a
// page whose own policy runs script files of its address alone, so words written into it never
// run whatever got through.

import type { Url } from "../api/gen/api.ts";
import { BridgeError } from "./bridge.ts";
import { giveCardStyles } from "./card.ts";
import type { Mounted } from "./host-face.ts";
import css from "./still.css?raw";

/** What a place holds of a card it may not run. */
export interface Still {
	title: string;
	/** Where its picture is read; none when its owner's machine had not drawn one. */
	picture?: string | undefined;
	/** Reads its still page and the address its own pictures are read against; left out when there is none. */
	page?: (() => Promise<{ html: string; base: string }>) | undefined;
}

/** Elements taken out with everything in them: what runs, loads, or sends the reader somewhere. */
const DROPPED = "script, noscript, template, iframe, frame, frameset, object, embed, applet, base, link, meta, title, portal, fencedframe, audio, video, source, track, param, form";
/** Attributes that name something to load. */
const LOADS = new Set(["src", "href", "xlink:href", "poster", "data", "background"]);
/** Attributes that send something or somewhere. */
const SENDS = new Set(["srcdoc", "srcset", "action", "formaction", "ping", "target", "http-equiv", "is", "nonce", "integrity", "autofocus"]);

/** A picture of the page's own folder or one written into the page, made whole; null for any other address. */
function ownPicture(address: string, base: string): string | null {
	const written = address.trim();
	if (/^data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,]/i.test(written)) return written;
	if (!written || /^[a-z][a-z0-9+.-]*:/i.test(written) || written.startsWith("/") || written.startsWith("\\") || written.startsWith("#") || written.split(/[\\/]/).includes("..")) return null;
	try {
		const whole = new URL(written, base);
		return whole.href.startsWith(new URL(".", base).href) ? whole.href : null;
	} catch {
		return null;
	}
}

/** Styles that load nothing but the page's own pictures and fonts written into them. */
export function cleanStillCss(written: string, base: string): string {
	return written
		.replace(/@import[^;]*;?/gi, "")
		.replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (_all, _quote: string, address: string) => {
			if (/^data:(?:image|font)\//i.test(address.trim())) return `url("${address.trim()}")`;
			const own = ownPicture(address, base);
			return own ? `url("${own}")` : "none";
		})
		.replace(/expression\s*\(|-moz-binding|behavior\s*:/gi, "");
}

/** A still page read as a piece of this page: its styles, and its content with nothing left that runs or reaches out. */
export function cleanStill(html: string, base: string): { styles: string[]; content: DocumentFragment } {
	// parsed in a template, where nothing runs and nothing loads
	const template = document.createElement("template");
	template.innerHTML = html;
	const content = template.content;
	const styles: string[] = [];
	for (const style of [...content.querySelectorAll("style")]) {
		styles.push(cleanStillCss(style.textContent ?? "", base));
		style.remove();
	}
	for (const dropped of [...content.querySelectorAll(DROPPED)]) dropped.remove();
	for (const element of content.querySelectorAll("*")) {
		for (const attribute of [...element.attributes]) {
			const name = attribute.name.toLowerCase();
			if (name.startsWith("on") || SENDS.has(name)) element.removeAttribute(attribute.name);
			else if (name === "style") element.setAttribute(attribute.name, cleanStillCss(attribute.value, base));
			else if (LOADS.has(name)) {
				// a link stays only as a place in this page; anything shown is the page's own picture
				const inside = attribute.value.trim().startsWith("#");
				const own = inside ? attribute.value.trim() : element.localName === "a" || element.localName === "area" ? null : ownPicture(attribute.value, base);
				if (own === null) element.removeAttribute(attribute.name);
				else element.setAttribute(attribute.name, own);
			}
		}
	}
	return { styles, content };
}

let said = false;
/** The look of a still card, said once in the page. */
function sayStyles(): void {
	if (said) return;
	said = true;
	const style = document.createElement("style");
	style.dataset.zimmoStill = "";
	style.textContent = css;
	document.head.append(style);
}

/** Puts a card that runs nothing in an element: its picture, and its still page when the person looks inside. */
export function mountStill(element: HTMLElement, url: Url, still: Still, theme: "light" | "dark"): Mounted {
	sayStyles();
	const frame = document.createElement("div");
	frame.className = "zimmo-still";
	let disposed = false;
	let now = theme;
	/** The still page, once it was looked into. */
	let page: HTMLElement | undefined;

	if (still.picture) {
		const picture = document.createElement("img");
		picture.className = "zimmo-still-picture";
		picture.alt = still.title;
		picture.draggable = false;
		picture.src = still.picture;
		frame.append(picture);
	} else {
		const none = document.createElement("div");
		none.className = "zimmo-still-none";
		none.textContent = still.title ? `${still.title}: no picture of this card was shared` : "No picture of this card was shared";
		frame.append(none);
	}

	const build = (html: string, base: string): HTMLElement => {
		const host = document.createElement("div");
		host.className = "zimmo-still-page zimmo-card-host";
		host.dataset.theme = now;
		const root = host.attachShadow({ mode: "open" });
		const pin = document.createElement("style");
		pin.textContent = "@layer zimmo;";
		root.append(pin);
		const { styles, content } = cleanStill(html, base);
		for (const written of styles) {
			const style = document.createElement("style");
			style.textContent = written;
			root.append(style);
		}
		const body = document.createElement("div");
		body.className = "card-body card-page";
		body.append(content);
		root.append(body);
		giveCardStyles(root);
		// a link in it is a place in it: nothing takes the page somewhere else
		root.addEventListener("click", (event) => {
			const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
			if (!link) return;
			event.preventDefault();
			const id = (link.getAttribute("href") ?? "").slice(1);
			if (id) root.getElementById(id)?.scrollIntoView({ block: "nearest" });
		});
		root.addEventListener("submit", (event) => event.preventDefault());
		return host;
	};

	if (still.page) {
		const read = still.page;
		const look = document.createElement("button");
		look.type = "button";
		look.className = "zimmo-still-look";
		const say = (inside: boolean) => {
			look.textContent = inside ? "Picture" : "Look inside";
			look.title = inside ? "Show the card's picture again" : "The card's page as it was written. Nothing in it runs.";
			look.setAttribute("aria-pressed", inside ? "true" : "false");
		};
		say(false);
		look.addEventListener("click", () => {
			if (page) {
				page.remove();
				page = undefined;
				return say(false);
			}
			say(true);
			void read().then(
				({ html, base }) => {
					if (disposed || page || look.getAttribute("aria-pressed") !== "true") return;
					page = build(html, base);
					frame.insertBefore(page, look);
				},
				() => say(false),
			);
		});
		frame.append(look);
	}
	element.append(frame);

	return {
		url,
		element,
		started: Promise.resolve({ ok: true }),
		setView(patch) {
			if (patch.theme && patch.theme !== now) {
				now = patch.theme;
				if (page) page.dataset.theme = now;
			}
		},
		refresh() {},
		restyle() {},
		stateChanged() {},
		runControl: () => Promise.reject(new BridgeError("not-found", "This card runs nothing here, so it has no controls to run.")),
		holdsFocus: () => false,
		contentHeight: () => 0,
		dispose() {
			disposed = true;
			frame.remove();
		},
	};
}
