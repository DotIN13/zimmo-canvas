// An agent's face, as the shell draws it: its drawn picture, its emoji, or its first letter on its
// colour. With `progress` it sits in a ring that shows how far its work has got.

import type { Agent } from "../../api/gen/api.ts";
import { h } from "./dom.ts";

const SVG = "http://www.w3.org/2000/svg";

export function face(agent: Pick<Agent, "name" | "face"> | undefined, size = 28, progress?: number): HTMLElement {
	const color = agent?.face?.color ?? "var(--z-muted)";
	const ringed = progress !== undefined;
	const inner = ringed ? size - 10 : size;
	const drawn = agent?.face?.svg;
	const picture = h(
		"span",
		{ class: "z-face", style: `width:${inner}px;height:${inner}px;background:${color};font-size:${Math.round(inner * 0.44)}px` },
		drawn ? h("img", { alt: "", src: `data:image/svg+xml,${encodeURIComponent(drawn)}` }) : (agent?.face?.emoji ?? (agent?.name ?? "?").trim().charAt(0).toUpperCase()),
	);
	const wrap = h("span", { class: "z-face-wrap", style: `width:${size}px;height:${size}px` });
	if (ringed) {
		// the ring is a circle whose dash is as long as the progress
		const around = Math.PI * (size - 4);
		const ring = document.createElementNS(SVG, "svg");
		ring.setAttribute("class", "z-face-ring");
		ring.setAttribute("width", String(size));
		ring.setAttribute("height", String(size));
		const circle = (stroke: string, dash?: string) => {
			const made = document.createElementNS(SVG, "circle");
			for (const [name, value] of Object.entries({ cx: size / 2, cy: size / 2, r: (size - 4) / 2, fill: "none", stroke, "stroke-width": 3, "stroke-linecap": "round" })) made.setAttribute(name, String(value));
			if (dash) {
				made.setAttribute("stroke-dasharray", dash);
				made.setAttribute("transform", `rotate(-90 ${size / 2} ${size / 2})`);
			}
			return made;
		};
		ring.append(circle("var(--z-line)"), circle(color, `${around * Math.min(1, Math.max(0.02, progress))} ${around}`));
		wrap.append(ring);
	}
	wrap.append(picture);
	return wrap;
}

/** The person's own face in a list of who did what: a dark circle with "Y" for you. */
export function personFace(size = 28): HTMLElement {
	return face({ name: "You", face: { color: "#3b4252" } }, size);
}
