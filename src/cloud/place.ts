// Where the viewer is, as its address says it (spec C.9): the deck's canvases, one canvas, or an
// item of a canvas to go to. The part after the # is the deck's own URL for the thing, so a link
// to a canvas on the cloud ends as the canvas's URL does on a machine.

export interface Place {
	/** The canvas shown; null for the list of them. */
	canvas: string | null;
	/** An item of it to select and show. */
	item?: string;
}

/** Reads the address: `#canvas/<name>` is a canvas, `#item/<canvas>/<id>` an item of one, anything else the list. */
export function placeIn(hash: string): Place {
	const part = (text: string) => {
		try {
			return decodeURIComponent(text);
		} catch {
			return text;
		}
	};
	const canvas = /^#canvas\/([^/?]+)$/.exec(hash);
	if (canvas) return { canvas: part(canvas[1]!) };
	const item = /^#item\/([^/]+)\/(.+)$/.exec(hash);
	if (item) return { canvas: part(item[1]!), item: part(item[2]!) };
	return { canvas: null };
}

/** The share a link opens: `/s/<id>` is one, by the id the cloud gave it; anything else is the person's own deck. */
export function shareIn(pathname: string): string | null {
	return /^\/s\/([a-z0-9]{8,64})\/?$/.exec(pathname)?.[1] ?? null;
}
