// What an agent can ask of an open PDF (D.13), through zimmo.expose: control.run reaches the page
// showing the PDF (the core opens a window behind the others first when none does). An agent marks
// a passage by quoting its words, never by coordinates; its marks carry its name and colour. In
// the controls a page is counted as the pages now stand, 1 for the first; marks answers both that
// and the page's own number inside the PDF. No control places the signature: only the person signs.

import type { Caller, Json } from "../../api/gen/api.ts";
import type { Control } from "../../bridge/face.ts";
import { matchesOn, wordsOf } from "./find.ts";
import { annotationsRead, fieldsOf } from "./links.ts";
import { marksOf, newId, NOTE, type Maker, type Mark } from "./model.ts";
import { toolLook } from "./marks.ts";
import type { PageEdits } from "./pages.ts";
import { goTo, type Ctx } from "./view.ts";

/** Where an agent's x and y are counted from (D.13): the page's own points from the top left corner of its crop box, y going down, as it stands unturned; the core turns them into the PDF's own units when it writes. */
const COORDS = "Points from the top left corner of the page's crop box, as the page stands unturned; y goes down. 72 points are an inch.";

/** Pages counted as they now stand, as a list (D.7). */
const PAGES = { type: "list", of: "number", label: "Pages" } as const;

export const CONTROL_NAMES = ["info", "text", "find", "marks", "fields", "go_to", "mark_text", "note", "write", "fill", "remove_mark", "turn", "remove_pages", "move_pages", "add_blank_page"] as const;

/** Who asked, as a mark keeps it: an agent with its name and colour, else the person. */
export async function makerOf(ctx: Ctx, caller: Caller | undefined): Promise<Maker> {
	if (caller?.kind !== "agent" || !caller.id) return { kind: "person", name: "You" };
	const agents = (await ctx.zimmo.call("agent.list", {}).catch(() => [])) as { id: string; name?: string; face?: { color?: string } }[];
	const agent = agents.find((a) => a.id === caller.id);
	return { kind: "agent", id: caller.id, name: agent?.name ?? "An agent", color: agent?.face?.color };
}

const num = (value: Json | undefined, what: string): number => {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${what} must be a number.`);
	return value;
};
const pages = (value: Json | undefined): number[] => {
	const list = Array.isArray(value) ? value : [value];
	return list.map((v) => num(v as Json, "Each page"));
};

/** The page's own number for a page counted as they now stand. */
function objOf(ctx: Ctx, n: number): number {
	const info = ctx.pages[n - 1];
	if (!info) throw new Error(`There is no page ${n}: the PDF has ${ctx.pages.length}.`);
	return info.obj;
}

/** Every mark as the controls answer it. */
export function listMarks(ctx: Ctx): Json {
	return marksOf(ctx.state).map((m) => ({ id: m.id, page: m.page, at: ctx.pages.findIndex((p) => p.obj === m.page) + 1, kind: m.kind, color: m.color, caller: m.caller?.name ?? null, comment: m.comment ?? null, text: m.text ?? null })) as unknown as Json;
}

export function controls(ctx: Ctx, edits: PageEdits, shown: (mark: Mark) => void): Record<string, Control> {
	const mark = async (caller: Caller | undefined, make: (maker: Maker) => Mark): Promise<Json> => {
		const m = make(await makerOf(ctx, caller));
		// an agent's mark is not on the person's Undo: it is taken back by undoing the agent's turn
		await ctx.change({ marks: { [m.id]: m } }, { undoable: caller?.kind !== "agent" });
		shown(m);
		return { id: m.id };
	};
	return {
		info: { label: "What this PDF is", run: () => ({ title: ctx.title, pages: ctx.pages.length, page: ctx.pos, readOnly: ctx.readOnly, locked: ctx.locked, signed: ctx.signed, marks: marksOf(ctx.state).length, outline: ctx.outline.map((o) => ({ title: o.title.trim(), page: ctx.pages.findIndex((p) => p.obj === o.obj) + 1 })) }) },
		text: {
			label: "Its words",
			args: { page: { type: "number", min: 1, required: false, label: "Page" }, from: { type: "number", min: 1, required: false, label: "From page" }, to: { type: "number", min: 1, required: false, label: "To page" } },
			async run(args) {
				const from = (args.page ?? args.from ?? 1) as number;
				const to = (args.page ?? args.to ?? ctx.pages.length) as number;
				const out: Json[] = [];
				for (let n = from; n <= Math.min(to, ctx.pages.length); n++) out.push({ page: n, text: await wordsOf(ctx, objOf(ctx, n)) });
				return out;
			},
		},
		find: {
			label: "Find words",
			args: { query: { type: "text", label: "Words" } },
			async run(args) {
				const out: Json[] = [];
				for (const [i, info] of ctx.pages.entries()) {
					const sh = ctx.sheets.get(info.obj);
					if (sh) for (const m of await matchesOn(ctx, sh, String(args.query))) out.push({ page: i + 1, text: m.text });
				}
				return out;
			},
		},
		marks: { label: "Every mark", run: () => listMarks(ctx) },
		fields: { label: "The form's fields", run: async () => (await annotationsRead(ctx), fieldsOf(ctx) as unknown as Json) },
		go_to: {
			label: "Go to a page",
			args: { page: { type: "number", min: 1, label: "Page" } },
			run(args) {
				const n = num(args.page, "page");
				objOf(ctx, n);
				goTo(ctx, n);
				return { page: n };
			},
		},
		mark_text: {
			label: "Mark a passage by quoting it",
			args: { page: { type: "number", min: 1, label: "Page" }, text: { type: "text", label: "The words, quoted" }, kind: { type: "choice", values: ["highlight", "underline", "strike"], required: false, default: "highlight", label: "Kind" }, color: { type: "text", required: false, label: "Colour" }, comment: { type: "text", required: false, label: "Comment" } },
			async run(args, _report, caller) {
				const n = num(args.page, "page");
				const obj = objOf(ctx, n);
				const sh = ctx.sheets.get(obj)!;
				const found = (await matchesOn(ctx, sh, String(args.text)))[0];
				if (!found) throw new Error(`Those words are not on page ${n}: "${String(args.text)}".`);
				const kind = (args.kind ?? "highlight") as "highlight" | "underline" | "strike";
				return mark(caller, (maker) => ({ id: newId(), page: obj, kind, color: (args.color as string) || toolLook(ctx, kind).color, caller: maker, time: Date.now(), rects: found.rects, text: found.text, ...(args.comment ? { comment: String(args.comment) } : {}) }));
			},
		},
		note: {
			label: "Leave a note (x and y in points from the page's top left corner, y going down; the right margin when left out)",
			args: { page: { type: "number", min: 1, label: "Page" }, text: { type: "text", label: "The note" }, x: { type: "number", required: false, label: "x, points from the left", hint: COORDS }, y: { type: "number", required: false, label: "y, points from the top, going down", hint: COORDS } },
			run(args, _report, caller) {
				const obj = objOf(ctx, num(args.page, "page"));
				const info = ctx.pages.find((p) => p.obj === obj)!;
				const taken = marksOf(ctx.state, obj).filter((m) => m.kind === "note").length;
				const x = typeof args.x === "number" ? args.x : info.w - 44;
				const y = typeof args.y === "number" ? args.y : 64 + taken * 32;
				return mark(caller, (maker) => ({ id: newId(), page: obj, kind: "note", color: toolLook(ctx, "note").color, caller: maker, time: Date.now(), box: { x, y, w: NOTE, h: NOTE }, comment: String(args.text) }));
			},
		},
		write: {
			label: "Write words on a page (x and y in points from the page's top left corner, y going down)",
			args: { page: { type: "number", min: 1, label: "Page" }, text: { type: "text", label: "The words" }, x: { type: "number", label: "x, points from the left", hint: COORDS }, y: { type: "number", label: "y, points from the top, going down", hint: COORDS }, width: { type: "number", required: false, label: "Width in points" }, size: { type: "number", required: false, label: "Size in points" } },
			run(args, _report, caller) {
				const obj = objOf(ctx, num(args.page, "page"));
				const size = typeof args.size === "number" ? args.size : 14;
				const w = typeof args.width === "number" ? args.width : 200;
				const lines = Math.max(1, Math.ceil((String(args.text).length * size * 0.5) / w));
				return mark(caller, (maker) => ({ id: newId(), page: obj, kind: "text", color: "#1f2430", caller: maker, time: Date.now(), size, text: String(args.text), box: { x: num(args.x, "x"), y: num(args.y, "y"), w, h: lines * size * 1.3 } }));
			},
		},
		fill: {
			label: "Fill a field",
			// value is words, or true and false for a tick box
			args: { field: { type: "text", label: "The field's name" } },
			async run(args) {
				await annotationsRead(ctx);
				const name = String(args.field);
				if (!(name in fieldsOf(ctx))) throw new Error(`There is no field ${name}. The fields: ${Object.keys(fieldsOf(ctx)).join(", ") || "none"}.`);
				await ctx.change({ fields: { [name]: args.value as string | boolean } }, { summary: "Form filled" });
				return { field: name, value: args.value ?? null };
			},
		},
		remove_mark: {
			label: "Remove a mark",
			args: { id: { type: "text", label: "The mark's id" } },
			async run(args) {
				const id = String(args.id);
				if (!ctx.state.marks?.[id]) throw new Error(`There is no mark ${id}.`);
				await ctx.change({ marks: { [id]: null } });
				return { removed: id };
			},
		},
		turn: {
			label: "Turn pages",
			args: { pages: PAGES, by: { type: "number", required: false, default: 90, label: "Degrees" } },
			async run(args) {
				await edits.turn(pages(args.pages), (args.by as number) ?? 90);
				return { pages: pages(args.pages) };
			},
		},
		remove_pages: {
			label: "Remove pages",
			args: { pages: PAGES },
			async run(args) {
				await edits.remove(pages(args.pages));
				return { pages: ctx.pages.length };
			},
		},
		move_pages: {
			label: "Move pages",
			args: { pages: PAGES, before: { type: "number", min: 1, label: "Before page" } },
			async run(args) {
				await edits.move(pages(args.pages), num(args.before, "before"));
				return { pages: ctx.pages.length };
			},
		},
		add_blank_page: {
			label: "Add a blank page",
			args: { before: { type: "number", min: 1, required: false, label: "Before page" } },
			async run(args) {
				await edits.blank((args.before as number | undefined) ?? ctx.pages.length + 1);
				return { pages: ctx.pages.length };
			},
		},
	};
}
