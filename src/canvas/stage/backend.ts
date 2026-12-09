// Which build of the engine this browser gets, found before either is loaded, and the engine's
// wasm started once for the page.
//
// `pkg/` draws with WebGPU only; `pkg-gl/` draws with WebGL 2 as well, at several hundred
// kilobytes more wasm, so a browser with WebGPU never downloads the GL half. WebGPU present but
// with no adapter (a blocklisted card, WebGPU turned off) is as if it were not there. WebGL 2
// counts only where an OffscreenCanvas has it too, since the worker paints the tiles there.
//
// Nothing here touches the canvas's own elements: a canvas that has once had a WebGPU context can
// never have a WebGL 2 one, and the engine opens them itself.

import webgpuWasm from "./pkg/engine_web_bg.wasm?url";
import webglWasm from "./pkg-gl/engine_web_bg.wasm?url";

export type BackendName = "webgpu" | "webgl2";

/** The engine's module, either build: they have the same calls. */
export type EngineModule = typeof import("./pkg/engine_web.js");

/** The engine, started for this page. */
export interface Loaded {
	name: BackendName;
	module: EngineModule;
	/** The compiled wasm, to hand a worker so it is compiled once. */
	compiled: WebAssembly.Module;
	/** The device is short of memory (2 GiB or less): it draws with one sample a pixel. Undefined where the browser does not say. */
	lowMemory?: boolean;
}

/** No WebGPU and no WebGL 2 that a worker can draw with. */
export class NoBackend extends Error {
	constructor(why: string) {
		super(`This browser cannot draw the canvas: ${why}`);
		this.name = "NoBackend";
	}
}

let loaded: Promise<Loaded> | undefined;

/** The engine for this page: found, fetched, compiled and started once. A load that failed is tried again when next asked for. */
export function loadEngine(): Promise<Loaded> {
	const asked = (loaded ??= load());
	asked.catch(() => loaded === asked && (loaded = undefined));
	return asked;
}

async function load(): Promise<Loaded> {
	const name = await detect();
	const compiled = await WebAssembly.compileStreaming(fetch(name === "webgpu" ? webgpuWasm : webglWasm));
	const memory = (navigator as { deviceMemory?: number }).deviceMemory;
	return { name, compiled, module: await start(name, compiled), lowMemory: typeof memory === "number" ? memory <= 2 : undefined };
}

/** The engine's module for a backend, started from wasm already compiled: on the page, and again in its worker. */
export async function start(name: BackendName, compiled: WebAssembly.Module): Promise<EngineModule> {
	// The same calls in both; only the wasm's own exports differ between the builds.
	const module = name === "webgpu" ? await import("./pkg/engine_web.js") : ((await import("./pkg-gl/engine_web.js")) as unknown as EngineModule);
	await module.default({ module_or_path: compiled });
	return module;
}

async function detect(): Promise<BackendName> {
	if (await hasWebGpu()) return "webgpu";
	const page = hasWebGl2(typeof document === "undefined" ? undefined : document.createElement("canvas"));
	const worker = typeof OffscreenCanvas === "function" && hasWebGl2(new OffscreenCanvas(1, 1));
	if (page && worker) return "webgl2";
	throw new NoBackend(page ? "it has WebGL 2 on the page but not in an OffscreenCanvas, where the tiles are painted" : "it has no WebGPU adapter and no WebGL 2");
}

/** A WebGPU adapter, asked for without any canvas. */
async function hasWebGpu(): Promise<boolean> {
	const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
	if (!gpu) return false;
	try {
		return Boolean(await gpu.requestAdapter());
	} catch {
		return false;
	}
}

/** A WebGL 2 context on a canvas of its own, let go at once: browsers keep only a few. */
function hasWebGl2(canvas: HTMLCanvasElement | OffscreenCanvas | undefined): boolean {
	try {
		const gl = canvas?.getContext("webgl2") as WebGL2RenderingContext | null | undefined;
		if (!gl) return false;
		gl.getExtension("WEBGL_lose_context")?.loseContext();
		return true;
	} catch {
		return false;
	}
}
