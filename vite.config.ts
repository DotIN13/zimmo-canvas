// Builds everything that runs in the page into shell/, which the core serves under /shell/:
// the shell itself (src/index.html), the page that shows one card alone for its picture
// (src/picture.html), and each built-in app (src/apps/<name>/index.html, and its layer's page
// when its app.json names one).
// `/zimmo.js`, the bridge for an app's page, is a second small build: vite.zimmo.config.ts.

import solid from "@solidjs/vite-plugin";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = resolve(import.meta.dirname, "src");
const apps = readdirSync(resolve(root, "apps"), { withFileTypes: true })
	.filter((entry) => entry.isDirectory() && existsSync(resolve(root, "apps", entry.name, "index.html")))
	.map((entry) => entry.name);

/** The page each app with a layer draws in front of the canvas (spec D.16), as its app.json names it: built beside its own page. */
const layers = apps.flatMap((name): [string, string][] => {
	const manifest = resolve(root, "apps", name, "app.json");
	const page = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as { layer?: unknown }).layer : undefined;
	return typeof page === "string" ? [[name, page]] : [];
});

/** Each built-in app's manifest goes into the build beside its page: the core reads an app's title, icon, colour and window size from its app.json, a built-in one's like anyone's (spec D.5). */
const manifests = {
	name: "zimmo-app-manifests",
	generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): void }) {
		for (const name of apps) {
			const manifest = resolve(root, "apps", name, "app.json");
			if (!existsSync(manifest)) throw new Error(`src/apps/${name} has no app.json: every app says its title, icon, colour and window size there`);
			this.emitFile({ type: "asset", fileName: `apps/${name}/app.json`, source: readFileSync(manifest, "utf8") });
		}
	},
};

/**
 * What pdf.js reads while it works, copied beside Preview's page (spec D.13): character maps, so a
 * Chinese, Japanese or Korean PDF without its own fonts draws; the standard fonts; and the image
 * decoders and colour profiles. Served at /app/preview/pdfjs/.
 */
const pdfjsData = {
	name: "zimmo-pdfjs-data",
	generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: Uint8Array }): void }) {
		const from = resolve(import.meta.dirname, "node_modules", "pdfjs-dist");
		for (const part of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
			if (!existsSync(resolve(from, part))) continue;
			for (const name of readdirSync(resolve(from, part))) {
				if (name.startsWith(".")) continue;
				this.emitFile({ type: "asset", fileName: `apps/preview/pdfjs/${part}/${name}`, source: readFileSync(resolve(from, part, name)) });
			}
		}
	},
};

export default defineConfig({
	root,
	base: "/shell/",
	cacheDir: resolve(import.meta.dirname, "node_modules", ".vite"),
	publicDir: resolve(import.meta.dirname, "public"),
	plugins: [solid(), manifests, pdfjsData],
	worker: { format: "es" },
	build: {
		outDir: resolve(import.meta.dirname, "shell"),
		emptyOutDir: true,
		target: "es2023",
		rollupOptions: {
			input: {
				index: resolve(root, "index.html"),
				picture: resolve(root, "picture.html"),
				...Object.fromEntries(apps.map((name) => [`app-${name}`, resolve(root, "apps", name, "index.html")])),
				...Object.fromEntries(layers.map(([name, page]) => [`app-${name}-layer`, resolve(root, "apps", name, page)])),
			},
		},
	},
	test: { environment: "happy-dom", include: ["**/*.test.ts"], globalSetup: resolve(import.meta.dirname, "tools", "vitest-temp.mjs") },
});
