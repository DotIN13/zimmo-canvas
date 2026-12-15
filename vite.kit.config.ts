// Builds the two kits every app may import, after the main build, into shell/kit/, which the core
// serves at /zimmo/:
//
//   vite build --config vite.kit.config.ts                  zimmo/kit (spec D.14): kit.js, what the
//       built-in apps share as one ES module, and kit.css, the tokens, the kit and the apps' frame
//       in one stylesheet.
//   vite build --config vite.kit.config.ts --mode agents    zimmo/agents (spec D.17): agents.js,
//       the agent kit, and agents.css, how its parts look.
//
// Each is one file with nothing shared between them at run time, so an app that imports one never
// waits for the other. The first empties the folder; the second adds to it.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const here = import.meta.dirname;

/** What each kit is built from: its module, and the stylesheets joined into its one, in the order a page would load them. */
const KITS = {
	kit: { entry: "src/kit/kit.ts", styles: ["src/look/tokens.css", "src/look/kit.css", "src/apps/shared/shared.css"], says: "the kit every app may link (spec D.14)" },
	agents: { entry: "src/kit/agents/index.ts", styles: ["src/kit/agents/agents.css"], says: "how the agent kit's parts look (spec D.17); link zimmo/kit.css before it" },
} as const;

export default defineConfig(({ mode }) => {
	const name = mode === "agents" ? "agents" : "kit";
	const kit = KITS[name];
	/** The kit's stylesheets, one after the other, as one file. */
	const styles = {
		name: "zimmo-kit-css",
		generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): void }) {
			const parts = kit.styles.map((file) => `/* ---- ${file} */\n${readFileSync(resolve(here, file), "utf8")}`);
			this.emitFile({ type: "asset", fileName: `${name}.css`, source: `/* zimmo/${name}.css: ${kit.says}. Built from ${kit.styles.join(", ")}. */\n${parts.join("\n")}` });
		},
	};
	return {
		publicDir: false,
		plugins: [styles],
		build: {
			outDir: resolve(here, "shell", "kit"),
			emptyOutDir: name === "kit",
			target: "es2023",
			minify: true,
			lib: { entry: resolve(here, kit.entry), formats: ["es"], fileName: () => `${name}.js` },
		},
	};
});
