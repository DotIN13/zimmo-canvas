// An agent's face in its ring (spec 3.6): the face as every app draws it, with the ring that says
// what it is doing before it is touched (ring.ts) and a small mark where a ring alone would not be
// seen: a question, a tick, a failure, a pause.

import { Check, CircleHelp, Pause, TriangleAlert } from "lucide";
import type { IconNode } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import { h, icon } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import { ringWords, type Ring, type RingState } from "./ring.ts";

const SVG = "http://www.w3.org/2000/svg";
/** The mark a state carries at the face's corner. */
const MARK: Partial<Record<RingState, IconNode>> = { asking: CircleHelp, finished: Check, failed: TriangleAlert, stopped: Pause };
/** How wide the ring is drawn, and the gap between it and the face. */
const STROKE = 3;
const GAP = 3;

function shape(tag: "svg" | "circle", attributes: Record<string, string | number>): SVGElement {
	const made = document.createElementNS(SVG, tag);
	for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value));
	return made;
}

/** The face `size` pixels across, ring and all. With no task there is no ring: the face alone, a little smaller. */
export function agentFace(agent: Pick<Agent, "name" | "face"> | undefined, ring: Ring, size = 48): HTMLElement {
	const ringed = ring.state !== "none";
	// with no ring the face fills its circle but for a thin rim
	const inner = ringed ? size - 2 * (STROKE + GAP) : size - 4;
	const radius = (size - STROKE) / 2;
	const around = 2 * Math.PI * radius;
	const circle = (name: string, dash?: string) => shape("circle", { class: name, cx: size / 2, cy: size / 2, r: radius, fill: "none", "stroke-width": STROKE, "stroke-linecap": "round", ...(dash ? { "stroke-dasharray": dash, transform: `rotate(-90 ${size / 2} ${size / 2})` } : {}) });
	const drawn = shape("svg", { class: "z-agent-ring", width: size, height: size, viewBox: `0 0 ${size} ${size}`, "aria-hidden": "true" });
	if (ringed) drawn.append(circle("z-agent-ring-track"), circle("z-agent-ring-arc", `${around * Math.min(1, ring.share)} ${around}`));
	const mark = MARK[ring.state];
	return h(
		"span",
		{ class: "z-agent-face", "data-state": ring.state, style: `width:${size}px;height:${size}px;--z-agent:${agent?.face?.color ?? "var(--z-accent)"}`, role: "img", "aria-label": `${agent?.name ?? "An agent"}: ${ringWords(ring)}` },
		drawn,
		face(agent, inner),
		mark && h("span", { class: "z-agent-mark" }, icon(mark, 11)),
	);
}
