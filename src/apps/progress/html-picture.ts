// A task's picture as free HTML (spec E.4), as a Decks card is: the narrator writes it, often from a
// template (progress.templates), and it is shown here in a shadow root of its own, in the kit's
// colours and type, so nothing in it reaches the report around it.
//
// What may not be in a picture is taken out before it is shown. Scripts, handlers, frames and forms
// go; an address outside the deck goes, except a link to a web page, which opens in a tab of its own.
// An <img> of an #asset/ address loads the deck's file; of an #item/, #card/ or #canvas/ address,
// its picture as it is now (picture.get); a <video> or <audio> of an #asset/ address plays the deck's
// file with its controls, never by itself; a link to a deck address opens it there.

import type { Bridge } from "../shared/app.ts";
import { openUrl } from "../shared/app.ts";

/** The elements a picture may hold, by lowercase local name; any other is taken out with what is in it. */
const KEPT = new Set(
	[
		"a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup", "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure",
		"h1", "h2", "h3", "h4", "h5", "h6", "header", "footer", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "section", "small", "span",
		"strong", "style", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "meter", "progress",
		// a video or a sound the deck keeps, played only when the person presses play
		"video", "audio", "source",
		// SVG, for diagrams and charts
		"svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc", "marker", "lineargradient",
		"radialgradient", "stop", "clippath", "mask", "pattern", "symbol", "use",
	],
);

/** Attributes no element keeps, whatever their value. */
const DROPPED = /^(on|formaction$|srcset$|srcdoc$|xmlns:|ping$|background$|autoplay$|poster$)/i;
/** Attributes holding an address. */
const ADDRESS = new Set(["href", "src", "xlink:href"]);

/** A deck address: what a picture may load or open. */
const isDeck = (url: string) => /^#(asset|item|card|canvas|doc|app|agent|task)\//.test(url);
/** A picture's own data, as an image. */
const isImageData = (url: string) => /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(url);

/**
 * What may load from outside, in any piece of CSS: an escape (`\75rl(` is url( to the browser), an
 * image-set(), or a url() of anything but the picture's own #fragments.
 */
const REACHES_OUT = /\\|image-set\(|url\((?!\s*['"]?\s*#)/i;

/**
 * CSS with anything that loads or reaches out taken away: @import, and each declaration (or
 * selector) holding what REACHES_OUT names goes whole, rather than being patched, so no quoting or
 * escaping can carry an address past it.
 */
export function cleanCss(css: string): string {
	return css
		.replace(/@import[^;]*;?/gi, "")
		.replace(/[^;{}]+/g, (piece) => (REACHES_OUT.test(piece) ? "" : piece))
		.replace(/expression\s*\(/gi, "(")
		.replace(/javascript:/gi, "");
}

/**
 * The picture's HTML made safe to show: an inert fragment with only the elements and attributes a
 * still may have. Exported for its tests.
 */
export function cleanHtml(html: string): DocumentFragment {
	const template = document.createElement("template");
	template.innerHTML = html;
	const walk = (parent: ParentNode) => {
		for (const node of [...parent.childNodes]) {
			if (node.nodeType === Node.COMMENT_NODE || node.nodeType === Node.PROCESSING_INSTRUCTION_NODE) {
				node.remove();
				continue;
			}
			if (node.nodeType !== Node.ELEMENT_NODE) continue;
			const element = node as Element;
			const name = element.localName.toLowerCase();
			if (!KEPT.has(name)) {
				element.remove();
				continue;
			}
			if (name === "style") {
				element.textContent = cleanCss(element.textContent ?? "");
				continue;
			}
			for (const attribute of [...element.attributes]) {
				const key = attribute.name.toLowerCase();
				const value = attribute.value.trim();
				if (DROPPED.test(key)) element.removeAttribute(attribute.name);
				else if (key === "style") element.setAttribute("style", cleanCss(value));
				else if (ADDRESS.has(key) && !safeAddress(name, value)) element.removeAttribute(attribute.name);
			}
			walk(element);
		}
	};
	walk(template.content);
	return template.content;
}

/** Whether an element may keep this address: a deck address or a #fragment anywhere, a web page only as a link, an image's own data only on an image. */
function safeAddress(element: string, url: string): boolean {
	if (url.startsWith("#")) return true;
	if (element === "a") return /^(https?:|mailto:)/i.test(url);
	if (element === "img" || element === "image") return isImageData(url);
	return false;
}

/** The kit's look for a picture and the templates' t- classes; the kit's colour tokens reach into the shadow root as they reach everything. */
const PICTURE_CSS = `
:host { color: var(--z-ink); font: 13px/1.45 var(--z-font); }
:host(.p-cut)::after { content: ""; position: absolute; inset: auto 0 0 0; height: 36px; background: linear-gradient(transparent, var(--p-ground, var(--z-raised))); pointer-events: none; }
* { box-sizing: border-box; }
.p-body > :first-child { margin-top: 0; } .p-body > :last-child { margin-bottom: 0; }
h1, h2, h3, h4 { margin: 0 0 6px; font-weight: 650; line-height: 1.25; letter-spacing: -0.01em; }
h1 { font-size: 18px; } h2 { font-size: 16px; } h3, h4 { font-size: 14px; }
p { margin: 0 0 6px; } a { color: var(--a-ink, var(--z-ink)); text-underline-offset: 2px; }
img, svg, video { max-width: 100%; }
video { display: block; border-radius: 8px; border: 1px solid var(--z-line); background: #000; }
audio { display: block; width: 100%; }
img { display: block; height: auto; border-radius: 8px; border: 1px solid var(--z-line); background: var(--z-paper); }
code, kbd, pre { font-family: var(--z-mono, ui-monospace, monospace); font-size: 12px; }
mark { background: var(--a-soft, var(--z-paper)); color: inherit; border-radius: 3px; padding: 0 2px; }
figure { margin: 0; } figcaption { margin-top: 6px; font-size: 12px; color: var(--z-muted); }
figcaption b { color: var(--z-ink); font-weight: 600; margin-right: 4px; }
.t-key { color: var(--a-ink, var(--z-ink)); } .t-good { color: var(--z-green); } .t-bad { color: var(--z-red); } .t-faint { color: var(--z-muted); }
.t-tag { display: inline-block; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--z-line); font-size: 11.5px; color: var(--z-muted); }

.t-numbers { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 10px; }
.t-num { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: 10px; background: var(--z-paper); border: 1px solid var(--z-line); }
.t-num b { font-size: 24px; font-weight: 680; letter-spacing: -0.02em; line-height: 1.1; font-variant-numeric: tabular-nums; }
.t-num span { font-size: 12px; color: var(--z-muted); }
.t-num.t-key { border-color: color-mix(in srgb, var(--a-fill, var(--z-accent)) 45%, var(--z-line)); background: var(--a-soft, var(--z-paper)); }
.t-num.t-key b { color: var(--a-ink, var(--z-ink)); }
.t-num.t-was b { color: var(--z-muted); font-weight: 560; }

.t-compare { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; align-items: start; }
.t-compare img { width: 100%; max-height: 220px; object-fit: contain; }
.t-compare .t-after img { border-color: color-mix(in srgb, var(--a-fill, var(--z-accent)) 55%, var(--z-line)); }
.t-shot img { width: 100%; max-height: 260px; object-fit: contain; }

.t-checklist { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.t-checklist li { display: flex; gap: 8px; align-items: baseline; }
.t-checklist li::before { content: ""; flex: none; width: 10px; height: 10px; border-radius: 3px; transform: translateY(1px); background: var(--z-line-strong); }
.t-checklist .t-held::before { background: var(--z-green); }
.t-checklist .t-failed::before { background: var(--z-red); }
.t-checklist .t-open { color: var(--z-muted); } .t-checklist .t-open::before { background: none; border: 1.5px solid var(--z-line-strong); }

.t-timeline { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--z-line); display: grid; gap: 6px; }
.t-timeline li { position: relative; display: flex; gap: 10px; align-items: baseline; }
.t-timeline li::before { content: ""; position: absolute; left: -19px; top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--z-line-strong); }
.t-timeline .t-now::before { background: var(--a-fill, var(--z-accent)); box-shadow: 0 0 0 3px var(--a-soft, transparent); }
.t-timeline time { flex: none; min-width: 42px; font-size: 12px; color: var(--z-muted); font-variant-numeric: tabular-nums; }

.t-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.t-table th { text-align: left; font-weight: 600; color: var(--z-muted); border-bottom: 1px solid var(--z-line-strong); padding: 4px 8px; }
.t-table td { padding: 5px 8px; border-bottom: 1px solid var(--z-line); }
.t-table .t-n { text-align: right; font-variant-numeric: tabular-nums; }
.t-table .t-pick td { background: var(--a-soft, var(--z-paper)); font-weight: 600; }

.t-diagram { display: block; width: 100%; height: auto; max-height: 220px; overflow: visible; }
.t-diagram .t-box { fill: var(--z-paper); stroke: var(--z-line-strong); stroke-width: 1.5; }
.t-diagram .t-box.t-key { fill: var(--a-soft, var(--z-paper)); stroke: var(--a-fill, var(--z-accent)); }
.t-diagram .t-label { font: 600 12px var(--z-font); fill: var(--z-ink); text-anchor: middle; }
.t-diagram .t-note { font: 11px var(--z-font); fill: var(--z-muted); text-anchor: middle; }
.t-diagram .t-arrow { fill: none; stroke: var(--z-muted); stroke-width: 1.5; }
.t-diagram .t-head { fill: var(--z-muted); stroke: none; }

.t-brief { margin: 0; padding: 4px 0 4px 12px; border-left: 3px solid var(--a-fill, var(--z-accent)); }
.t-brief p { margin: 0; font-size: 14px; font-style: italic; }
.t-brief cite { display: block; margin-top: 4px; font-size: 12px; font-style: normal; color: var(--z-muted); }
`;

let sheet: CSSStyleSheet | undefined;

/** How long a deck picture's address is reused: a report drawn again soon asks the core once, and one drawn later shows the item as it is then. */
const PICTURE_FOR = 60_000;
const asked = new Map<string, { at: number; url: Promise<string | undefined> }>();

/**
 * The address of a deck item's picture as it is now (picture.get), asked once for a while: the
 * report is drawn again often and keeps the pictures it already shows, so most asks would be thrown away.
 */
export function deckPicture(zimmo: Bridge, url: string, width: number): Promise<string | undefined> {
	const key = `${width} ${url}`;
	const known = asked.get(key);
	if (known && Date.now() - known.at < PICTURE_FOR) return known.url;
	const answer = zimmo.call("picture.get", { url, width, wait: true }).then((got) => got?.url ?? undefined);
	// a failure is not kept: the next drawing asks again
	answer.catch(() => asked.delete(key));
	asked.set(key, { at: Date.now(), url: answer });
	return answer;
}

/** The picture, shown: `big` for a task's own, small under a step. */
export function htmlPicture(zimmo: Bridge, html: string, big: boolean): HTMLElement {
	const host = document.createElement("div");
	host.className = `p-html ${big ? "p-large" : "p-small"}`;
	const shadow = host.attachShadow({ mode: "open" });
	if (!sheet) {
		sheet = new CSSStyleSheet();
		sheet.replaceSync(PICTURE_CSS);
	}
	shadow.adoptedStyleSheets = [sheet];
	const body = document.createElement("div");
	body.className = "p-body";
	body.append(cleanHtml(html));
	for (const image of body.querySelectorAll("img")) {
		const src = image.getAttribute("src") ?? "";
		image.setAttribute("loading", "lazy");
		image.setAttribute("alt", image.getAttribute("alt") ?? "");
		if (src.startsWith("#asset/")) image.src = zimmo.file(src);
		else if (/^#(item|card|canvas)\//.test(src)) {
			image.removeAttribute("src");
			void deckPicture(zimmo, src, big ? 720 : 360)
				.then((address) => { if (address) image.src = address; })
				.catch(() => image.remove());
		} else if (!isImageData(src)) image.remove();
	}
	// a video or a sound plays the deck's own file, with its controls, only when pressed
	for (const media of body.querySelectorAll("video, audio, source")) {
		const src = media.getAttribute("src") ?? "";
		if (src.startsWith("#asset/")) media.setAttribute("src", zimmo.file(src));
		else media.removeAttribute("src");
		if (media.localName !== "source") {
			media.setAttribute("controls", "");
			media.setAttribute("preload", "metadata");
		}
	}
	// a link to the deck opens there, a web page in a tab of its own
	body.addEventListener("click", (event) => {
		const link = (event.target as Element).closest?.("a[href]");
		const href = link?.getAttribute("href") ?? "";
		if (!link || !(isDeck(href) || /^(https?:|mailto:)/i.test(href))) return;
		event.preventDefault();
		void openUrl(zimmo, href);
	});
	shadow.append(body);
	// taller than it may be: faded at its foot, so it reads as cut rather than ending there
	new ResizeObserver(() => host.classList.toggle("p-cut", body.scrollHeight > host.clientHeight + 1)).observe(body);
	return host;
}
