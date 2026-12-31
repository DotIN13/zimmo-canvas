// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import type { View } from "../bridge/face.ts";
import type { HostDeps, Mounted } from "../bridge/host-face.ts";
import { HOST_NUMBERS, HostState } from "./face.ts";
import { createWorldWith, hostEntries, type HostEntry } from "./world.ts";

afterEach(() => document.body.replaceChildren());

/** A mounted card or app that only writes down what the world did to it. */
interface Fake extends Mounted {
	kind: "card" | "app";
	views: Partial<View>[];
	log: string[];
	disposed: boolean;
	typing: boolean;
	playing: boolean;
}

function page(engine: "chromium" | "webkit" | "other" = "chromium") {
	const made: Fake[] = [];
	const fake = (kind: "card" | "app") => (element: HTMLElement, url: string): Mounted => {
		const mounted: Fake = {
			kind,
			url,
			element,
			started: Promise.resolve({ ok: true }),
			views: [],
			log: [],
			disposed: false,
			typing: false,
			playing: false,
			busy: () => mounted.playing,
			setView: (patch) => void mounted.views.push({ ...patch }),
			refresh: (version) => void mounted.log.push(`refresh ${version}`),
			restyle: (version) => void mounted.log.push(`restyle ${version}`),
			assetChanged: (url) => void mounted.log.push(`asset ${url}`),
			stateChanged: (keys) => void mounted.log.push(`state ${keys.join("+")}`),
			runControl: async (name) => `${url} ran ${name}`,
			holdsFocus: () => mounted.typing,
			dispose: () => void (mounted.disposed = true),
		};
		made.push(mounted);
		return mounted;
	};
	const layer = document.createElement("div");
	document.body.append(layer);
	const world = createWorldWith({ mountCard: fake("card"), mountApp: fake("app"), engine })(layer, {} as HostDeps);
	const entries = new Map<number, HostEntry>([
		[1, { id: "pricing-1", kind: "card", url: "#card/pricing" }],
		[2, { id: "notes-1", kind: "app", url: "#app/notes" }],
		[3, { id: "pricing-2", kind: "card", url: "#card/pricing" }],
	]);
	world.setHosts(entries);
	return { world, layer, made, entries, hostOf: (id: string) => made.find((mounted) => !mounted.disposed && mounted.element.dataset.item === id) };
}

/** One row of the engine's table: a host at a place, the size of its box, in a state. */
const row = (id: number, state: number, x = 0, y = 0, scale = 1, width = 400, height = 300, z = id) => [id, state, scale, 0, 0, scale, x, y, width, height, z, 0];
const table = (...rows: number[][]) => new Float32Array(rows.flat());

test("the table has twelve numbers for each host", () => {
	expect(HOST_NUMBERS).toBe(12);
	expect(row(1, 2)).toHaveLength(HOST_NUMBERS);
});

test("a host is mounted when its state leaves far, in a div moved by its matrix", () => {
	const { world, layer, made, hostOf } = page();
	world.place(table(row(1, HostState.Far), row(2, HostState.Far)));
	expect(made).toHaveLength(0);

	world.place(table(row(1, HostState.Shown, 120, 80, 0.5, 1000, 625, 7), row(2, HostState.Far)));
	expect(made).toHaveLength(1);
	const element = hostOf("pricing-1")!.element;
	expect(element.parentElement).toBe(layer);
	expect(element.dataset.kind).toBe("card");
	expect(element.style.transform).toBe("matrix(0.5,0,0,0.5,120,80)");
	expect(element.style.transformOrigin).toBe("0 0");
	expect([element.style.width, element.style.height, element.style.zIndex]).toEqual(["1000px", "625px", "7"]);
	expect(hostOf("pricing-1")!.views).toContainEqual({ width: 1000, height: 625 });
});

test("its state says whether it is awake, active and seen", () => {
	const { world, hostOf } = page();
	world.place(table(row(1, HostState.Near)));
	const card = hostOf("pricing-1")!;
	expect(card.views).toContainEqual({ awake: false, active: false });
	expect(card.element.style.visibility).toBe("hidden");

	world.place(table(row(1, HostState.Shown)));
	expect(card.views.at(-1)).toEqual({ awake: true, active: false });
	expect(card.element.style.visibility).toBe("visible");

	world.place(table(row(1, HostState.Active)));
	expect(card.views.at(-1)).toEqual({ awake: true, active: true });

	world.place(table(row(1, HostState.Near)));
	expect(card.views.at(-1)).toEqual({ awake: false, active: false });
	expect(card.element.style.visibility).toBe("hidden");
	expect(card.disposed).toBe(false);
});

test("it is taken down when its state returns to far, or when it is no longer in the table", () => {
	const { world, layer, made } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Shown)));
	expect(layer.children).toHaveLength(3);
	world.place(table(row(1, HostState.Far), row(2, HostState.Shown)));
	expect(made.map((mounted) => mounted.disposed)).toEqual([true, false, true]);
	expect(layer.children).toHaveLength(1);
	// Near again: mounted afresh.
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown)));
	expect(made).toHaveLength(4);
	expect(layer.children).toHaveLength(2);
});

/** Enough frames for a card the engine let go to be asked again whether it is busy. */
const frames = (world: { place(table: Float32Array): void }, rows: Float32Array) => {
	for (let frame = 0; frame < 40; frame++) world.place(rows);
};

test("one the person types in or listens to stays until they are done", () => {
	const { world, hostOf } = page();
	world.place(table(row(1, HostState.Shown), row(3, HostState.Near)));
	const [seen, asleep] = [hostOf("pricing-1")!, hostOf("pricing-2")!];
	seen.playing = asleep.playing = true;
	frames(world, table(row(1, HostState.Far, 9, 9), row(3, HostState.Far)));
	expect([seen.disposed, asleep.disposed]).toEqual([false, false]);
	expect(seen.element.style.visibility, "it goes on showing, and moves with the canvas").toBe("visible");
	expect(seen.element.style.transform).toBe("matrix(1,0,0,1,9,9)");
	expect(asleep.element.style.visibility).toBe("hidden");
	seen.playing = asleep.playing = false;
	frames(world, table(row(1, HostState.Far), row(3, HostState.Far)));
	expect([seen.disposed, asleep.disposed]).toEqual([true, true]);
});

test("a card that shows as its picture is started out of sight for a control", async () => {
	const { world, made, hostOf } = page();
	const still = table(row(1, HostState.Far), row(2, HostState.Far));
	world.place(still);
	const woken = world.wake("#card/pricing");
	world.place(still);
	expect(await woken).toBe(true);
	expect(made).toHaveLength(1);
	expect(hostOf("pricing-1")!.element.style.visibility).toBe("hidden");
	expect(await world.runControl("#card/pricing", "reset", {}, () => undefined)).toBe("#card/pricing ran reset");
	frames(world, still);
	expect(made[0]!.disposed, "it runs on for the next one").toBe(false);
	expect(await world.wake("#card/elsewhere"), "one that is not on this canvas is not its to start").toBe(false);
});

test("a frame in which a host's numbers did not change writes nothing to it", () => {
	const { world, hostOf } = page();
	const frame = table(row(1, HostState.Shown, 10, 20), row(2, HostState.Shown, 500, 20));
	world.place(frame);
	const card = hostOf("pricing-1")!;
	const app = hostOf("notes-1")!;
	const writes: string[] = [];
	for (const [name, mounted] of [["card", card], ["app", app]] as const) {
		// Every write to the element's style from here on is written down.
		const watched = new Proxy(mounted.element.style, {
			set(style, property, value) {
				writes.push(`${name} ${String(property)}`);
				return Reflect.set(style, property, value);
			},
		});
		Object.defineProperty(mounted.element, "style", { configurable: true, get: () => watched });
	}
	const views = [card.views.length, app.views.length];

	world.place(frame);
	world.place(table(row(1, HostState.Shown, 10, 20), row(2, HostState.Shown, 500, 20)));
	expect(writes).toEqual([]);
	expect([card.views.length, app.views.length]).toEqual(views);

	// The camera moved the card only: one write, to its transform.
	world.place(table(row(1, HostState.Shown, 11, 20), row(2, HostState.Shown, 500, 20)));
	expect(writes).toEqual(["card transform"]);
});

test("in browse mode cards and apps take the pointer; in edit mode only the one a click made active, under the select tool", () => {
	const { world, hostOf } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Near)));
	const pointer = (id: string) => hostOf(id)!.element.style.pointerEvents;
	expect([pointer("pricing-1"), pointer("notes-1")]).toEqual(["auto", "auto"]);
	// Asleep and hidden behind its picture: it takes none.
	expect(pointer("pricing-2")).toBe("none");
	world.setMode("edit");
	expect([pointer("pricing-1"), pointer("notes-1")]).toEqual(["none", "none"]);
	world.letIn("notes-1");
	expect([pointer("pricing-1"), pointer("notes-1")]).toEqual(["none", "auto"]);
	world.setTool("hand");
	expect(pointer("notes-1")).toBe("none");
	world.setTool("select");
	world.letIn(null);
	expect(pointer("notes-1")).toBe("none");
	world.setMode("browse");
	expect([pointer("pricing-1"), pointer("notes-1")]).toEqual(["auto", "auto"]);
});

test("while a pan or drag runs apps take no pointer, and cards still do", () => {
	const { world, hostOf } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown)));
	world.setMoving(true);
	expect(hostOf("notes-1")!.element.style.pointerEvents).toBe("none");
	expect(hostOf("pricing-1")!.element.style.pointerEvents).toBe("auto");
	world.setMoving(false);
	expect(hostOf("notes-1")!.element.style.pointerEvents).toBe("auto");
});

test("a card's change reaches every placement of it: stylesheets restyle, anything else refreshes", () => {
	const { world, made } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Near)));
	world.cardChanged("#card/pricing", ["style.css"], "v2");
	world.cardChanged("#card/pricing", ["index.html", "style.css"], "v3");
	world.cardChanged("#card/other", ["index.html"], "v9");
	world.stateChanged("#card/pricing", ["plan"], { plan: "Solo" }, { kind: "person" });
	world.stateChanged("#app/notes", ["open"], { open: "sent" }, { kind: "person" });
	expect(made.map((mounted) => mounted.log)).toEqual([
		["restyle v2", "refresh v3", "state plan"],
		["state open"],
		["restyle v2", "refresh v3", "state plan"],
	]);
});

test("a control runs on the placement most in use, and rejects when the card is not on this canvas", async () => {
	const { world } = page();
	world.place(table(row(1, HostState.Near), row(3, HostState.Active)));
	expect(await world.runControl("#card/pricing", "setPlan", {}, () => undefined)).toBe("#card/pricing ran setPlan");
	await expect(world.runControl("#app/notes", "clear", {}, () => undefined)).rejects.toMatchObject({ code: "not-found" });
});

test("a card or app the person is typing in holds the keyboard", () => {
	const { world, hostOf } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown)));
	expect(world.holdsFocus()).toBe(false);
	hostOf("notes-1")!.typing = true;
	expect(world.holdsFocus()).toBe(true);
});

test("when the hosts on the canvas change, one that is gone or stands for something else is taken down", () => {
	const { world, made, entries, hostOf } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Shown)));
	const next = new Map(entries);
	next.delete(2);
	next.set(3, { id: "sales-1", kind: "card", url: "#card/sales" });
	next.set(1, { id: "pricing-renamed", kind: "card", url: "#card/pricing" });
	world.setHosts(next);
	expect(made.map((mounted) => mounted.disposed)).toEqual([false, true, true]);
	expect(hostOf("pricing-renamed")).toBe(made[0]);

	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Shown)));
	// 2 is not a host any more; 3 is another card now.
	expect(made).toHaveLength(4);
	expect(made[3]!.url).toBe("#card/sales");
});

test("the engine's list of hosts becomes what setHosts takes", () => {
	const entries = hostEntries([{ host: 4, id: "pricing-1", kind: "card", url: "#card/pricing", radii: [20, 20, 0, 0] }]);
	expect(entries.get(4)).toMatchObject({ id: "pricing-1", kind: "card", url: "#card/pricing", radii: [20, 20, 0, 0] });
});

test("destroyed, every host is taken down and the layer is empty", () => {
	const { world, layer, made } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Near)));
	world.destroy();
	expect(made.every((mounted) => mounted.disposed)).toBe(true);
	expect(layer.children).toHaveLength(0);
});

test("a changed asset is told to every card, which knows whether it loads it, and to no app", () => {
	const { world, made } = page();
	world.place(table(row(1, HostState.Shown), row(2, HostState.Shown), row(3, HostState.Near)));
	world.assetChanged("#asset/m/elf.glb");
	expect(made.map((mounted) => mounted.log)).toEqual([["asset #asset/m/elf.glb"], [], ["asset #asset/m/elf.glb"]]);
});
