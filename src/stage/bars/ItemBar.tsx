// What floats over the one selected item in edit mode (spec 3.2, 3.9): for a card or an app the
// way into its inspector and its window; for an item with links each link as a chip, whose press
// opens the link's details (its label, both ends, follow, change target, how it shows, remove);
// and the count of links coming in, each one followable. A broken link is said as broken, with
// the name its target last had and a way to point it elsewhere.
//
// The bar sits just above the item and moves with it. A card's or an app's place comes from the
// engine every frame; any other item's from the holder, asked again when the canvas changes.
//
// What only some places have (the inspector, windows, an agent to ask, a launcher to choose a
// link's target) is shown where the holder offers it (C.9).

import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ArrowRight, ArrowUpRight, Copy, Link, Link2Off, Maximize2, MessageCircle, Replace, SlidersHorizontal, Trash2 } from "lucide";
import type { Box } from "../../api/gen/api.ts";
import type { StageHandle } from "../Stage.tsx";
import type { LinkShow } from "../holder.ts";
import { Icon } from "../../look/Icon.tsx";
import { touch } from "../../look/device.ts";

/** One link out of the selected item, with what its target is called and whether it is still there. */
interface LinkOut {
	href: string;
	label?: string;
	show?: LinkShow;
	/** The target's title, or the one it last had. */
	target: string;
	exists: boolean;
}

interface LinkIn {
	item: string;
	title?: string;
	label?: string;
}

/** What is known of the selected item: asked once per selection, and again when the canvas changes. */
interface Known {
	id: string;
	title: string;
	box?: Box;
	out: LinkOut[];
	into: LinkIn[];
}

// an arrow is an item of its own (7.3): a link shows as a chip or not at all
const SHOWS: [LinkShow, string][] = [["chip", "Chip"], ["none", "Hidden"]];

/** A name for a URL nothing could resolve: its last part, as written. */
const lastPart = (url: string) => decodeURIComponent(url.split("/").at(-1) ?? url);

/** The link as the document keeps it: only the fields that say something. */
const stored = (link: LinkOut) => ({ href: link.href, ...(link.label ? { label: link.label } : {}), ...(link.show ? { show: link.show } : {}) });

export function ItemBar(props: { stage: StageHandle; onCopy(): void }) {
	const holder = props.stage.holder;
	const call = holder.call.bind(holder);
	const offers = holder.offers;
	const [known, setKnown] = createSignal<Known | null>(null);
	/** Which panel is open under the bar: a link's details by its place in the list, or the links in. */
	const [open, setOpen] = createSignal<number | "in" | null>(null);
	const selected = () => {
		const ids = props.stage.selection();
		return ids.length === 1 ? ids[0] : undefined;
	};
	const host = createMemo(() => {
		const id = selected();
		return id ? props.stage.engine.hostInfo().find((info) => info.id === id && info.kind !== "portal") : undefined;
	});
	/** What is known, only while it is about the item selected now. */
	const now = () => {
		const kept = known();
		return kept && kept.id === selected() ? kept : null;
	};

	let asked = 0;
	const load = async (id: string) => {
		const mine = ++asked;
		const url = `#item/${props.stage.canvas}/${id}`;
		const [out, into, self] = await Promise.all([call("link.outgoing", { item: url }).catch(() => []), call("link.incoming", { url }).catch(() => []), call("link.resolve", { url }).catch(() => undefined)]);
		// the arrows out of it are items of their own, with a bar of their own: not links to edit here
		const described = await Promise.all(
			out.filter((link) => (link.show as string | undefined) !== "arrow").map(async (link): Promise<LinkOut> => {
				const target = await call("link.resolve", { url: link.href }).catch(() => undefined);
				return { href: link.href, ...(link.label ? { label: link.label } : {}), ...(link.show ? { show: link.show } : {}), target: target?.title ?? target?.lastTitle ?? lastPart(link.href), exists: target?.exists ?? true };
			}),
		);
		if (mine !== asked || !props.stage.alive()) return;
		setKnown({ id, title: self?.title ?? id, ...(self?.box ? { box: self.box } : {}), out: described, into: into.filter((link) => link.show !== "placed") });
	};
	createEffect(selected, (id) => {
		setOpen(null);
		if (id) void load(id);
		else asked++;
	});
	// the canvas changed (the person's own edit reached the core, or an agent's did): what is shown follows
	onSettled(() => holder.on("canvas.changed", (data) => {
		const id = selected();
		if (id && (data as { canvas?: string }).canvas === props.stage.canvas) void load(id);
	}));

	/** Writes the item's links as one change of the person's, through the editor, so undo takes it back. */
	const write = (id: string, links: LinkOut[]) => {
		setKnown((kept) => (kept && kept.id === id ? { ...kept, out: links } : kept));
		props.stage.command("set", { ids: [id], fields: { links: links.length > 0 ? links.map(stored) : null } });
	};
	const change = (which: number, fields: Partial<LinkOut>) => {
		const kept = now();
		if (kept) write(kept.id, kept.out.map((link, index) => (index === which ? { ...link, ...fields } : link)));
	};
	const remove = (which: number) => {
		const kept = now();
		if (!kept) return;
		setOpen(null);
		write(kept.id, kept.out.filter((_, index) => index !== which));
	};
	const retarget = (which: number) => {
		const kept = now();
		const link = kept?.out[which];
		if (!kept || !link || !offers.pickLink) return;
		offers.pickLink({
			hint: link.exists ? "Point this link at what?" : `${link.target} is missing. Point the link at what?`,
			link: { ...(link.label ? { label: link.label } : {}), show: link.show ?? "chip" },
			pick: (href, how) => {
				void call("link.resolve", { url: href }).catch(() => undefined).then((target) => {
					const next: LinkOut = { href, ...(how?.label ? { label: how.label } : {}), ...(how?.show ? { show: how.show } : {}), target: target?.title ?? lastPart(href), exists: target?.exists ?? true };
					write(kept.id, kept.out.map((old, index) => (index === which ? next : old)));
				});
			},
		});
	};
	const addLink = () => {
		const id = selected();
		if (id) offers.pickLink?.({ hint: "Link to what?", link: { show: "chip" }, pick: (href, how) => props.stage.command("link", { item: id, href, ...how }) });
	};

	// ---- where the bar sits: just above the item's top left corner, kept on the screen
	const place = createMemo(() => {
		const id = selected();
		if (!id) return null;
		let corner = props.stage.selectionBox();
		if (!corner) {
			const box = now()?.box;
			if (!box) return null;
			const camera = props.stage.camera();
			corner = { x: (box.x - camera.x) * camera.zoom, y: (box.y - camera.y) * camera.zoom, width: box.width * camera.zoom, height: box.height * camera.zoom };
		}
		// clear of the handle the editor draws over the item, under the top row, and never off either side
		const [left, top] = [Math.max(12, Math.min(corner.x, window.innerWidth - 372)), Math.max(108, Math.min(corner.y - 34, window.innerHeight - 90))];
		// a panel opens under the item when the item's height is known and there is room, else over it
		const under = corner.y + corner.height + 10;
		const drop = corner.height > 4 && under + 250 < window.innerHeight ? under - top : 6;
		return { left, top, width: window.innerWidth - left - 12, drop };
	});
	const agent = () => offers.ask?.();
	const shown = () => (host() !== undefined && (offers.inspect || offers.openWindow) !== undefined) || touch() || (now() !== null && (now()!.out.length > 0 || now()!.into.length > 0));

	return (
		<Show when={shown() ? place() : null}>
			{(at) => (
				<div class="z-item-bar" style={{ left: `${at().left}px`, top: `${at().top}px`, "max-width": `${at().width}px`, "--z-drop": `${at().drop}px` }}>
					<div class="z-glass z-bar z-item-actions z-rise" role="toolbar" aria-label="The selected item">
						<Show when={host()}>
							{(info) => (
								<>
									<Show when={offers.inspect}><button class="z-text-button" onClick={() => offers.inspect!(info().url)}><Icon icon={SlidersHorizontal} size={14} /> State and controls</button></Show>
									<Show when={offers.openWindow}><button class="z-text-button" onClick={() => offers.openWindow!(info().url)}><Icon icon={Maximize2} size={14} /> Open in a window</button></Show>
								</>
							)}
						</Show>
						{/* a finger has no secondary press: what the menu would offer is here */}
						<Show when={touch()}>
							<Show when={agent()}>{(to) => <button class="z-text-button" onClick={() => to().go()}><Icon icon={MessageCircle} size={14} /> Ask {to().name}</button>}</Show>
							<Show when={offers.pickLink}><button class="z-text-button" onClick={addLink}><Icon icon={Link} size={14} /> Link</button></Show>
							<button class="z-text-button" onClick={() => props.onCopy()}><Icon icon={Copy} size={14} /> Copy</button>
						</Show>
						<For each={now()?.out ?? []}>
							{(link, index) => (
								<button class={["z-text-button z-link-out", { "z-on": open() === index(), "z-link-broken": !link.exists }]} title={link.exists ? `A link to ${link.target}` : `${link.target} is missing`} onClick={() => setOpen(open() === index() ? null : index())}>
									<Icon icon={link.exists ? ArrowUpRight : Link2Off} size={14} />
									<span>{link.exists ? link.label || link.target : `${link.label || link.target} is missing`}</span>
								</button>
							)}
						</For>
						<Show when={(now()?.into.length ?? 0) > 0}>
							<button class={["z-text-button z-links-in-button", { "z-on": open() === "in" }]} onClick={() => setOpen(open() === "in" ? null : "in")}><Icon icon={Link} size={14} /> {now()!.into.length} {now()!.into.length === 1 ? "link" : "links"} in</button>
						</Show>
					</div>
					<Show when={open() === "in"}>
						<div class="z-glass z-menu z-pop z-links-in">
							<div class="z-label z-menu-label">{now()?.into.length === 1 ? "1 link points here" : `${now()?.into.length ?? 0} links point here`}</div>
							<For each={now()?.into ?? []}>
								{(link) => (
									<button class="z-menu-item" onClick={() => holder.open(link.item)}>
										<Icon icon={ArrowUpRight} class="z-muted" />
										<span class="z-menu-words">{link.title ?? lastPart(link.item)}<Show when={link.label}><span class="z-muted">{link.label}</span></Show></span>
										<span class="z-faint z-menu-where">{whereOf(link.item, props.stage.canvas, holder.canvases())}</span>
									</button>
								)}
							</For>
						</div>
					</Show>
					<Show when={typeof open() === "number" ? now()?.out[open() as number] : undefined}>
						{(link) => (
							<div class="z-glass z-menu z-pop z-link-details" role="dialog" aria-label="This link">
								<div class="z-link-ends">
									<span class="z-link-end">{now()?.title}</span>
									<Icon icon={ArrowRight} size={14} class="z-faint" />
									<span class={["z-link-end", { "z-bad": !link().exists }]}>{link().exists ? link().target : `${link().target} is missing`}</span>
								</div>
								<label class="z-link-field">
									<span class="z-muted">Label</span>
									<input class="z-input" value={link().label ?? ""} placeholder="None" onChange={(event) => change(open() as number, { label: event.currentTarget.value.trim() })} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); event.stopPropagation(); }} />
								</label>
								<div class="z-link-field">
									<span class="z-muted">Shows as</span>
									<div class="z-seg z-seg-plain z-seg-small" role="group" aria-label="How the link shows">
										<For each={SHOWS}>{([show, label]) => <button class={{ "z-seg-on": (link().show ?? "chip") === show }} onClick={() => change(open() as number, { show })}>{label}</button>}</For>
									</div>
								</div>
								<div class="z-link-actions">
									<button class="z-button z-button-small" disabled={!link().exists} onClick={() => holder.open(link().href)}><Icon icon={ArrowUpRight} size={14} /> Follow</button>
									<Show when={offers.pickLink}><button class={["z-button z-button-small", { "z-button-primary": !link().exists }]} onClick={() => retarget(open() as number)}><Icon icon={Replace} size={14} /> {link().exists ? "Change target" : "Point it elsewhere"}</button></Show>
									<span class="z-space" />
									<button class="z-button z-button-small z-button-danger" onClick={() => remove(open() as number)}><Icon icon={Trash2} size={14} /> Remove</button>
								</div>
							</div>
						)}
					</Show>
				</div>
			)}
		</Show>
	);
}

/** Where an item that links here lives, when it is not on this canvas. */
function whereOf(item: string, canvas: string, canvases: readonly { name: string; title: string }[]): string {
	const on = decodeURIComponent(/^#item\/([^/]+)\//.exec(item)?.[1] ?? "");
	if (!on || on === canvas) return "";
	return canvases.find((known) => known.name === on)?.title ?? on;
}
