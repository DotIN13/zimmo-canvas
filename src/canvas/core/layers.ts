// The layers on the page (spec D.16), by their app's name: what the shell asks of one from anywhere
// (a new agent is made under the plus of the Agents app's layer). desk/Layers.tsx puts them here as
// it mounts them.

import type { Json } from "../../api/gen/api.ts";
import type { Mounted } from "../../bridge/host-face.ts";

const mounted = new Map<string, Mounted>();

/** A layer came onto the page, or left it. */
export function setLayer(app: string, layer: Mounted | null) {
	if (layer) mounted.set(app, layer);
	else mounted.delete(app);
}

export const layerOf = (app: string): Mounted | undefined => mounted.get(app);

/**
 * Runs a control an app's layer exposes, as the person. Answers undefined when the app has no
 * layer on the page or the layer cannot run it, so whoever asked does the next best thing.
 */
export async function runLayer(app: string, control: string, args: Record<string, Json> = {}): Promise<Json | undefined> {
	const layer = mounted.get(app);
	if (!layer) return undefined;
	try {
		return (await layer.runControl(control, args, () => undefined, { kind: "person" })) ?? null;
	} catch (error) {
		console.warn(`The layer of ${app} could not run ${control}.`, error);
		return undefined;
	}
}
