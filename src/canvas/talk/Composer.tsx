// The composer (spec 3.5): folded, one control with the current agent's face, reading a placeholder
// at rest and the agent's status while it works or asks; open, it says who it talks to (changed in
// place, or by typing @ and a name), what the message is about (the window in front, or the canvas
// and the selection; each can be left out and others added), takes the message and its
// attachments, and sends or stops. Open, the status line sits on its top edge (Conversation.tsx),
// always, unless the person hid it: hidden is kept in the workspace, and the chat button here brings
// it back. Opening grows the panel, with the line on it, out of the folded control as one piece, and
// folding shrinks them back into it together (shell.css, .z-composer-stack).

import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { ArrowUp, AtSign, ChevronDown, CircleHelp, FileText, Image, LayoutGrid, MessagesSquare, Paperclip, PanelTop, Plus, Shapes, SlidersHorizontal, Square, X } from "lucide";
import type { IconNode } from "lucide";
import { Face } from "../agents/Face.tsx";
import { openApp, setComposerLine, setComposerOpen, setComposerThread, setOverlay, talkTo } from "../core/actions.ts";
import { AppIcon, appOf } from "../core/AppIcon.tsx";
import { HOME, agentById, agentUrl, attempt, call, deck, notice, peopleAgents, said, socket, titleOfCanvas } from "../core/deck.ts";
import { Icon } from "../core/Icon.tsx";
import { Kbd } from "../core/Kbd.tsx";
import { lingering } from "../core/motion.ts";
import { frontWindow } from "../desk/Windows.tsx";
import type { StageHandle } from "../stage/Stage.tsx";
import { Conversation, titleOf as titleOfMade } from "./Conversation.tsx";
import type { Said } from "./made.ts";
import { foldedStatus, rowsOf, statusOf } from "./thread.ts";

/** One thing the message is about (3.5). */
interface About {
	url: string;
	label: string;
	icon: IconNode;
}

/** The agent the composer talks to: the one chosen, else the first that is not the narrator. */
function currentAgent() {
	const chosen = deck.workspace.composer.agent?.replace(/^#agent\//, "");
	return (chosen ? agentById(decodeURIComponent(chosen)) : undefined) ?? peopleAgents()[0];
}

function titleOf(url: string): string {
	const name = decodeURIComponent(url.split("/")[1] ?? "");
	if (url.startsWith("#canvas/")) return titleOfCanvas(name);
	if (url.startsWith("#item/")) return decodeURIComponent(url.split("/").at(-1) ?? "").replace(/[-_]+/g, " ");
	return (url.startsWith("#app/") ? deck.apps.find((app) => app.name === name)?.title : deck.cards.find((card) => card.name === name)?.title) ?? name;
}

const iconOf = (url: string): IconNode => (url.startsWith("#canvas/") ? LayoutGrid : url.startsWith("#item/") ? Shapes : url.startsWith("#card/") ? PanelTop : SlidersHorizontal);

/** The word being typed when it starts with @, and where it starts: the name of an agent to talk to. */
function mentionAt(text: string, caret: number): { start: number; typed: string } | null {
	const found = /(^|\s)@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
	return found ? { start: caret - (found[2] ?? "").length - 1, typed: (found[2] ?? "").toLowerCase() } : null;
}

export function Composer(props: { canvas: string; stage: StageHandle | undefined }) {
	const agent = createMemo(currentAgent);
	const open = () => deck.workspace.composer.open;
	const [text, setText] = createSignal("");
	const [dropped, setDropped] = createSignal<string[]>([]);
	const [added, setAdded] = createSignal<About[]>([]);
	const [attachments, setAttachments] = createSignal<{ url: string; name: string }[]>([]);
	const [sending, setSending] = createSignal(false);
	/** The status line is on the open composer unless the person hid it; hidden stays hidden until they show it. */
	const lineShown = () => deck.workspace.composer.line !== false;
	const [mention, setMention] = createSignal<{ start: number; typed: string; chosen: number } | null>(null);
	let field: HTMLTextAreaElement | undefined;
	// the words as typed, beside the signal: the field is the browser's own while it is typed in, and
	// a field made anew (the composer opened again) is given them back
	let draft = "";
	const write = (words: string) => {
		draft = words;
		if (field && field.value !== words) field.value = words;
		setText(words);
	};
	let files: HTMLInputElement | undefined;
	let pictures: HTMLInputElement | undefined;

	/** What the message is about: the window pressed last, else the canvas and what is selected on it; then what the person added. */
	const about = createMemo<About[]>(() => {
		const list: About[] = [];
		const front = frontWindow();
		const inFront = front ? [...(deck.workspace.desktops[deck.workspace.desktop]?.windows ?? []), ...deck.workspace.everywhere].find((window) => window.id === front && window.mode !== "minimized") : undefined;
		if (inFront) list.push({ url: inFront.url, label: `${titleOf(inFront.url)}: state and controls`, icon: SlidersHorizontal });
		else {
			list.push({ url: `#canvas/${props.canvas}`, label: titleOfCanvas(props.canvas), icon: LayoutGrid });
			const selected = props.stage?.selection() ?? [];
			if (selected.length === 1) list.push({ url: `#item/${props.canvas}/${selected[0]}`, label: "The selected item", icon: Shapes });
			else if (selected.length > 1) list.push({ url: `#canvas/${props.canvas}`, label: `${selected.length} selected items`, icon: Shapes });
		}
		return [...list.filter((one) => !dropped().includes(one.url + one.label)), ...added()];
	});
	const aboutWords = () => {
		const first = about()[0];
		if (first && /^#(card|app)\//.test(first.url) && frontWindow()) return "this window";
		return props.canvas === HOME ? "your canvases" : "this canvas";
	};
	const addSubject = () =>
		setOverlay({
			kind: "launcher",
			hint: "Talk about what?",
			kinds: ["canvas", "card", "app", "item"],
			pick: (url) => {
				if (about().some((one) => one.url === url)) return;
				setAdded([...added(), { url, label: /^#(card|app)\//.test(url) ? `${titleOf(url)}: state and controls` : titleOf(url), icon: iconOf(url) }]);
				queueMicrotask(() => field?.focus());
			},
		});
	const leaveOut = (one: About) => (added().includes(one) ? setAdded(added().filter((kept) => kept !== one)) : setDropped([...dropped(), one.url + one.label]));
	const chooseAgent = () => setOverlay({ kind: "launcher", hint: "Talk to which agent?", kinds: ["agent"], pick: (url) => talkTo(decodeURIComponent(url.slice("#agent/".length))) });

	// ⌘J or "/" opens it from anywhere on the canvas
	onSettled(() => {
		const key = (event: KeyboardEvent) => {
			const typing = (event.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
			if ((event.key.toLowerCase() === "j" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey)) {
				event.preventDefault();
				setComposerOpen(!open());
			}
		};
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	});

	// ---- @name: the agents whose names start with what was typed, chosen with the arrows and Enter
	const mentioned = () => {
		const now = mention();
		return now ? peopleAgents().filter((one) => one.name.toLowerCase().startsWith(now.typed)).slice(0, 6) : [];
	};
	const readMention = () => {
		if (!field) return;
		const found = mentionAt(field.value, field.selectionStart ?? field.value.length);
		setMention(found ? { ...found, chosen: 0 } : null);
	};
	const pickMention = (id: string) => {
		const now = mention();
		if (now && field) {
			// the name was a way to choose, not part of the message: it leaves the field
			const caret = field.selectionStart ?? field.value.length;
			write((field.value.slice(0, now.start) + field.value.slice(caret)).replace(/^\s+/, ""));
			field.setSelectionRange(now.start, now.start);
		}
		setMention(null);
		talkTo(id);
		field?.focus();
	};
	const startMention = () => {
		if (!field) return;
		const caret = field.selectionStart ?? field.value.length;
		const before = field.value.slice(0, caret);
		const lead = before && !/\s$/.test(before) ? " @" : "@";
		write(before + lead + field.value.slice(caret));
		field.focus();
		field.setSelectionRange(before.length + lead.length, before.length + lead.length);
		readMention();
	};

	const send = async () => {
		const to = agent();
		const message = text().trim();
		if (!to || !message || sending()) return;
		setSending(true);
		const [first, ...others] = about();
		const selection = first?.url.startsWith("#canvas/") ? (props.stage?.selection() ?? []) : [];
		try {
			// the first subject is what the turn is about; the others go along as things to look at
			await call("agent.send", { agent: to.id, message, ...(first ? { subject: first.url } : {}), selection, attachments: [...others.map((one) => one.url).filter((url) => url !== first?.url), ...attachments().map((one) => one.url)] });
			write("");
			setAttachments([]);
			setDropped([]);
			setAdded([]);
			// a new message takes the whole conversation back to its one line
			if (deck.workspace.composer.thread) setComposerThread(false);
		} catch (error) {
			notice(said(error));
		}
		setSending(false);
	};

	const attach = async (list: FileList | File[] | null) => {
		for (const file of Array.from(list ?? [])) {
			const bytes = new Uint8Array(await file.arrayBuffer());
			let binary = "";
			for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
			const saved = await attempt(call("asset.put", { project: props.canvas, name: file.name, base64: btoa(binary) }));
			if (saved?.url) setAttachments([...attachments(), { url: saved.url, name: file.name }]);
		}
	};

	const working = () => agent()?.status === "working" || agent()?.status === "asking";

	// ---- the thread with the current agent, read here once: its status shows folded and open
	const [events, setEvents] = createSignal<Said[]>([]);
	// which agent, held still: an effect runs again whenever what it reads is read anew, even to the same
	// value, and an update about the agent (its status, its line) must not read its thread from scratch
	const agentId = createMemo(() => agent()?.id);
	createEffect(agentId, (id) => {
		setEvents([]);
		if (!id) return;
		let stopped = false;
		// what arrives while the first answer is on its way is kept: the two are joined by their place in the thread
		const join = (more: Said[]) => setEvents((known) => [...known, ...more.filter((one) => !known.some((had) => had.seq === one.seq))].sort((a, b) => a.seq - b.seq));
		void call("agent.events", { agent: id }).then((list) => !stopped && join(list as Said[])).catch(() => undefined);
		const stopWatch = socket.watch(`#agent/${id}`);
		const stopEvents = socket.on("agent.event", (data) => {
			const { agent: from, event } = data as { agent: string; event: Said };
			if (from === id) join([event]);
		});
		return () => { stopped = true; stopWatch(); stopEvents(); };
	});
	const story = () => { const id = agentId(); return id ? deck.stories[agentUrl(id)] : undefined; };
	const rows = createMemo(() => rowsOf(events(), deck.settings.deck.folder, (story()?.made ?? []).map((one) => one.url)));
	const status = createMemo(() => statusOf(rows(), agent(), (url) => titleOfMade(url, story()?.made)));
	/** What the folded control reads in place of its placeholder: the status, while the agent works or asks. */
	const doing = createMemo(() => foldedStatus(status(), agent()));
	const panel = lingering(() => open() || null, 140);
	const keyDown = (event: KeyboardEvent) => {
		const picking = mention() ? mentioned() : [];
		if (picking.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			const now = mention()!;
			setMention({ ...now, chosen: (now.chosen + (event.key === "ArrowDown" ? 1 : picking.length - 1)) % picking.length });
		} else if (picking.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
			event.preventDefault();
			pickMention(picking[Math.min(mention()!.chosen, picking.length - 1)]!.id);
		} else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			void send();
		} else if (event.key === "Escape") {
			if (mention()) setMention(null);
			else setComposerOpen(false);
		}
	};
	return (
		<div class={["z-composer-row", { "z-composer-open": open() }]}>
			<Show when={!open()}>
				<button class="z-glass z-composer-folded" title={agent() ? (doing() ? `${doing()!.words}. Open the composer` : "Open the composer") : undefined} onClick={() => (agent() ? setComposerOpen(true) : void openApp("agents", { view: "new" }))}>
					<Show when={agent()} fallback={<span class="z-composer-ask">Create an agent to get started</span>}>
						{(to) => (
							<>
								<Face agent={to()} size={28} pulse={working()} />
								<Show when={doing()} fallback={<span class="z-composer-ask">Ask {to().name} about {aboutWords()}</span>}>
									<span class={["z-composer-ask z-composer-doing", { "z-composer-doing-tool": doing()?.tool }]} data-status={to().status}>
										<Show when={to().status === "asking"} fallback={<span class="z-spinner z-conversation-line-spin" />}><Icon icon={CircleHelp} size={15} class="z-accent" /></Show>
										<span class="z-composer-doing-words">{doing()?.words}</span>
									</span>
								</Show>
							</>
						)}
					</Show>
					<Kbd keys="⌘J" />
				</button>
			</Show>
			<Show when={panel.value()}>
				<div class={["z-composer-stack", { "z-leaving": panel.leaving() }]}>
					<Show when={lineShown() ? agent() : undefined}>{(to) => <For each={[to().id]}>{(id) => <Conversation agent={id} canvas={props.canvas} rows={rows()} status={status()} onHide={() => { setComposerLine(false); field?.focus(); }} onToggled={() => field?.focus()} />}</For>}</Show>
					<div class="z-panel z-composer" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void attach(event.dataTransfer?.files ?? null); }}>
						<div class="z-composer-about">
							<button class="z-chip z-chip-press z-to" title="Talk to another agent" onClick={chooseAgent}>
								<Face agent={agent()} size={20} />{agent()?.name ?? "No agent yet"}<Icon icon={ChevronDown} size={12} class="z-faint" />
							</button>
							<For each={about()}>
								{(one) => (
									<span class="z-chip z-about">
										<Show when={one.url.startsWith("#app/")} fallback={<Icon icon={one.icon} size={13} class="z-muted" />}><AppIcon app={appOf(one.url)} size={16} /></Show>
										<span class="z-about-words">{one.label}</span>
										<button class="z-chip-x" title="Leave this out" onClick={() => leaveOut(one)}><Icon icon={X} size={11} /></button>
									</span>
								)}
							</For>
							<For each={attachments()}>
								{(one) => (<span class="z-chip z-about"><Icon icon={FileText} size={13} class="z-muted" /><span class="z-about-words">{one.name}</span><button class="z-chip-x" title="Remove" onClick={() => setAttachments(attachments().filter((kept) => kept !== one))}><Icon icon={X} size={11} /></button></span>)}
							</For>
							<button class="z-chip z-chip-press z-about-add" title="Add something to talk about" onClick={addSubject}><Icon icon={Plus} size={13} /></button>
							<span class="z-space" />
							<Show when={!lineShown() && agent()}>
								<button class="z-icon-button z-composer-small z-composer-line-show" title={doing() ? `${doing()!.words}. Show the status line` : "Show the status line"} data-status={agent()?.status} onClick={() => { setComposerLine(true); field?.focus(); }}>
									<Icon icon={MessagesSquare} size={15} />
									<Show when={agent()?.status === "working"}><span class="z-composer-line-busy" /></Show>
									<Show when={agent()?.status === "asking"}><span class="z-composer-line-dot" /></Show>
								</button>
							</Show>
							<button class="z-icon-button z-composer-small" title="Fold away (Escape)" onClick={() => setComposerOpen(false)}><Icon icon={ChevronDown} /></button>
						</div>
						<div class="z-composer-entry">
							<Show when={mentioned().length > 0}>
								<div class="z-glass z-menu z-pop z-mentions" role="listbox" aria-label="Agents">
									<For each={mentioned()}>
										{(one, at) => (
											<button class={["z-menu-item", { "z-on": at() === Math.min(mention()?.chosen ?? 0, mentioned().length - 1) }]} role="option" onPointerDown={(event) => event.preventDefault()} onClick={() => pickMention(one.id)}>
												<Face agent={one} size={22} /><span class="z-menu-words">{one.name}<span class="z-muted">{one.brief ?? one.status}</span></span>
											</button>
										)}
									</For>
								</div>
							</Show>
							<textarea
								ref={(element) => { field = element; element.value = draft; queueMicrotask(() => element.focus()); }}
								class="z-composer-field"
								rows={1}
								placeholder={agent() ? `Message ${agent()!.name}` : "Make an agent first: open anything, then New agent"}
								aria-label="Message"
								onInput={(event) => { write(event.currentTarget.value); readMention(); }}
								onKeyDown={keyDown}
								onClick={readMention}
								onBlur={() => setMention(null)}
								onPaste={(event) => { if (event.clipboardData?.files.length) { event.preventDefault(); void attach(event.clipboardData.files); } }}
							/>
						</div>
						<div class="z-composer-tools">
							<input ref={files} type="file" multiple hidden onChange={(event) => { void attach(event.currentTarget.files); event.currentTarget.value = ""; }} />
							<input ref={pictures} type="file" accept="image/*" multiple hidden onChange={(event) => { void attach(event.currentTarget.files); event.currentTarget.value = ""; }} />
							<button class="z-icon-button" title="Attach files" onClick={() => files?.click()}><Icon icon={Paperclip} /></button>
							<button class="z-icon-button" title="Attach pictures" onClick={() => pictures?.click()}><Icon icon={Image} /></button>
							<button class="z-icon-button" title="Talk to another agent: type @ and its name" onClick={startMention}><Icon icon={AtSign} /></button>
							<span class="z-space" />
							<Show when={working()}>
								<button class="z-stop z-fade-in" title={`Stop ${agent()?.name ?? "the agent"}`} onClick={() => void attempt(call("agent.stop", { agent: agent()!.id }))}><Icon icon={Square} size={12} /></button>
							</Show>
							<button class={["z-send", { "z-send-busy": sending() }]} title="Send (Enter)" disabled={!text().trim() || !agent() || sending()} onClick={() => void send()}><Icon icon={ArrowUp} /></button>
						</div>
					</div>
				</div>
			</Show>
		</div>
	);
}
