// What kind of thing a deck URL points at, read from the URL alone, with the word and the icon each
// kind goes by wherever things are listed: open anything, a composer's menus, what an agent made.
// An app has an icon of its own where the page knows it (AppIcon.tsx); an agent is always its face.

import { AppWindow, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, File as PlainFile, FileMusic, Frame, Globe, LayoutGrid, PanelTop, Shapes, StickyNote, Type, Users } from "lucide";
import type { IconNode } from "lucide";

export type Kind = "canvas" | "card" | "item" | "app" | "agent" | "picture" | "video" | "sound" | "pdf" | "document" | "table" | "code" | "file" | "page";

export const KINDS: Record<Kind, { word: string; icon: IconNode }> = {
	canvas: { word: "Canvas", icon: LayoutGrid },
	card: { word: "Card", icon: PanelTop },
	item: { word: "Item", icon: Shapes },
	app: { word: "App", icon: AppWindow },
	agent: { word: "Agent", icon: Users },
	picture: { word: "Picture", icon: FileImage },
	video: { word: "Video", icon: FileVideo },
	sound: { word: "Sound", icon: FileMusic },
	pdf: { word: "PDF", icon: FileText },
	document: { word: "Document", icon: FileText },
	table: { word: "Table", icon: FileSpreadsheet },
	code: { word: "Code", icon: FileCode },
	file: { word: "File", icon: PlainFile },
	page: { word: "Web page", icon: Globe },
};

/** What some items of a canvas are called and drawn with, by their type; every other is an item. */
export const ITEM_KINDS: Record<string, { word: string; icon: IconNode }> = {
	frame: { word: "Frame", icon: Frame },
	text: { word: "Text", icon: Type },
	note: { word: "Note", icon: StickyNote },
	card: KINDS.card,
	browser: KINDS.app,
};

const ENDINGS: [Kind, RegExp][] = [
	["picture", /^(png|jpe?g|gif|webp|avif|svg)$/],
	["video", /^(mp4|webm|mov|m4v)$/],
	["sound", /^(mp3|wav|m4a|ogg|flac)$/],
	["pdf", /^pdf$/],
	["document", /^(md|markdown|txt|rtf|docx?|odt|pages)$/],
	["table", /^(csv|tsv|xlsx?|ods|numbers)$/],
	["code", /^(html?|css|m?jsx?|tsx?|json|py|rs|go|sh|toml|ya?ml|sql|c|h|cpp|java|rb)$/],
];

/** The kind of what a URL points at: a file's is told by how its name ends. */
export function kindOf(url: string): Kind {
	const held = /^#(canvas|card|item|app|agent)\//.exec(url)?.[1];
	if (held) return held as Kind;
	const file = /^(#asset\/|file:|\/pictures\/)/i.test(url);
	const ending = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(url.split("/").at(-1) ?? "")?.[1]?.toLowerCase() ?? "";
	const kind = ENDINGS.find(([, endings]) => endings.test(ending))?.[0];
	if (file) return kind ?? "file";
	// of what is elsewhere only a picture, a video or a sound is known by its address
	if (/^https?:/i.test(url)) return kind === "picture" || kind === "video" || kind === "sound" ? kind : "page";
	return kind ?? "file";
}

/** The last part of a file's address, as it reads: "plan.pdf". */
export function fileName(url: string): string {
	const last = url.replace(/^#/, "").split(/[?#]/)[0]!.split("/").at(-1)!;
	try {
		return decodeURIComponent(last);
	} catch {
		return last;
	}
}
