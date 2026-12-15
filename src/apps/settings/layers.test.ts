// Apps on the canvas, in Settings (spec 3.13, D.16): which apps are listed, how each switch
// stands before the person has said, and what a press asks for.

import { expect, test } from "vitest";
import type { Bridge } from "../shared/app.ts";
import { layersPane } from "./layers.ts";

const APPS = [
	{ name: "agents", title: "Agents", builtin: true, layer: "layer.html" },
	{ name: "notes", title: "Notes", layer: "layer.html" },
	{ name: "progress", title: "Progress", builtin: true },
];
const zimmo = { call: async () => APPS } as unknown as Bridge;
const switches = (pane: { element: HTMLElement }) =>
	Object.fromEntries([...pane.element.querySelectorAll<HTMLElement>(".s-layer")].map((row) => [row.dataset.app, row.querySelector(".z-switch")!.getAttribute("aria-checked") === "true"]));

test("lists only the apps that have a layer: ZimmoCanvas's own start on, anyone else's off", async () => {
	const pane = layersPane(zimmo, async () => undefined);
	await pane.read();
	pane.show(undefined);
	expect(switches(pane)).toEqual({ agents: true, notes: false });
});

test("the person's switches stand over how an app starts, and a press asks for that one app alone", async () => {
	const asked: Record<string, unknown>[] = [];
	const pane = layersPane(zimmo, async (change) => void asked.push(change));
	await pane.read();
	pane.show({ agents: false, notes: true });
	expect(switches(pane)).toEqual({ agents: false, notes: true });
	pane.element.querySelector<HTMLElement>(".s-layer[data-app='agents'] .z-switch")!.click();
	expect(asked).toEqual([{ layers: { agents: true } }]);
});

test("with no app that draws on the canvas it says so", async () => {
	const pane = layersPane({ call: async () => [APPS[2]] } as unknown as Bridge, async () => undefined);
	await pane.read();
	expect(pane.element.textContent).toBe("No app draws on the canvas");
});
