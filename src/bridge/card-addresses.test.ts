import { expect, test } from "vitest";
import { cssFromCard, fromCard, linkTarget, versioned, type CardPlace } from "./card-addresses.ts";

const base = "http://deck.test/cards/pricing/index.html";
const place: CardPlace = { base, fileUrl: (name) => (name.startsWith("#asset/") ? `/assets/${name.slice(7)}` : `/outside?path=${encodeURIComponent(name.slice(7))}`) };

test("an address beside the card is read against the card's folder, not the page", () => {
	expect(fromCard("style.css", place)).toBe("http://deck.test/cards/pricing/style.css");
	expect(fromCard("./parts/chart.js", place)).toBe("http://deck.test/cards/pricing/parts/chart.js");
	expect(fromCard("../sales/data.json", place)).toBe("http://deck.test/cards/sales/data.json");
	expect(fromCard("/lib/d3.mjs", place)).toBe("http://deck.test/lib/d3.mjs");
});

test("an asset and a file outside the deck go where the core serves them", () => {
	expect(fromCard("#asset/launch/logo.png", place)).toBe("/assets/launch/logo.png");
	expect(fromCard("file:///Volumes/Media/cut.mp4", place)).toBe("/outside?path=%2FVolumes%2FMedia%2Fcut.mp4");
});

test("what is already whole, or points inside the card, stays as written", () => {
	for (const address of ["https://example.com/a.png", "data:image/png;base64,AAAA", "blob:http://deck.test/1", "#gradient", "//cdn.example.com/x.js", "mailto:a@b.c", ""]) expect(fromCard(address, place)).toBe(address);
});

test("css has its url()s and @imports made whole", () => {
	const css = `@import "theme.css"; .a { background: url(bg.png) } .b { background: url("#asset/launch/b.png") } .c { mask: url(#clip) } .d { background: url('data:image/gif;base64,R0') }`;
	expect(cssFromCard(css, place)).toBe(
		`@import "http://deck.test/cards/pricing/theme.css"; .a { background: url(http://deck.test/cards/pricing/bg.png) } .b { background: url("/assets/launch/b.png") } .c { mask: url(#clip) } .d { background: url('data:image/gif;base64,R0') }`,
	);
});

test("the card's own parts carry its version; anything else is left alone", () => {
	expect(versioned("http://deck.test/cards/pricing/index.html.m0.js", "v7", base)).toBe("http://deck.test/cards/pricing/index.html.m0.js?version=v7");
	expect(versioned("http://deck.test/cards/pricing/style.css?version=v6", "v7", base)).toBe("http://deck.test/cards/pricing/style.css?version=v7");
	expect(versioned("http://deck.test/assets/launch/app.css", "v7", base)).toBe("http://deck.test/assets/launch/app.css");
	expect(versioned("https://cdn.example.com/x.css", "v7", base)).toBe("https://cdn.example.com/x.css");
	expect(versioned("http://deck.test/cards/pricing/style.css", "", base)).toBe("http://deck.test/cards/pricing/style.css");
});

test("a link to another card's folder becomes that card's URL", () => {
	expect(linkTarget("../sales/index.html", base)).toBe("#card/sales");
	expect(linkTarget("../sales/", base)).toBe("#card/sales");
	expect(linkTarget("../team%20sales/index.html", base)).toBe("#card/team sales");
});

test("a plain fragment, a javascript link and an empty one open nothing", () => {
	expect(linkTarget("#top", base)).toBeNull();
	expect(linkTarget("#", base)).toBeNull();
	expect(linkTarget("javascript:alert(1)", base)).toBeNull();
	expect(linkTarget("  ", base)).toBeNull();
});
