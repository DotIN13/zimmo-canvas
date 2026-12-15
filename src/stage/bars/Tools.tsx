// The tools of edit mode and the zoom control (spec 3.2): the two bars every place a canvas is
// edited or looked at shows, on a machine and in Zimmo Cloud's page alike (C.9).

import { createSignal, For, Show } from "solid-js";
import { Circle, Focus, Frame, Hand, Link, Maximize, Minus, MousePointer2, MoveUpRight, PanelTop, Plus, Square, StickyNote, Type, Undo2 } from "lucide";
import type { IconNode } from "lucide";
import { Icon } from "../../look/Icon.tsx";
import type { Tool } from "../face.ts";
import type { StageHandle } from "../Stage.tsx";

/** The tools of edit mode, in the row's order (3.2). The two shapes share one place. */
const TOOLS: [Tool, IconNode, string, string][] = [
	["select", MousePointer2, "Select", "V"],
	["hand", Hand, "Hand", "H"],
	["frame", Frame, "Frame", "F"],
	["text", Type, "Text", "T"],
	["note", StickyNote, "Note", "N"],
	["rectangle", Square, "Shape", "R"],
	["arrow", MoveUpRight, "Arrow", "A"],
	["link", Link, "Link", "L"],
	["card", PanelTop, "Card", "K"],
];

/**
 * After a press with the pointer on a control of the canvas (a tool, the mode), the keys go back
 * to the canvas: a focused button would take the space bar that pans, and keep a ring it has no
 * use for. A press made with the keyboard keeps its place.
 */
const release = (event: MouseEvent) => {
	if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
};

/**
 * The tools of edit mode. The shape tool is one place for two shapes: pressing it again while it
 * is in hand swaps the rectangle for the ellipse, and the keys R and O still pick each directly.
 */
export function Tools(props: { tool: Tool; leaving?: boolean; onTool(tool: Tool): void; /** Left out where nothing can be put in from a file. */ onInsert?(): void; /** The tools a place has no use for: the card tool where there is no launcher to choose one. */ without?: Tool[] }) {
	const [shape, setShape] = createSignal<"rectangle" | "ellipse">("rectangle");
	const isShape = (tool: Tool) => tool === "rectangle" || tool === "ellipse";
	// what the keys picked is what the shape's place shows
	const shown = () => (isShape(props.tool) ? (props.tool as "rectangle" | "ellipse") : shape());
	const press = (tool: Tool) => {
		if (tool !== "rectangle") return props.onTool(tool);
		const next = isShape(props.tool) ? (shown() === "rectangle" ? "ellipse" : "rectangle") : shown();
		setShape(next);
		props.onTool(next);
	};
	return (
		<div class={["z-tools", { "z-leaving": props.leaving }]}>
			<div class="z-glass z-bar z-tool-row" role="toolbar" aria-label="Tools">
				<For each={TOOLS.filter(([tool]) => !props.without?.includes(tool))}>
					{([tool, icon, label, key]) => {
						const on = () => (tool === "rectangle" ? isShape(props.tool) : props.tool === tool);
						const title = () => (tool === "rectangle" ? (shown() === "rectangle" ? "Rectangle (R). Press again for an ellipse (O)" : "Ellipse (O). Press again for a rectangle (R)") : `${label} (${key})`);
						return (
							<button class={["z-icon-button z-tool", { "z-on": on() }]} data-tool={tool === "rectangle" ? "shape" : tool} title={title()} aria-label={title()} aria-pressed={on() ? "true" : "false"} onClick={(event) => { press(tool); release(event); }}>
								<Icon icon={tool === "rectangle" && shown() === "ellipse" ? Circle : icon} />
							</button>
						);
					}}
				</For>
				<Show when={props.onInsert}>
					<span class="z-tool-line" />
					<button class="z-icon-button z-tool" data-tool="insert" title="Insert a picture or a file" aria-label="Insert a picture or a file" onClick={() => props.onInsert!()}><Icon icon={Plus} /></button>
				</Show>
			</div>
		</div>
	);
}

export function Zoom(props: { stage: StageHandle; back?: (() => void) | undefined }) {
	const percent = () => `${Math.round(props.stage.camera().zoom * 100)}%`;
	return (
		<div class="z-glass z-bar z-zoom">
			<Show when={props.back}>{(back) => <button class="z-icon-button z-zoom-back" title="Back to where you were" onClick={back()}><Icon icon={Undo2} /></button>}</Show>
			<button class="z-icon-button" title="Zoom out" onClick={(event) => { props.stage.zoomBy(1 / 1.25); release(event); }}><Icon icon={Minus} /></button>
			<button class="z-zoom-level" title="Actual size (1)" onClick={(event) => { props.stage.command("zoom-100"); release(event); }}>{percent()}</button>
			<button class="z-icon-button" title="Zoom in" onClick={(event) => { props.stage.zoomBy(1.25); release(event); }}><Icon icon={Plus} /></button>
			<button class="z-icon-button" title="Zoom to fit (0)" onClick={(event) => { props.stage.command("zoom-fit"); release(event); }}><Icon icon={Maximize} /></button>
			<Show when={props.stage.selection().length > 0}>
				<button class="z-icon-button z-fade-in" title="Zoom to the selection (2)" onClick={(event) => { props.stage.command("zoom-selection"); release(event); }}><Icon icon={Focus} /></button>
			</Show>
		</div>
	);
}

