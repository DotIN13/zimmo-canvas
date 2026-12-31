// Layers (spec D.16): an app's see-through page in front of the canvas and its windows. Two things
// are decided here, away from the page, so the shell and Settings agree and a test can try them:
// which apps' layers show, and the shape the page cuts a layer to from the boxes its app calls
// solid. Outside that shape the layer draws nothing and takes no press, so the canvas under it is
// worked on as if the layer were not there.

import rules from "../../rules/layers.json";
import type { SolidBox } from "./face.ts";

/** What is asked of an app as the core lists it. */
export interface LayerApp {
	name: string;
	builtin?: boolean;
	layer?: string;
}

/** Whether an app's layer shows: as the person switched it, else on for ZimmoCanvas's own apps only. */
export function layerOn(app: LayerApp, switches: Record<string, boolean> | undefined): boolean {
	if (!app.layer) return false;
	const said = switches?.[app.name];
	if (typeof said === "boolean") return said;
	return rules.startsOn === "builtin" ? app.builtin === true : false;
}

/** The apps whose layers show, ZimmoCanvas's own first, and never more than the rules allow at once. */
export function layersShown<A extends LayerApp>(apps: readonly A[], switches: Record<string, boolean> | undefined): A[] {
	const on = apps.filter((app) => layerOn(app, switches));
	return [...on.filter((app) => app.builtin), ...on.filter((app) => !app.builtin)].slice(0, rules.most);
}

const whole = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : 0);

/** The boxes an app named, as the page keeps them: only real boxes with a size, whole to a tenth, and no more than the rules allow. */
export function solidBoxes(named: unknown): SolidBox[] {
	if (!Array.isArray(named)) return [];
	const boxes: SolidBox[] = [];
	for (const one of named as Partial<SolidBox>[]) {
		if (typeof one !== "object" || one === null) continue;
		const box = { x: whole(one.x), y: whole(one.y), width: whole(one.width), height: whole(one.height) };
		if (box.width <= 0 || box.height <= 0) continue;
		const radius = Math.max(0, Math.min(whole(one.radius), rules.box.radiusMost, box.width / 2, box.height / 2));
		boxes.push(radius ? { ...box, radius } : box);
		if (boxes.length >= rules.box.most) break;
	}
	return boxes;
}

/** Whether a point of the layer is in one of its boxes, the corners rounded off left out. */
export function inBoxes(boxes: readonly SolidBox[], x: number, y: number): boolean {
	return boxes.some((box) => {
		if (x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height) return false;
		const radius = box.radius ?? 0;
		const across = Math.max(box.x + radius - x, x - (box.x + box.width - radius), 0);
		const down = Math.max(box.y + radius - y, y - (box.y + box.height - radius), 0);
		return across === 0 || down === 0 || Math.hypot(across, down) <= radius;
	});
}

/** The CSS clip-path that keeps only the boxes, each with its rounded corners; with none, nothing is kept. */
export function clipOf(boxes: readonly SolidBox[]): string {
	if (boxes.length === 0) return "inset(50%)";
	const parts = boxes.map(({ x, y, width, height, radius = 0 }) => {
		const [right, bottom] = [x + width, y + height];
		if (!radius) return `M${x} ${y}H${right}V${bottom}H${x}Z`;
		const arc = `A${radius} ${radius} 0 0 1`;
		return `M${x + radius} ${y}H${right - radius}${arc} ${right} ${y + radius}V${bottom - radius}${arc} ${right - radius} ${bottom}H${x + radius}${arc} ${x} ${bottom - radius}V${y + radius}${arc} ${x + radius} ${y}Z`;
	});
	return `path("${parts.join("")}")`;
}
