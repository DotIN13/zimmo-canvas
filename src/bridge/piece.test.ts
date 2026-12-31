// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { readPiece, type PiecePlace } from "./piece.ts";

const place: PiecePlace = {
	base: "http://deck.test/cards/pricing/index.html",
	version: "v7",
	fileUrl: (name) => (name.startsWith("#asset/") ? `/assets/${name.slice(7)}` : `/outside?path=${encodeURIComponent(name.slice(7))}`),
};

const html = `<!doctype html>
<html>
<head>
	<meta charset="utf-8" />
	<title> Team pricing earns most at 12 seats </title>
	<meta name="card" content='{"w":1000,"h":625,"bg":"grid"}' />
	<link rel="icon" href="icon.png" />
	<link rel="stylesheet" href="style.css" />
	<link rel="stylesheet" href="https://fonts.example.com/inter.css" />
	<style>
		@font-face { font-family: "Fig"; src: url(#asset/shared/fig.woff2) }
		.hero { background: url(hero.png) }
	</style>
</head>
<body class="card-page">
	<div class="doc">
		<h1 id="top">Pricing</h1>
		<img id="logo" src="#asset/launch/logo.png" srcset="a.png 1x, b.png 2x" />
		<img id="chart" src="chart.svg" style="background: url(bg.png)" />
		<video id="film" src="file:///Volumes/Media/cut.mp4" poster="poster.jpg"></video>
		<a id="sales" href="../sales/index.html">Sales</a>
		<a id="save" href="export.csv" download>Save</a>
		<svg><use id="use" href="#shape"></use><image id="svgimage" href="mark.svg"></image></svg>
		<template id="row"><img src="row.png" /></template>
	</div>
	<script type="application/json" id="data">{"seats":12}</script>
	<script type="module">export default (zimmo) => zimmo.root</script>
	<script type="module" src="chart.js"></script>
	<script>window.old = true</script>
	<script type="module">export default () => 2</script>
</body>
</html>`;

test("the title and the old meta are read, and what belongs to a page is taken out", () => {
	const piece = readPiece(html, place);
	expect(piece.title).toBe("Team pricing earns most at 12 seats");
	expect(piece.meta).toEqual({ w: 1000, h: 625, bg: "grid" });
	expect(piece.content.querySelector("title, meta, link[rel='icon']")).toBeNull();
	expect(piece.content.querySelector("h1")?.textContent).toBe("Pricing");
});

test("module scripts are taken out and listed in order: inline ones by their number, with the version", () => {
	const piece = readPiece(html, place);
	expect(piece.modules).toEqual([
		"http://deck.test/cards/pricing/index.html.m0.js?version=v7",
		"http://deck.test/cards/pricing/chart.js?version=v7",
		"http://deck.test/cards/pricing/index.html.m1.js?version=v7",
	]);
	expect(piece.skipped).toBe(1);
	// Data the card reads stays where it was.
	expect([...piece.content.querySelectorAll("script")].map((script) => script.id)).toEqual(["data"]);
	expect(piece.content.querySelector("#data")?.textContent).toBe('{"seats":12}');
});

test("every address of something to load is made whole against the card's folder", () => {
	const { content } = readPiece(html, place);
	const attribute = (selector: string, name: string) => content.querySelector(selector)?.getAttribute(name);
	expect(attribute("#logo", "src")).toBe("/assets/launch/logo.png");
	expect(attribute("#logo", "srcset")).toBe("http://deck.test/cards/pricing/a.png 1x, http://deck.test/cards/pricing/b.png 2x");
	expect(attribute("#chart", "src")).toBe("http://deck.test/cards/pricing/chart.svg");
	expect(attribute("#chart", "style")).toBe("background: url(http://deck.test/cards/pricing/bg.png)");
	expect(attribute("#film", "src")).toBe("/outside?path=%2FVolumes%2FMedia%2Fcut.mp4");
	expect(attribute("#film", "poster")).toBe("http://deck.test/cards/pricing/poster.jpg");
	expect(attribute("#svgimage", "href")).toBe("http://deck.test/cards/pricing/mark.svg");
	expect(attribute("#use", "href")).toBe("#shape");
	expect(attribute("#save", "href")).toBe("http://deck.test/cards/pricing/export.csv");
	expect((content.querySelector("#row") as HTMLTemplateElement).content.querySelector("img")?.getAttribute("src")).toBe("http://deck.test/cards/pricing/row.png");
});

test("a link keeps the address it was written with: where it goes is worked out when it is pressed", () => {
	expect(readPiece(html, place).content.querySelector("#sales")?.getAttribute("href")).toBe("../sales/index.html");
});

test("the card's own stylesheets carry its version, and its styles have their addresses made whole", () => {
	const piece = readPiece(html, place);
	expect([...piece.content.querySelectorAll("link")].map((link) => link.getAttribute("href"))).toEqual(["http://deck.test/cards/pricing/style.css?version=v7", "https://fonts.example.com/inter.css"]);
	const css = piece.content.querySelector("style")?.textContent ?? "";
	expect(css).toContain("url(http://deck.test/cards/pricing/hero.png)");
	expect(css).toContain("url(/assets/shared/fig.woff2)");
	expect(piece.fonts).toEqual(['@font-face { font-family: "Fig"; src: url(/assets/shared/fig.woff2) }']);
});

test("a file a link offers to download is asked for apart from what the card loads", () => {
	const loaded: string[] = [];
	const offered: string[] = [];
	readPiece(`<img src="#asset/a.png"><a href="#asset/b.zip" download>Take it</a>`, { ...place, fileUrl: (name) => (loaded.push(name), name), downloadUrl: (name) => (offered.push(name), name) });
	expect([loaded, offered]).toEqual([["#asset/a.png"], ["#asset/b.zip"]]);
});
