// The files of the projects the open files belong to, as a tree: folders first, a folder read when
// it is opened, the open file marked and brought into view, and the files an agent changed told by
// their colour and a dot.

import { ChevronDown, ChevronRight, Folder, FolderOpen, type IconNode } from "lucide";
import type { Bridge } from "../shared/app.ts";
import { h, icon, morph, type Child } from "../shared/dom.ts";
import { KINDS, kindOf } from "../../look/kinds.ts";
import { foldersTo, nameOf } from "./paths.ts";

interface Entry {
	name: string;
	folder?: boolean;
}

export interface Tree {
	element: HTMLElement;
	/** The names in a folder, read once and kept until it is opened again. */
	names(folder: string): Promise<string[]>;
	/** Shows a file where it is, in its project. */
	reveal(path: string, project: string): Promise<void>;
	/** The files an agent changed, by path. */
	changed(paths: string[]): void;
}

/** What a file's icon is coloured by: its language's own colour, near enough to be known by. */
const tint = (name: string): string => {
	const end = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
	if (/^(ts|tsx|mts|cts|css|scss|py)$/.test(end)) return "blue";
	if (/^(js|jsx|mjs|cjs|json|jsonl)$/.test(end)) return "yellow";
	if (/^(html?|svg|xml|rs|swift|vue)$/.test(end)) return "orange";
	if (/^(png|jpe?g|webp|gif|avif|mp4|mov|webm)$/.test(end)) return "violet";
	if (/^(sh|zsh|bash|go|csv|xlsx?)$/.test(end)) return "green";
	return "";
};

export function tree(zimmo: Bridge, open: (path: string) => void): Tree {
	const element = h("div", { class: "c-tree", role: "tree", "aria-label": "Files" });
	const read = new Map<string, Entry[]>();
	const expanded = new Set<string>();
	let projects: string[] = [];
	let current = "";
	let edited = new Set<string>();

	const list = async (folder: string, again = false): Promise<Entry[]> => {
		if (!again && read.has(folder)) return read.get(folder)!;
		const address = `file://${folder.split("/").map(encodeURIComponent).join("/")}`;
		const entries = ((await zimmo.call("file.list", { path: address }).catch(() => [])) as Entry[]).toSorted((a, b) => Number(!!b.folder) - Number(!!a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
		read.set(folder, entries);
		return entries;
	};
	const toggle = (folder: string) => {
		if (expanded.delete(folder)) return draw();
		expanded.add(folder);
		draw();
		// read again each time it opens: an agent may have put files there since
		void list(folder, true).then(draw);
	};
	const row = (path: string, name: string, depth: number, drawing: IconNode, folder: boolean, project = false): Child => {
		const on = expanded.has(path);
		const touched = folder ? [...edited].some((one) => one.startsWith(`${path}/`)) : edited.has(path);
		return h(
			"button",
			{ class: "c-row", type: "button", role: "treeitem", "aria-expanded": folder ? String(on) : undefined, "aria-selected": String(path === current), "aria-level": depth + 1, "data-project": project, "data-changed": touched, title: path, style: `--depth:${depth}`, onclick: () => (folder ? toggle(path) : open(path)) },
			folder ? icon(on ? ChevronDown : ChevronRight, 14) : h("span", { class: "c-gap" }),
			!project && h("span", { class: "c-kind", "data-tint": folder ? "" : tint(name) }, icon(drawing, 15)),
			h("span", { class: "c-name" }, name),
			touched && h("span", { class: "c-dot", title: folder ? "Holds files the agent changed" : "Changed by the agent" }),
		);
	};
	const inside = (folder: string, depth: number): Child[] =>
		(read.get(folder) ?? []).flatMap((entry) => {
			const path = `${folder}/${entry.name}`;
			if (!entry.folder) return [row(path, entry.name, depth, KINDS[kindOf(`file://${path}`)].icon, false)];
			return [row(path, entry.name, depth, expanded.has(path) ? FolderOpen : Folder, true), ...(expanded.has(path) ? inside(path, depth + 1) : [])];
		});
	const draw = () => morph(element, projects.map((project) => [row(project, nameOf(project), 0, Folder, true, true), expanded.has(project) && inside(project, 1)]));

	element.addEventListener("keydown", (event) => {
		const rows = [...element.querySelectorAll<HTMLElement>(".c-row")];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		if (at < 0) return;
		const here = rows[at]!;
		if (event.key === "ArrowDown") rows[at + 1]?.focus();
		else if (event.key === "ArrowUp") rows[at - 1]?.focus();
		else if (event.key === "ArrowRight" && here.getAttribute("aria-expanded") === "false") here.click();
		else if (event.key === "ArrowLeft" && here.getAttribute("aria-expanded") === "true") here.click();
		else return;
		event.preventDefault();
	});

	return {
		element,
		names: async (folder) => (await list(folder)).map((entry) => entry.name),
		async reveal(path, project) {
			current = path;
			if (!projects.includes(project)) projects = [...projects, project];
			const folders = foldersTo(path, project);
			await Promise.all(folders.map((folder) => list(folder)));
			for (const folder of folders) expanded.add(folder);
			// one made since the folder was read
			const last = folders.at(-1);
			if (last && !read.get(last)?.some((entry) => `${last}/${entry.name}` === path)) await list(last, true);
			draw();
			element.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
		},
		changed(paths) {
			edited = new Set(paths);
			draw();
		},
	};
}
