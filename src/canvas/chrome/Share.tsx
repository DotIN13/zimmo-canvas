// Sharing a canvas and opening a shared one (spec B.10), each a sheet over the desktop.
//
// The Share sheet says what the copy holds and what it leaves out before anything is sent, then
// shares it through the cloud as a link: who may look, whether it may be forked, whether cards'
// own code goes along for those who choose to trust it, and whether the share follows the canvas
// by itself. A canvas that was forked says where it came from there too: it can take its owner's
// newer version, and be trusted so its cards run, or have that trust taken back.
//
// The other sheet opens someone's shared canvas as a canvas of this deck, from its link or from
// an exported folder. Sharing, forking and trusting are the person's alone, so they live here in
// the shell and in no app.

import { createSignal, For, onSettled, Show } from "solid-js";
import { Check, Copy, Download, FolderOutput, GitFork, RefreshCw, Send, ShieldCheck, ShieldOff, Unlink, X } from "lucide";
import { openApp, setOverlay, showDesktop } from "../core/actions.ts";
import { call, notice, said, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../../look/Icon.tsx";
import { copyWords, leftWords, originWords, people, shareWords, takenWords, trustWords, whoWords, type Origin, type Preview, type Share } from "./share-words.ts";

/** A call by its name, answered as what this sheet reads of it. */
const ask = <T,>(name: string, args: Record<string, unknown>) => (call as (name: string, args: Record<string, unknown>) => Promise<unknown>)(name, args) as Promise<T>;

async function copyText(words: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(words);
		notice("Link copied", "info");
	} catch {
		notice("The link could not be copied. Select it and copy it by hand");
	}
}

/** A switch with its words beside it. */
function Switch(props: { on: boolean; label: string; hint?: string; disabled?: boolean; change(next: boolean): void }) {
	return (
		<label class="z-sheet-switch">
			<button class="z-switch" type="button" role="switch" aria-checked={props.on ? "true" : "false"} aria-label={props.label} disabled={props.disabled} onClick={() => props.change(!props.on)} />
			<span><strong>{props.label}</strong><Show when={props.hint}><span class="z-muted">{props.hint}</span></Show></span>
		</label>
	);
}

/** The frame every sheet sits in: a veil, a panel, a title and a way out. */
function Sheet(props: { title: string; leaving?: boolean; children: unknown }) {
	const close = () => setOverlay(null);
	onSettled(() => {
		const keys = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
		window.addEventListener("keydown", keys, true);
		return () => window.removeEventListener("keydown", keys, true);
	});
	return (
		<div class={["z-overlay z-veil", { "z-leaving": props.leaving }]} onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}>
			<div class="z-panel z-sheet" role="dialog" aria-label={props.title}>
				<header class="z-sheet-head"><h2>{props.title}</h2><button class="z-icon-button" title="Close (Escape)" onClick={close}><Icon icon={X} /></button></header>
				<div class="z-sheet-body">{props.children as never}</div>
			</div>
		</div>
	);
}

export function ShareSheet(props: { canvas: string; leaving?: boolean }) {
	const [signedIn, setSignedIn] = createSignal<boolean | null>(null);
	const [preview, setPreview] = createSignal<Preview | null>(null);
	const [shares, setShares] = createSignal<Share[]>([]);
	const [origin, setOrigin] = createSignal<Origin | null>(null);
	const [busy, setBusy] = createSignal("");
	const [failed, setFailed] = createSignal("");
	const [confirming, setConfirming] = createSignal(false);
	// how the canvas is shared: what the form holds, sent with Share and, once shared, the moment it is changed
	const [named, setNamed] = createSignal(false);
	const [typed, setTyped] = createSignal("");
	const [fork, setFork] = createSignal(true);
	const [live, setLive] = createSignal(false);
	const [follows, setFollows] = createSignal<"published" | "current">("published");
	const [licence, setLicence] = createSignal("");
	const [folder, setFolder] = createSignal("");

	/** The share of the whole canvas this machine made, which the form then edits. */
	const mine = () => shares().find((share) => share.here && !share.down) ?? null;

	const fillFrom = (share: Share | null) => {
		if (!share) return;
		setNamed(Array.isArray(share.who));
		if (Array.isArray(share.who)) setTyped(share.who.join(", "));
		setFork(share.fork !== false);
		setLive(share.live === true);
		setFollows(share.follows === "current" ? "current" : "published");
		setLicence(typeof share.licence === "string" ? share.licence : "");
	};

	const readPreview = async (withCode: boolean) => {
		try {
			setPreview(await ask<Preview>("share.preview", { canvas: props.canvas, live: withCode }));
		} catch (error) {
			setFailed(said(error));
		}
	};
	const readShares = async () => {
		try {
			const listed = (await ask<{ shares?: Share[] }>("share.list", { canvas: props.canvas })).shares ?? [];
			setShares(listed);
			return listed;
		} catch (error) {
			setFailed(said(error));
			return [];
		}
	};

	onSettled(() => {
		void (async () => {
			const status = await ask<{ account?: unknown }>("sync.status", {}).catch(() => null);
			const account = !!status?.account;
			setSignedIn(account);
			void ask<Origin | null>("canvas.origin", { canvas: props.canvas }).then(setOrigin, () => undefined);
			const listed = account ? await readShares() : [];
			const own = listed.find((share) => share.here && !share.down) ?? null;
			fillFrom(own);
			await readPreview(own?.live === true);
		})();
	});

	/** Does one thing with the buttons waiting, and says a refusal in the core's own words. */
	const doing = async <T,>(what: string, work: () => Promise<T>): Promise<T | undefined> => {
		setBusy(what);
		setFailed("");
		try {
			return await work();
		} catch (error) {
			setFailed(said(error));
			return undefined;
		} finally {
			setBusy("");
		}
	};

	/** Who may look, as the form holds it; null (and said) when a typed address is none. */
	const who = (): "link" | string[] | null => {
		if (!named()) return "link";
		const all = people(typed());
		if (!all) return (setFailed("One of those is not an address"), null);
		if (all.length === 0) return (setFailed("Name at least one person, or share with anyone who has the link"), null);
		return all;
	};

	/** Has the canvas drawn as it is now, so the copy can hold one picture of the whole of it; shared without when that fails. */
	const drawn = () => ask("picture.get", { url: `#canvas/${props.canvas}`, width: 1024, wait: true }).catch(() => undefined);

	const share = async () => {
		const lookers = who();
		if (!lookers) return;
		const made = await doing("share", async () => (await drawn(), ask<Share>("share.create", { canvas: props.canvas, who: lookers, fork: fork(), live: live(), follows: follows(), ...(licence().trim() ? { licence: licence().trim() } : {}) })));
		if (!made) return;
		await readShares();
		if (made.address) await copyText(made.address);
	};

	/** Changes how the share stands, once there is one; before that the form only holds it. */
	const set = async (change: Record<string, unknown>) => {
		const own = mine();
		if (!own) return;
		const answer = await doing("set", () => ask<Share>("share.set", { share: own.id, ...change }));
		if (answer) await readShares();
		else fillFrom(mine());
	};

	const again = async (one: Share) => {
		const sent = await doing(`send ${one.id}`, async () => (await drawn(), ask<Share>("share.update", { share: one.id })));
		if (!sent) return;
		notice(sent.changed === false ? "The canvas shows nothing new, so nothing was sent" : `Version ${sent.version} is shared now`, "info");
		await readShares();
	};

	const stop = async (one: Share) => {
		if ((await doing(`stop ${one.id}`, () => ask("share.revoke", { share: one.id }).then(() => true))) !== true) return;
		notice("The link opens nothing from now on", "info");
		await readShares();
	};

	const save = async () => {
		const to = folder().trim();
		if (!to) return void setFailed("Say which folder to write the copy to");
		const done = await doing("save", () => ask<{ folder?: string; files?: number }>("share.export", { canvas: props.canvas, live: live(), folder: to }));
		if (done) notice(`The copy was written to ${done.folder ?? to}`, "info");
	};

	const check = async () => {
		const found = await doing("check", () => ask<Origin | null>("canvas.origin", { canvas: props.canvas, check: true }));
		if (found) setOrigin(found);
	};
	const take = async () => {
		const taken = await doing("take", () => ask<Parameters<typeof takenWords>[0]>("canvas.take", { canvas: props.canvas }));
		if (!taken) return;
		notice(takenWords(taken), "info");
		await check();
	};
	const trust = async () => {
		setConfirming(false);
		const trusted = await doing("trust", () => ask<{ cards?: unknown[] }>("canvas.trust", { canvas: props.canvas }));
		if (!trusted) return;
		notice(`Trusted: ${trusted.cards?.length ?? 0} of its cards run now`, "info");
		setOrigin(await ask<Origin | null>("canvas.origin", { canvas: props.canvas }).catch(() => origin()));
	};
	const untrust = async () => {
		const done = await doing("untrust", () => ask<{ cards?: number }>("canvas.untrust", { canvas: props.canvas }));
		if (!done) return;
		notice("Its cards are pictures again. Their code is in the trash", "info");
		setOrigin(await ask<Origin | null>("canvas.origin", { canvas: props.canvas }).catch(() => origin()));
	};

	return (
		<Sheet title={`Share ${titleOfCanvas(props.canvas)}`} leaving={props.leaving}>
			<Show when={origin()}>
				{(from) => {
					const words = () => originWords(from());
					const trusting = () => trustWords(from());
					return (
						<section class="z-sheet-part" aria-label="Where this canvas came from">
							<div class="z-label">Came from</div>
							<p>{words().from}.<Show when={from().licence}><span class="z-muted"> {from().licence}</span></Show></p>
							<Show when={words().stands}><p class="z-muted">{words().stands}.</p></Show>
							<div class="z-sheet-row">
								<Show when={words().newer} fallback={<button class="z-button z-button-small" disabled={!!busy()} onClick={() => void check()}><Icon icon={RefreshCw} size={14} /> Check for a newer version</button>}>
									<button class="z-button z-button-small z-button-primary" disabled={!!busy()} onClick={() => void take()}><Icon icon={Download} size={14} /> Take version {from().latest}</button>
								</Show>
							</div>
							<p class="z-muted">{trusting().says}.</p>
							<Show when={trusting().can === "trust" || trusting().can === "retrust"}>
								<Show when={confirming()} fallback={<div class="z-sheet-row"><button class="z-button z-button-small" disabled={!!busy()} onClick={() => setConfirming(true)}><Icon icon={ShieldCheck} size={14} /> {trusting().can === "retrust" ? `Trust version ${from().version}` : "Trust this canvas"}</button></div>}>
									<div class="z-sheet-warn" role="alertdialog" aria-label="Trust this canvas?">
										<p>Its cards will run code written by {from().owner || "someone else"}, with everything a card of yours may do here. Trust it only if you trust who shared it.</p>
										<div class="z-sheet-row"><button class="z-button z-button-small" onClick={() => setConfirming(false)}>Cancel</button><button class="z-button z-button-small z-button-danger" disabled={!!busy()} onClick={() => void trust()}>Trust and run its cards</button></div>
									</div>
								</Show>
							</Show>
							<Show when={trusting().can === "untrust" || trusting().can === "retrust"}>
								<div class="z-sheet-row"><button class="z-button z-button-small" disabled={!!busy()} onClick={() => void untrust()}><Icon icon={ShieldOff} size={14} /> Take back trust</button></div>
							</Show>
						</section>
					);
				}}
			</Show>

			<section class="z-sheet-part" aria-label="What is sent">
				<div class="z-label">What is sent</div>
				<Show when={preview()} fallback={<p class="z-muted"><span class="z-spinner" /> Making the copy</p>}>
					{(copy) => (
						<>
							<p>{copyWords(copy())}</p>
							<p class="z-muted">A copy with no code, no history, no prompts and nothing of who made what. Cards go as pictures, each with a page to look inside that runs nothing.</p>
							<Show when={leftWords(copy().left).length > 0}>
								<p class="z-muted">Left out: {leftWords(copy().left).join(", ")}.</p>
							</Show>
						</>
					)}
				</Show>
			</section>

			<section class="z-sheet-part" aria-label="How it is shared">
				<div class="z-label">Who may look</div>
				<div class="z-seg z-seg-plain z-seg-small" role="group" aria-label="Who may look">
					<button class={{ "z-seg-on": !named() }} onClick={() => { setNamed(false); void set({ who: "link" }); }}>Anyone with the link</button>
					<button class={{ "z-seg-on": named() }} onClick={() => setNamed(true)}>Only people I name</button>
				</div>
				<Show when={named()}>
					<input class="z-input" placeholder="ana@example.com, bo@example.com" aria-label="The people who may look" value={typed()} spellcheck={false} autocomplete="off" onInput={(event) => setTyped(event.currentTarget.value)} onChange={() => { const all = who(); if (all && mine()) void set({ who: all }); }} />
					<p class="z-muted">Each signs in to the cloud with that address to look.</p>
				</Show>
				<Switch on={fork()} label="Others may fork it" hint="They make a canvas of their own from it. Yours is never changed." change={(next) => { setFork(next); void set({ fork: next }); }} />
				<Switch on={live()} label="Send the cards' code along" hint="Nothing runs for anyone unless they choose to trust the canvas. Leave off to share pictures only." change={(next) => { setLive(next); void readPreview(next); void set({ live: next }); }} />
				<Switch on={follows() === "current"} label="Keep the share up to date by itself" hint="Sent again whenever the canvas has changed and rested. Off, it changes only when you send it." change={(next) => { setFollows(next ? "current" : "published"); void set({ follows: next ? "current" : "published" }); }} />
				<input class="z-input" placeholder="A licence line, if you want one (CC BY 4.0)" aria-label="A licence line" value={licence()} onInput={(event) => setLicence(event.currentTarget.value)} onChange={() => void set({ licence: licence().trim() })} />
			</section>

			<Show when={failed()}><p class="z-sheet-failed" role="alert">{failed()}</p></Show>

			<Show when={signedIn() === false}>
				<section class="z-sheet-part">
					<p class="z-muted">A link needs the cloud. Sign this machine in under Settings, Deck and sync, or write the copy to a folder below and send it any way you like.</p>
					<div class="z-sheet-row"><button class="z-button z-button-small" onClick={() => { setOverlay(null); void openApp("settings", { view: "deck" }); }}>Open Settings</button></div>
				</section>
			</Show>

			<For each={shares()}>
				{(one) => (
					<section class={["z-sheet-part z-sheet-share", { "z-sheet-down": one.down === true }]} aria-label="A share of this canvas">
						<div class="z-label">{one.here ? "Shared now" : "Shared from another machine"}</div>
						<div class="z-sheet-link"><input class="z-input" readonly value={one.address ?? ""} aria-label="The link" onFocus={(event) => event.currentTarget.select()} /><button class="z-button z-button-small" onClick={() => void copyText(one.address ?? "")}><Icon icon={Copy} size={14} /> Copy</button></div>
						<p class="z-muted">{whoWords(one.who)}. {shareWords(one)}.</p>
						<div class="z-sheet-row">
							<Show when={one.here && !one.down}><button class="z-button z-button-small" disabled={!!busy()} onClick={() => void again(one)}><Icon icon={Send} size={14} /> Send the canvas as it is now</button></Show>
							<button class="z-button z-button-small z-button-danger" disabled={!!busy()} onClick={() => void stop(one)}><Icon icon={Unlink} size={14} /> Stop sharing</button>
						</div>
					</section>
				)}
			</For>

			<Show when={signedIn() && !mine()}>
				<div class="z-sheet-row z-sheet-go"><button class="z-button z-button-primary" disabled={!!busy() || !preview()} onClick={() => void share()}><Icon icon={busy() === "share" ? RefreshCw : Check} size={16} /> {busy() === "share" ? "Sharing" : "Share and copy the link"}</button></div>
			</Show>

			<section class="z-sheet-part" aria-label="Without the cloud">
				<div class="z-label">Or write the copy to a folder</div>
				<div class="z-sheet-link"><input class="z-input" placeholder="/Users/you/Desktop/my-canvas" aria-label="The folder to write the copy to" value={folder()} spellcheck={false} onInput={(event) => setFolder(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") void save(); }} /><button class="z-button z-button-small" disabled={!!busy()} onClick={() => void save()}><Icon icon={FolderOutput} size={14} /> Write</button></div>
			</section>
		</Sheet>
	);
}

export function ForkSheet(props: { leaving?: boolean }) {
	let input!: HTMLInputElement;
	const [address, setAddress] = createSignal("");
	const [title, setTitle] = createSignal("");
	const [trust, setTrust] = createSignal(false);
	const [busy, setBusy] = createSignal(false);
	const [failed, setFailed] = createSignal("");
	onSettled(() => input.focus());

	const open = async () => {
		const from = address().trim();
		if (!from) return void setFailed("Paste the link of a shared canvas, or the path of an exported folder");
		setBusy(true);
		setFailed("");
		try {
			const made = await ask<{ canvas?: string; title?: string; items?: number; cards?: number; live?: boolean; trusted?: boolean }>("canvas.fork", { address: from, ...(title().trim() ? { title: title().trim() } : {}), ...(trust() ? { trust: true } : {}) });
			setOverlay(null);
			notice(`${made.title ?? "The canvas"} is yours now: ${made.items === 1 ? "1 item" : `${made.items ?? 0} items`}${made.cards ? `, ${made.cards === 1 ? "1 card" : `${made.cards} cards`} ${made.trusted ? "running" : made.cards === 1 ? "as a picture" : "as pictures"}` : ""}`, "info");
			if (made.canvas) showDesktop(made.canvas);
		} catch (error) {
			setFailed(said(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Sheet title="Open a shared canvas" leaving={props.leaving}>
			<section class="z-sheet-part">
				<p class="z-muted">It becomes a canvas of this deck, yours to change. What arrives is checked piece by piece; its cards arrive as pictures and run nothing.</p>
				<input ref={input} class="z-input" placeholder="https://… or the path of an exported folder" aria-label="The share's link, or an exported folder" value={address()} spellcheck={false} autocomplete="off" onInput={(event) => setAddress(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") void open(); }} />
				<input class="z-input" placeholder="What to call it (its own title when left empty)" aria-label="What to call it" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") void open(); }} />
				<Switch on={trust()} label="Trust it at once" hint="Its cards run code written by whoever shared it, with everything a card of yours may do. Leave off to look first; you can trust it later from its Share sheet." change={setTrust} />
			</section>
			<Show when={failed()}><p class="z-sheet-failed" role="alert">{failed()}</p></Show>
			<div class="z-sheet-row z-sheet-go"><button class="z-button z-button-primary" disabled={busy()} onClick={() => void open()}><Icon icon={GitFork} size={16} /> {busy() ? "Opening" : trust() ? "Fork and trust" : "Fork"}</button></div>
		</Sheet>
	);
}
