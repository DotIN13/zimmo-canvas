// The desktops on the page, and which one is in front (spec 3.16, 4, C.7).
//
// Home's desktop is always there. A canvas's desktop is laid over it: started unseen when its tile
// covers half the view, following the twin of Home's camera, and faded in once it has drawn the
// view whole; left again, it fades out over Home and is kept a while. The rules are journey.ts;
// this file gives them the page: the stages as they become ready, each canvas's outline from the
// core (which Home's engine draws its tiles from, as coloured boxes), where each tile's window
// lies on Home, and one call per animation frame.

import { createEffect, createMemo, createSignal, For, onSettled } from "solid-js";
import type { Outline } from "../../api/gen/api.ts";
import { homeVisit, setHomeVisit, showDesktop } from "../core/actions.ts";
import { HOME, call, canvasName, canvasUrl, deck, desktopName, socket, titleOfCanvas } from "../core/deck.ts";
import { reducedMotion } from "../../look/motion.ts";
import type { StageHandle } from "../../stage/Stage.tsx";
import { Desktop } from "./Desktop.tsx";
import { createJourney, leastZoom, type JourneyStage, type Place } from "./journey.ts";

/** The greatest zoom on Home: far past the rule's own, so a tile can fill any screen and be gone into. */
const HOME_MOST_ZOOM = 256;

export function Journey() {
	const stages = new Map<string, StageHandle>();
	const faces = new Map<string, JourneyStage>();
	const outlines = new Map<string, Outline>();
	const places = new Map<string, Place>();
	// counted up whenever who is in front, unseen or asleep changed: what reads a role reads this first
	const [turn, setTurn] = createSignal(0);
	const [canvases, setCanvases] = createSignal<string[]>(desktopName() === HOME ? [] : [desktopName()]);
	const view = () => ({ width: window.innerWidth, height: window.innerHeight });

	const journey = createJourney({
		front: desktopName,
		show: showDesktop,
		stage: (name) => faces.get(name),
		places: () => places,
		window: (name) => outlines.get(name)?.window,
		view,
		remembered: (name) => deck.workspace.desktops[canvasUrl(name)]?.camera,
		reducedMotion,
		// zooming alone into a canvas and back out to Home is an experimental setting, off by default (3.13, C.7);
		// a press on a tile, open anything, a link and the way Home fly in and out either way
		crosses: () => deck.settings.experimental?.zoomCrossing === true,
		changed: () => {
			setTurn((count) => count + 1);
			// those still on the page keep their order, so the one laid over another stays over it
			const wanted = journey.canvases();
			const next = [...canvases().filter((name) => wanted.includes(name)), ...wanted.filter((name) => !canvases().includes(name))];
			if (next.length !== canvases().length || next.some((name, index) => name !== canvases()[index])) setCanvases(next);
		},
	});
	const role = (name: string) => (turn(), journey.role(name));
	const awake = (name: string) => (turn(), journey.awake(name, performance.now()));

	/** Where each tile's window lies on Home, asked of Home's engine: the same placement it paints the boxes with. */
	const findPlaces = () => {
		const home = stages.get(HOME);
		if (!home?.alive()) return;
		places.clear();
		for (const host of home.engine.hostInfo()) {
			if (host.kind !== "portal") continue;
			const place = home.engine.portalPlace(host.url);
			if (place) places.set(canvasName(host.url), place);
		}
	};
	/** A canvas must be able to zoom out until its window is small enough to be left. */
	const giveRange = (name: string) => {
		const [stage, outline] = [stages.get(name), outlines.get(name)];
		if (name !== HOME && stage?.alive() && outline) stage.engine.setZoomRange(leastZoom(outline.window, view()), null);
	};
	const takeOutline = (outline: Outline) => {
		outlines.set(outline.canvas, outline);
		const home = stages.get(HOME);
		if (home?.alive()) home.engine.setOutline(canvasUrl(outline.canvas), { window: outline.window, boxes: outline.boxes });
		giveRange(outline.canvas);
	};
	let asked = 0;
	const readOutlines = async () => {
		const mine = ++asked;
		const all = await call("home.outlines", {}).catch(() => undefined);
		if (!all || mine !== asked) return;
		for (const outline of all) takeOutline(outline);
		findPlaces();
	};

	const register = (name: string, handle: StageHandle | null) => {
		if (!handle) {
			stages.delete(name);
			faces.delete(name);
			return;
		}
		stages.set(name, handle);
		faces.set(name, { camera: () => handle.engine.camera(), setCamera: (camera) => handle.engine.setCamera(camera), whole: handle.whole });
		if (name === HOME) {
			handle.engine.setZoomRange(null, HOME_MOST_ZOOM);
			for (const outline of outlines.values()) handle.engine.setOutline(canvasUrl(outline.canvas), { window: outline.window, boxes: outline.boxes });
			findPlaces();
		} else giveRange(name);
	};

	onSettled(() => {
		void readOutlines();
		const stop = socket.on("outline.changed", (data) => { takeOutline(data as Outline); findPlaces(); });
		let raf = 0;
		let frames = 0;
		// asked for before any stage asks for its own, so the journey's step comes first in every frame
		const tick = (now: number) => {
			raf = requestAnimationFrame(tick);
			// a tile dragged to another place on Home moves its window with it
			if (++frames % 30 === 0 && desktopName() === HOME) findPlaces();
			journey.frame(now);
		};
		raf = requestAnimationFrame(tick);
		return () => { stop(); cancelAnimationFrame(raf); };
	});
	// a canvas made or removed changes what there is to draw tiles of
	const canvasCount = createMemo(() => deck.canvases.length);
	createEffect(canvasCount, () => void readOutlines());
	// open anything, a press on a tile or a link chose a canvas while Home is in front: the camera flies there and goes in (3.16 "Finding")
	createEffect(homeVisit, (name) => {
		if (!name) return;
		setHomeVisit(null);
		journey.flyInto(name, performance.now());
	});

	// the browser's tab is named after its canvas, so several are told apart
	createEffect(() => titleOfCanvas(desktopName()), (title) => void (document.title = `${title} | ZimmoCanvas`));

	const desktop = (name: string) => <Desktop canvas={name} role={role(name)} awake={awake(name)} follow={() => journey.follow(name)} onStage={(handle) => register(name, handle)} onHosts={() => { if (name === HOME) findPlaces(); }} />;
	return (
		<>
			{desktop(HOME)}
			{/* keyed by the canvas's name: another canvas is another stage, with its own engine */}
			<For each={canvases()}>{(name) => desktop(name)}</For>
		</>
	);
}
