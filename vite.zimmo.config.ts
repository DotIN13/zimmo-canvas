// Builds /zimmo.js: the one script an app's page loads to get its bridge (spec D.2), as a single
// plain file with nothing to import. It goes into shell/ beside the page, after the main build.

import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
	publicDir: false,
	build: {
		outDir: resolve(import.meta.dirname, "shell"),
		emptyOutDir: false,
		target: "es2023",
		lib: { entry: resolve(import.meta.dirname, "src/bridge/app.ts"), formats: ["iife"], name: "zimmoBridge", fileName: () => "zimmo.js" },
	},
});
