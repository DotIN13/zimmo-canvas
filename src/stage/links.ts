// Which of a canvas's targets are gone (spec 3.9): the cards and apps placed on it, and whatever
// its items' links point at outside it. Asked of whoever keeps the canvas, by the two calls every
// holder serves, so the shell and the cloud's viewer find broken links the same way.

import type { Holder } from "./holder.ts";

export async function brokenAmong(call: Holder["call"], canvas: string, placed: string[]): Promise<string[]> {
	const hrefs = new Set<string>(placed);
	const own = `#item/${canvas}/`;
	const gather = (item: { links?: { href?: string }[]; href?: string; children?: unknown[] }) => {
		for (const link of item.links ?? []) if (typeof link.href === "string" && link.href.startsWith("#") && !link.href.startsWith(own)) hrefs.add(link.href);
		if (typeof item.href === "string" && item.href.startsWith("#") && !item.href.startsWith(own)) hrefs.add(item.href);
		for (const child of item.children ?? []) if (child && typeof child === "object") gather(child as never);
	};
	gather((await call("canvas.read", { canvas }).catch(() => ({}))) as never);
	const broken: string[] = [];
	await Promise.all([...hrefs].map(async (href) => { if (!(await call("link.resolve", { url: href }).catch(() => ({ exists: true }))).exists) broken.push(href); }));
	return broken;
}
