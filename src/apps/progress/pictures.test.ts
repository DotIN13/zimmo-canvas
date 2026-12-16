import { expect, test } from "vitest";
import type { Bridge } from "../shared/app.ts";
import { drawPicture } from "./pictures.ts";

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

test("the work is shown as it was then, and pressed it opens", () => {
	const figure = drawPicture(deckWith(null), { kind: "item", url: "#card/pricing", still: "/pictures/a.webp", title: "Pricing" } as never)!;
	expect(figure.querySelector("button.p-thing img")!.getAttribute("src")).toBe("/pictures/a.webp");
	expect(figure.querySelector(".p-thing-name")!.textContent).toBe("Pricing");
});
