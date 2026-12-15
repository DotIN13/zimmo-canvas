import { expect, test } from "vitest";
import type { Bridge } from "../shared/app.ts";
import { h } from "../shared/dom.ts";
import { drawPicture, piece, thing, webAddress } from "./pictures.ts";

test("a source links to a web page only", () => {
	expect(webAddress("https://example.com/paper")).toBe("https://example.com/paper");
	expect(webAddress(" http://example.com ")).toBe("http://example.com");
	for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,hi", "#card/x", "file:///etc/passwd", ""]) expect(webAddress(bad), bad).toBeUndefined();
});

test("a sources picture drops a link that is not a web page", () => {
	const zimmo = {} as Bridge;
	const figure = drawPicture(zimmo, { kind: "sources", items: [{ title: "Bad", url: "javascript:alert(1)" }, { title: "Good", url: "https://example.com/a" }] } as never)!;
	const links = [...figure.querySelectorAll("a")];
	expect(links[0]!.hasAttribute("href")).toBe(false);
	expect(links[1]!.getAttribute("href")).toBe("https://example.com/a");
});

/** A deck whose pictures are drawn at the address given, or not at all. */
const deckWith = (drawn: string | null) =>
	({ call: async () => (drawn ? { url: drawn } : Promise.reject(new Error("gone"))), file: (url: string) => `/files/${url.slice(1)}` }) as unknown as Bridge;
const settled = () => new Promise((done) => setTimeout(done, 0));

test("the work is shown as it was then, and pressed it opens", () => {
	const figure = drawPicture(deckWith(null), { kind: "item", url: "#card/pricing", still: "/pictures/a.webp", title: "Pricing" } as never)!;
	expect(figure.querySelector("button.p-thing img")!.getAttribute("src")).toBe("/pictures/a.webp");
	expect(figure.querySelector(".p-thing-name")!.textContent).toBe("Pricing");
});

test("with no picture kept the item is shown as it is now, and with neither its place stays, empty", async () => {
	const now = thing(deckWith("/pictures/now.webp"), { url: "#item/plan/hero", title: "Hero" });
	const gone = h("div", null, thing(deckWith(null), { url: "#item/plan/gone", title: "Gone" }));
	await settled();
	expect(now.querySelector("img")!.getAttribute("src")).toBe("/pictures/now.webp");
	expect(gone.querySelector("img")).toBeNull();
	expect(gone.querySelector(".p-thing-blank")).not.toBeNull();
});

test("a before and after is two pictures with their names on them, and a gallery is one each", () => {
	const item = (still: string) => ({ kind: "item", url: "#card/pricing", still, title: "Pricing" });
	const compare = drawPicture(deckWith(null), { kind: "compare", before: item("/pictures/a.webp"), after: item("/pictures/b.webp"), caption: "Wider" } as never)!;
	expect([...compare.querySelectorAll(".p-thing-tag")].map((tag) => tag.textContent)).toEqual(["Before", "After"]);
	expect(compare.querySelector("figcaption")!.textContent).toBe("Wider");
	expect(drawPicture(deckWith(null), { kind: "compare", before: item("/pictures/a.webp") } as never)).toBeNull();
	const gallery = drawPicture(deckWith(null), { kind: "gallery", items: [item("/pictures/a.webp"), { kind: "video", url: "#asset/film/cut.mp4" }] } as never)!;
	expect(gallery.querySelectorAll(".p-thing")).toHaveLength(2);
	expect(gallery.querySelector("video")!.getAttribute("src")).toBe("/files/asset/film/cut.mp4");
});

test("what a work made is played, looked at or named, by what it is", async () => {
	const zimmo = deckWith(null);
	const sound = piece(zimmo, { url: "#asset/talk/voice.mp3", title: "The voice" });
	expect(sound.querySelector("audio")!.autoplay).toBe(false);
	const paper = piece(zimmo, { url: "#asset/letters/the%20letter.pdf" });
	const page = piece(zimmo, { url: "https://example.com/paper", title: "A paper" });
	await settled();
	expect(paper.querySelector(".p-thing-name")!.textContent).toBe("the letter.pdf");
	expect(paper.querySelector(".p-thing-blank")).not.toBeNull();
	expect(page.tagName).toBe("BUTTON");
	// a screenshot from outside the deck has a file's name, which says nothing
	expect(piece(zimmo, { kind: "image", still: "/pictures/c.webp", title: "shot 3" }).querySelector(".p-thing-name")).toBeNull();
});
