// Builds zimmo/kit (spec D.14): /zimmo/kit.js, what the built-in apps share as one ES module every
// app may import, and /zimmo/kit.css, the tokens, the kit and the apps' frame in one stylesheet.
// It goes into shell/kit/ after the main build; the core serves both at /zimmo/.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const here = import.meta.dirname;
const STYLES = ["src/look/tokens.css", "src/look/kit.css", "src/apps/shared/shared.css"];

/** The three stylesheets an app needs, one after the other in the order the built-in apps load them. */
const styles = {
	name: "zimmo-kit-css",
	generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): void }) {
		const parts = STYLES.map((file) => `/* ---- ${file} */\n${readFileSync(resolve(here, file), "utf8")}`);
		this.emitFile({ type: "asset", fileName: "kit.css", source: `/* zimmo/kit.css: the kit every app may link (spec D.14). Built from ${STYLES.join(", ")}. */\n${parts.join("\n")}` });
	},
};

export default defineConfig({
	publicDir: false,
	plugins: [styles],
	build: {
		outDir: resolve(here, "shell", "kit"),
		emptyOutDir: true,
		target: "es2023",
		minify: true,
		lib: { entry: resolve(here, "src/kit/kit.ts"), formats: ["es"], fileName: () => "kit.js" },
	},
});
