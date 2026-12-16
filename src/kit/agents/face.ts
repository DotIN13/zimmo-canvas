// An agent's face (spec 3.6), as every app draws it: a small disc, pale while the agent rests and
// in its full colour while it works, with a hairline round it for how far its task has got, and a
// plain dot when it has something for the person. The dot is cut out of the face (agents.css), so
// nothing needs an outline or a shadow and the face sits well on a canvas of any colour.
//
// Every part is drawn in every state and the state alone says what shows, so a face that is brought
// up to date in place (dom.ts, morph) grows and fades from one state to the next.

import type { Agent } from "../../api/gen/api.ts";
import { h } from "../../apps/shared/dom.ts";
import { face } from "../../apps/shared/face.ts";
import rules from "../../../rules/agents.json";
import { ringWords, type Ring } from "./ring.ts";

const SVG = "http://www.w3.org/2000/svg";

function shape(tag: "svg" | "circle", attributes: Record<string, string | number>): SVGElement {
	const made = document.createElementNS(SVG, tag);
	for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value));
	return made;
}

/** How far into its breath a face starts, in seconds, so a row of them does not breathe as one. */
const breath = (name: string): number => [...name].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 32, 7) / 10;

/** The face in a box `size` pixels across, line and dot and all. */
export function agentFace(agent: Pick<Agent, "name" | "face"> | undefined, ring: Ring, size: number = rules.face.size): HTMLElement {
	const unit = size / rules.face.size;
	const width = rules.ring.width * unit;
	const radius = (rules.face.disc / 2 + rules.ring.gap) * unit + width / 2;
	const around = 2 * Math.PI * radius;
	const line = shape("svg", { class: "z-agent-ring", width: size, height: size, viewBox: `0 0 ${size} ${size}`, "aria-hidden": "true" });
	line.append(
		shape("circle", {
			class: "z-agent-ring-arc",
			cx: size / 2,
			cy: size / 2,
			r: radius,
			fill: "none",
			"stroke-width": width,
			"stroke-linecap": "round",
			"stroke-dasharray": `${around * Math.min(1, ring.share)} ${around}`,
			// a line of no length would still show its round ends
			"stroke-opacity": ring.share > 0 ? 1 : 0,
			transform: `rotate(-90 ${size / 2} ${size / 2})`,
		}),
	);
	const disc = face(agent, Math.round(rules.face.disc * unit));
	// its colour is the state's to give (agents.css)
	disc.querySelector<HTMLElement>(".z-face")?.style.removeProperty("background");
	return h(
		"span",
		{ class: "z-agent-face", "data-state": ring.state, style: `width:${size}px;height:${size}px;--z-unit:${unit}px;--z-late:${-breath(agent?.name ?? "")}s;--z-agent:${agent?.face?.color ?? "var(--z-accent)"}`, role: "img", "aria-label": `${agent?.name ?? "An agent"}: ${ringWords(ring)}` },
		h("span", { class: "z-agent-body" }, line, disc),
		h("span", { class: "z-agent-mark" }),
	);
}
