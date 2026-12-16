// Pictures made as small as they are drawn. A picture kept whole takes four bytes for every pixel it
// has, however few of them show.

/** A bitmap at most `longer` pixels along its longer side: the one given when it is no larger, else a smaller one, and the one given is closed. */
export async function smaller(bitmap: ImageBitmap, longer: number): Promise<ImageBitmap> {
	const size = fitted(bitmap.width, bitmap.height, longer);
	if (!size) return bitmap;
	try {
		return await createImageBitmap(bitmap, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high", premultiplyAlpha: "premultiply" });
	} finally {
		bitmap.close();
	}
}

/** The size that makes a picture's longer side `longer` pixels; null when it is no longer than that already. */
export function fitted(width: number, height: number, longer: number): { width: number; height: number } | null {
	const most = Math.max(width, height);
	if (!(most > longer)) return null;
	const part = longer / most;
	return { width: Math.max(1, Math.round(width * part)), height: Math.max(1, Math.round(height * part)) };
}
