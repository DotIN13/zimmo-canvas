// What the Share sheet says in words (spec B.10): what a copy holds and leaves out, who may look,
// how often a share was looked at, where a fork came from, and what taking a newer version did.
// Words only, so they can be checked without a page.

/** A share as the core answers it, as far as the sheet reads it. */
export interface Share {
	id: string;
	address?: string;
	title?: string;
	here?: boolean;
	who?: unknown;
	fork?: boolean;
	live?: boolean;
	follows?: string;
	licence?: string | null;
	version?: number;
	updated?: number;
	seen?: { count?: number; days?: Record<string, number> };
	down?: boolean;
	reports?: number;
	changed?: boolean;
}

/** The copy sharing would send, as share.preview answers it. */
export interface Preview {
	title?: string;
	items?: number;
	cards?: number;
	bytes?: number;
	left?: Record<string, number>;
}

/** Where a fork came from, as canvas.origin answers it. */
export interface Origin {
	address?: string;
	owner?: string | null;
	title?: string;
	version?: number;
	licence?: string | null;
	live?: boolean;
	trusted?: number | null;
	latest?: number | null;
	gone?: boolean;
}

const some = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

/** A size in bytes as a person reads it. */
export function sizeWords(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** What the copy holds, in a line. */
export function copyWords(preview: Preview): string {
	const cards = preview.cards ? `, ${some(preview.cards, "card")} as ${preview.cards === 1 ? "a picture" : "pictures"}` : "";
	return `${some(preview.items ?? 0, "item")}${cards}, ${sizeWords(preview.bytes ?? 0)}`;
}

/** What the copy leaves out, most first; empty when nothing was. */
export function leftWords(left: Record<string, number> | undefined): string[] {
	return Object.entries(left ?? {})
		.filter(([, count]) => count > 0)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([what, count]) => `${what} (${count})`);
}

/** The people's addresses typed in a field, each once, in the order typed; null when one is no address. */
export function people(typed: string): string[] | null {
	const all = typed.split(/[\s,;]+/).map((one) => one.trim().toLowerCase()).filter(Boolean);
	if (all.some((one) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(one))) return null;
	return [...new Set(all)];
}

/** Who may look at a share. */
export function whoWords(who: unknown): string {
	if (!Array.isArray(who)) return "Anyone with the link";
	return who.length === 0 ? "Nobody yet" : who.length <= 2 ? who.join(" and ") : `${who[0]} and ${who.length - 1} more`;
}

/** How a share stands, in a line under its link. */
export function shareWords(share: Share): string {
	if (share.down) return "Taken down by whoever runs the cloud. Nobody is shown it";
	const seen = share.seen?.count ?? 0;
	const parts = [`Version ${share.version ?? 1}`, seen === 0 ? "not looked at yet" : `looked at ${some(seen, "time")}`];
	if (share.follows === "current") parts.push("follows the canvas");
	if (share.fork === false) parts.push("no forking");
	if (share.live) parts.push("cards' code goes along");
	if (share.reports) parts.push(`reported ${some(share.reports, "time")}`);
	return parts.join(", ");
}

/** Where a fork came from and how it stands against its owner's share. */
export function originWords(origin: Origin): { from: string; stands: string; newer: boolean } {
	const from = `Forked from ${origin.title ? `"${origin.title}"` : "a shared canvas"}${origin.owner ? ` by ${origin.owner}` : ""}, version ${origin.version ?? 1}`;
	if (origin.gone) return { from, stands: "Its owner no longer shares it. The fork stays yours", newer: false };
	if (origin.latest == null) return { from, stands: "", newer: false };
	const newer = origin.latest > (origin.version ?? 0);
	return { from, stands: newer ? `Version ${origin.latest} is there to take` : "You have the newest version", newer };
}

/** What trust a fork has, and what can be done about it. */
export function trustWords(origin: Origin): { says: string; can: "trust" | "untrust" | "retrust" | null } {
	if (origin.trusted != null) {
		if (origin.live && origin.trusted !== origin.version) return { says: `Its cards run the code of version ${origin.trusted}. Version ${origin.version} runs nothing new until you trust it too`, can: "retrust" };
		return { says: "Trusted: its cards run their own code here", can: "untrust" };
	}
	if (!origin.live) return { says: "Its cards are pictures. Their code was not shared, so there is nothing to trust", can: null };
	return { says: "Its cards are pictures and run nothing. Trusting it lets them run their own code, with everything a card may do", can: "trust" };
}

/** What taking the owner's newer version did. */
export function takenWords(taken: { changed?: boolean; version?: number; added?: number; updated?: number; removed?: number; kept?: number }): string {
	if (taken.changed === false) return "You have the newest version";
	const parts = [taken.added ? `${taken.added} added` : "", taken.updated ? `${taken.updated} updated` : "", taken.removed ? `${taken.removed} removed` : ""].filter(Boolean);
	const kept = taken.kept ? `${some(taken.kept, "change")} of yours kept` : "";
	return `Version ${taken.version ?? ""} taken: ${[parts.join(", "), kept].filter(Boolean).join(". ") || "nothing to change"}`;
}
