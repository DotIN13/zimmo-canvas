// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { cleanStill, cleanStillCss, mountStill } from "./still.ts";

const base = "https://cloud.test/s/abc/still/seats/index.html";

const text = (fragment: DocumentFragment) => {
	const holder = document.createElement("div");
	holder.append(fragment);
	return holder.innerHTML;
};

test("a still page keeps its words, boxes and own pictures, and loses whatever runs or reaches out", () => {
	const { styles, content } = cleanStill(
		`<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example"><title>Seats</title>
		<link rel="stylesheet" href="https://evil.example/x.css"><style>@import url(https://evil.example/y.css); .a { background: url(seal.png) } .b { background: url(https://evil.example/t.gif) }</style></head>
		<body><h1 onclick="steal()" class="a">Seats</h1><script>steal()</script><img src="seal.png" onerror="steal()"><img src="https://evil.example/t.gif"><img src="../../canvas.pen">
		<a href="https://evil.example">out</a><a href="javascript:steal()">run</a><a href="#top">up</a><iframe src="https://evil.example"></iframe>
		<form action="https://evil.example"><input name="q"></form><svg><use href="#mark"></use><image href="https://evil.example/i.png"></image></svg>
		<p style="background:url(javascript:steal())">kept</p><object data="x.swf"></object><base href="https://evil.example/"></body></html>`,
		base,
	);
	const kept = text(content);
	expect(kept).toContain("<h1 class=\"a\">Seats</h1>");
	expect(kept).toContain(`<img src="https://cloud.test/s/abc/still/seats/seal.png">`);
	expect(kept).toContain(`<a href="#top">up</a>`);
	expect(kept).toContain(`<use href="#mark">`);
	expect(kept).toContain("kept");
	expect(kept).not.toMatch(/script|onclick|onerror|evil\.example|javascript:|iframe|<form|<object|<base|<link|<meta|canvas\.pen/i);
	expect(styles).toHaveLength(1);
	expect(styles[0]).toContain(`url("https://cloud.test/s/abc/still/seats/seal.png")`);
	expect(styles[0]).not.toMatch(/@import|evil\.example/);
});

test("styles keep a font or a picture written into them and nothing fetched from elsewhere", () => {
	expect(cleanStillCss("@font-face { src: url(data:font/woff2;base64,AAAA) } a { background: url('//evil.example/x') }", base)).toBe(`@font-face { src: url("data:font/woff2;base64,AAAA") } a { background: none }`);
	expect(cleanStillCss("a { background: url(/api/me) }", base)).toBe("a { background: none }");
});

test("a still card shows its picture, and its page only once it is looked inside", async () => {
	const element = document.createElement("div");
	document.body.append(element);
	let read = 0;
	const mounted = mountStill(element, "share:seats", { title: "Seats", picture: "/s/abc/files/p.webp", page: async () => (read++, { html: "<p>Twelve seats</p><script>steal()</script>", base }) }, "dark");
	expect((await mounted.started).ok).toBe(true);
	expect(element.querySelector("img")?.getAttribute("src")).toBe("/s/abc/files/p.webp");
	expect(element.querySelector(".zimmo-still-page")).toBeNull();
	expect(read).toBe(0);
	const look = element.querySelector<HTMLButtonElement>(".zimmo-still-look")!;
	look.click();
	await Promise.resolve();
	await Promise.resolve();
	const page = element.querySelector<HTMLElement>(".zimmo-still-page")!;
	expect(page.dataset.theme).toBe("dark");
	expect(page.shadowRoot!.querySelector(".card-body")!.innerHTML).toBe("<p>Twelve seats</p>");
	expect(look.getAttribute("aria-pressed")).toBe("true");
	mounted.setView({ theme: "light" });
	expect(page.dataset.theme).toBe("light");
	look.click();
	expect(element.querySelector(".zimmo-still-page")).toBeNull();
	await expect(mounted.runControl("x", {}, () => undefined)).rejects.toThrow(/runs nothing/);
	// a card with neither says so in words, and offers nothing to look into
	const bare = document.createElement("div");
	mountStill(bare, "share:none", { title: "Chart" }, "light");
	expect(bare.textContent).toContain("no picture of this card was shared");
	expect(bare.querySelector("button")).toBeNull();
	mounted.dispose();
	expect(element.children).toHaveLength(0);
});
