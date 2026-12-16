// The person's signature (D.13): drawn once on a sheet of its own and kept by the core in Preview's own
// folder, never in state and never exposed. Only the person places it.

import { h } from "../shared/dom.ts";
import { notice } from "../shared/panels.ts";
import type { Ctx } from "./view.ts";

export interface Signature {
	paths: number[][];
	w: number;
	h: number;
}
let kept: Signature | null = null;
export const signature = (): Signature | null => kept;
/** Reads the signature the core keeps; called once when a PDF opens. */
export async function readSignature(ctx: Ctx): Promise<void> {
	const answer = (await ctx.zimmo.call("signature.read", {}).catch(() => null)) as { signature?: Signature | null } | null;
	kept = answer?.signature ?? null;
}

/** The sheet the signature is drawn on; `done` once there is one. */
export function openSignature(ctx: Ctx, done: () => void): void {
	const pad = h("canvas", { class: "p-pad", width: 360 * 2, height: 130 * 2 });
	const g = pad.getContext("2d")!;
	g.scale(2, 2);
	const paths: number[][] = [];
	let current: number[] | null = null;
	const redraw = () => {
		g.clearRect(0, 0, 360, 130);
		g.strokeStyle = "#1f2430";
		g.lineWidth = 2.2;
		g.lineCap = g.lineJoin = "round";
		for (const p of paths) {
			g.beginPath();
			for (let i = 0; i + 1 < p.length; i += 2) (i ? g.lineTo(p[i]!, p[i + 1]!) : g.moveTo(p[i]!, p[i + 1]!));
			g.stroke();
		}
	};
	const at = (e: PointerEvent) => {
		const r = pad.getBoundingClientRect();
		return [((e.clientX - r.left) * 360) / r.width, ((e.clientY - r.top) * 130) / r.height];
	};
	pad.addEventListener("pointerdown", (e) => (pad.setPointerCapture(e.pointerId), paths.push((current = at(e)))));
	pad.addEventListener("pointermove", (e) => current && (current.push(...at(e)), redraw()));
	pad.addEventListener("pointerup", () => (current = null));
	const close = () => veil.remove();
	const keep = () => {
		if (!paths.length) return notice("Draw your signature first");
		const xs = paths.flatMap((p) => p.filter((_, i) => i % 2 === 0));
		const ys = paths.flatMap((p) => p.filter((_, i) => i % 2 === 1));
		const x0 = Math.min(...xs) - 4;
		const y0 = Math.min(...ys) - 4;
		const made: Signature = { paths: paths.map((p) => p.map((v, i) => Math.round((v - (i % 2 ? y0 : x0)) * 10) / 10)), w: Math.round(Math.max(...xs) + 4 - x0), h: Math.round(Math.max(...ys) + 4 - y0) };
		// kept at once, here and by the core; a failure to keep it says so
		kept = made;
		close();
		done();
		void ctx.zimmo.call("signature.keep", { signature: made as never }).catch((error: unknown) => notice(`The signature was not kept: ${String((error as { message?: string })?.message ?? error)}`, true));
	};
	const veil = h(
		"div",
		{ class: "a-veil", onclick: (e: MouseEvent) => e.target === veil && close() },
		h(
			"div",
			{ class: "z-panel a-ask z-pop p-sign", role: "dialog", "aria-label": "Your signature" },
			h("h2", null, "Draw your signature"),
			h("p", { class: "z-muted" }, "Stored on the server. Only you can place it."),
			pad,
			h("div", { class: "a-ask-buttons" }, h("button", { class: "z-button", type: "button", onclick: () => ((paths.length = 0), redraw()) }, "Clear"), h("span", { class: "z-space" }), h("button", { class: "z-button", type: "button", onclick: close }, "Cancel"), h("button", { class: "z-button z-button-primary", type: "button", onclick: keep }, "Keep")),
		),
	);
	document.body.append(veil);
}
