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

	it("says a thing is gone, and opens nothing for it", async () => {
		const made = listed([{ url: "#card/old", title: "Old" }], { "#card/old": { exists: false } });
		made.rows();
		await settled();
		expect(made.words()).toEqual([["Old", "No longer there"]]);
		expect(made.rows()[0]!.disabled).toBe(true);
	});
});
