// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { accentFor } from "../apps/shared/accent.ts";
import type { Json } from "../api/gen/api.ts";
import { mountCardWith, takesTyping } from "./card.ts";
import { WORDS } from "./chrome.ts";
import type { HostDeps } from "./host-face.ts";
import type { CardObject } from "./old-card.ts";
import { fakeBridges, fakeCore } from "./testing.ts";

const CARD = "#card/pricing";

beforeEach(() => {
	vi.useFakeTimers();
	// The test page loads no stylesheet from a network; a link counts as loaded.
	const settings = (window as unknown as { happyDOM?: { settings: Record<string, unknown> } }).happyDOM?.settings;
	if (settings) settings.handleDisabledFileLoadingAsSuccess = true;
});
afterEach(() => {
	vi.useRealTimers();
	document.body.replaceChildren();
});

/** What each start of the card's module was given, and what it answered. */
interface Start {
	card: CardObject;
	plan: Json | undefined;
	cleaned: boolean;
}

/** A deck with one card in it, and a page that mounts it. `html` and `module` are by version. */
function deck(given: { html?: Record<string, string>; state?: Record<string, Json>; listens?: boolean; accent?: string } = {}) {
	const core = fakeCore();
	const bridges = fakeBridges();
	const html: Record<string, string> = { v1: `<title>Pricing</title><div class="doc"><input id="seats"><button id="go">Go</button></div><script type="module">export default 1</script>`, ...given.html };
	const starts: Start[] = [];
	/** What importing the card's module at a version gives; a test replaces one to make it fail. */
	const modules: Record<string, () => unknown> = {};
	const begin = (card: CardObject) => {
		const start: Start = { card, plan: card.state.get("plan"), cleaned: false };
		starts.push(start);
		if (given.listens) card.on("state", () => undefined);
		return () => void (start.cleaned = true);
	};
	const log = { fetched: [] as string[], imported: [] as string[], exposed: [] as unknown[], started: [] as unknown[], opened: [] as unknown[], wentBack: [] as string[], told: [] as unknown[] };
	const info = { manifest: { version: 1, title: "From the manifest", size: { width: 1000, height: 625 }, grow: false, files: ["index.html"], ...(given.accent ? { accent: given.accent } : {}) }, state: given.state ?? { plan: "Team" }, version: "v1" };
	const deps: HostDeps = {
		...core.deps,
		card: async () => ({ ...info }),
		app: async () => ({ name: "none", title: "None", kind: "static" }),
		open: (href, card) => void log.opened.push([href, card]),
		exposed: (_url, exposure) => void log.exposed.push(exposure),
		started: (_url, version, ok, error) => void log.started.push(error === undefined ? [version, ok] : [version, ok, error]),
		goBack: (url) => void log.wentBack.push(url),
		tellAgent: (_url, error) => void log.told.push(error),
	};
	const versionIn = (address: string) => new URL(address).searchParams.get("version") ?? "";
	const mount = mountCardWith({
		async fetchText(address) {
			log.fetched.push(address);
			const text = html[versionIn(address)];
			if (text === undefined) throw new Error("/cards/pricing/index.html could not be read (404).");
			return text;
		},
		async importModule(address) {
			log.imported.push(address);
			return (modules[versionIn(address)] ?? (() => ({ default: begin })))();
		},
		makeBridge: bridges.make,
		stateRead: () => Promise.resolve(),
		startCap: 500,
		sheetCap: 20,
	});
	const element = document.createElement("div");
	document.body.append(element);
	const mounted = mount(element, CARD, deps);
	return {
		core,
		bridges,
		html,
		modules,
		starts,
		log,
		info,
		element,
		mounted,
		begin,
		/** The shadow root of the card as it shows now. */
		root: () => element.querySelector<HTMLElement>(".zimmo-card-host")!.shadowRoot!,
		/** The shadow root of what the host shows over the card, if anything. */
		chrome: () => element.querySelector<HTMLElement>(".zimmo-host-chrome")?.shadowRoot ?? null,
		/** A new version of the card is on disk and the core has said so. */
		change(version: string, text?: string) {
			info.version = version;
			html[version] = text ?? html.v1!;
		},
	};
}

/** Lets a start run to its end: the reads, the stylesheets' short wait, the modules. */
const ran = () => vi.advanceTimersByTimeAsync(30);
/** The wait after the last change (rules/devices.json, refresh.settle), and the start that follows it. */
const settled = () => vi.advanceTimersByTimeAsync(150 + 30);

describe("mounting", () => {
	test("the card is a piece in a shadow root, and its module is called with the bridge", async () => {
		const page = deck({ html: { v1: `<title>Pricing</title><meta name="card" content='{"bg":"dots"}'><style>.doc{color:red}</style><div class="doc"><img src="chart.svg"></div><script type="module">export default 1</script>` } });
		expect(await page.mounted.started).toEqual({ ok: true });

		const root = page.root();
		const body = root.querySelector(".card-body")!;
		expect(body.classList.contains("card-page")).toBe(true);
		expect(body.getAttribute("data-bg")).toBe("dots");
		expect(root.querySelector("title, meta, script")).toBeNull();
		expect(root.querySelector("img")!.getAttribute("src")).toBe(new URL("/cards/pricing/chart.svg", document.baseURI).href);
		// The base layer is named before the card's own styles, so any rule the card writes wins.
		expect(root.querySelector("style")!.textContent).toBe("@layer zimmo;");

		expect(page.log.fetched).toEqual([new URL("/cards/pricing/index.html?version=v1", document.baseURI).href]);
		expect(page.log.imported).toEqual([new URL("/cards/pricing/index.html.m0.js?version=v1", document.baseURI).href]);
		const { card } = page.starts[0]!;
		expect(card.self).toBe(CARD);
		expect(card.root).toBe(root);
		expect(card.signal.aborted).toBe(false);
		// The old members a Decks card uses are there too.
		expect(card.path).toBe("cards/pricing/index.html");
		expect(card.document.body).toBe(body);
		expect(page.log.started).toEqual([["v1", true]]);
	});

	test("its state is loaded before its module runs", async () => {
		const page = deck({ state: { plan: "Business" } });
		await page.mounted.started;
		expect(page.starts[0]!.plan).toBe("Business");
	});

	test("the view it was given before it started is the view its module sees", async () => {
		const page = deck();
		page.mounted.setView({ width: 800, height: 500, theme: "dark", awake: false });
		await page.mounted.started;
		expect(page.starts[0]!.card.view).toEqual({ theme: "dark", accent: null, scale: 1, width: 800, height: 500, active: false, awake: false });
		const host = page.element.querySelector<HTMLElement>(".zimmo-card-host")!;
		expect(host.dataset.theme).toBe("dark");
		expect(host.dataset.asleep).toBe("");
		page.mounted.setView({ awake: true, theme: "light" });
		expect(host.dataset.asleep).toBeUndefined();
		expect(host.dataset.theme).toBe("light");
		expect(page.starts[0]!.card.awake).toBe(true);
	});

	test("what it exposes is reported: its title from its HTML, its state, and again when either changes", async () => {
		const page = deck();
		await page.mounted.started;
		await vi.advanceTimersByTimeAsync(100);
		expect(page.log.exposed).toEqual([{ title: "Pricing", state: { plan: "Team" }, computed: {}, controls: {} }]);

		const { card } = page.starts[0]!;
		card.expose({ title: "Team pricing", computed: () => ({ total: 120 }), controls: { setPlan: { label: "Set plan", args: { plan: ["Solo", "Team"] }, run: ({ plan }) => card.state.set("plan", plan!) } } });
		void card.state.set("seats", 12);
		await vi.advanceTimersByTimeAsync(100);
		expect(page.log.exposed).toHaveLength(2);
		expect(page.log.exposed[1]).toEqual({
			title: "Team pricing",
			state: { plan: "Team", seats: 12 },
			computed: { total: 120 },
			controls: { setPlan: { label: "Set plan", args: { plan: { type: "choice", values: ["Solo", "Team"] } }, progress: false } },
		});

		await page.mounted.runControl("setPlan", { plan: "Solo" }, () => undefined);
		expect(card.state.get("plan")).toBe("Solo");
	});

	test("a card's accent is the theme's blue, the colour its manifest names, or the person's when it says app (3.13)", async () => {
		const accentOf = (page: ReturnType<typeof deck>) => (page.element.querySelector(".zimmo-card-host") as HTMLElement).style.getPropertyValue("--z-accent");
		const plain = deck();
		await plain.mounted.started;
		expect(accentOf(plain)).toBe("");
		const own = deck({ accent: "#0d9488" });
		await own.mounted.started;
		expect(accentOf(own)).toBe(accentFor("#0d9488", "light").fill);
		own.mounted.setView({ accent: "#db2777" });
		expect(accentOf(own)).toBe(accentFor("#0d9488", "light").fill);
		const follows = deck({ accent: "app" });
		await follows.mounted.started;
		expect(accentOf(follows)).toBe("");
		follows.mounted.setView({ accent: "#db2777" });
		expect(accentOf(follows)).toBe(accentFor("#db2777", "light").fill);
		follows.mounted.setView({ accent: null });
		expect(accentOf(follows)).toBe("");
	});

	test("a card with no title of its own is called what its manifest says", async () => {
		const page = deck({ html: { v1: `<p>Hello</p>` } });
		await page.mounted.started;
		await vi.advanceTimersByTimeAsync(100);
		expect(page.log.exposed[0]).toMatchObject({ title: "From the manifest" });
	});

	test("a module may start slowly: one still going after the cap counts as started", async () => {
		const page = deck();
		page.modules.v1 = () => ({ default: () => new Promise(() => undefined) });
		let result: unknown;
		void page.mounted.started.then((answer) => (result = answer));
		await vi.advanceTimersByTimeAsync(400);
		expect(result).toBeUndefined();
		await vi.advanceTimersByTimeAsync(200);
		expect(result).toEqual({ ok: true });
	});

	test("taking it down aborts its signal, calls what its module answered and empties the element", async () => {
		const page = deck();
		await page.mounted.started;
		page.mounted.dispose();
		expect(page.starts[0]!.card.signal.aborted).toBe(true);
		expect(page.starts[0]!.cleaned).toBe(true);
		expect(page.element.children).toHaveLength(0);
	});

	test("taken down before it started, nothing runs", async () => {
		const page = deck();
		page.mounted.dispose();
		expect(await page.mounted.started).toMatchObject({ ok: false });
		await ran();
		expect(page.starts).toHaveLength(0);
		expect(page.log.started).toEqual([]);
	});
});

describe("refreshing (spec D.9)", () => {
	test("a code part changed: the signal aborts and the module runs again with a new bridge and the state as it was", async () => {
		const page = deck();
		await page.mounted.started;
		const first = page.starts[0]!;
		// A change the core has not answered yet is part of the state as it was.
		page.core.hold = true;
		void first.card.state.set("plan", "Business");

		page.change("v2");
		page.mounted.refresh("v2");
		await vi.advanceTimersByTimeAsync(149);
		expect(page.starts).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1 + 30);

		expect(page.starts).toHaveLength(2);
		const second = page.starts[1]!;
		expect(first.card.signal.aborted).toBe(true);
		expect(first.cleaned).toBe(true);
		expect(second.card).not.toBe(first.card);
		expect(second.card.root).not.toBe(first.card.root);
		expect(second.plan).toBe("Business");
		expect(page.log.imported.at(-1)).toContain("index.html.m0.js?version=v2");
		expect(page.log.started).toEqual([["v1", true], ["v2", true]]);
		// One card on the page, not the old one beside the new.
		expect(page.element.querySelectorAll(".zimmo-card-host")).toHaveLength(1);
	});

	test("many changes make one refresh, 150 ms after the last", async () => {
		const page = deck();
		await page.mounted.started;
		page.change("v2");
		page.mounted.refresh("v2");
		await vi.advanceTimersByTimeAsync(100);
		page.change("v3");
		page.mounted.restyle("v3");
		await vi.advanceTimersByTimeAsync(100);
		page.change("v4");
		page.mounted.refresh("v4");
		await vi.advanceTimersByTimeAsync(149);
		expect(page.starts).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1 + 30);
		expect(page.starts).toHaveLength(2);
		expect(page.log.fetched.at(-1)).toContain("version=v4");
	});

	test("a css part changed: its stylesheets are loaded again in place and nothing starts again", async () => {
		const page = deck({ html: { v1: `<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="https://fonts.example.com/a.css"><style>@import "theme.css";</style><p>Hi</p><script type="module">export default 1</script>` } });
		await ran();
		await page.mounted.started;
		const hrefs = () => [...page.root().querySelectorAll("link")].map((link) => link.getAttribute("href")!.replace(/^https?:\/\/[^/]+/, ""));
		expect(hrefs()).toEqual(["/cards/pricing/style.css?version=v1", "/a.css"]);

		page.mounted.restyle("v2");
		await settled();
		expect(page.starts).toHaveLength(1);
		expect(page.starts[0]!.card.signal.aborted).toBe(false);
		expect(hrefs()).toContain("/cards/pricing/style.css?version=v2");
		expect(hrefs()).toContain("/a.css");
		expect(hrefs().filter((href) => href.includes("style.css?version=v1"))).toHaveLength(page.root().querySelectorAll("link[data-leaving]").length);
		expect([...page.root().querySelectorAll("style")].at(-1)!.textContent).toContain("/cards/pricing/theme.css?version=v2");
	});

	test("while the person is typing the refresh waits and a mark offers it; it happens once they leave the field", async () => {
		const page = deck();
		await page.mounted.started;
		const input = page.root().querySelector<HTMLInputElement>("#seats")!;
		input.focus();
		expect(page.mounted.holdsFocus()).toBe(true);

		page.change("v2");
		page.mounted.refresh("v2");
		await settled();
		expect(page.starts).toHaveLength(1);
		const mark = page.chrome()!.querySelector<HTMLButtonElement>("button.mark")!;
		expect(mark.textContent).toBe(WORDS.refresh);

		input.blur();
		await ran();
		expect(page.starts).toHaveLength(2);
		expect(page.chrome()).toBeNull();
	});

	test("pressing the mark refreshes at once", async () => {
		const page = deck();
		await page.mounted.started;
		page.root().querySelector<HTMLInputElement>("#seats")!.focus();
		page.change("v2");
		page.mounted.refresh("v2");
		await settled();
		page.chrome()!.querySelector<HTMLButtonElement>("button.mark")!.click();
		await ran();
		expect(page.starts).toHaveLength(2);
		expect(page.chrome()).toBeNull();
	});

	test("focus on a button is not typing: the refresh goes ahead", async () => {
		const page = deck();
		await page.mounted.started;
		page.root().querySelector<HTMLButtonElement>("#go")!.focus();
		expect(page.mounted.holdsFocus()).toBe(false);
		page.change("v2");
		page.mounted.refresh("v2");
		await settled();
		expect(page.starts).toHaveLength(2);
	});

	test("new code that will not load: the error shows over what the card last drew, with two ways out", async () => {
		const page = deck();
		await page.mounted.started;
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		page.change("v2");
		page.modules.v2 = () => {
			throw new SyntaxError("Unexpected token '}'");
		};
		page.mounted.refresh("v2");
		await settled();

		// The last good start stays as the picture, stopped.
		expect(page.starts).toHaveLength(1);
		expect(page.starts[0]!.card.signal.aborted).toBe(true);
		expect(page.root().querySelector("#seats")).not.toBeNull();
		const panel = page.chrome()!;
		expect(panel.querySelector("h2")!.textContent).toBe(WORDS.cardFailed);
		expect(panel.querySelector("pre")!.textContent).toBe("Unexpected token '}'");
		expect(page.log.started.at(-1)).toEqual(["v2", false, "Unexpected token '}'"]);

		const [goBack, tellAgent] = [...panel.querySelectorAll("button")];
		expect([goBack!.textContent, tellAgent!.textContent]).toEqual([WORDS.goBack, WORDS.tellAgent]);
		goBack!.click();
		tellAgent!.click();
		expect(page.log.wentBack).toEqual([CARD]);
		expect(page.log.told).toEqual(["Unexpected token '}'"]);
		await expect(page.mounted.runControl("any", {}, () => undefined)).rejects.toMatchObject({ code: "not-found" });

		// Going back one version is a new change: the card starts and the error goes.
		page.change("v3");
		page.mounted.refresh("v3");
		await settled();
		expect(page.starts).toHaveLength(2);
		expect(page.starts[1]!.plan).toBe("Team");
		expect(page.chrome()).toBeNull();
		expect(page.element.querySelectorAll(".zimmo-card-host")).toHaveLength(1);
		error.mockRestore();
	});

	test("new code that throws as it starts: what the last good start drew is put back under the error", async () => {
		const page = deck();
		await page.mounted.started;
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		page.change("v2", `<p id="broken">Half drawn</p><script type="module">export default 1</script>`);
		let failing: CardObject | undefined;
		page.modules.v2 = () => ({
			default: async (card: CardObject) => {
				failing = card;
				throw new Error("seats is not defined");
			},
		});
		page.mounted.refresh("v2");
		await settled();
		expect(failing!.signal.aborted).toBe(true);
		expect(page.root().querySelector("#broken")).toBeNull();
		expect(page.root().querySelector("#seats")).not.toBeNull();
		expect(page.element.querySelectorAll(".zimmo-card-host")).toHaveLength(1);
		expect(page.chrome()!.querySelector("pre")!.textContent).toBe("seats is not defined");
		expect(page.log.started.at(-1)).toEqual(["v2", false, "seats is not defined"]);
		error.mockRestore();
	});

	test("a card that cannot be read at all says so", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const page = deck();
		delete page.html.v1;
		expect(await page.mounted.started).toEqual({ ok: false, error: "/cards/pricing/index.html could not be read (404)." });
		expect(page.chrome()!.querySelector("h2")!.textContent).toBe(WORDS.cardFailed);
		error.mockRestore();
	});

	test("a card that never listens for state is refreshed when someone else changes its state", async () => {
		const page = deck();
		await page.mounted.started;
		page.mounted.stateChanged(["plan"], { plan: "Solo" }, { kind: "agent", id: "a1" });
		await settled();
		expect(page.starts).toHaveLength(2);
		expect(page.starts[1]!.plan).toBe("Solo");
		expect(page.log.imported.at(-1)).toContain("version=v1");
	});

	test("its own change of state does not refresh it", async () => {
		const page = deck();
		await page.mounted.started;
		await page.starts[0]!.card.state.set("plan", "Solo");
		page.mounted.stateChanged(["plan"], { plan: "Solo" }, { kind: "card", url: CARD });
		await settled();
		expect(page.starts).toHaveLength(1);
	});

	test("a card that listens for state is told the keys and never refreshed", async () => {
		const page = deck({ listens: true });
		await page.mounted.started;
		const heard: string[][] = [];
		page.starts[0]!.card.on("state", (keys: string[]) => heard.push(keys));
		page.mounted.stateChanged(["plan"], { plan: "Solo" }, { kind: "person" });
		await settled();
		expect(heard).toEqual([["plan"]]);
		expect(page.starts).toHaveLength(1);
	});

	test("state that changed while it was still loading is the state its module starts with", async () => {
		const page = deck();
		// Its code is still on its way when the change arrives.
		let arrive!: () => void;
		const arriving = new Promise<void>((resolve) => (arrive = resolve));
		page.modules.v1 = () => arriving.then(() => ({ default: page.begin }));
		await ran();
		page.mounted.stateChanged(["plan"], { plan: "Solo" }, { kind: "person" });
		arrive();
		await page.mounted.started;
		expect(page.starts[0]!.plan).toBe("Solo");
	});
});

describe("inside a card", () => {
	const links = `<a id="deck" href="#card/sales">Sales</a><a id="beside" href="../sales/index.html">Sales</a><a id="web" href="https://example.com/docs"><b id="inner">Docs</b></a><a id="top" href="#top">Top</a><a id="save" href="data.csv" download>Save</a><form id="form"><button>Send</button></form>`;

	test("a link pressed goes to the page to open, and never takes the page away", async () => {
		const page = deck({ html: { v1: links } });
		await page.mounted.started;
		const press = (id: string) => {
			const event = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, button: 0 });
			page.root().querySelector(`#${id}`)!.dispatchEvent(event);
			return event.defaultPrevented;
		};
		expect(press("deck")).toBe(true);
		expect(press("beside")).toBe(true);
		expect(press("inner")).toBe(true);
		expect(press("top")).toBe(true);
		expect(page.log.opened).toEqual([
			["#card/sales", CARD],
			["#card/sales", CARD],
			["https://example.com/docs", CARD],
		]);
		// A download is the browser's own to save.
		expect(press("save")).toBe(false);
	});

	test("a form sent inside a card does not send the page anywhere", async () => {
		const page = deck({ html: { v1: links } });
		await page.mounted.started;
		const event = new Event("submit", { bubbles: true, cancelable: true });
		page.root().querySelector("#form")!.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
	});

	test("what counts as typing: text fields, text areas, selects and editable content", () => {
		const made = (markup: string) => {
			const holder = document.createElement("div");
			holder.innerHTML = markup;
			return holder.querySelector("[data-it]")!;
		};
		expect(takesTyping(made(`<input data-it>`))).toBe(true);
		expect(takesTyping(made(`<input data-it type="search">`))).toBe(true);
		expect(takesTyping(made(`<textarea data-it></textarea>`))).toBe(true);
		expect(takesTyping(made(`<select data-it></select>`))).toBe(true);
		expect(takesTyping(made(`<div contenteditable><b data-it>x</b></div>`))).toBe(true);
		expect(takesTyping(made(`<input data-it type="checkbox">`))).toBe(false);
		expect(takesTyping(made(`<input data-it type="range">`))).toBe(false);
		expect(takesTyping(made(`<button data-it></button>`))).toBe(false);
		expect(takesTyping(made(`<div contenteditable="false"><b data-it>x</b></div>`))).toBe(false);
	});
});
