// What an agent made, drawn: what each row says, what opens, and what is drawn again.

import { describe, expect, it, vi } from "vitest";
import { agentsOf } from "./live.ts";
import type { Thing } from "./made.ts";
import { deck, settled } from "./testing.ts";
import { thingLists } from "./things.ts";

/** A list on a deck where `facts` is what the core says of each URL. */
function listed(things: Thing[], facts: Record<string, object> = {}) {
	const made = deck({ answers: { "link.resolve": (args: { url: string }) => ({ exists: true, kind: "item", ...facts[args.url] }), "picture.get": () => ({ url: "/pictures/now.webp" }) } });
	const opened: string[] = [];
	const changed = vi.fn();
	const lists = thingLists(made.zimmo, agentsOf(made.zimmo), { open: (url) => opened.push(url), changed });
	const rows = () => [...lists.list("a", things)!.querySelectorAll<HTMLButtonElement>(".z-thing")];
	return { lists, opened, changed, rows, words: () => rows().map((row) => [...row.querySelectorAll(".z-thing-words > *")].map((one) => one.textContent)) };
}

describe("what an agent made", () => {
	it("says what each thing is and where, once the core has told what its URL does not", async () => {
		const made = listed([{ url: "#item/plans/board" }, { url: "#asset/p/plan.pdf", title: "plan" }], { "#item/plans/board": { title: "The board", type: "frame" } });
		made.rows();
		await settled();
		expect(made.changed).toHaveBeenCalled();
		expect(made.words()).toEqual([["The board", "Frame on Plans"], ["plan.pdf", "PDF"]]);
		made.rows()[0]!.click();
		expect(made.opened).toEqual(["#item/plans/board"]);
	});

	it("lists the frame once for the parts drawn in it", async () => {
		const facts = { "#item/plans/board": { title: "The board", type: "frame" }, "#item/plans/one": { inside: "#item/plans/board" }, "#item/plans/two": { inside: "#item/plans/board" } };
		const made = listed([{ url: "#item/plans/one" }, { url: "#item/plans/two" }], facts);
		made.rows();
		await settled();
		made.rows();
		await settled();
		expect(made.words()).toEqual([["The board", "Frame on Plans"]]);
	});

	it("says a thing is gone, and opens nothing for it", async () => {
		const made = listed([{ url: "#card/old", title: "Old" }], { "#card/old": { exists: false } });
		made.rows();
		await settled();
		expect(made.words()).toEqual([["Old", "No longer there"]]);
		expect(made.rows()[0]!.disabled).toBe(true);
	});

	it("gathers the pictures of a folder in a row that opens to them", () => {
		const made = listed([1, 2, 3].map((at) => ({ url: `#asset/p/shots/${at}.png` })));
		expect(made.words()).toEqual([["3 pictures", "In shots"]]);
		const before = made.lists.drawnFrom("a", []);
		made.rows()[0]!.click();
		expect(made.lists.drawnFrom("a", [])).not.toBe(before);
		const tiles = made.lists.list("a", [1, 2, 3].map((at) => ({ url: `#asset/p/shots/${at}.png` })))!.querySelectorAll<HTMLButtonElement>(".z-thing-tile");
		expect(tiles).toHaveLength(3);
		tiles[1]!.click();
		expect(made.opened).toEqual(["#asset/p/shots/2.png"]);
	});

	it("shows the first few of a long list, and the rest when asked", () => {
		const things = Array.from({ length: 7 }, (_, at) => ({ url: `#card/c${at}` }));
		const made = listed(things);
		const list = made.lists.list("a", things)!;
		expect(list.querySelectorAll(".z-thing")).toHaveLength(4);
		const more = list.querySelector<HTMLButtonElement>(".z-things-more")!;
		expect(more.textContent).toBe("Show 3 more");
		more.click();
		expect(made.rows()).toHaveLength(7);
	});
});
