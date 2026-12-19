// A file sent to the deck's assets (asset.put), saying how far it is. A small one goes in one call.
// A larger one goes in parts, each answered before the next is sent, so what was sent is what the
// core has, and nothing as large as the file crosses the socket at once. The deck takes a file up
// to 2 GB, and one over 64 MB only after the person said so: it takes a while and that much room.

import type { Json } from "../../api/gen/api.ts";
import type { Question } from "./panels.ts";

/** How many bytes go in one call. */
export const PART = 512 * 1024;

/** How many go in one call of a file the person was asked about: fewer, larger calls get it there sooner. */
export const LARGE_PART = 4 * 1024 * 1024;

/** The largest file the deck takes. */
export const LARGEST = 2 * 1024 * 1024 * 1024;

/** Past this size the person is asked before a file is sent. */
export const ASKS_PAST = 64 * 1024 * 1024;

/** A file's size in words: "640 KB", "81 MB", "1.2 GB". */
export function sizeWords(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
	if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The files to send among those chosen. One over 2 GB is left out, and `refuse` hears why. Those
 * over 64 MB go only when the person agrees, asked once for all of them; the smaller ones go
 * either way.
 */
export async function filesToSend(files: File[], ask: (question: Question) => Promise<boolean>, refuse: (words: string) => void): Promise<File[]> {
	const over = files.filter((file) => file.size > LARGEST);
	// rounded up, so one a little over is never said to be 2 GB
	if (over.length === 1) refuse(`${over[0]!.name} is ${Math.ceil((over[0]!.size / 1024 ** 3) * 10) / 10} GB: the largest file the deck takes is 2 GB`);
	else if (over.length > 1) refuse(`${over.length} files are larger than 2 GB, the largest the deck takes`);
	const fits = files.filter((file) => file.size <= LARGEST);
	const large = fits.filter((file) => file.size > ASKS_PAST);
	if (large.length === 0) return fits;
	const rest = fits.length - large.length;
	const all = sizeWords(large.reduce((sum, file) => sum + file.size, 0));
	const what = large.length === 1 ? `It is ${all}` : `${large.map((file) => `${file.name} (${sizeWords(file.size)})`).join(", ")}: ${all} in all`;
	const others = rest === 0 ? "" : rest === 1 ? " The other file is uploaded either way." : ` The other ${rest} files are uploaded either way.`;
	const agreed = await ask({
		title: large.length === 1 ? `Upload ${large[0]!.name}?` : `Upload ${large.length} large files?`,
		words: `${what}. That takes a while to upload, and as much room in the deck.${others}`,
		action: "Upload",
	});
	return agreed ? fits : fits.filter((file) => file.size <= ASKS_PAST);
}

/** Bytes as base64, a piece at a time: a call with every byte as an argument overflows the stack. */
function base64(bytes: Uint8Array): string {
	let binary = "";
	for (let place = 0; place < bytes.length; place += 0x8000) binary += String.fromCharCode(...bytes.subarray(place, place + 0x8000));
	return btoa(binary);
}

/**
 * Saves a file under a project of the deck's assets and answers its `#asset/` address. `told` hears
 * how many of its bytes the core has, after each part. A `signal` that fires stops it between two
 * parts: the answer is then undefined, and nothing is saved. Parts already sent are given up, here
 * and when a part fails, so the core does not keep half a file waiting.
 */
export async function putFile(
	call: (name: "asset.put", args: Json) => Promise<unknown>,
	file: File,
	project: string,
	told?: (sent: number, size: number) => void,
	signal?: AbortSignal,
): Promise<string | undefined> {
	const size = file.size > ASKS_PAST ? LARGE_PART : PART;
	let upload: string | undefined;
	let sent = 0;
	const giveUp = () => void (upload && call("asset.put", { upload, stop: true }).catch(() => undefined));
	told?.(0, file.size);
	try {
		do {
			if (signal?.aborted) return giveUp(), undefined;
			const part = new Uint8Array(await file.slice(sent, sent + size).arrayBuffer());
			const more = sent + part.length < file.size;
			// a file cut short under us would otherwise be asked for its rest for ever
			if (more && part.length === 0) throw new Error(`${file.name} changed while it was uploading: send it again`);
			const answer = (await call("asset.put", { project, name: file.name, base64: base64(part), ...(more ? { more } : {}), ...(upload ? { upload } : {}) })) as { url?: string; upload?: string };
			sent += part.length;
			told?.(sent, file.size);
			if (!more) return answer.url;
			upload = answer.upload;
			if (!upload) throw new Error("The file was not taken in parts: update ZimmoCanvas and send it again");
		} while (sent < file.size);
	} catch (error) {
		giveUp();
		throw error;
	}
	return undefined;
}
