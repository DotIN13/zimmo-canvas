// Sync in Settings, under Deck and sync (spec B.7): where this machine stands with the cloud, in a
// line of words, and what the person can do about it. Signing in shows a short code to type on any
// device; once in, the pane says the account, the machine and the account's one deck, lets sync be
// paused on this machine, lists what needs the person, the large files that wait to be asked for,
// the account's machines (each can be removed) and the canvases it shares (B.10). An account has
// one deck: signing in is joining it, and the pane says so before the person does. Everything is
// read with sync.status and sync.machines; a share is changed from its canvas, never from here.

import { Copy, Download, LogOut, RefreshCw, Trash2 } from "lucide";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { button, fieldRow, iconButton, toggle } from "../shared/controls.ts";
import { copy, fill, h, type Child } from "../shared/dom.ts";
import { askFirst, attempt, notice } from "../shared/panels.ts";
import { ago } from "../shared/time.ts";
import { count, size } from "../shared/values.ts";

/** Sync as sync.status answers it, as far as this pane reads it. */
export interface Status {
	on: boolean;
	state: "off" | "signed-out" | "waiting" | "joining" | "in-sync" | "sending" | "offline" | "problem";
	cloud?: string | null;
	account?: { id?: string; email?: string; name?: string } | null;
	machine?: { id?: string; name?: string } | null;
	/** The name the account's deck goes by in the cloud. */
	name?: string | null;
	waiting: number;
	problems: string[];
	code?: { code?: string; address?: string; until?: number } | null;
	large?: number;
	files?: { url: string; size: number }[];
	checked?: { at: number; compared: number; differed: string[] } | null;
}

/** A machine of the account, as sync.machines lists it. */
export interface Machine {
	id: string;
	name: string;
	made?: number;
	seen?: number;
	here?: boolean;
}

/** The account's deck as the cloud holds it, as sync.machines lists it. */
export interface CloudDeck {
	name?: string;
	/** The last of its changes the cloud holds: 0 until a machine has synced something. */
	number?: number;
	canvases?: { name: string; title: string; items: number }[];
	cards?: number;
}

/** The account's deck in a line: its name and what it holds, or that nothing of it is in the cloud yet. */
export function deckWords(deck: CloudDeck | null | undefined, name?: string | null): string {
	const called = deck?.name || name || "Your deck";
	if (!deck || !deck.number) return `${called}. Nothing is in the cloud yet`;
	return `${called}, ${count(deck.canvases?.length ?? 0, "canvas", "canvases")}`;
}

/** A share, as share.list answers it. */
export interface Shared {
	id: string;
	address?: string;
	title?: string;
	who?: unknown;
	version?: number;
	seen?: { count?: number };
	down?: boolean;
}

/** Where sync stands, in a line: what it says, and whether it is well, at work, waiting on the person or wrong. */
export function syncWords(status: Pick<Status, "state" | "waiting" | "problems" | "account">): { says: string; tone: "good" | "busy" | "quiet" | "bad" } {
	switch (status.state) {
		case "off":
			return { says: status.account ? "Sync is paused on this machine" : "Not signed in", tone: "quiet" };
		case "signed-out":
			return { says: "Not signed in", tone: "quiet" };
		case "waiting":
			return { says: "Waiting for the code to be typed", tone: "busy" };
		case "joining":
			return { says: "Joining your deck", tone: "busy" };
		case "in-sync":
			return { says: "Everything is synced", tone: "good" };
		case "sending":
			return { says: status.waiting > 0 ? `Syncing ${count(status.waiting, "change")}` : "Syncing", tone: "busy" };
		case "offline":
			return { says: status.waiting > 0 ? `Offline. ${count(status.waiting, "change")} will be sent when the cloud can be reached` : "Offline. Changes are kept here until the cloud can be reached", tone: "quiet" };
		case "problem":
			return { says: status.problems[0] ?? "Something needs a look", tone: "bad" };
	}
}

/** What the last comparison with the cloud found, in words. */
export function checkedWords(checked: Status["checked"], now: number = Date.now()): string {
	if (!checked) return "Not compared yet";
	const found = checked.differed.length ? `${count(checked.differed.length, "copy", "copies")} differed and ${checked.differed.length === 1 ? "was" : "were"} replaced` : "all the same";
	return `Compared ${count(checked.compared, "history", "histories")} ${ago(checked.at, now)}: ${found}`;
}

/** The sizes a large file may start at, in bytes. */
const MEGABYTE = 1024 * 1024;
const LARGE = [10, 50, 200, 1000].map((megabytes) => megabytes * MEGABYTE);

/** A size chosen in whole megabytes, as the list of sizes says it. */
export const megabytes = (bytes: number): string => (bytes >= 1000 * MEGABYTE ? `${Math.round(bytes / (1024 * MEGABYTE))} GB` : `${Math.max(1, Math.round(bytes / MEGABYTE))} MB`);

/** Who may look at a share, in words. */
export const lookers = (who: unknown): string => (Array.isArray(who) ? count(who.length, "person", "people") : "Anyone with the link");

export function syncPane(zimmo: Bridge): { element: HTMLElement; read(): Promise<void> } {
	const call = (name: string, args: Record<string, unknown> = {}) => (zimmo.call as (name: string, args: Record<string, unknown>) => Promise<unknown>)(name, args);
	const state = h("div", { class: "s-sync-state", role: "status" });
	const body = h("div", { class: "s-sync-body" });
	const element = h("div", { class: "s-sync" }, state, body);
	const cloud = h("input", { class: "z-input", placeholder: "https://cloud.example.com", "aria-label": "The cloud's address", inputmode: "url" });
	const on = toggle("Sync on this machine", false, (next) => void change(call("sync.set", { on: next })));
	const large = h("select", { class: "z-select", "aria-label": "Files over this size wait to be asked for", onchange: () => void change(call("sync.set", { large: Number(large.value) })) });
	let status: Status | undefined;
	let machines: Machine[] = [];
	let deck: CloudDeck | null = null;
	let shares: Shared[] = [];
	/** What was last drawn, so a field being typed in is left alone while nothing changed. */
	let drawn = "";

	/** Makes a change and draws what the core answers; a refusal is said in its own words. */
	async function change(doing: Promise<unknown>): Promise<void> {
		try {
			const answer = (await doing) as Status | undefined;
			if (answer && typeof answer === "object" && "state" in answer) status = answer;
		} catch (error) {
			notice(said(error), true);
		}
		await read();
	}

	const signIn = () => {
		const address = cloud.value.trim();
		if (!address && !status?.cloud) return void notice("Type the cloud's address first", true);
		void change(call("sync.signin", address ? { cloud: address } : {}));
	};

	const signOut = async () => {
		if (!(await askFirst({ title: "Sign this machine out?", words: "The deck stays here as it is, and stays your deck on your other machines. This machine stops syncing until it is signed in again.", action: "Sign out", danger: true }))) return;
		await change(call("sync.signout"));
	};

	const remove = async (machine: Machine) => {
		if (!(await askFirst({ title: `Remove ${machine.name}?`, words: "Its key stops working at once. What it holds stays on it, and it can be signed in again.", action: "Remove", danger: true }))) return;
		await attempt(call("sync.remove", { machine: machine.id }), `${machine.name} was removed`);
		await read();
	};

	const group = (title: string, ...rows: Child[]): Child => [h("h2", { class: "z-label s-group" }, title), h("div", { class: "a-fields" }, ...rows)];
	/** A row of a list: what it is, a line about it, and what can be done with it. */
	const row = (name: string, words: Child, action?: Child): HTMLElement => h("div", { class: "s-sync-row" }, h("span", { class: "s-sync-name", title: name }, name), h("span", { class: "s-sync-quiet" }, words), action ?? h("span"));

	function draw(): void {
		if (!status) return;
		const words = syncWords(status);
		state.className = `s-sync-state s-sync-${words.tone}`;
		fill(state, h("span", { class: "s-sync-dot", "aria-hidden": "true" }), h("span", null, words.says));
		const shown = JSON.stringify([status, machines, deck, shares]);
		if (shown === drawn) return;
		drawn = shown;

		if (status.state === "waiting" && status.code) {
			const code = status.code;
			fill(
				body,
				h(
					"div",
					{ class: "s-sync-code" },
					h("p", { class: "a-hint" }, "Open this address on any device, sign in there, and type the code. The password never reaches this machine."),
					h("a", { class: "s-sync-address", href: code.address ?? "", target: "_blank", rel: "noreferrer" }, code.address ?? ""),
					h("div", { class: "s-sync-digits", "aria-label": "The code" }, code.code ?? ""),
					h(
						"div",
						{ class: "s-sync-actions" },
						button("Copy the address", () => void copy(code.address ?? "").then((done) => done && notice("Copied")), { icon: Copy, small: true }),
						button("Cancel", () => void change(call("sync.signout")), { small: true }),
					),
				),
			);
			return;
		}

		if (!status.account) {
			if (document.activeElement !== cloud) cloud.value = status.cloud ?? cloud.value;
			fill(
				body,
				h("p", { class: "a-hint" }, "Sign in to keep one deck on every machine of yours. This machine joins your deck: what it holds is added to it, and nothing is lost. It works as it does now without an account."),
				h("div", { class: "a-fields" }, fieldRow("Cloud", cloud, button("Sign in", signIn, { primary: true, small: true }))),
			);
			return;
		}

		const sizes = [...new Set([...LARGE, ...(status.large ? [status.large] : [])])].sort((a, b) => a - b);
		fill(large, sizes.map((bytes) => h("option", { value: String(bytes), selected: bytes === status!.large }, megabytes(bytes))));
		on.set(status.on);
		const files = status.files ?? [];
		fill(
			body,
			group(
				"Account",
				fieldRow("Signed in as", status.account.email ?? status.account.name ?? status.account.id ?? "", button("Sign out", () => void signOut(), { icon: LogOut, small: true })),
				fieldRow("This machine", status.machine?.name ?? ""),
				fieldRow("Cloud", h("span", { class: "s-sync-quiet" }, status.cloud ?? "")),
				fieldRow("Your deck", h("span", { class: "s-sync-words" }, deckWords(deck, status.name))),
				fieldRow("Sync", h("span", { class: "s-sync-large" }, on.element, h("span", { class: "s-sync-words" }, status.on ? "On. Switch off to pause it on this machine" : "Paused on this machine"))),
				fieldRow("Large files", h("span", { class: "s-sync-large" }, large, h("span", { class: "s-sync-words" }, "and larger wait until asked for"))),
				fieldRow("Compared", h("span", { class: "s-sync-words" }, checkedWords(status.checked)), button("Check now", () => void change(call("sync.check")), { icon: RefreshCw, small: true })),
			),
			status.problems.length ? group("Needs a look", status.problems.map((problem) => h("p", { class: "a-error s-sync-problem" }, problem))) : null,
			files.length
				? group(
						"Waiting to be asked for",
						files.map((file) =>
							row(file.url.replace(/^#asset\//, ""), size(file.size), button("Fetch", () => void attempt(call("sync.fetch", { url: file.url }), "It arrives when the machine that has it is next online").then(read), { icon: Download, small: true })),
						),
					)
				: null,
			machines.length
				? group(
						"Machines",
						machines.map((machine) =>
							row(
								machine.name,
								machine.here ? "This machine" : machine.seen ? `Seen ${ago(machine.seen)}` : "Not seen yet",
								machine.here ? undefined : iconButton(Trash2, `Remove ${machine.name} from the account`, () => void remove(machine), { danger: true }),
							),
						),
					)
				: null,
			group(
				"Shared canvases",
				shares.length
					? shares.map((share) =>
							row(
								share.title ?? share.id,
								share.down ? h("span", { class: "s-sync-down" }, "Taken down by the cloud") : `${lookers(share.who)}. Looked at ${count(share.seen?.count ?? 0, "time")}`,
								iconButton(Copy, "Copy the link", () => void copy(share.address ?? "").then((done) => done && notice("Copied"))),
							),
						)
					: h("p", { class: "a-hint" }, "Nothing is shared. A canvas is shared from its own menu, as a copy with no code in it."),
			),
		);
	}

	async function read(): Promise<void> {
		try {
			status = (await call("sync.status")) as Status;
			if (status.account) {
				const [listed, shared] = await Promise.all([call("sync.machines").catch(() => null), call("share.list").catch(() => null)]);
				machines = ((listed as { machines?: Machine[] } | null)?.machines ?? machines).slice();
				if (listed) deck = (listed as { deck?: CloudDeck | null }).deck ?? null;
				shares = ((shared as { shares?: Shared[] } | null)?.shares ?? shares).slice();
			} else {
				machines = [];
				deck = null;
				shares = [];
			}
			draw();
		} catch (error) {
			drawn = "";
			fill(body, h("p", { class: "a-error" }, said(error)));
		}
	}

	return { element, read };
}
