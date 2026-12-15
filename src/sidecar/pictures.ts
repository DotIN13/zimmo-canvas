// The pictures attached to a turn, read from the deck's assets: nothing outside them, and nothing
// larger than a model takes.

import { readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import type { Json } from "./contract.ts";

/** Pictures the models take as pictures, by file ending, and the most one may weigh. */
const PICTURES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const PICTURE_MOST = 5 * 1024 * 1024;

/** The files an agent attached that are pictures a model takes, each where it is on disk; the rest are left to their addresses. */
export function pictureFilesOf(attachments: unknown, deck: string): { path: string; type: string }[] {
	const files: { path: string; type: string }[] = [];
	const assets = resolve(deck, "assets");
	for (const url of Array.isArray(attachments) ? attachments : []) {
		if (typeof url !== "string" || !url.startsWith("#asset/")) continue;
		const path = resolve(assets, decodeURIComponent(url.slice("#asset/".length)));
		const type = PICTURES[extname(path).toLowerCase()];
		// only a file inside the deck's assets
		if (!type || !path.startsWith(assets + sep)) continue;
		try {
			if (statSync(path).size <= PICTURE_MOST) files.push({ path, type });
		} catch {}
	}
	return files;
}

/** The same pictures as the API's image parts, for a runtime that takes a picture in its message. */
export function picturesOf(attachments: unknown, deck: string): Json[] {
	const parts: Json[] = [];
	for (const { path, type } of pictureFilesOf(attachments, deck)) {
		try {
			parts.push({ type: "image", source: { type: "base64", media_type: type, data: readFileSync(path).toString("base64") } });
		} catch {}
	}
	return parts;
}
