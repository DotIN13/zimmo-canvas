// The agents' runtimes in Settings, under Agents (spec E.2): each runtime the server can run, with
// what installs it. One that comes with ZimmoCanvas says so; one ZimmoCanvas installs for itself
// shows its version and Update now, or that it installs on first use with Install now; one that
// cannot run here says why. A switch keeps them up to date by themselves (agents.updates).

import { Download, RefreshCw } from "lucide";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { button, fieldRow, toggle } from "../shared/controls.ts";
import { fill, h } from "../shared/dom.ts";
import { notice } from "../shared/panels.ts";

/** A runtime as runtime.list answers it, as far as this pane needs. */
export interface Listed {
	runtime: string;
	title?: string;
	ready: boolean;
	why?: string;
	install?: { managed: boolean; installed: boolean; versions: Record<string, string> };
}

/** What a runtime's row says: its state in words, and what its button does, if it has one. */
export function runtimeWords(one: Listed): { says: string; action?: "install" | "update"; bad?: boolean } {
	if (!one.install?.managed) return one.ready ? { says: "Comes with ZimmoCanvas" } : { says: one.why ?? "Cannot run on this server", bad: true };
	if (!one.install.installed) return { says: "Installs on first use", action: "install" };
	const versions = Object.values(one.install.versions);
	const said = versions.length === 1 ? `Version ${versions[0]}` : versions.length ? `Versions ${versions.join(", ")}` : "Installed";
	return one.ready ? { says: said, action: "update" } : { says: `${said}. ${one.why ?? "Cannot run on this server"}`, action: "update", bad: true };
}

export function runtimesPane(zimmo: Bridge, set: (change: Record<string, unknown>) => Promise<void>): { element: HTMLElement; show(updates: boolean): void; read(): Promise<void> } {
	const list = h("div", { class: "a-fields s-runtimes" });
	const updates = toggle("Update runtimes automatically", true, (next) => void set({ agents: { updates: next } }));
	const element = h("div", { class: "s-runtimes-pane" }, h("h2", { class: "z-label s-group" }, "Runtimes"), list, h("div", { class: "a-fields" }, fieldRow("Update automatically", updates.element)));
	/** Runtimes being installed or updated now, so their buttons wait. */
	const busy = new Set<string>();
	let shown: Listed[] = [];
	const draw = () =>
		fill(
			list,
			shown.map((one) => {
				const words = runtimeWords(one);
				const working = busy.has(one.runtime);
				const action = words.action
					? button(working ? (words.action === "install" ? "Installing…" : "Updating…") : words.action === "install" ? "Install now" : "Update now", () => void run(one), {
							icon: words.action === "install" ? Download : RefreshCw,
							small: true,
						})
					: null;
				if (action) action.disabled = working;
				return h("div", { class: "s-runtime" }, h("span", { class: "s-runtime-name" }, one.title ?? one.runtime), h("span", { class: `s-runtime-says${words.bad ? " s-runtime-bad" : ""}`, title: words.says }, words.says), action ?? h("span"));
			}),
		);
	const run = async (one: Listed) => {
		busy.add(one.runtime);
		draw();
		try {
			const done = (await zimmo.call("runtime.install", { runtime: one.runtime })) as { updated?: boolean };
			notice(done.updated ? `${one.title ?? one.runtime} is up to date now` : `${one.title ?? one.runtime} was up to date`);
		} catch (error) {
			notice(said(error), true);
		}
		busy.delete(one.runtime);
		await read();
	};
	async function read(): Promise<void> {
		try {
			shown = (await zimmo.call("runtime.list", {})) as unknown as Listed[];
			draw();
		} catch (error) {
			fill(list, h("p", { class: "a-error" }, said(error)));
		}
	}
	return { element, show: (on) => updates.set(on), read };
}
