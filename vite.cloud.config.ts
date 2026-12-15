// Builds the cloud's viewer into viewer/ (spec C.9): the page Zimmo Cloud serves at its front door
// to a signed-in person, and its files under /view/. It is the stage and its bars, the engine's
// wasm and the fonts they draw with: nothing of the shell, and no app.
// zimmo-cloud is started with `--viewer <this folder>`.

import solid from "@solidjs/vite-plugin";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const here = import.meta.dirname;

/** The kit's styles name the fonts where a machine's core serves them; the cloud serves them beside the viewer. */
const fontsBesideTheViewer = {
	name: "zimmo-viewer-fonts",
	enforce: "pre" as const,
	transform(code: string, id: string) {
		return id.split("?")[0]!.endsWith(".css") && code.includes("/shell/fonts/") ? { code: code.replaceAll("/shell/fonts/", "/view/fonts/"), map: null } : null;
	},
};

export default defineConfig({
	root: resolve(here, "src", "cloud"),
	base: "/view/",
	publicDir: resolve(here, "public"),
	plugins: [fontsBesideTheViewer, solid()],
	worker: { format: "es" },
	build: {
		outDir: resolve(here, "viewer"),
		emptyOutDir: true,
		target: "es2023",
	},
});
