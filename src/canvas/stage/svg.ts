// An SVG image fill, turned into pixels on the page's own thread.
//
// The worker that paints tiles decodes pictures with createImageBitmap, which reads PNG, JPEG, WebP
// and GIF but not SVG: a worker has no image element to draw an SVG with. So the worker hands an
// SVG's text here, and this draws it through an <img> and gives back a bitmap.

/** The longer side an SVG is drawn at: sharp at the zooms a fill is seen at, small enough to keep. */
const LONGER_SIDE = 1024;

/** The SVG's text drawn into a bitmap, 1024 px along its longer side (its own size when larger, to 2048), alpha multiplied in. */
export async function drawSvg(text: string): Promise<ImageBitmap> {
	const address = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
	try {
		const image = new Image();
		image.src = address;
		await image.decode();
		const [natural, naturalHeight] = sizeOf(text, image.naturalWidth, image.naturalHeight);
		const longer = Math.max(natural, naturalHeight, 1);
		const scale = Math.min(Math.max(longer, LONGER_SIDE), 2048) / longer;
		return await createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(natural * scale)), resizeHeight: Math.max(1, Math.round(naturalHeight * scale)), premultiplyAlpha: "premultiply" });
	} finally {
		URL.revokeObjectURL(address);
	}
}

/** Its size: what the browser read, else its viewBox, else a square. An SVG with only a viewBox reads as 0 by 0 in some browsers. */
export function sizeOf(text: string, width: number, height: number): [number, number] {
	if (width > 0 && height > 0) return [width, height];
	const box = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text);
	if (box) return [Number(box[1]), Number(box[2])];
	return [LONGER_SIDE, LONGER_SIDE];
}

/** True when a fetched picture is an SVG: by its type, its address, or how its text begins. */
export function isSvg(type: string, url: string, head: string): boolean {
	return type.includes("svg") || /\.svg(\?|#|$)/i.test(url) || /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head);
}
