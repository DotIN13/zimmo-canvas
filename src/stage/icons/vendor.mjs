#!/usr/bin/env node
// Makes lucide.json, the one data file the engine draws lucide's icons from, out of an installed
// lucide package: `node src/canvas/stage/icons/vendor.mjs <path to node_modules/lucide-solid>`.
//
// Run by hand when lucide's icons are to be brought up to date; the file it writes is kept in the
// repository, so building and running need no lucide package and no network. Every icon is
// written as SVG path data alone (circles, lines, rectangles and the rest are turned into
// paths), since lucide draws all of them the same way: lines 2 wide with round ends and corners,
// in a 24 by 24 box. Lucide's older names for an icon are kept, each pointing at the icon.
//
// Lucide is ISC licensed; its notice is LUCIDE-LICENSE, beside this file.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const from = process.argv[2];
if (!from) {
	console.error("Say where a lucide package is: node vendor.mjs <path to node_modules/lucide-solid>");
	process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const number = (value) => Number(value ?? 0);
const points = (text) => String(text).trim().split(/[\s,]+/).map(Number);

/** One SVG element as path data. */
function pathOf(tag, a) {
	switch (tag) {
		case "path":
			return a.d;
		case "line":
			return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`;
		case "polyline":
		case "polygon": {
			const p = points(a.points);
			let d = `M${p[0]} ${p[1]}`;
			for (let i = 2; i < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
			return tag === "polygon" ? `${d}Z` : d;
		}
		case "circle":
		case "ellipse": {
			const [cx, cy] = [number(a.cx), number(a.cy)];
			const [rx, ry] = tag === "circle" ? [number(a.r), number(a.r)] : [number(a.rx), number(a.ry)];
			return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;
		}
		case "rect": {
			const [x, y, w, h] = [number(a.x), number(a.y), number(a.width), number(a.height)];
			const rx = Math.min(number(a.rx ?? a.ry), w / 2);
			const ry = Math.min(number(a.ry ?? a.rx), h / 2);
			if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
			return `M${x + rx} ${y}h${w - rx * 2}a${rx} ${ry} 0 0 1 ${rx} ${ry}v${h - ry * 2}a${rx} ${ry} 0 0 1 ${-rx} ${ry}h${-(w - rx * 2)}a${rx} ${ry} 0 0 1 ${-rx} ${-ry}v${-(h - ry * 2)}a${rx} ${ry} 0 0 1 ${rx} ${-ry}Z`;
		}
		default:
			throw new Error(`lucide has an element this script does not know: ${tag}`);
	}
}

const icons = {};
const folder = join(from, "dist", "esm", "icons");
for (const file of readdirSync(folder).filter((name) => name.endsWith(".mjs")).sort()) {
	const source = readFileSync(join(folder, file), "utf8");
	const node = source.match(/const iconNode = (\[[\s\S]*?\]\]);/);
	if (!node) continue;
	// the icon's elements, written in the package as a plain array of [tag, attributes]
	const elements = new Function(`return ${node[1]}`)();
	icons[file.replace(/\.mjs$/, "")] = elements.map(([tag, attributes]) => pathOf(tag, attributes));
}

// lucide's older names: a file in the package's source that only hands on another icon
const aliases = {};
const sources = join(from, "dist", "source", "icons");
for (const file of readdirSync(sources).filter((name) => name.endsWith(".jsx")).sort()) {
	const alias = file.replace(/\.jsx$/, "");
	if (icons[alias]) continue;
	const handsOn = readFileSync(join(sources, file), "utf8").match(/import \{ default as \w+ \} from "\.\/([a-z0-9-]+)";/);
	if (handsOn && icons[handsOn[1]]) aliases[alias] = handsOn[1];
}

const version = JSON.parse(readFileSync(join(from, "package.json"), "utf8")).version;
const out = { about: `Lucide ${version} icons as SVG path data in a 24 by 24 box, drawn as lines 2 wide with round ends and corners. ISC licensed: see LUCIDE-LICENSE.`, icons, aliases };
writeFileSync(join(here, "lucide.json"), JSON.stringify(out));
writeFileSync(join(here, "LUCIDE-LICENSE"), readFileSync(join(from, "LICENSE"), "utf8"));
console.log(`${Object.keys(icons).length} icons and ${Object.keys(aliases).length} older names from lucide ${version}`);
