import { expect, test } from "vitest";
import type { Bridge } from "../shared/app.ts";
import { drawPicture, webAddress } from "./pictures.ts";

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
