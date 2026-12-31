// What the checks share: a core started on a deck of its own in a temporary folder, a client
// over its WebSocket, and a browser page on it. Every check runs against the real program
// (target/debug/zimmod) and the built page (shell/), never against a stand-in. ZIMMO_CHECK_INSTALL
// names another folder holding a built shell/, for checking a page before it replaces the one in use,
// and ZIMMO_CHECK_TARGET another folder holding the built programs, for the same reason.

import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");
const TARGET = process.env.ZIMMO_CHECK_TARGET || join(ROOT, "target", "debug");
const PROGRAM = join(TARGET, "zimmod");
const CLOUD = join(TARGET, "zimmo-cloud");
const INSTALL = process.env.ZIMMO_CHECK_INSTALL || ROOT;

/** Starts a core on a new, empty deck. `stop()` ends it and removes the deck. */
export async function startCore() {
	if (!existsSync(PROGRAM)) throw new Error("Build the core first: cargo build -p zimmod");
	const deck = realpathSync(mkdtempSync(join(tmpdir(), "zc-suite-")));
	// a core being checked never updates the runtimes the person's own core keeps
	const child = spawn(PROGRAM, ["--deck", deck, "--port", "0", "--install", INSTALL, "--person", "tester", "--no-narrator"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ZIMMO_NO_UPDATES: "1", ZIMMO_DEBUG: "1" } });
	let said = "";
	const port = await new Promise((resolvePort, reject) => {
		const timer = setTimeout(() => reject(new Error(`The core did not start: ${said}`)), 20_000);
		const hear = (chunk) => {
			said += chunk;
			const found = /127\.0\.0\.1:(\d+)/.exec(said);
			if (found) {
				clearTimeout(timer);
				resolvePort(Number(found[1]));
			}
		};
		child.stdout.on("data", hear);
		child.stderr.on("data", hear);
		child.on("exit", (code) => reject(new Error(`The core ended as it started (${code}): ${said}`)));
	});
	return {
		port,
		deck,
		address: `http://127.0.0.1:${port}`,
		log: () => said,
		async stop() {
			child.kill("SIGTERM");
			await new Promise((done) => child.once("exit", done));
			rmSync(deck, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		},
	};
}

/** Starts Zimmo Cloud (B.7, B.10) on a data folder of its own. `stop()` ends it and removes the folder. */
export async function startCloud({ viewer = false } = {}) {
	if (!existsSync(CLOUD)) throw new Error("Build the cloud first: cargo build -p zimmo-cloud");
	const data = realpathSync(mkdtempSync(join(tmpdir(), "zc-suite-cloud-")));
	const port = await new Promise((found) => {
		const server = createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => found(port));
		});
	});
	const address = `http://127.0.0.1:${port}`;
	// with the viewer, a signed-in person's deck is drawn at the cloud's front door (C.9); without it, listed
	if (viewer && !existsSync(join(INSTALL, "viewer", "index.html"))) throw new Error("Build the viewer first: npm run build:viewer");
	const child = spawn(CLOUD, ["--data", data, "--port", String(port), "--address", address, ...(viewer ? ["--viewer", join(INSTALL, "viewer")] : [])], { stdio: ["ignore", "pipe", "pipe"] });
	let said = "";
	await new Promise((ready, reject) => {
		const timer = setTimeout(() => reject(new Error(`The cloud did not start: ${said}`)), 20_000);
		const hear = (chunk) => {
			said += chunk;
			if (/answering at/.test(said)) {
				clearTimeout(timer);
				ready();
			}
		};
		child.stdout.on("data", hear);
		child.stderr.on("data", hear);
		child.on("exit", (code) => reject(new Error(`The cloud ended as it started (${code}): ${said}`)));
	});
	return {
		port,
		address,
		log: () => said,
		/** Makes an account and answers the cookie its browser would hold. */
		async account(email, name = "Ada") {
			const made = await fetch(`${address}/api/account`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "correct horse battery", name }) });
			if (made.status !== 200) throw new Error(`No account was made: ${await made.text()}`);
			return (made.headers.get("set-cookie") ?? "").split(";")[0];
		},
		/** Types a machine's code as the person signed in with that cookie would. */
		async approve(cookie, code) {
			const done = await fetch(`${address}/api/machine/approve`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ code }) });
			if (done.status !== 200) throw new Error(`The code was not taken: ${await done.text()}`);
		},
		async stop() {
			child.kill("SIGINT");
			await Promise.race([new Promise((done) => child.once("exit", done)), new Promise((late) => setTimeout(late, 3000))]);
			if (child.exitCode === null) child.kill("SIGKILL");
			rmSync(data, { recursive: true, force: true });
		},
	};
}

/** A client on the core's one WebSocket: calls by id, events by name, canvases as binary frames. */
export async function connect(port, { key } = {}) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${key ? `?key=${key}` : ""}`);
	ws.binaryType = "arraybuffer";
	const waiting = new Map();
	const events = [];
	const frames = [];
	const hearers = new Set();
	let n = 0;
	let welcome;
	const welcomed = new Promise((done) => (welcome = done));
	ws.onmessage = (message) => {
		if (typeof message.data !== "string") return void frames.push(new Uint8Array(message.data));
		const said = JSON.parse(message.data);
		if (said.type === "welcome") welcome(said);
		else if (said.type === "answer") {
			// a call sent twice under one id is answered twice, with the one answer
			const asked = waiting.get(said.id)?.shift();
			if (!asked) return;
			said.ok ? asked.resolve(said.value) : asked.reject(Object.assign(new Error(said.error.message), { code: said.error.code }));
		} else if (said.type === "event") {
			events.push(said);
			for (const hear of hearers) hear(said);
		}
	};
	await new Promise((open, fail) => {
		ws.onopen = open;
		ws.onerror = () => fail(new Error("The WebSocket did not open"));
	});
	const session = `suite-${Math.random().toString(36).slice(2)}`;
	ws.send(JSON.stringify({ type: "hello", version: 1, session }));
	const hello = await welcomed;
	return {
		hello,
		events,
		frames,
		call(name, args = {}, caller) {
			const id = `c${++n}`;
			return new Promise((resolveCall, reject) => {
				waiting.set(id, [...(waiting.get(id) ?? []), { resolve: resolveCall, reject }]);
				ws.send(JSON.stringify({ type: "call", id, name, args, ...(caller ? { caller } : {}) }));
			});
		},
		/** Sends a call under an id of the caller's choosing: the id is its idempotency key (A.4). */
		callWithId(id, name, args = {}) {
			return new Promise((resolveCall, reject) => {
				waiting.set(id, [...(waiting.get(id) ?? []), { resolve: resolveCall, reject }]);
				ws.send(JSON.stringify({ type: "call", id, name, args }));
			});
		},
		watch(url, version = "") {
			const id = `w${++n}`;
			return new Promise((resolveCall, reject) => {
				waiting.set(id, [...(waiting.get(id) ?? []), { resolve: resolveCall, reject }]);
				ws.send(JSON.stringify({ type: "watch", id, url, version }));
			});
		},
		sendBinary: (bytes) => ws.send(bytes),
		/** Waits for an event that fits, among those already heard or still to come. */
		event(name, fits = () => true, within = 10_000) {
			const known = events.find((event) => event.name === name && fits(event.data));
			if (known) return Promise.resolve(known.data);
			return new Promise((found, reject) => {
				const timer = setTimeout(() => { hearers.delete(hear); reject(new Error(`No ${name} event within ${within} ms`)); }, within);
				const hear = (event) => {
					if (event.name !== name || !fits(event.data)) return;
					clearTimeout(timer);
					hearers.delete(hear);
					found(event.data);
				};
				hearers.add(hear);
			});
		},
		close: () => ws.close(),
	};
}

/** Waits until something is true, asking again every 50 ms. */
export async function until(check, within = 10_000, what = "what was waited for") {
	const started = Date.now();
	for (;;) {
		const found = await check();
		if (found) return found;
		if (Date.now() - started > within) throw new Error(`${what} did not happen within ${within} ms`);
		await new Promise((again) => setTimeout(again, 50));
	}
}

/** The canvas and the Loro update a binary frame carries. */
export function unframe(bytes) {
	const length = (bytes[1] << 8) | bytes[2];
	return { kind: bytes[0], canvas: new TextDecoder().decode(bytes.subarray(3, 3 + length)), update: bytes.subarray(3 + length) };
}

/** A page of this machine's Chrome on the core, with what its console said. Needs the page built (npm run build:page). */
export async function openPage(address, { width = 1280, height = 800, dark = false, cookie } = {}) {
	if (!existsSync(join(INSTALL, "shell", "index.html"))) throw new Error("Build the page first: npm run build:page");
	const { chromium } = await import("playwright");
	const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal"] });
	const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light" });
	// a browser already signed in somewhere: the cookie its sign-in set, as "name=value"
	// (for the whole site: a cookie given a longer address is kept for that path alone)
	if (cookie) await context.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: new URL(address).origin }]);
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (message) => { if (message.type() === "error" && !/favicon|404/.test(message.text())) errors.push(message.text()); });
	comesOverFirst(page);
	await page.goto(address);
	return { page, errors, close: () => browser.close() };
}

/**
 * A layer takes the mouse once it comes over a solid box, and lets it go once it leaves them
 * (src/canvas/desk/layer-cut.ts). Playwright looks at what is under a point before it moves there, and
 * would find what the mouse has not yet changed for ever: so the mouse is moved onto what is pressed
 * first, as a person's is.
 */
function comesOverFirst(page) {
	const kind = Object.getPrototypeOf(page.locator("body"));
	if (kind.comesOver) return;
	kind.comesOver = true;
	for (const name of ["click", "dblclick", "hover"]) {
		const does = kind[name];
		kind[name] = async function (options = {}) {
			const until = Date.now() + (options.timeout ?? 30_000);
			for (;;) {
				const left = Math.max(1, until - Date.now());
				try {
					await this.scrollIntoViewIfNeeded({ timeout: left });
					const box = await this.boundingBox({ timeout: left });
					if (box) await this.page().mouse.move(box.x + (options.position?.x ?? box.width / 2), box.y + (options.position?.y ?? box.height / 2));
					return await does.call(this, { ...options, timeout: Math.min(left, 1500) });
				} catch (error) {
					// what moved away or was drawn anew meanwhile is gone after again
					if ((error.name !== "TimeoutError" && !/not attached/.test(error.message)) || Date.now() >= until) throw error;
				}
			}
		};
		Object.getPrototypeOf(page)[name] = function (selector, options) { return this.locator(selector).first()[name](options); };
	}
}

/** How many items a page's own engine finds for some words: its find bar is asked, and answers "1 of 3". */
export async function foundIn(page, text) {
	await page.keyboard.press("Meta+f");
	const input = page.locator(".z-find input");
	await input.waitFor();
	await input.fill(text);
	const count = page.locator(".z-find-count");
	await count.waitFor();
	const said = (await count.textContent()).trim();
	await page.keyboard.press("Escape");
	await page.locator(".z-find").waitFor({ state: "detached" });
	return said;
}

/**
 * One call over a socket of the page's own kind, as the person signed in there: the whole answer,
 * `{ value }` or `{ error }`. With `share`, the socket of a guest on a canvas edited together;
 * it rejects with "no socket" when the cloud opens none.
 */
export function askedFrom(page, name, args = {}, { share } = {}) {
	return page.evaluate(async ([name, args, share]) => {
		const socket = new WebSocket(`ws://${location.host}/ws${share ? `?share=${share}` : ""}`);
		await new Promise((open, fail) => { socket.onopen = open; socket.onerror = () => fail(new Error("no socket")); });
		const answer = new Promise((done) => (socket.onmessage = (message) => { if (typeof message.data !== "string") return; const said = JSON.parse(message.data); if (said.type === "answer") done(said); }));
		socket.send(JSON.stringify({ type: "call", id: "r1", name, args }));
		const said = await answer;
		socket.close();
		return said;
	}, [name, args, share ?? null]);
}
