// What floats over every desktop (spec 3.1, 3.2): the desktop's name, browse or edit, open
// anything, light and dark, the person's menu; in edit mode the tools; the zoom; and what went
// wrong lately. Every part of the top row is one height (--z-bar) with controls of one size
// inside (--z-control), so the row reads as a line.

import { createSignal, For, onSettled, Show } from "solid-js";
import { ChevronDown, Circle, Focus, Frame, GitFork, Hand, History, House, LayoutGrid, Link, Maximize, Minus, Moon, MousePointer2, MousePointerClick, MoveUpRight, PanelTop, PenLine, Plus, Search, Settings, Share2, Square, StickyNote, Sun, TextCursorInput, Trash2, Type, Undo2, UserPlus, Users, WifiOff, X } from "lucide";
import type { IconNode } from "lucide";
import { Face } from "../agents/Face.tsx";
import type { Mode, Tool } from "../stage/face.ts";
import type { StageHandle } from "../stage/Stage.tsx";
import { goHome, newCanvas, openApp, overlay, renameCanvas, renaming, setOverlay, setRenaming, toggleTheme, trashCanvas } from "../core/actions.ts";
import { HOME, agentById, deck, dismissNotice, socket, titleOfCanvas, wasOwnChange } from "../core/deck.ts";
import { focusWhenShown } from "../core/focus.ts";
import { Icon } from "../core/Icon.tsx";
import { Kbd } from "../core/Kbd.tsx";
import { lingering } from "../core/motion.ts";
import { phone } from "../device/device.ts";
import { NotificationBell } from "./Notifications.tsx";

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

/** Who changed the canvas a moment ago, when it was not this page: an agent, a file edit, another device. */
interface ChangedBy {
	words: string;
	agent?: string;
}


export function TopBar(props: { canvas: string; mode: Mode; onMode(mode: Mode): void }) {
	const home = () => props.canvas === HOME;
	/** Gives the canvas the title typed; its name and every URL stay (canvas.rename). */
	const rename = (title: string) => {
		if (renaming() === props.canvas) setRenaming(null);
		renameCanvas(props.canvas, title);
	};
	// a canvas an agent is changing shows that agent's colour (3.1)
	const worker = () => {
		const mark = Object.values(deck.marks).find((one) => one.canvas === props.canvas);
		return mark ? agentById(decodeURIComponent(mark.agent.replace(/^#agent\//, ""))) : undefined;
	};
	// someone else's change to the canvas in front is said beside its name for a moment (3.2)
	const [changed, setChanged] = createSignal<ChangedBy | null>(null);
	onSettled(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stop = socket.on("canvas.changed", (data) => {
			const { canvas, caller } = data as { canvas: string; caller?: { kind?: string; id?: string } };
			if (canvas !== props.canvas || !caller) return;
			if (caller.kind === "person" && wasOwnChange(canvas)) return;
			const agent = caller.kind === "agent" ? agentById(caller.id ?? "") : undefined;
			const words = caller.kind === "agent" ? `${agent?.name ?? "An agent"} changed this` : caller.kind === "person" ? "Changed on another screen" : caller.kind === "file" ? "Changed by a file edit" : caller.kind === "card" || caller.kind === "app" ? `Changed by ${caller.id ?? "a card"}` : "Changed elsewhere";
			setChanged({ words, ...(agent ? { agent: agent.id } : {}) });
			clearTimeout(timer);
			timer = setTimeout(() => setChanged(null), 4000);
		});
		return () => { stop(); clearTimeout(timer); };
	});
	const saidChange = lingering(changed, 180);
	const menu = lingering(() => overlay()?.kind === "menu");
	return (
		<div class={["z-top", { "z-top-edit": props.mode === "edit" }]}>
			<Show
				when={renaming() === props.canvas && !home()}
				fallback={
					<button class="z-glass z-bar z-desktop-name" title={home() ? "Home: every canvas" : "Back to Home"} onClick={goHome}>
						<Icon icon={home() ? House : LayoutGrid} size={16} class="z-muted" />
						<span class="z-pill-title">{titleOfCanvas(props.canvas)}</span>
						<Show when={worker()}>{(agent) => <span class="z-dot z-dot-live" style={{ background: agent().face?.color ?? "var(--z-accent)" }} title={`${agent().name} is changing this canvas`} />}</Show>
						<Show when={!home()}><Icon icon={ChevronDown} size={14} class="z-faint" /></Show>
					</button>
				}
			>
				<span class="z-glass z-bar z-desktop-name z-renaming">
					<Icon icon={LayoutGrid} size={16} class="z-muted" />
					<input aria-label="This canvas's title" ref={(element) => { element.value = titleOfCanvas(props.canvas); focusWhenShown(element); }} onKeyDown={(event) => { if (event.key === "Enter") rename(event.currentTarget.value); else if (event.key === "Escape") setRenaming(null); event.stopPropagation(); }} onBlur={(event) => { if (renaming() === props.canvas) rename(event.currentTarget.value); }} spellcheck={false} />
				</span>
			</Show>
			<Show when={saidChange.value()}>
				{(by) => (
					<span class={["z-glass z-bar z-changed-by", { "z-leaving": saidChange.leaving() }]} role="status">
						<Show when={by().agent}>{(id) => <Face agent={agentById(id())} size={20} />}</Show>
						{by().words}
					</span>
				)}
			</Show>
			<Show when={!deck.online && deck.ready}>
				<span class="z-glass z-bar z-offline"><Icon icon={WifiOff} size={16} /> Reconnecting</span>
			</Show>
			<span class="z-space" />
			<Show
				when={!phone()}
				fallback={
					<div class="z-glass z-bar z-pair">
						<button class={["z-icon-button", { "z-on": props.mode === "edit" }]} aria-pressed={props.mode === "edit" ? "true" : "false"} title={props.mode === "edit" ? "Back to browsing" : "Edit this canvas"} onClick={(event) => { props.onMode(props.mode === "edit" ? "browse" : "edit"); release(event); }}><Icon icon={PenLine} /></button>
						<button class="z-icon-button z-open-anything" title="Open anything" onClick={() => setOverlay({ kind: "launcher" })}><Icon icon={Search} /></button>
						<NotificationBell />
					</div>
				}
			>
				<div class="z-glass z-bar z-mode z-seg" role="group" aria-label="Browse or edit" data-mode={props.mode}>
					<button class={{ "z-seg-on": props.mode === "browse" }} aria-pressed={props.mode === "browse" ? "true" : "false"} onClick={(event) => { props.onMode("browse"); release(event); }} title="Browse: the canvas reads like a page (Escape)"><Icon icon={MousePointerClick} size={14} /><span>Browse</span></button>
					<button class={{ "z-seg-on z-seg-accent": props.mode === "edit" }} aria-pressed={props.mode === "edit" ? "true" : "false"} onClick={(event) => { props.onMode("edit"); release(event); }} title="Edit: select, move and draw (E)"><Icon icon={PenLine} size={14} /><span>Edit</span></button>
					{/* the thumb slides under the half in use; it comes last so the two halves stay the first and second */}
					<span class="z-mode-thumb" />
				</div>
				<button class="z-glass z-bar z-open-anything" onClick={() => setOverlay({ kind: "launcher" })} title="Open anything (⌘K)">
					<Icon icon={Search} /><span class="z-words">Open anything</span><Kbd keys="⌘K" />
				</button>
				<div class="z-glass z-bar z-pair">
					<NotificationBell />
					<button class="z-icon-button" onClick={toggleTheme} title={deck.theme === "dark" ? "Switch to light" : "Switch to dark"}><Icon icon={deck.theme === "dark" ? Moon : Sun} /></button>
					<button class={["z-icon-button z-person", { "z-person-open": overlay()?.kind === "menu" }]} onClick={() => setOverlay(overlay()?.kind === "menu" ? null : { kind: "menu" })} title="Your menu" aria-haspopup="menu"><span class="z-person-face">{(deck.person || "You").trim().charAt(0).toUpperCase()}</span></button>
				</div>
			</Show>
			<Show when={menu.value()}>
				<PersonMenu canvas={props.canvas} leaving={menu.leaving()} />
			</Show>
		</div>
	);
}

/** The person's menu (3.1): agents and accounts, history, settings. */
function PersonMenu(props: { canvas: string; leaving: boolean }) {
	const close = () => setOverlay(null);
	const item = (icon: IconNode, label: string, run: () => void) => (
		<button class="z-menu-item" role="menuitem" onClick={() => { close(); run(); }}><Icon icon={icon} class="z-muted" /> {label}</button>
	);
	onSettled(() => {
		// only while the menu is what is open: as it leaves, a sheet opened from it is not its to close
		const away = (event: PointerEvent) => { if (overlay()?.kind === "menu" && !(event.target as Element).closest(".z-menu, .z-pair")) close(); };
		window.addEventListener("pointerdown", away, true);
		return () => window.removeEventListener("pointerdown", away, true);
	});
	return (
		<div class={["z-glass z-menu z-pop z-person-menu", { "z-leaving": props.leaving }]} role="menu">
			<div class="z-menu-head">{deck.person || "You"}<span class="z-muted">{deck.settings.deck.name}</span></div>
			{item(Users, "Agents and accounts", () => void openApp("agents"))}
			{item(UserPlus, "New agent", () => void openApp("agents", { view: "new" }))}
			{item(Settings, "Settings", () => void openApp("settings"))}
			<div class="z-menu-line" />
			<Show when={props.canvas !== HOME}>{item(Share2, "Share this canvas", () => setOverlay({ kind: "share", canvas: props.canvas }))}</Show>
			{item(GitFork, "Open a shared canvas", () => setOverlay({ kind: "fork" }))}
			<Show when={props.canvas !== HOME}>{item(TextCursorInput, "Rename this canvas", () => setRenaming(props.canvas))}</Show>
			<Show when={props.canvas !== HOME}>{item(Trash2, "Move this canvas to the trash", () => void trashCanvas(props.canvas))}</Show>
			{item(History, "History of this canvas", () => void openApp("history", { subject: `#canvas/${props.canvas}` }))}
			{item(Plus, "New canvas", () => void newCanvas())}
		</div>
	);
}

/**
 * The tools of edit mode. The shape tool is one place for two shapes: pressing it again while it
 * is in hand swaps the rectangle for the ellipse, and the keys R and O still pick each directly.
 */
export function Tools(props: { tool: Tool; leaving?: boolean; onTool(tool: Tool): void; onInsert(): void }) {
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
				<For each={TOOLS}>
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
				<span class="z-tool-line" />
				<button class="z-icon-button z-tool" data-tool="insert" title="Insert a picture or a file" aria-label="Insert a picture or a file" onClick={props.onInsert}><Icon icon={Plus} /></button>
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

/** What went wrong lately, where the person will see it. A press takes one away. */
export function Notices() {
	return (
		<div class="z-notices" role="status">
			<For each={deck.notices}>
				{(one) => (
					<div class={["z-glass z-notice", { "z-notice-error": one.kind === "error", "z-leaving": one.leaving }]}>
						<span>{one.text}</span>
						<Show when={one.action}>{(action) => <button class="z-notice-action" onClick={() => { action().run(); dismissNotice(one.id); }}>{action().label}</button>}</Show>
						<button class="z-chip-x" title="Dismiss" onClick={() => dismissNotice(one.id)}><Icon icon={X} size={12} /></button>
					</div>
				)}
			</For>
		</div>
	);
}
