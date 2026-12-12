// The library (3.19): Preview opened on nothing. The same places Documents lists (the deck's
// assets, and the folders of this device the person added in Settings) showing their PDFs, and
// the recent ones, read from the app's instances (D.12). Pressing a PDF opens it in its own window.

import { Clock, FileText, Folder } from "lucide";
import type { Bridge } from "../shared/app.ts";
import { ICON } from "../shared/controls.ts";
import { h, icon } from "../shared/dom.ts";
import { attempt } from "../shared/panels.ts";
import { ago } from "../shared/time.ts";
import { size } from "../shared/values.ts";

interface Entry {
	name: string;
	folder?: boolean;
	size?: number;
	changed?: number;
}

/** A file's URL from the deck path it was listed under: "assets/papers/a.pdf" is "#asset/papers/a.pdf". */
export function fileUrl(path: string): string {
	if (path.startsWith("file://")) return path;
	return `#asset/${path.replace(/^assets\//, "").split("/").map(encodeURIComponent).join("/")}`;
}

/** The PDFs under a folder, a few folders deep. */
export async function pdfsUnder(zimmo: Bridge, folder: string, depth = 3): Promise<{ url: string; name: string; where: string; size?: number; changed?: number }[]> {
	const entries = (await zimmo.call("file.list", { path: folder }).catch(() => [])) as Entry[];
	const out: { url: string; name: string; where: string; size?: number; changed?: number }[] = [];
	for (const entry of entries) {
		const path = `${folder.replace(/\/$/, "")}/${entry.name}`;
		if (entry.folder && depth > 0 && !entry.name.startsWith(".")) out.push(...(await pdfsUnder(zimmo, path, depth - 1)));
		else if (/\.pdf$/i.test(entry.name)) out.push({ url: path.startsWith("file://") ? path : fileUrl(path), name: entry.name, where: folder, size: entry.size, changed: entry.changed });
	}
	return out;
}

export async function showLibrary(zimmo: Bridge, root: HTMLElement): Promise<void> {
	const list = h("div", { class: "p-library" });
	root.append(h("div", { class: "a-top" }, h("h1", { class: "a-title" }, "Preview"), h("span", { class: "z-muted" }, "PDFs in the deck and on this device")), list);
	zimmo.expose({ title: "Preview" });
	const open = (url: string) => void attempt(zimmo.call("window.open", { url }));
	const row = (url: string, name: string, line: string, drawing = FileText) => h("button", { class: "a-item", type: "button", "data-url": url, onclick: () => open(url) }, icon(drawing, ICON.row), h("span", { class: "a-item-words" }, h("b", null, name), h("span", null, line)));

	const recent = ((await zimmo.call("state.instances", { url: zimmo.self }).catch(() => [])) as { open: string; used: number }[]).slice(0, 8);
	const settings = (await zimmo.call("settings.read", {}).catch(() => ({}))) as { places?: string[] };
	const groups: [string, Node[]][] = [];
	if (recent.length) groups.push(["Recent", recent.map((r) => row(r.open, decodeURIComponent(r.open.split("/").pop() ?? r.open), `Opened ${ago(r.used)}`, Clock))]);
	const assets = await pdfsUnder(zimmo, "assets");
	groups.push(["In this deck", assets.length ? assets.map((f) => row(f.url, f.name, [f.where.replace(/^assets\/?/, "") || "assets", f.size ? size(f.size) : ""].filter(Boolean).join(", "))) : [h("p", { class: "a-hint" }, "No PDFs in the deck's assets yet.")]]);
	for (const place of settings.places ?? []) {
		const found = await pdfsUnder(zimmo, place, 1);
		groups.push([decodeURIComponent(place.replace(/^file:\/\//, "").split("/").filter(Boolean).pop() ?? place), found.length ? found.map((f) => row(f.url, f.name, f.size ? size(f.size) : "")) : [h("p", { class: "a-hint" }, "No PDFs here.")]]);
	}
	list.replaceChildren(...groups.map(([title, rows]) => h("section", { class: "a-section" }, h("h2", null, title), rows)));
	if (!(settings.places ?? []).length) list.append(h("p", { class: "a-hint p-places" }, icon(Folder, ICON.small), " Folders of this device are added in Settings, under places."));
}
