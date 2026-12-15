// Apps on the canvas, in Settings (spec 3.13, D.16): every app that has a layer, a see-through
// page it draws in front of the canvas and its windows, each with a switch. ZimmoCanvas's own
// start switched on and anyone else's off (rules/layers.json), until the person says otherwise;
// what they say is kept in the settings (`layers`).

import { layerOn, type LayerApp } from "../../bridge/layers.ts";
import type { Bridge } from "../shared/app.ts";
import { fieldRow, toggle, type Toggle } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";

/** An app as app.list answers it, as far as this pane needs. */
interface Listed extends LayerApp {
	title: string;
}

export function layersPane(zimmo: Bridge, set: (change: Record<string, unknown>) => Promise<void>): { element: HTMLElement; show(switches: Record<string, boolean> | undefined): void; read(): Promise<void> } {
	const list = h("div", { class: "a-fields s-layers" });
	const element = h("div", { class: "s-layers-pane" }, list);
	/** Each app's switch, made once, so it slides when it changes. */
	const toggles = new Map<string, Toggle>();
	let apps: Listed[] = [];
	let switches: Record<string, boolean> | undefined;
	/** The apps the list was last drawn for; nothing yet, so the first draw happens even with no apps. */
	let drawn: string | undefined;
	const draw = () => {
		const names = apps.map((app) => `${app.name}\n${app.title}`).join("\n\n");
		if (names !== drawn) {
			drawn = names;
			toggles.clear();
			fill(
				list,
				apps.length
					? apps.map((app) => {
							const made = toggle(`Show ${app.title} on the canvas`, layerOn(app, switches), (next) => void set({ layers: { [app.name]: next } }));
							toggles.set(app.name, made);
							return h("div", { class: "s-layer", "data-app": app.name }, fieldRow(app.title, made.element));
						})
					: h("p", { class: "a-hint" }, "No app draws on the canvas"),
			);
		}
		for (const app of apps) toggles.get(app.name)?.set(layerOn(app, switches));
	};
	return {
		element,
		show(now) {
			switches = now;
			draw();
		},
		async read() {
			apps = ((await zimmo.call("app.list", {})) as Listed[]).filter((app) => typeof app.layer === "string");
			draw();
		},
	};
}
