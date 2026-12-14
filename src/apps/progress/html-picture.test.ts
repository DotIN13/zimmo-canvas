import { expect, test } from "vitest";
import { cleanCss, cleanHtml } from "./html-picture.ts";

const shown = (html: string) => {
	const box = document.createElement("div");
	box.append(cleanHtml(html));
	return box.innerHTML;
};

test("a picture keeps its markup, classes and deck addresses", () => {
	const html = `<div class="t-numbers"><div class="t-num t-key"><b>20 of 20</b><span>runs pass</span></div></div><img src="#item/plan/hero" alt=""><a href="#card/pricing">Pricing</a><a href="https://example.com/paper">Paper</a>`;
	const out = shown(html);
	expect(out).toContain(`class="t-num t-key"`);
	expect(out).toContain(`src="#item/plan/hero"`);
	expect(out).toContain(`href="#card/pricing"`);
	expect(out).toContain(`href="https://example.com/paper"`);
});

test("scripts, handlers, frames and outside addresses are taken out", () => {
	const out = shown(
		`<script>alert(1)</script><p onclick="alert(1)" onmouseover="x()">Hi</p><iframe src="https://x.test"></iframe><form><input></form><img src="https://x.test/t.png"><img src="javascript:alert(1)"><a href="javascript:alert(1)">bad</a><svg><use href="https://x.test/s.svg#a"/><a href="#x"><text>ok</text></a></svg><!-- note -->`,
	);
	expect(out).not.toMatch(/script|onclick|onmouseover|iframe|form|input|x\.test|javascript|note/);
	expect(out).toContain("<p>Hi</p>");
	expect(out).toContain("<text>ok</text>");
});

test("a picture's own image data stays, on an image only", () => {
	expect(shown(`<img src="data:image/png;base64,AAAA">`)).toContain("data:image/png");
	expect(shown(`<a href="data:text/html,hi">x</a>`)).not.toContain("data:");
});

test("CSS loads nothing from outside", () => {
	expect(cleanCss(`@import url(https://x.test/a.css); .a { background: url("https://x.test/b.png"); fill: url(#grad) }`)).toBe(` .a {; fill: url(#grad) }`);
	expect(shown(`<div style="background:url(https://x.test/p.png);color:red">x</div>`)).toContain(`style=";color:red"`);
	expect(shown(`<style>@import "https://x.test/a.css"; .t-key { color: red }</style>`)).not.toContain("x.test");
});

test("no escape, image-set or quoting carries an address past the CSS cleaning", () => {
	for (const css of [`a{background:\\75rl(https://e.x/p)}`, `a{background-image:image-set("https://e.x/p.png" 1x)}`, `a{background-image:-webkit-image-set(url(https://e.x/p.png) 1x)}`, `a{background:url("https://e.x/a)b")}`, `a{background:URL( 'https://e.x/p' )}`, `@\\69mport "https://e.x/a.css"; a{color:red}`]) {
		const out = cleanCss(css);
		expect(out, css).not.toContain("e.x");
	}
	// what loads nothing stays
	expect(cleanCss(`a{color:red;fill:url( '#g' )}`)).toBe(`a{color:red;fill:url( '#g' )}`);
});

test("a video or a sound of the deck stays, never playing by itself; one from outside loses its address", () => {
	const out = shown(`<video src="#asset/demo/run.mp4" autoplay poster="https://x.test/p.png"></video><audio><source src="#asset/demo/voice.m4a"></audio><video src="https://x.test/v.mp4"></video>`);
	expect(out).toContain(`<video src="#asset/demo/run.mp4">`);
	expect(out).toContain(`<source src="#asset/demo/voice.m4a">`);
	expect(out).not.toMatch(/autoplay|poster|x\.test/);
});
