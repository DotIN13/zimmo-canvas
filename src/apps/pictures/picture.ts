// A picture to look at closely and to draw on: the wheel or two fingers zoom it where the pointer
// is, a drag moves it, a double press goes between the whole of it and its own size. While a copy
// is edited a drag draws instead: a pen, an arrow, a box, words, or the part to keep. What is drawn
// is held as shapes in the picture's own pixels until the copy is saved, so each can be undone.

import { Crop, MoveUpRight, Pencil, Square, Type, Undo2, type IconNode } from "lucide";
import { h, icon, morph } from "../shared/dom.ts";

export interface PictureView {
	element: HTMLElement;
	/** Its tools while a copy is drawn on. */
	tools: HTMLElement;
	/** Starts and leaves the drawing; left, what was drawn is given up. */
	edit(on: boolean): void;
	/** True when something is drawn that is not saved. */
	changed(): boolean;
	/** The picture with what is drawn on it, as a PNG. */
	bytes(): Promise<Blob>;
	/** How large it is, in words. */
	facts(): string;
}

type Tool = "pen" | "arrow" | "box" | "words" | "crop";
type Point = [number, number];
interface Shape {
	tool: Tool;
	color: string;
	points: Point[];
	words?: string;
}

const TOOLS: [Tool, string, IconNode][] = [["pen", "Pen", Pencil], ["arrow", "Arrow", MoveUpRight], ["box", "Box", Square], ["words", "Words", Type], ["crop", "Crop", Crop]];
const COLORS: [string, string][] = [["#e5484d", "Red"], ["#f5b53d", "Yellow"], ["#17a673", "Green"], ["#2563eb", "Blue"], ["#16181d", "Black"], ["#ffffff", "White"]];

export async function pictureView(address: string, signal: AbortSignal): Promise<PictureView> {
	const image = new Image();
	image.src = address;
	await image.decode();
	const [width, height] = [image.naturalWidth, image.naturalHeight];
	const canvas = h("canvas", { class: "v-canvas", role: "img", "aria-label": "The picture" });
	const element = h("div", { class: "v-stage", tabindex: 0 }, canvas);
	const tools = h("div", { class: "v-tools", role: "toolbar", "aria-label": "Drawing", hidden: true });
	const brush = canvas.getContext("2d")!;

	let editing = false;
	let tool: Tool = "pen";
	let color = COLORS[0]![0];
	let shapes: Shape[] = [];
	let drawing: Shape | null = null;
	/** The picture's top left corner on the stage, and its zoom; `fits` while it is shown whole. */
	let at = { x: 0, y: 0, zoom: 1 };
	let fits = true;
	/** A line as wide as it looks right on this picture, large or small. */
	const stroke = Math.max(2, Math.round(Math.max(width, height) / 260));

	const kept = (): [number, number, number, number] => {
		const crop = (drawing?.tool === "crop" ? drawing : undefined) ?? shapes.findLast((one) => one.tool === "crop");
		if (!crop || crop.points.length < 2) return [0, 0, width, height];
		const [[ax, ay], [bx, by]] = [crop.points[0]!, crop.points[1]!];
		const [x, y] = [Math.max(0, Math.min(ax, bx)), Math.max(0, Math.min(ay, by))];
		return [x, y, Math.max(1, Math.min(width, Math.max(ax, bx)) - x), Math.max(1, Math.min(height, Math.max(ay, by)) - y)].map(Math.round) as [number, number, number, number];
	};
	const drawShape = (on: CanvasRenderingContext2D, shape: Shape) => {
		const [first, last] = [shape.points[0]!, shape.points.at(-1)!];
		Object.assign(on, { strokeStyle: shape.color, fillStyle: shape.color, lineWidth: stroke, lineCap: "round", lineJoin: "round" });
		on.beginPath();
		if (shape.tool === "pen") {
			on.moveTo(...first);
			for (const point of shape.points) on.lineTo(...point);
			on.stroke();
		} else if (shape.tool === "box") on.strokeRect(Math.min(first[0], last[0]), Math.min(first[1], last[1]), Math.abs(last[0] - first[0]), Math.abs(last[1] - first[1]));
		else if (shape.tool === "arrow") {
			const angle = Math.atan2(last[1] - first[1], last[0] - first[0]);
			const head = stroke * 5;
			on.moveTo(...first);
			on.lineTo(...last);
			for (const side of [-1, 1]) {
				on.moveTo(...last);
				on.lineTo(last[0] - head * Math.cos(angle + side * 0.5), last[1] - head * Math.sin(angle + side * 0.5));
			}
			on.stroke();
		} else if (shape.tool === "words" && shape.words) {
			on.font = `600 ${stroke * 8}px ui-sans-serif, system-ui, sans-serif`;
			on.textBaseline = "top";
			on.fillText(shape.words, ...first);
		}
	};

	const draw = () => {
		const density = window.devicePixelRatio || 1;
		const [wide, tall] = [element.clientWidth, element.clientHeight];
		if (!wide || !tall) return;
		if (canvas.width !== Math.round(wide * density) || canvas.height !== Math.round(tall * density)) Object.assign(canvas, { width: Math.round(wide * density), height: Math.round(tall * density) });
		if (fits) {
			const zoom = Math.min((wide - 32) / width, (tall - 32) / height, 1);
			at = { zoom, x: (wide - width * zoom) / 2, y: (tall - height * zoom) / 2 };
		}
		brush.setTransform(1, 0, 0, 1, 0, 0);
		brush.clearRect(0, 0, canvas.width, canvas.height);
		brush.setTransform(at.zoom * density, 0, 0, at.zoom * density, at.x * density, at.y * density);
		brush.imageSmoothingEnabled = at.zoom < 3;
		brush.imageSmoothingQuality = "high";
		brush.drawImage(image, 0, 0);
		for (const shape of drawing ? [...shapes, drawing] : shapes) drawShape(brush, shape);
		const [x, y, w, tallKept] = kept();
		if (w < width || tallKept < height) {
			// what the crop leaves out is dimmed
			brush.fillStyle = "rgb(18 20 25 / 0.62)";
			brush.beginPath();
			brush.rect(0, 0, width, height);
			brush.rect(x, y, w, tallKept);
			brush.fill("evenodd");
		}
	};
	const drawTools = () =>
		morph(
			tools,
			TOOLS.map(([one, name, drawn]) => h("button", { class: "z-icon-button", type: "button", title: name, "aria-label": name, "aria-pressed": String(tool === one), onclick: () => ((tool = one), drawTools()) }, icon(drawn, 16))),
			h("span", { class: "v-gap" }),
			COLORS.map(([value, name]) => h("button", { class: "v-color", type: "button", title: name, "aria-label": name, "aria-pressed": String(color === value), style: `--v-color:${value}`, onclick: () => ((color = value), drawTools()) })),
			h("span", { class: "v-gap" }),
			h("button", { class: "z-icon-button", type: "button", title: "Undo", "aria-label": "Undo", disabled: !shapes.length, onclick: undo }, icon(Undo2, 16)),
		);
	const undo = () => {
		shapes = shapes.slice(0, -1);
		drawTools();
		draw();
	};

	const place = (event: { clientX: number; clientY: number }): Point => {
		const box = element.getBoundingClientRect();
		return [event.clientX - box.left, event.clientY - box.top];
	};
	const inPicture = ([x, y]: Point): Point => [(x - at.x) / at.zoom, (y - at.y) / at.zoom];
	const zoomAt = ([x, y]: Point, zoom: number) => {
		const next = Math.min(24, Math.max(Math.min(0.05, at.zoom), zoom));
		at = { zoom: next, x: x - ((x - at.x) / at.zoom) * next, y: y - ((y - at.y) / at.zoom) * next };
		fits = false;
		draw();
	};

	/** Asks for words where they go. */
	const askWords = (point: Point) => {
		const field = h("input", { class: "v-words", "aria-label": "Words", style: `left:${point[0]}px;top:${point[1]}px;color:${color};font-size:${Math.max(12, stroke * 8 * at.zoom)}px` });
		let over = false;
		const done = (keep: boolean) => {
			if (over) return;
			over = true;
			if (keep && field.value.trim()) shapes = [...shapes, { tool: "words", color, points: [inPicture(point)], words: field.value.trim() }];
			field.remove();
			drawTools();
			draw();
		};
		field.addEventListener("keydown", (event) => {
			event.stopPropagation();
			if (event.key === "Enter") done(true);
			if (event.key === "Escape") done(false);
		});
		field.addEventListener("blur", () => done(true));
		element.append(field);
		setTimeout(() => field.focus());
	};

	// ---- the pointer: one finger or the mouse draws or moves, two zoom
	const down = new Map<number, Point>();
	canvas.addEventListener("pointerdown", (event) => {
		if (event.button !== 0 && event.button !== 1) return;
		canvas.setPointerCapture(event.pointerId);
		down.set(event.pointerId, place(event));
		if (down.size > 1) {
			drawing = null;
			return draw();
		}
		if (!editing || event.button === 1) return;
		if (tool === "words") {
			event.preventDefault();
			down.delete(event.pointerId);
			return askWords(place(event));
		}
		drawing = { tool, color, points: [inPicture(place(event))] };
	});
	canvas.addEventListener("pointermove", (event) => {
		const was = down.get(event.pointerId);
		if (!was) return;
		const now = place(event);
		if (down.size === 2) {
			const other = [...down.entries()].find(([id]) => id !== event.pointerId)![1];
			const [before, after] = [Math.hypot(was[0] - other[0], was[1] - other[1]), Math.hypot(now[0] - other[0], now[1] - other[1])];
			at = { ...at, x: at.x + (now[0] - was[0]) / 2, y: at.y + (now[1] - was[1]) / 2 };
			zoomAt([(now[0] + other[0]) / 2, (now[1] + other[1]) / 2], at.zoom * (after / Math.max(1, before)));
		} else if (drawing) {
			const point = inPicture(now);
			if (drawing.tool === "pen") drawing.points.push(point);
			else drawing.points[1] = point;
			draw();
		} else {
			at = { ...at, x: at.x + now[0] - was[0], y: at.y + now[1] - was[1] };
			fits = false;
			draw();
		}
		down.set(event.pointerId, now);
	});
	const up = (event: PointerEvent) => {
		down.delete(event.pointerId);
		if (!drawing) return;
		// a press that went nowhere draws nothing
		if (drawing.points.length > 1) shapes = [...(drawing.tool === "crop" ? shapes.filter((one) => one.tool !== "crop") : shapes), drawing];
		drawing = null;
		drawTools();
		draw();
	};
	canvas.addEventListener("pointerup", up);
	canvas.addEventListener("pointercancel", up);
	canvas.addEventListener("dblclick", (event) => {
		if (editing) return;
		if (!fits) {
			fits = true;
			draw();
		} else zoomAt(place(event), at.zoom < 1 ? 1 : 2);
	});
	element.addEventListener(
		"wheel",
		(event) => {
			event.preventDefault();
			// a pinch comes as a wheel with Control held; a mouse's own wheel, which goes by steps, zooms too
			if (event.ctrlKey || event.metaKey || (event.deltaX === 0 && Math.abs(event.deltaY) >= 100)) return zoomAt(place(event), at.zoom * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
			at = { ...at, x: at.x - event.deltaX, y: at.y - event.deltaY };
			fits = false;
			draw();
		},
		{ passive: false },
	);
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.target instanceof HTMLInputElement) return;
			const middle: Point = [element.clientWidth / 2, element.clientHeight / 2];
			if (editing && (event.metaKey || event.ctrlKey) && event.key === "z") undo();
			else if (event.metaKey || event.ctrlKey) return;
			else if (event.key === "+" || event.key === "=") zoomAt(middle, at.zoom * 1.25);
			else if (event.key === "-") zoomAt(middle, at.zoom / 1.25);
			else if (event.key === "0") ((fits = true), draw());
			else if (event.key === "1") zoomAt(middle, 1);
			else return;
			event.preventDefault();
		},
		{ signal },
	);
	const sized = new ResizeObserver(draw);
	sized.observe(element);
	signal.addEventListener("abort", () => sized.disconnect());

	return {
		element,
		tools,
		facts: () => `${width} by ${height}`,
		edit(on) {
			editing = on;
			element.toggleAttribute("data-editing", on);
			tools.hidden = !on;
			if (!on) shapes = [];
			drawTools();
			draw();
		},
		changed: () => shapes.length > 0,
		async bytes() {
			const [x, y, w, tallKept] = kept();
			const whole = h("canvas", { width: w, height: tallKept });
			const on = whole.getContext("2d")!;
			on.translate(-x, -y);
			on.drawImage(image, 0, 0);
			for (const shape of shapes) drawShape(on, shape);
			return new Promise((resolve, reject) => whole.toBlob((made) => (made ? resolve(made) : reject(new Error("The picture is too large to save."))), "image/png"));
		},
	};
}
