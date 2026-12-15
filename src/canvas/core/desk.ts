// What is in front of the person (spec D.16): the canvas, where its camera is, what is selected on
// it and the window pressed last. The desktop in front and the windows say so here, and every card
// and app reads it as `zimmo.desk`. A change is told at most once a frame, and nothing is watched
// while nobody listens.

import { createSignal } from "solid-js";
import type { Url } from "../../api/gen/api.ts";
import type { Desk } from "../../bridge/face.ts";
import type { StageHandle } from "../../stage/Stage.tsx";
import { canvasName, deck } from "./deck.ts";

/** The window pressed last, by its id; null once the canvas was pressed. */
export const [frontWindow, setFrontWindow] = createSignal<string | null>(null);

/** The stage of the desktop in front, once it is ready. */
let front: { canvas: string; stage: StageHandle } | null = null;

/** The desktop in front says which stage is its own; one that leaves says null. */
export function setFrontStage(canvas: string, stage: StageHandle | null) {
	if (stage) front = { canvas, stage };
	else if (front?.canvas === canvas) front = null;
}

/** The URL of the window in front, when it is open on the desktop in front. */
function windowInFront(): Url | null {
	const id = frontWindow();
	if (!id) return null;
	const all = [...(deck.workspace.desktops[deck.workspace.desktop]?.windows ?? []), ...deck.workspace.everywhere];
	return all.find((window) => window.id === id && window.mode !== "minimized")?.url ?? null;
}

function now(): Desk {
	const canvas = canvasName(deck.workspace.desktop);
	const stage = front?.canvas === canvas && front.stage.alive() ? front.stage : null;
	const camera = stage?.engine.camera();
	return { canvas, camera: camera ? { x: camera.x, y: camera.y, zoom: camera.zoom } : null, selection: stage ? [...stage.selection()] : [], window: windowInFront() };
}

const said = (desk: Desk) => `${desk.canvas}\n${desk.camera ? `${desk.camera.x} ${desk.camera.y} ${desk.camera.zoom}` : ""}\n${desk.selection.join(" ")}\n${desk.window ?? ""}`;

const listeners = new Set<(desk: Desk) => void>();
let frame = 0;
let last = "";

function watch() {
	frame = requestAnimationFrame(watch);
	const desk = now();
	const words = said(desk);
	if (words === last) return;
	last = words;
	for (const listener of [...listeners]) listener(desk);
}

/** The desk for the bridges this page makes (BridgeDeps.desk). */
export const desk = {
	now,
	on(listener: (desk: Desk) => void): () => void {
		listeners.add(listener);
		if (listeners.size === 1) {
			last = said(now());
			frame = requestAnimationFrame(watch);
		}
		return () => {
			listeners.delete(listener);
			if (listeners.size === 0) cancelAnimationFrame(frame);
		};
	},
};
