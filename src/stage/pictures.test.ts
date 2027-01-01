import { afterEach, beforeEach, expect, test, vi } from "vitest";
import rules from "../../rules/devices.json";
import { HostState, type HostInfo } from "./face.ts";
import { createCardPictures, widthFor } from "./pictures.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

/** A card on the canvas: where it is on the screen, how large it is drawn and what state it is in. */
interface Card { url: string; x?: number; y?: number; scale?: number; state?: number; height?: number }

/** A screen of 1000 by 800 at one pixel to the pixel, and cards 800 by 400. */
function canvas(cards: Card[]) {
	const asked: string[] = [];
	const boxes: string[] = [];
	const shown: (string | null)[] = [];
	const answers = new Map<string, string | null>();
	const held: (() => void)[] = [];
	const world = { cards, hold: false };
	vi.stubGlobal("createImageBitmap", async (_: ImageBitmap, how: ImageBitmapOptions) => ({ width: how.resizeWidth, height: how.resizeHeight, close() {} }));
	const pictures = createCardPictures({
		engine: {
			hostInfo: () => world.cards.map(({ url }, index) => ({ host: index + 1, id: url, kind: "card", url }) as HostInfo),
			hosts: () => new Float32Array(world.cards.flatMap(({ x = 0, y = 0, scale = 0.15, state = HostState.Far, height = 400 }, index) => [index + 1, state, scale, 0, 0, scale, x, y, 800, height, index, 0])),
			setPicture: (url, bitmap) => void shown.push(`${url} ${bitmap ? bitmap.width : "none"}`),
			releasePicture: (url) => void shown.push(`${url} released`),
		},
		address: async (url, width, box) => {
			asked.push(`${url} ${width}`);
			boxes.push(`${url} ${box.width}x${box.height}`);
			const answer = answers.get(url);
			return answer === undefined ? `/${width}` : answer;
		},
		screen: () => ({ width: 1000, height: 800, ratio: 1 }),
		fetch: async (address) => {
			if (world.hold) await new Promise<void>((go) => held.push(go));
			const width = Number(address.slice(1));
			return { width, height: width / 2, close() {} } as ImageBitmap;
		},
	});
	return {
		pictures, world, answers,
		/** What was asked for and shown since this was last called. */
		async after(ms = 200) {
			await vi.advanceTimersByTimeAsync(ms);
			return { asked: asked.splice(0), shown: shown.splice(0) };
		},
		letGo: () => held.splice(0).forEach((go) => go()),
		/** The boxes pictures were asked in since this was last called. */
		boxes: () => boxes.splice(0),
	};
}

test("a picture is about as wide as it shows, and a card far from the view has a small one", () => {
	expect(widthFor(800, 0.2, 1, true)).toBe(128);
	expect(widthFor(800, 0.2, 2, true)).toBe(256);
	expect(widthFor(1280, 0.28, 2, true)).toBe(1024);
	expect(widthFor(1280, 0.28, 2, false)).toBe(128);
	expect(widthFor(1280, rules.hosts.liveScale, 2, true), "a card that runs at that size needs one only while it starts").toBe(512);
	expect(widthFor(90_000, 0.3, 2, true)).toBe(2048);
});

test("every card has a picture, the ones on the screen first", async () => {
	const { pictures, after } = canvas([{ url: "#card/far", x: 5000 }, { url: "#card/here", scale: 0.3 }]);
	pictures.look();
	pictures.look();
	expect(await after()).toEqual({ asked: ["#card/here 512", "#card/far 512"], shown: ["#card/here 256", "#card/far 128"] });
	pictures.look();
	expect((await after()).asked, "nothing is asked for twice").toEqual([]);
});

test("a picture grows as the card comes closer, and is small again once left behind", async () => {
	const { pictures, world, after } = canvas([{ url: "#card/a", scale: 0.1 }]);
	pictures.look();
	expect((await after()).shown).toEqual(["#card/a 128"]);
	world.cards = [{ url: "#card/a", scale: 0.39 }];
	pictures.look();
	expect((await after()).shown).toEqual(["#card/a 256"]);
	world.cards = [{ url: "#card/a", scale: 0.1 }];
	pictures.look();
	expect((await after()).shown, "one size too large is kept").toEqual([]);
	world.cards = [{ url: "#card/a", scale: 1 }];
	pictures.look();
	await after();
	world.cards = [{ url: "#card/a", x: 9000 }];
	pictures.look();
	expect((await after()).shown).toEqual(["#card/a 128"]);
});

test("a card taken off the canvas gives its picture back, and one still on its way is not kept", async () => {
	const { pictures, world, after, letGo } = canvas([{ url: "#card/a" }, { url: "#card/b" }]);
	pictures.look();
	await after();
	world.cards = [{ url: "#card/a" }];
	pictures.look();
	expect(await after()).toEqual({ asked: [], shown: ["#card/b released"] });
	// fetched while its card goes
	world.hold = true;
	world.cards = [{ url: "#card/a" }, { url: "#card/c" }];
	pictures.look();
	expect((await after()).asked).toEqual(["#card/c 512"]);
	world.cards = [{ url: "#card/a" }];
	pictures.look();
	await after();
	letGo();
	expect((await after()).shown).toEqual([]);
	// back again (an undo), it is asked for again
	world.hold = false;
	world.cards = [{ url: "#card/a" }, { url: "#card/c" }];
	pictures.look();
	expect((await after()).shown).toEqual(["#card/c 128"]);
});

test("a card with no picture yet is said to have none, and gets one of the right size when it is drawn", async () => {
	const { pictures, answers, after } = canvas([{ url: "#card/new", scale: 0.39 }]);
	answers.set("#card/new", null);
	pictures.look();
	expect((await after()).shown).toEqual(["#card/new none"]);
	pictures.look();
	expect((await after()).asked, "it is not asked for at every movement").toEqual([]);
	answers.delete("#card/new");
	pictures.ready("#card/new");
	expect((await after()).shown).toEqual(["#card/new 256"]);
});

test("a newer picture that comes while the one before is fetched is fetched too", async () => {
	const { pictures, world, after, letGo } = canvas([{ url: "#card/a" }]);
	world.hold = true;
	pictures.look();
	await after();
	pictures.ready("#card/a");
	expect((await after()).asked).toEqual([]);
	pictures.look();
	await after();
	world.hold = false;
	letGo();
	expect((await after()).shown).toEqual(["#card/a 128", "#card/a 128"]);
});

test("a card that changed is asked for again only where its picture is what shows", async () => {
	const { pictures, world, after } = canvas([{ url: "#card/still" }, { url: "#card/live", scale: 1, state: HostState.Shown }]);
	pictures.look();
	await after();
	pictures.changed("#card/still");
	pictures.changed("#card/live");
	expect((await after()).asked).toEqual(["#card/still 512"]);
	world.cards = [{ url: "#card/live", scale: 0.2 }];
	pictures.look();
	expect((await after()).asked, "once it is its picture again").toEqual(["#card/live 512"]);
});

test("a picture is asked for in the box its card is placed in, and again once that box is another", async () => {
	const { pictures, world, after, boxes } = canvas([{ url: "#card/a" }]);
	pictures.look();
	await after();
	expect(boxes()).toEqual(["#card/a 800x400"]);
	// its box made taller: a picture of the old shape would leave the foot of the new one bare
	world.cards = [{ url: "#card/a", height: 520 }];
	pictures.look();
	await after(1000);
	expect(boxes()).toEqual(["#card/a 800x520"]);
	pictures.look();
	await after(1000);
	expect(boxes(), "and not again while it stays").toEqual([]);
});

test("a box being sized is waited for: one picture when it rests, not one at every size it passes", async () => {
	const { pictures, world, after, boxes } = canvas([{ url: "#card/a" }]);
	pictures.look();
	await after();
	boxes();
	for (const height of [430, 470, 500, 540]) {
		world.cards = [{ url: "#card/a", height }];
		pictures.look();
		await after(150);
	}
	expect(boxes(), "none while it is dragged").toEqual([]);
	await after(1000);
	expect(boxes(), "the look comes by itself once it rests").toEqual(["#card/a 800x540"]);
});

test("a card placed twice at two sizes has the picture of the place that shows it largest", async () => {
	const { pictures, after, boxes } = canvas([{ url: "#card/a", scale: 0.1, height: 300 }, { url: "#card/a", scale: 0.39, x: 300, height: 700 }]);
	pictures.look();
	expect((await after()).asked).toEqual(["#card/a 512"]);
	expect(boxes()).toEqual(["#card/a 800x700"]);
});

test("every picture is asked for again in the other theme, and none after it has stopped", async () => {
	const { pictures, after } = canvas([{ url: "#card/a" }, { url: "#card/b" }]);
	pictures.look();
	await after();
	pictures.forget();
	expect((await after()).asked).toHaveLength(2);
	pictures.forget();
	pictures.stop();
	pictures.ready("#card/a");
	expect((await after()).asked).toEqual([]);
});

test("an app shows the still picture it brings, never one asked of the core; one with none keeps its title", async () => {
	vi.stubGlobal("createImageBitmap", async (_: ImageBitmap, how: ImageBitmapOptions) => ({ width: how.resizeWidth, height: how.resizeHeight, close() {} }));
	const [asked, shown]: [string[], string[]] = [[], []];
	const urls = ["#app/game", "#app/bare"];
	const parts = {
		engine: {
			hostInfo: () => urls.map((url, index) => ({ host: index + 1, id: url, kind: "app", url }) as HostInfo),
			hosts: () => new Float32Array(urls.flatMap((_, index) => [index + 1, HostState.Far, 0.15, 0, 0, 0.15, 0, 0, 800, 400, index, 0])),
			setPicture: (url: string, bitmap: ImageBitmap | null) => void shown.push(`${url} ${bitmap ? bitmap.width : "none"}`),
			releasePicture: () => {},
		},
		address: async (url: string) => (asked.push(url), "/drawn"),
		screen: () => ({ width: 1000, height: 800, ratio: 1 }),
		fetch: async (address: string) => {
			if (address !== "/app/game/still.jpg") throw new Error(`No picture at ${address}`);
			return { width: 600, height: 300, close() {} } as ImageBitmap;
		},
	};
	const pictures = createCardPictures({ ...parts, still: (url) => `/app/${url.slice(5)}/still.jpg` });
	pictures.look();
	await vi.advanceTimersByTimeAsync(200);
	pictures.look();
	await vi.advanceTimersByTimeAsync(200);
	expect(asked).toEqual([]);
	expect(shown.sort(), "each asked for once").toEqual(["#app/bare none", "#app/game 128"]);

	shown.length = 0;
	createCardPictures(parts).look();
	await vi.advanceTimersByTimeAsync(200);
	expect(shown.sort(), "where there are no stills every app is said to have none, so it runs").toEqual(["#app/bare none", "#app/game none"]);
});
