// A shared canvas in the viewer (spec B.10, C.9): what a share's link opens. The canvas is drawn
// by the same stage and engine as a person's own, held by the copy its owner sent (share.ts). It
// is looked at, not changed: no tools, no bars for items. The top row says whose it is and which
// of its two states it is in: it runs no code, or the person trusted it and its cards run.

import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { render } from "@solidjs/web";
import { Copy, Flag, GitFork, LayoutGrid, Moon, ShieldAlert, ShieldCheck, Sun } from "lucide";
import { Icon } from "../look/Icon.tsx";
import { lingering } from "../look/motion.ts";
import { Notices } from "../look/Notices.tsx";
import { Find } from "../stage/bars/Find.tsx";
import { Zoom } from "../stage/bars/Tools.tsx";
import type { Camera } from "../stage/face.ts";
import { createCardPictures, pageParts, type CardPictures } from "../stage/pictures.ts";
import { Stage, type StageHandle } from "../stage/Stage.tsx";
import { copyLink, dismissNotice, notice, notices, setTheme, theme } from "./page.ts";
import { isTrusted, liveCards, plainPath, readShare, readSignedIn, setTrusted, SHARED, shareHolder, signedIn, type Share } from "./share.ts";

/** Opens a share in the page. */
export function openShare(root: HTMLElement, id: string): void {
	void readSignedIn();
	render(() => <SharedView id={id} root={root} />, root);
}

function SharedView(props: { id: string; root: HTMLElement }) {
	// undefined while it is read; null when nothing is shared here
	const [share, setShare] = createSignal<Share | null | undefined>(undefined);
	void readShare(props.id).then((read) => {
		if (read?.told.title) document.title = `${read.told.title} on Zimmo Cloud`;
		// a canvas edited together is the canvas itself, in its owner's deck: the deck's own view opens it, as a guest
		if (read?.told.edit && read.told.canvas) {
			const { canvas, title, owner } = read.told;
			return void import("./deck-view.tsx").then((view) => view.openTogether(props.root, canvas, { title: title || "A shared canvas", owner: owner || "someone" }));
		}
		setShare(read);
	});
	return (
		<>
			<Show when={share()} fallback={<Show when={share() === null} fallback={<div class="z-splash"><span class="z-spinner" /> Opening the canvas</div>}><Gone /></Show>}>
				{(read) => <Shared share={read()} />}
			</Show>
			<Notices notices={notices()} onDismiss={dismissNotice} />
		</>
	);
}

function Gone() {
	return (
		<div class="z-stage-hint">
			<strong>Nothing is shared here</strong>
			<span>The link may be mistyped, or its owner stopped sharing.</span>
			<a class="z-button" href="/">Open Zimmo Cloud</a>
		</div>
	);
}

function Shared(props: { share: Share }) {
	const share = props.share;
	const told = share.told;
	const [trusted, setTrust] = createSignal(isTrusted(share));
	const [sheet, setSheet] = createSignal<"trust" | "fork" | null>(null);
	const [stage, setStage] = createSignal<StageHandle>();
	const [finding, setFinding] = createSignal(false);
	const holder = shareHolder(share, trusted);
	const withCode = liveCards(share).length;
	const address = `${location.origin}/s/${share.id}`;
	// where the camera was, so the canvas stays put when its cards start or stop running
	let camera: Camera | undefined;

	/** Each card's picture: what the engine draws while the card is not running, and under it as it arrives. A share holds one of each, at one size. */
	let pictures: CardPictures | undefined;
	const pictureOf = async (url: string) => {
		const card = url.startsWith("share:") ? told.cards?.[url.slice("share:".length)] : undefined;
		return card && plainPath(card.picture) ? `${share.base}${card.picture}` : null;
	};
	createEffect(stage, (handle) => {
		if (!handle) return;
		const made = (pictures = createCardPictures({ ...pageParts, engine: handle.engine, address: pictureOf }));
		made.look();
		return () => made.stop();
	});
	createEffect(() => stage()?.camera(), () => pictures?.look());

	const trust = (on: boolean) => {
		setSheet(null);
		setTrusted(share, on);
		setStage(undefined);
		setTrust(on);
		notice(on ? "Trusted: this canvas's cards run now" : "No longer trusted: this canvas runs no code");
	};

	onSettled(() => {
		const keys = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && stage()) { event.preventDefault(); setFinding(true); }
			else if (event.key === "Escape") { if (sheet()) setSheet(null); else if (finding()) setFinding(false); }
		};
		window.addEventListener("keydown", keys);
		return () => window.removeEventListener("keydown", keys);
	});

	const findBar = lingering(() => finding() || null);
	const sheetShown = lingering(sheet);
	const owner = () => told.owner || "someone";
	return (
		<div class="z-desktop">
			{/* keyed by the state: a canvas trusted or not is put on the page afresh, its cards with it */}
			<For each={[trusted() ? "trusted" : "still"]}>
				{() => (
					<Stage
						holder={holder}
						canvas={SHARED}
						mode="browse"
						tool="select"
						front={true}
						{...(camera ? { camera: { ...camera } } : {})}
						onReady={(handle) => void setStage(handle)}
						onMode={() => undefined}
						onTool={() => undefined}
						onCamera={(now) => (camera = now)}
						onLinkTarget={() => undefined}
						onHosts={() => pictures?.look()}
					/>
				)}
			</For>
			<div class="z-top">
				<span class="z-glass z-bar z-desktop-name" title={`${told.title ?? "A shared canvas"}, shared by ${owner()}`}>
					<Icon icon={LayoutGrid} size={16} class="z-muted" />
					<span class="z-pill-title">{told.title || "A shared canvas"}</span>
				</span>
				<span class="z-glass z-bar zc-shared-by">Shared by {owner()}<Show when={told.version}><span class="z-muted">version {told.version}</span></Show></span>
				<Show
					when={trusted()}
					fallback={<span class="z-glass z-bar zc-state zc-state-still" title="Nothing on this canvas runs here: its cards are pictures and still pages"><Icon icon={ShieldCheck} size={16} /> Runs no code</span>}
				>
					<button class="z-glass z-bar zc-state zc-state-trusted" title="You trusted this canvas: its cards run in this page. Press to stop trusting it." onClick={() => trust(false)}><Icon icon={ShieldAlert} size={16} /> Trusted, its cards run</button>
				</Show>
				<span class="z-space" />
				<Show when={withCode > 0 && !trusted()}>
					<button class="z-glass z-bar zc-act" onClick={() => setSheet("trust")} title="Run this canvas's cards in this page">Trust this canvas</button>
				</Show>
				<Show when={told.fork}>
					<button class="z-glass z-bar zc-act" onClick={() => setSheet("fork")} title="Make a copy of your own in ZimmoCanvas"><Icon icon={GitFork} size={16} /> Fork</button>
				</Show>
				<div class="z-glass z-bar z-pair">
					<a class="z-icon-button" href={`/report/${share.id}`} target="_blank" rel="noopener" title="Report this canvas"><Icon icon={Flag} /></a>
					<button class="z-icon-button" onClick={() => setTheme(theme() === "dark" ? "light" : "dark")} title={theme() === "dark" ? "Switch to light" : "Switch to dark"}><Icon icon={theme() === "dark" ? Moon : Sun} /></button>
					<Show when={signedIn()} fallback={<a class="zc-sign-in" href="/account" title="Sign in to Zimmo Cloud">Sign in</a>}>
						{(person) => <a class="z-icon-button z-person" href="/" title="Your own deck on Zimmo Cloud"><span class="z-person-face">{person().trim().charAt(0).toUpperCase()}</span></a>}
					</Show>
				</div>
			</div>
			<Show when={stage()}>
				{(handle) => (
					<>
						<div class="z-corner"><Zoom stage={handle()} /></div>
						<Show when={findBar.value()}><Find stage={handle()} leaving={findBar.leaving()} onClose={() => setFinding(false)} /></Show>
					</>
				)}
			</Show>
			<Show when={told.licence?.trim()}>{(licence) => <span class="z-glass z-bar zc-licence">{licence()}</span>}</Show>
			<Show when={sheetShown.value()}>
				{(which) => (
					<div class={["zc-scrim", { "z-leaving": sheetShown.leaving() }]} onPointerDown={(event) => { if (event.target === event.currentTarget) setSheet(null); }}>
						<Show
							when={which() === "trust"}
							fallback={
								<section class="z-glass zc-sheet" role="dialog" aria-modal="true" aria-labelledby="zc-sheet-title">
									<span class="zc-sheet-mark"><Icon icon={GitFork} size={18} /></span>
									<h2 id="zc-sheet-title">Make it your own</h2>
									<ol class="zc-steps">
										<li>In ZimmoCanvas on your machine, open your menu and choose <b>Open a shared canvas</b>.</li>
										<li>Paste this link and press <b>Fork</b>.</li>
									</ol>
									<div class="zc-link"><input class="z-input" readonly value={address} aria-label="This canvas's link" onFocus={(event) => event.currentTarget.select()} /><button class="z-button" onClick={() => void copyLink(address)}><Icon icon={Copy} size={14} /> Copy</button></div>
									<p class="zc-sheet-note">Your copy is yours to change. This one stays as {owner()} shared it.</p>
									<div class="zc-sheet-foot"><button class="z-button z-button-primary" onClick={() => setSheet(null)}>Done</button></div>
								</section>
							}
						>
							<section class="z-glass zc-sheet" role="alertdialog" aria-modal="true" aria-labelledby="zc-sheet-title">
								<span class="zc-sheet-mark zc-sheet-mark-warn"><Icon icon={ShieldAlert} size={18} /></span>
								<h2 id="zc-sheet-title">Trust this canvas?</h2>
								<p>{withCode === 1 ? "One of its cards carries" : `${withCode} of its cards carry`} code written by {owner()}. Until you trust it, that code is not loaded: you see each card's picture and its still page.</p>
								<p>Trusted, the code runs in this page as your own cards do, with no fence around it. It can do here whatever you can{signedIn() ? ", your own deck on Zimmo Cloud included" : ""}. Trust only people you know.</p>
								<p class="zc-sheet-note">You are asked again when {owner()} shares a new version, and you can stop trusting it from the top row.</p>
								<div class="zc-sheet-foot"><button class="z-button" onClick={() => setSheet(null)}>Not now</button><button class="z-button z-button-danger" onClick={() => trust(true)}>Trust and run its cards</button></div>
							</section>
						</Show>
					</div>
				)}
			</Show>
		</div>
	);
}
