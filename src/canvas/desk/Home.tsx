// What Home shows over its canvas (spec 3.16). The engine draws the groups and the tiles; this
// layer adds what only the deck knows, placed from the camera each frame it moves: by each group
// how many canvases it holds, when work last happened there and the faces of agents at work in
// it; on each tile the agents working in that canvas, and a pin; the links between canvases, drawn
// from tile to tile with their count; a place to make a canvas at the end of each group; and on
// the shelf the cards and apps placed on no canvas. Double pressing empty space makes a canvas
// there. A group sorts by recent or by name, with pinned canvases first. Each tile has a menu (its
// ⋯ button while hovered, or a secondary press on it): open, rename in place, move to the trash.

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ArrowDownUp, Ellipsis, LogIn, SquareArrowOutUpRight, PanelTop, Pin, Plus, TextCursorInput, Trash2 } from "lucide";
import { Face } from "../agents/Face.tsx";
import { newCanvas, openInNewTab, openUrl, openWindow, renameCanvas, trashCanvas } from "../core/actions.ts";
import { AppIcon } from "../core/AppIcon.tsx";
import { agentById, attempt, call, canvasName, deck, socket, type Agent } from "../core/deck.ts";
import { focusWhenShown } from "../../look/focus.ts";
import { Icon } from "../../look/Icon.tsx";
import type { Mode } from "../../stage/face.ts";
import type { StageHandle } from "../../stage/Stage.tsx";

/** A canvas's tile, in Home's own units from Home's corner. */
interface Tile {
	id: string;
	canvas: string;
	x: number;
	y: number;
	width: number;
	height: number;
	pinned: boolean;
}

interface Group {
	id: string;
	name: string;
	x: number;
	y: number;
	width: number;
	height: number;
	tiles: Tile[];
}

/** Links between two canvases, whichever way they point. */
interface Tie {
	a: string;
	b: string;
	count: number;
}

/** A pen item as home.read answers it: only the fields read here. */
type Pen = Record<string, unknown>;

const number = (value: unknown, otherwise = 0) => (typeof value === "number" ? value : otherwise);

/** Home's layout as groups of tiles (B.3): a group is a frame, a tile a card item that points at a canvas. */
function groupsOf(home: Pen): Group[] {
	const frames = (home.children as Pen[] | undefined) ?? [];
	return frames.filter((frame) => frame.type === "frame").map((frame) => {
		const [x, y] = [number(frame.x), number(frame.y)];
		const tiles = ((frame.children as Pen[] | undefined) ?? []).filter((child) => typeof child.url === "string" && String(child.url).startsWith("#canvas/")).map((child): Tile => ({ id: String(child.id), canvas: canvasName(String(child.url)), x: x + number(child.x), y: y + number(child.y), width: number(child.width, 300), height: number(child.height, 190), pinned: (child.metadata as { pinned?: boolean } | undefined)?.pinned === true }));
		return { id: String(frame.id), name: String(frame.name ?? frame.id), x, y, width: number(frame.width, 1400), height: number(frame.height, 520), tiles };
	});
}

/**
 * How wide the engine writes a group's name over its corner (docs/ENGINE.md: small, the same size
 * on the screen at any zoom), so the rest of that line can start after it.
 */
let measure: CanvasRenderingContext2D | null | undefined;
function nameWidth(name: string): number {
	measure ??= document.createElement("canvas").getContext("2d");
	if (!measure) return name.length * 7;
	measure.font = "13px Inter, sans-serif";
	return Math.ceil(measure.measureText(name).width);
}

/** When something happened, in a few words. */
function ago(time: number | undefined): string {
	if (!time) return "";
	const minutes = Math.round((Date.now() - time) / 60000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
	return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function HomeLayer(props: { stage: StageHandle; mode: Mode }) {
	let layer!: HTMLDivElement;
	const [groups, setGroups] = createSignal<Group[]>([]);
	const [ties, setTies] = createSignal<Tie[]>([]);
	const [sorting, setSorting] = createSignal<string | null>(null);
	const [hovered, setHovered] = createSignal<string | null>(null);
	/** The tile whose menu is open, and where on the screen it opens. */
	const [menu, setMenu] = createSignal<{ tile: string; canvas: string; left: number; top: number } | null>(null);
	/** The tile whose title is being typed over in place. */
	const [naming, setNaming] = createSignal<string | null>(null);

	let asked = 0;
	const read = async () => {
		const mine = ++asked;
		const home = await call("home.read", {}).catch(() => undefined);
		if (!home || mine !== asked || !props.stage.alive()) return;
		const now = groupsOf(home as unknown as Pen);
		setGroups(now);
		// which canvases link to which: what points at each canvas, counted by the canvas it comes from
		const counts = new Map<string, number>();
		await Promise.all(now.flatMap((group) => group.tiles).map(async (tile) => {
			const links = await call("link.incoming", { url: `#canvas/${tile.canvas}` }).catch(() => []);
			for (const link of links) {
				const source = decodeURIComponent(/^#item\/([^/]+)\//.exec(link.item)?.[1] ?? "");
				if (link.show === "placed" || !source || source === "home" || source === tile.canvas) continue;
				const key = [source, tile.canvas].sort().join("\n");
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
		}));
		if (mine !== asked) return;
		setTies([...counts].map(([key, count]) => ({ a: key.split("\n")[0]!, b: key.split("\n")[1]!, count })));
	};
	onSettled(() => {
		void read();
		let soon: ReturnType<typeof setTimeout> | undefined;
		const later = () => { clearTimeout(soon); soon = setTimeout(() => void read(), 250); };
		const stops = [
			socket.on("deck.changed", (data) => { if (["home", "canvases"].includes(String((data as { what?: string }).what))) later(); }),
			socket.on("canvas.changed", later),
		];
		// double pressing empty space makes a canvas there, in the group under the pointer (3.16)
		const stage = layer.parentElement?.querySelector<HTMLElement>(".z-stage");
		const make = (event: MouseEvent) => {
			if (props.mode !== "browse" || event.target instanceof Element && event.target.closest(".zimmo-host")) return;
			const camera = props.stage.camera();
			const box = stage!.getBoundingClientRect();
			const [x, y] = [camera.x + (event.clientX - box.left) / camera.zoom, camera.y + (event.clientY - box.top) / camera.zoom];
			const inside = (one: { x: number; y: number; width: number; height: number }) => x >= one.x && x <= one.x + one.width && y >= one.y && y <= one.y + one.height;
			if (groups().some((group) => group.tiles.some(inside))) return;
			const group = groups().find(inside);
			void newCanvas("Untitled canvas", group && group.name !== "Shelf" ? group.name : undefined);
		};
		// the tile under the pointer shows its pin
		const hover = (event: PointerEvent) => {
			const camera = props.stage.camera();
			const box = stage!.getBoundingClientRect();
			const [x, y] = [camera.x + (event.clientX - box.left) / camera.zoom, camera.y + (event.clientY - box.top) / camera.zoom];
			const over = groups().flatMap((group) => group.tiles).find((tile) => x >= tile.x && x <= tile.x + tile.width && y >= tile.y && y <= tile.y + tile.height);
			setHovered(over?.id ?? null);
		};
		const away = (event: PointerEvent) => {
			if (sorting() && !(event.target as Element).closest?.(".z-home-sort")) setSorting(null);
			if (menu() && !(event.target as Element).closest?.(".z-home-tile-menu, .z-home-more")) setMenu(null);
		};
		// a secondary press on a tile opens its menu where the pointer is
		const secondary = (event: MouseEvent) => {
			if (props.mode !== "browse") return;
			const camera = props.stage.camera();
			const box = stage!.getBoundingClientRect();
			const [x, y] = [camera.x + (event.clientX - box.left) / camera.zoom, camera.y + (event.clientY - box.top) / camera.zoom];
			const over = groups().flatMap((group) => group.tiles).find((tile) => x >= tile.x && x <= tile.x + tile.width && y >= tile.y && y <= tile.y + tile.height);
			if (!over) return;
			event.preventDefault();
			event.stopPropagation();
			const own = layer.getBoundingClientRect();
			setMenu({ tile: over.id, canvas: over.canvas, left: event.clientX - own.left, top: event.clientY - own.top });
		};
		stage?.addEventListener("contextmenu", secondary, true);
		stage?.addEventListener("dblclick", make);
		layer.parentElement?.addEventListener("pointermove", hover);
		window.addEventListener("pointerdown", away, true);
		return () => {
			clearTimeout(soon);
			stops.forEach((stop) => stop());
			stage?.removeEventListener("dblclick", make);
			stage?.removeEventListener("contextmenu", secondary, true);
			layer.parentElement?.removeEventListener("pointermove", hover);
			window.removeEventListener("pointerdown", away, true);
		};
	});

	// ---- from Home's units to the screen
	const zoom = () => props.stage.camera().zoom;
	const sx = (x: number) => (x - props.stage.camera().x) * zoom();
	const sy = (y: number) => (y - props.stage.camera().y) * zoom();
	const canvasOf = (name: string) => deck.canvases.find((canvas) => canvas.name === name);
	/** The agents with a mark on a canvas now: the ones at work in it (E.5). */
	const working = (canvas: string): Agent[] => Object.values(deck.marks).filter((mark) => mark.canvas === canvas).map((mark) => agentById(decodeURIComponent(mark.agent.replace(/^#agent\//, "")))).filter((agent): agent is Agent => agent !== undefined);
	const tileOf = createMemo(() => new Map(groups().flatMap((group) => group.tiles).map((tile) => [tile.canvas, tile])));

	/** A group's words: how many canvases, and when work last happened in it. */
	const said = (group: Group) => {
		if (group.name === "Shelf") return "Cards and apps on no canvas yet";
		const count = group.tiles.length;
		const last = Math.max(0, ...group.tiles.map((tile) => canvasOf(tile.canvas)?.changed ?? 0));
		return `${count === 0 ? "No canvases yet" : count === 1 ? "1 canvas" : `${count} canvases`}${count > 0 && last ? `, changed ${ago(last)}` : ""}`;
	};

	/**
	 * Moves tiles to new places in their group, and marks pins: shown here at once, so the next press
	 * is about the tiles as they now lie, and told to the core.
	 */
	const change = (group: Group, changes: Map<string, { x?: number; y?: number; pinned?: boolean }>) => {
		setGroups((all) => all.map((one) => (one.id !== group.id ? one : { ...one, tiles: one.tiles.map((tile) => { const to = changes.get(tile.id); return to ? { ...tile, ...(to.x !== undefined ? { x: group.x + to.x } : {}), ...(to.y !== undefined ? { y: group.y + to.y } : {}), ...(to.pinned !== undefined ? { pinned: to.pinned } : {}) } : tile; }) })));
		for (const [id, to] of changes) {
			const set = { ...(to.x !== undefined ? { x: to.x } : {}), ...(to.y !== undefined ? { y: to.y } : {}), ...(to.pinned !== undefined ? { metadata: to.pinned ? { type: "zimmo.tile", pinned: true } : null } : {}) };
			void attempt(call("home.update", { item: id, set }));
		}
	};
	/** Sorts a group's tiles into the places its tiles already hold: pinned ones first, then by the order asked for. */
	const sort = (group: Group, order: "recent" | "name") => {
		setSorting(null);
		const places = [...group.tiles].sort((a, b) => a.y - b.y || a.x - b.x).map((tile) => ({ x: tile.x - group.x, y: tile.y - group.y }));
		const sorted = [...group.tiles].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (order === "name" ? (canvasOf(a.canvas)?.title ?? a.canvas).localeCompare(canvasOf(b.canvas)?.title ?? b.canvas) : (canvasOf(b.canvas)?.changed ?? 0) - (canvasOf(a.canvas)?.changed ?? 0)));
		const changes = new Map<string, { x: number; y: number }>();
		for (const [slot, tile] of sorted.entries()) {
			const place = places[slot]!;
			if (tile.x - group.x !== place.x || tile.y - group.y !== place.y) changes.set(tile.id, place);
		}
		change(group, changes);
	};
	/** Pins a canvas to the top of its group, or lets it go: a pinned tile changes places with the group's first. */
	const pin = (group: Group, tile: Tile) => {
		const pinned = !tile.pinned;
		const changes = new Map<string, { x?: number; y?: number; pinned?: boolean }>([[tile.id, { pinned }]]);
		const first = [...group.tiles].sort((a, b) => a.y - b.y || a.x - b.x)[0];
		if (pinned && first && first.id !== tile.id) {
			changes.set(tile.id, { pinned, x: first.x - group.x, y: first.y - group.y });
			changes.set(first.id, { x: tile.x - group.x, y: tile.y - group.y });
		}
		change(group, changes);
	};
	/** Where a new tile would go in a group: after its last one, on the next row when the row is full. */
	const nextPlace = (group: Group) => {
		const last = [...group.tiles].sort((a, b) => a.y - b.y || a.x - b.x).at(-1);
		if (!last) return { x: group.x + 40, y: group.y + 60, width: 300, height: 190 };
		const gap = 40;
		const fits = last.x + last.width + gap + last.width <= group.x + group.width - gap / 2;
		return fits ? { x: last.x + last.width + gap, y: last.y, width: last.width, height: last.height } : { x: group.x + 40, y: last.y + last.height + gap, width: last.width, height: last.height };
	};
	/** What sits on the shelf: cards placed on no canvas, and the person's own apps. */
	const shelved = () => [...deck.cards.filter((card) => (card.placements ?? 0) === 0).map((card) => ({ url: card.url, title: card.title, app: undefined })), ...deck.apps.filter((app) => !app.builtin).map((app) => ({ url: `#app/${app.name}`, title: app.title, app }))];

	return (
		<div class="z-home-layer" ref={layer}>
			<Show when={menu()}>
				{(open) => (
					<div class="z-glass z-menu z-pop z-home-tile-menu" role="menu" style={{ left: `${open().left}px`, top: `${open().top}px` }}>
						<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(null); void openUrl(`#canvas/${open().canvas}`); }}><Icon icon={LogIn} class="z-muted" /> Open</button>
						<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(null); openInNewTab(open().canvas); }}><Icon icon={SquareArrowOutUpRight} class="z-muted" /> Open in a new browser tab</button>
						<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(null); setNaming(open().tile); }}><Icon icon={TextCursorInput} class="z-muted" /> Rename</button>
						<button class="z-menu-item" role="menuitem" onClick={() => { setMenu(null); void trashCanvas(open().canvas); }}><Icon icon={Trash2} class="z-muted" /> Move to the trash</button>
					</div>
				)}
			</Show>
			<svg class="z-home-ties" aria-hidden="true">
				<For each={ties()}>
					{(tie) => {
						const path = () => {
							const [a, b] = [tileOf().get(tie.a), tileOf().get(tie.b)];
							if (!a || !b) return "";
							const [ax, ay, bx, by] = [sx(a.x + a.width / 2), sy(a.y + a.height), sx(b.x + b.width / 2), sy(b.y + b.height)];
							const dip = Math.max(28, Math.abs(bx - ax) * 0.12) + Math.abs(by - ay) * 0.2;
							return `M${ax} ${ay} C${ax} ${Math.max(ay, by) + dip} ${bx} ${Math.max(ay, by) + dip} ${bx} ${by}`;
						};
						return <path d={path()} />;
					}}
				</For>
			</svg>
			<For each={ties()}>
				{(tie) => {
					const at = () => {
						const [a, b] = [tileOf().get(tie.a), tileOf().get(tie.b)];
						if (!a || !b) return null;
						const [ax, ay, bx, by] = [sx(a.x + a.width / 2), sy(a.y + a.height), sx(b.x + b.width / 2), sy(b.y + b.height)];
						const dip = Math.max(28, Math.abs(bx - ax) * 0.12) + Math.abs(by - ay) * 0.2;
						// the middle of the curve: three quarters of the way down to its lowest reach
						return { left: (ax + bx) / 2, top: (ay + by) / 8 + (Math.max(ay, by) + dip) * 0.75 };
					};
					return <Show when={at()}>{(place) => <span class="z-home-tie-count" style={{ left: `${place().left}px`, top: `${place().top}px` }}>{tie.count === 1 ? "1 link" : `${tie.count} links`}</span>}</Show>;
				}}
			</For>
			<For each={groups()} keyed={(group) => group.id}>
				{(group) => (
					<>
						{/* the engine writes the group's name over its left corner; this is the rest of that line */}
						<Show when={group().width * zoom() > 250}>
							<div class="z-home-group" style={{ left: `${sx(group().x) + nameWidth(group().name) + 10}px`, top: `${sy(group().y)}px` }}>
								<span class="z-home-faces"><For each={[...new Set(group().tiles.flatMap((tile) => working(tile.canvas)))].slice(0, 4)}>{(agent) => <Face agent={agent} size={20} />}</For></span>
								<span class="z-home-said">{said(group())}</span>
								<Show when={group().tiles.length > 1}>
									<span class="z-home-sort">
										<button class="z-icon-button z-home-sort-button" title="Sort this group" aria-haspopup="menu" onClick={() => setSorting(sorting() === group().id ? null : group().id)}><Icon icon={ArrowDownUp} size={14} /></button>
										<Show when={sorting() === group().id}>
											<div class="z-glass z-menu z-pop" role="menu">
												<button class="z-menu-item" role="menuitem" onClick={() => sort(group(), "recent")}>Sort by recent</button>
												<button class="z-menu-item" role="menuitem" onClick={() => sort(group(), "name")}>Sort by name</button>
											</div>
										</Show>
									</span>
								</Show>
							</div>
						</Show>
						<For each={group().tiles} keyed={(tile) => tile.id}>
							{(tile) => (
								<>
									<Show when={working(tile().canvas).length > 0 && tile().width * zoom() > 60}>
										<span class="z-home-tile-faces" style={{ left: `${sx(tile().x + tile().width)}px`, top: `${sy(tile().y + tile().height - 36)}px` }}>
											<For each={working(tile().canvas).slice(0, 3)}>{(agent) => <Face agent={agent} size={20} />}</For>
										</span>
									</Show>
									<Show when={(tile().pinned || hovered() === tile().id || menu()?.tile === tile().id) && tile().width * zoom() > 90}>
										<button class={["z-home-pin", { "z-on": tile().pinned }]} style={{ left: `${sx(tile().x + tile().width)}px`, top: `${sy(tile().y)}px` }} title={tile().pinned ? "Unpin from the top of its group" : "Pin to the top of its group"} aria-pressed={tile().pinned ? "true" : "false"} onClick={() => pin(group(), tile())}><Icon icon={Pin} size={13} /></button>
									</Show>
									<Show when={props.mode === "browse" && (hovered() === tile().id || menu()?.tile === tile().id) && tile().width * zoom() > 90}>
										<button class="z-home-more" style={{ left: `${sx(tile().x + tile().width)}px`, top: `${sy(tile().y)}px` }} title={`More for ${canvasOf(tile().canvas)?.title ?? tile().canvas}`} aria-haspopup="menu" onClick={(event) => { const own = layer.getBoundingClientRect(); const at = event.currentTarget.getBoundingClientRect(); setMenu(menu()?.tile === tile().id ? null : { tile: tile().id, canvas: tile().canvas, left: at.left - own.left, top: at.bottom - own.top + 4 }); }}><Icon icon={Ellipsis} size={14} /></button>
									</Show>
									<Show when={naming() === tile().id}>
										<input class="z-glass z-home-naming" style={{ left: `${sx(tile().x)}px`, top: `${sy(tile().y)}px`, width: `${Math.max(180, tile().width * zoom())}px` }} aria-label="This canvas's title" spellcheck={false}
											ref={(element) => { element.value = canvasOf(tile().canvas)?.title ?? tile().canvas; focusWhenShown(element); }}
											onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") { setNaming(null); renameCanvas(tile().canvas, event.currentTarget.value); } else if (event.key === "Escape") setNaming(null); }}
											onBlur={(event) => { if (naming() === tile().id) { setNaming(null); renameCanvas(tile().canvas, event.currentTarget.value); } }} />
									</Show>
								</>
							)}
						</For>
						<Show when={group().name !== "Shelf" && props.mode === "browse" && 300 * zoom() > 70}>
							<button class="z-home-new-tile" style={{ left: `${sx(nextPlace(group()).x)}px`, top: `${sy(nextPlace(group()).y)}px`, width: `${nextPlace(group()).width * zoom()}px`, height: `${nextPlace(group()).height * zoom()}px` }} title={`New canvas in ${group().name}`} onClick={() => void newCanvas("Untitled canvas", group().name)}>
								<Icon icon={Plus} size={18} /><Show when={300 * zoom() > 110}><span>New canvas</span></Show>
							</button>
						</Show>
						<Show when={group().name === "Shelf" && group().width * zoom() > 250}>
							<div class="z-home-shelf" style={{ left: `${sx(group().x)}px`, top: `${sy(group().y)}px`, width: `${group().width * zoom()}px`, height: `${group().height * zoom()}px` }}>
								<For each={shelved()}>
									{(one) => (
										<button class="z-home-shelf-one" onClick={() => void openWindow(one.url)}>
											<Show when={one.app} fallback={<Icon icon={PanelTop} size={14} class="z-muted" />}>{(app) => <AppIcon app={app()} size={18} />}</Show>
											<span>{one.title}</span>
										</button>
									)}
								</For>
							</div>
						</Show>
					</>
				)}
			</For>
		</div>
	);
}
