#!/usr/bin/env node
// Builds the engine's face for the page: `npm run wasm`.
//
// crates/zimmo-engine/web is built to wasm twice, and wasm-bindgen writes each build's JavaScript
// beside it:
//
//   src/canvas/stage/pkg/      draws with WebGPU only, for the browsers that have it (most)
//   src/canvas/stage/pkg-gl/   draws with WebGL 2 as well (wgpu's GL backend and naga's GLSL writer)
//
// WebGL 2 costs several hundred kilobytes of wasm that a browser with WebGPU should not download,
// so the page chooses which to load before it loads either (src/canvas/stage/backend.ts).
//
// Needs Rust with the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.129, the version the
// crate pins: the CLI and the crate must be the same.
//
// One package is built at a time, into the repository's shared target folder.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BINDGEN = "0.2.129";
const env = { ...process.env, PATH: `${join(homedir(), ".cargo", "bin")}:${process.env.PATH ?? ""}` };
const built = join(root, "target", "wasm32-unknown-unknown", "wasm", "engine_web.wasm");

/** Runs a program in the repository's root; stops the build when it fails. */
function run(program, args) {
	const done = spawnSync(program, args, { cwd: root, env, stdio: "inherit" });
	if (done.error) {
		console.error(`${program} could not be run: ${done.error.message}`);
		process.exit(1);
	}
	if (done.status !== 0) process.exit(done.status ?? 1);
}

const version = spawnSync("wasm-bindgen", ["--version"], { env, encoding: "utf8" });
if (version.error || !String(version.stdout).includes(BINDGEN)) {
	console.error(`wasm-bindgen ${BINDGEN} is needed (cargo install wasm-bindgen-cli --version ${BINDGEN}); found: ${String(version.stdout ?? "").trim() || "none"}`);
	process.exit(1);
}

const builds = [
	{ folder: "pkg", features: [] },
	{ folder: "pkg-gl", features: ["--features", "webgl"] },
];
// `node tools/build-engine.mjs pkg` builds one of the two.
const only = process.argv[2];
for (const build of builds.filter((each) => !only || each.folder === only)) {
	const out = join(root, "src", "canvas", "stage", build.folder);
	run("cargo", ["build", "-p", "engine-web", "--target", "wasm32-unknown-unknown", "--profile", "wasm", ...build.features]);
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	run("wasm-bindgen", ["--target", "web", "--out-dir", out, built]);
	const wasm = join(out, "engine_web_bg.wasm");
	if (!existsSync(wasm)) {
		console.error(`wasm-bindgen wrote no ${wasm}`);
		process.exit(1);
	}
	const brotli = brotliCompressSync(readFileSync(wasm)).length;
	console.log(`${build.folder.padEnd(7)} ${String(statSync(wasm).size).padStart(9)} bytes, ${String(brotli).padStart(8)} brotli`);
}
