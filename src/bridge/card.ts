// A card on the page: its index.html placed as a piece in a shadow root, its module scripts loaded
// and called with the bridge, and the refresh rules of spec D.9. The same function mounts a card on
// a canvas and in a window.
//
// What is in the element given:
//
//   div.zimmo-card             a frame the size of the element
//     div.zimmo-card-host      one per start of the card; its shadow root holds the card
//     div.zimmo-host-chrome    only while there is a failure or a waiting refresh to show
//
// Each start gets a host element, a shadow root and a bridge of its own, so nothing an earlier
// start left on its root (a listener, a style) reaches the next. A start that fails leaves what
// the last good start drew, with the failure shown over it.
//
// A card at rest costs one host element, one small style element, two listeners on its root
// (presses on links, forms sent) and one observer of its size (fit.ts). It has no timer; its frame
// loops stop while it is asleep (bridge.ts). docs/HOSTS.md has the whole of it.

import type { Json, Url } from "../api/gen/api.ts";
import { BridgeError, makeBridge, messageOf, waitingStateRead, type BridgeHost } from "./bridge.ts";
import type { Bridge, BridgeControl, BridgeDeps, View } from "./face.ts";
import { keepFitting, layOut, type Contents } from "./fit.ts";
import { makeReporter } from "./report.ts";
import { accentFor } from "../apps/shared/accent.ts";
import { switchTheme } from "../look/theme.ts";
import tokens from "../look/tokens.css?raw";
import rules from "../../rules/devices.json";
import { linkTarget, versioned } from "./card-addresses.ts";
import { AssetsUsed, freshAddress } from "./card-assets.ts";
import cardCss from "./card.css?raw";
import { makeChrome, WORDS } from "./chrome.ts";
import type { CardManifest, MountCard, Mounted } from "./host-face.ts";
import { asOldCard, type CardObject } from "./old-card.ts";
import { readPiece, type Piece } from "./piece.ts";
import { playsAloud } from "./playing.ts";
import { IDLE, refreshStep, type RefreshEvent } from "./refresh.ts";
import { sharedStyles } from "./styles.ts";

/** What mounting a card needs of the browser, so a test can stand in for each. */
export interface CardParts {
	/** The text at an address; rejects when it cannot be read. */
	fetchText(address: string, signal: AbortSignal): Promise<string>;
	/** A module by its address, as the browser imports it. */
	importModule(address: string): Promise<unknown>;
	makeBridge(self: Url, host: BridgeHost, deps: BridgeDeps, state: Record<string, Json>): { bridge: Bridge; control: BridgeControl };
	/** Resolves once state changes left waiting by an earlier visit are read. */
	stateRead(): Promise<void>;
	/** How long a module's start may go on before the card counts as started, in milliseconds. */
	startCap: number;
	/** How long a card waits for its linked stylesheets before its modules run, in milliseconds. */
	sheetCap: number;
}

/** One start of the card: its own element, root and bridge. */
interface Run {
	host: HTMLElement;
	root: ShadowRoot;
	body: HTMLElement;
	bridge: Bridge;
	control: BridgeControl;
	/** What its modules are called with. */
	card: CardObject;
	title: string;
	/** What its modules answered, to call when it is taken down. */
	cleanups: (() => void)[];
	down: boolean;
}

/** The tokens and the base styles in one cascade layer, so any rule a card writes wins over all of them. */
export const giveCardStyles = sharedStyles(`@layer zimmo {\n${tokens}\n${cardCss}\n}`);

export function mountCardWith(parts: CardParts): MountCard {
	return (element, url, given) => {
		/** The assets this start of the card asked for (card-assets.ts). */
		let used = new AssetsUsed();
		const deps: typeof given = Object.create(given, {
			fileUrl: {
				value: (self: string, name: string) => {
					used.add(name);
					return freshAddress(name, given.fileUrl(self, name));
				},
			},
		});
		const base = new URL(deps.fileUrl(url, "index.html"), document.baseURI).href;
		const frame = document.createElement("div");
		frame.className = "zimmo-card";
		frame.style.cssText = "position:relative;width:100%;height:100%";
		element.append(frame);

		const view: View = { theme: deps.theme(), accent: deps.accent(), scale: 1, width: 0, height: 0, active: false, awake: true };
		const chrome = makeChrome(frame, view.theme);
		/** The card as it runs now; none while it loads for the first time or after a failure. */
		let run: Run | undefined;
		/** What the last good start drew, kept until the next start has succeeded: a failure is shown over it. */
		let picture: HTMLElement | undefined;
		let manifest: CardManifest | undefined;
		/** The code version last started, or tried. */
		let version = "";
		/** The newest state known while no run holds it. */
		let waitingState: Record<string, Json> | undefined;
		/** Counts starts, so one overtaken by a newer start stops at its next step. */
		let turn = 0;
		let disposed = false;
		let loading: AbortController | undefined;
		let machine = IDLE;
		let settleTimer: ReturnType<typeof setTimeout> | undefined;
		let leaving: AbortController | undefined;
		/** Who hears how tall its contents are. */
		let hearContents: ((contents: Contents) => void) | undefined;

		let settleFirst!: (result: { ok: boolean; error?: string }) => void;
		const started = new Promise<{ ok: boolean; error?: string }>((resolve) => (settleFirst = resolve));

		const reporter = makeReporter(
			() => {
				if (!run) return undefined;
				const exposure = run.control.exposure();
				const title = exposure.title ?? (run.title || manifest?.title);
				return title === undefined ? exposure : { ...exposure, title };
			},
			(exposure) => deps.exposed(url, exposure),
		);

		// ---- starting

		/** Loads the card at a version (the newest when null) and runs it; the run before it ends when this one's code is ready. */
		const start = async (wanted: string | null): Promise<void> => {
			const mine = ++turn;
			const stale = () => disposed || mine !== turn;
			loading?.abort();
			const fetching = (loading = new AbortController());
			let startVersion = wanted ?? version;
			try {
				await parts.stateRead();
				// Read again at every start: the manifest is a code part too. A refresh goes on without it if the core cannot say.
				const info = await deps.card(url).catch((error: unknown) => {
					if (!manifest) throw error;
					return undefined;
				});
				if (stale()) return;
				if (info) {
					manifest = info.manifest;
					startVersion = info.version || startVersion;
					if (!run) waitingState = info.state;
				}
				const html = await parts.fetchText(versioned(base, startVersion, base), fetching.signal);
				if (stale()) return;
				used = new AssetsUsed();
				const piece = readPiece(html, { base, version: startVersion, fileUrl: (name) => deps.fileUrl(url, name), downloadUrl: (name) => given.fileUrl(url, name) });
				if (piece.skipped) console.warn(`${url}: ${piece.skipped} of its scripts are not modules and were left out. A card's scripts are <script type="module">.`);
				// Every module is loaded before anything changes on screen: code that will not load leaves the last good start in place.
				const modules: unknown[] = [];
				for (const address of piece.modules) {
					modules.push(await parts.importModule(address));
					if (stale()) return;
				}

				// The state as it was: what the run before holds, changes still on their way included.
				const state = run ? run.bridge.state.all() : (waitingState ?? {});
				retire();
				const next = build(piece, state);
				waitingState = undefined;
				frame.prepend(next.host);
				// Parsed in a template, a video or a sound tried to load before it was in the page: Chrome refuses that and does not try again.
				for (const media of next.root.querySelectorAll<HTMLMediaElement>("video, audio")) media.load();
				// Its modules measure a styled card, as a page's scripts do.
				await sheetsLoaded(next.root, parts.sheetCap);
				if (stale()) {
					takeDown(next);
					next.host.remove();
					return;
				}
				picture?.remove();
				next.host.style.visibility = "";
				run = next;
				const fitting = keepFitting(next.host, next.body, (contents) => hearContents?.(contents));
				next.cleanups.push(fitting.stop);
				version = startVersion;
				chrome.clearPanel();
				for (const module of modules) {
					const begin = (module as { default?: unknown } | null)?.default;
					if (typeof begin !== "function") continue;
					await capped(begin(next.card), parts.startCap, url, (done) => {
						if (typeof done !== "function") return;
						if (next.down) guarded(done as () => void, url);
						else next.cleanups.push(done as () => void);
					});
					if (stale()) return;
				}
				picture = undefined;
				fitting.look();
				settled({ ok: true }, startVersion);
			} catch (error) {
				if (stale()) return;
				fail(error, startVersion);
			}
		};

		/** A card's accent (3.13): the colour its manifest names for its content, the person's when it says "app", else the theme's own blue from the tokens. */
		const paintAccent = (host: HTMLElement | undefined) => {
			if (!host) return;
			const asked = manifest?.accent;
			const color = asked === "app" ? view.accent : asked;
			if (!color || !/^#[0-9a-f]{6}$/i.test(color)) {
				for (const name of ["--z-accent", "--z-accent-soft", "--z-on-accent"]) host.style.removeProperty(name);
				return;
			}
			const shades = accentFor(color, view.theme);
			host.style.setProperty("--z-accent", shades.fill);
			host.style.setProperty("--z-accent-soft", shades.soft);
			host.style.setProperty("--z-on-accent", shades.on);
		};

		const build = (piece: Piece, state: Record<string, Json>): Run => {
			const host = document.createElement("div");
			host.className = "zimmo-card-host";
			host.dataset.theme = view.theme;
			if (!view.awake) host.dataset.asleep = "";
			host.style.cssText = "position:absolute;inset:0;visibility:hidden";
			paintAccent(host);
			const root = host.attachShadow({ mode: "open" });
			// Named first in the tree, the base layer is the lowest even for a card that declares layers of its own.
			const pin = document.createElement("style");
			pin.textContent = "@layer zimmo;";
			const body = document.createElement("div");
			// `card-page` is the name Decks cards style their body by.
			body.className = "card-body card-page";
			// Focusable, so a press anywhere in the card puts the focus in it rather than on the canvas behind.
			body.tabIndex = -1;
			if (typeof piece.meta.bg === "string") body.dataset.bg = piece.meta.bg;
			body.append(piece.content);
			root.append(pin, body);
			giveCardStyles(root);
			sayFonts(piece.fonts);

			// Nobody said its size yet: read it once from the page.
			if (!view.width) view.width = frame.clientWidth;
			if (!view.height) view.height = frame.clientHeight;
			const { bridge, control } = parts.makeBridge(
				url,
				{
					root,
					width: view.width,
					height: view.height,
					exposureChanged: () => reporter.changed(),
					// It never listens for state, so it is started again to show what someone else changed (spec D.9).
					stateUnheard: () => feed({ type: "state" }),
				},
				deps,
				state,
			);
			control.setView({ theme: view.theme, active: view.active, awake: view.awake });
			root.addEventListener("click", followLink, { signal: bridge.signal });
			// A form in a card must never take the whole page somewhere else.
			root.addEventListener("submit", (event) => event.preventDefault(), { signal: bridge.signal });
			return { host, root, body, bridge, control, card: asOldCard(bridge, { address: base, body }), title: piece.title, cleanups: [], down: false };
		};

		/** Ends a run: its signal aborts, its loops and listeners stop, and what its modules answered is called. Its element stays. */
		const takeDown = (ending: Run) => {
			if (ending.down) return;
			ending.down = true;
			ending.control.dispose();
			for (const done of ending.cleanups.splice(0)) guarded(done, url);
		};

		/** Ends the run there is; what it drew stays as the picture, unless an older picture is still kept. */
		const retire = () => {
			if (!run) return;
			takeDown(run);
			run.host.inert = true;
			if (picture) run.host.remove();
			else picture = run.host;
			run = undefined;
		};

		const fail = (error: unknown, failedVersion: string) => {
			const message = messageOf(error);
			console.error(`${url} could not start.`, error);
			retire();
			if (picture && !picture.isConnected) frame.prepend(picture);
			version = failedVersion;
			chrome.showFailure({
				title: WORDS.cardFailed,
				error: message,
				actions: [
					{ label: WORDS.goBack, main: true, press: () => deps.goBack(url) },
					{ label: WORDS.tellAgent, press: () => deps.tellAgent(url, message) },
				],
			});
			settled({ ok: false, error: message }, failedVersion);
		};

		const settled = (result: { ok: boolean; error?: string }, startedVersion: string) => {
			if (result.ok) deps.started(url, startedVersion, true);
			else deps.started(url, startedVersion, false, result.error);
			settleFirst(result);
			if (result.ok) reporter.changed();
		};

		// ---- refreshing (refresh.ts decides, this carries it out)

		const feed = (event: RefreshEvent) => {
			if (disposed) return;
			const step = refreshStep(machine, event, rules.refresh);
			machine = step.state;
			for (const effect of step.effects) {
				if (effect.type === "wait") {
					clearTimeout(settleTimer);
					settleTimer = setTimeout(() => feed({ type: "settled", typing: holdsFocus() }), effect.ms);
				} else if (effect.type === "refresh") void start(effect.version);
				else if (effect.type === "restyle") restyle(effect.version);
				else offer(effect.shown);
			}
		};

		/** Shows the mark that offers the waiting refresh and watches for the person leaving the field they type in, or stops both. */
		const offer = (shown: boolean) => {
			leaving?.abort();
			leaving = undefined;
			chrome.offerRefresh(shown ? () => feed({ type: "accepted" }) : null);
			if (!shown || !run) return;
			const root = run.root;
			leaving = new AbortController();
			root.addEventListener(
				"focusout",
				(event) => {
					const next = (event as FocusEvent).relatedTarget;
					// From one field of the card to another is still typing in it.
					if (next instanceof Element && root.contains(next) && takesTyping(next)) return;
					feed({ type: "left" });
				},
				{ signal: leaving.signal },
			);
		};

		/** New stylesheets in place: each of the card's own is loaded again at the version, and the one before goes when it has arrived. */
		const restyle = (styleVersion: string) => {
			version = styleVersion;
			if (!run) return;
			for (const link of [...run.root.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]:not([data-leaving])')]) {
				const address = link.getAttribute("href") ?? "";
				const fresh = versioned(address, styleVersion, base);
				if (fresh === address) continue;
				const next = link.cloneNode() as HTMLLinkElement;
				next.setAttribute("href", fresh);
				link.dataset.leaving = "";
				const swap = () => link.remove();
				next.addEventListener("load", swap, { once: true });
				next.addEventListener("error", swap, { once: true });
				link.after(next);
			}
			for (const style of run.root.querySelectorAll("style")) {
				const css = style.textContent ?? "";
				if (!/@import/i.test(css)) continue;
				const fresh = css.replace(/(@import\s+(?:url\(\s*)?["']?)([^"')\s;]+)/gi, (_all, head: string, address: string) => head + versioned(address, styleVersion, base));
				if (fresh !== css) style.textContent = fresh;
			}
		};

		// ---- the card's own doings

		const followLink = (event: Event) => {
			const press = event as MouseEvent;
			if (press.defaultPrevented || press.button !== 0) return;
			const origin = press.composedPath()[0];
			const link = origin instanceof Element ? origin.closest("a[href], area[href]") : null;
			// A download is the browser's to save; its address was made whole when the card was read.
			if (!link || link.hasAttribute("download")) return;
			press.preventDefault();
			const target = linkTarget(link.getAttribute("href") ?? "", base);
			if (target) deps.open(target, url);
		};

		const holdsFocus = () => {
			const active = run?.root.activeElement;
			return !!active && takesTyping(active);
		};

		void start(null);

		const mounted: Mounted = {
			url,
			element,
			started,
			setView(patch) {
				for (const key of Object.keys(patch) as (keyof View)[]) if (patch[key] !== undefined) (view as unknown as Record<string, unknown>)[key] = patch[key];
				chrome.setTheme(view.theme);
				for (const host of [run?.host, picture]) {
					if (!host) continue;
					// a change of theme switches the card at once, with the canvas under it
					if (host.dataset.theme !== view.theme) {
						if (host.shadowRoot) switchTheme(host.shadowRoot, () => (host.dataset.theme = view.theme));
						else host.dataset.theme = view.theme;
					}
					// Asleep: its CSS animations pause (card.css) and its frame loops stop (bridge.ts).
					if (view.awake) delete host.dataset.asleep;
					else host.dataset.asleep = "";
					if (patch.theme !== undefined || patch.accent !== undefined) paintAccent(host);
				}
				run?.control.setView(patch);
			},
			refresh: (codeVersion) => feed({ type: "code", version: codeVersion }),
			restyle: (styleVersion) => feed({ type: "style", version: styleVersion }),
			assetChanged(asset) {
				// one its manifest lists is told as a change of the card itself
				if (used.has(asset) && !manifest?.files?.includes(asset)) feed({ type: "asset" });
			},
			stateChanged(keys, state, caller) {
				if (run) run.control.stateChanged(keys, state, caller);
				else waitingState = state;
			},
			async runControl(name, args, report) {
				if (!run) await started;
				if (!run) throw new BridgeError("not-found", "This card is not running, so it has no controls to run.");
				return run.control.runControl(name, args, report);
			},
			holdsFocus,
			busy: () => holdsFocus() || playsAloud(run?.root),
			contents: () => run && layOut(run.body),
			onContents: (hear) => void (hearContents = hear),
			dispose() {
				if (disposed) return;
				disposed = true;
				turn++;
				loading?.abort();
				clearTimeout(settleTimer);
				leaving?.abort();
				reporter.stop();
				if (run) takeDown(run);
				run = picture = undefined;
				chrome.dispose();
				frame.remove();
				settleFirst({ ok: false, error: "The card was taken down before it started." });
			},
		};
		return mounted;
	};
}

export const mountCard: MountCard = mountCardWith({
	async fetchText(address, signal) {
		// Asked of the core each time: a card's index.html is small, and a stale copy would run old code.
		const response = await fetch(address, { signal, cache: "no-cache" });
		if (!response.ok) throw new Error(`${new URL(address).pathname} could not be read (${response.status}).`);
		return response.text();
	},
	importModule: (address) => import(/* @vite-ignore */ address),
	makeBridge,
	stateRead: waitingStateRead,
	startCap: 8000,
	sheetCap: 1500,
});

/** Input types a person does not type words into. */
const NOT_TYPED = new Set(["button", "checkbox", "radio", "range", "submit", "reset", "color", "file", "image", "hidden"]);

/** Whether an element is one a person types in: a text field, a text area, a select, or editable content. */
export function takesTyping(element: Element): boolean {
	const name = element.localName;
	if (name === "textarea" || name === "select") return true;
	if (name === "input") return !NOT_TYPED.has((element.getAttribute("type") ?? "text").toLowerCase());
	const editable = element.closest("[contenteditable]");
	return !!editable && editable.getAttribute("contenteditable") !== "false";
}

/** Resolves when every linked stylesheet in the root has loaded or failed, or when the cap runs out. */
function sheetsLoaded(root: ShadowRoot, cap: number): Promise<void> {
	const links = [...root.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')].filter((link) => !link.sheet);
	if (!links.length) return Promise.resolve();
	return new Promise((resolve) => {
		let left = links.length;
		const timer = setTimeout(resolve, cap);
		const one = () => {
			if (--left > 0) return;
			clearTimeout(timer);
			resolve();
		};
		for (const link of links) {
			link.addEventListener("load", one, { once: true });
			link.addEventListener("error", one, { once: true });
		}
	});
}

const STILL_RUNNING = Symbol("still running");

/**
 * Waits for a module's start, and hands on what it answered. One that goes on longer than the cap
 * counts as started; its answer, which is what cleans up after it, is still handed on when it comes,
 * and if it fails instead, the console says so.
 */
async function capped(running: unknown, cap: number, url: Url, answered: (answer: unknown) => void): Promise<void> {
	if (typeof (running as PromiseLike<unknown> | null)?.then !== "function") return answered(running);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const slow = new Promise<typeof STILL_RUNNING>((resolve) => (timer = setTimeout(() => resolve(STILL_RUNNING), cap)));
	try {
		const answer = await Promise.race([running as PromiseLike<unknown>, slow]);
		if (answer !== STILL_RUNNING) return answered(answer);
		Promise.resolve(running).then(answered, (error: unknown) => console.error(`${url}: its start failed after it had been counted as started.`, error));
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The browser does not use an `@font-face` written inside a shadow root, so each rule a card
 * writes is said once in the page itself. The rules stay for the life of the page.
 */
const saidFonts = new Set<string>();
let fontStyle: HTMLStyleElement | undefined;
function sayFonts(fonts: string[]): void {
	for (const rule of fonts) {
		if (saidFonts.has(rule)) continue;
		saidFonts.add(rule);
		if (!fontStyle?.isConnected) {
			fontStyle = document.createElement("style");
			fontStyle.dataset.zimmoCardFonts = "";
			document.head.append(fontStyle);
		}
		fontStyle.append(`${rule}\n`);
	}
}

function guarded(run: () => void, url: Url): void {
	try {
		run();
	} catch (error) {
		console.error(url, error);
	}
}
