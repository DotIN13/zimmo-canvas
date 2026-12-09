// An agent's face as a drawn picture or a photo (spec 3.10), kept in the agent's own record as SVG
// text. A drawing is the strokes the person made, in white on the face's colour. A photo is made
// small first (96 px across) and set inside an SVG, so both are shown the same way everywhere a
// face is. No page in the two functions that write the SVG.

/** The side of the square a face is drawn in. */
export const SIDE = 96;

/** One stroke: the points the pointer went through, in the square's own units. */
export type Stroke = [number, number][];

/** A path through a stroke's points; a single point is a dot. */
export function strokePath(stroke: Stroke): string {
	const round = (value: number) => Math.round(value * 10) / 10;
	const [first, ...rest] = stroke;
	if (!first) return "";
	const start = `M${round(first[0])} ${round(first[1])}`;
	return rest.length ? `${start}${rest.map(([x, y]) => `L${round(x)} ${round(y)}`).join("")}` : `${start}h0.01`;
}

/** The SVG of a drawn face: its strokes in white, round at their ends, on the colour of the face. */
export function drawnFace(strokes: Stroke[], color: string): string {
	const paths = strokes.map(strokePath).filter(Boolean);
	if (!paths.length) return "";
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}"><rect width="${SIDE}" height="${SIDE}" fill="${color.replace(/[^#\w(),.% -]/g, "")}"/><path d="${paths.join("")}" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

/** The SVG of a photo as a face: the picture, already made small, filling the square. */
export function photoFace(dataUrl: string): string {
	if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) return "";
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}"><image width="${SIDE}" height="${SIDE}" preserveAspectRatio="xMidYMid slice" href="${dataUrl}"/></svg>`;
}

/** A photo the person chose, cut square from its middle and made 96 px across, as a data URL. */
export async function smallPhoto(file: Blob): Promise<string> {
	const picture = await createImageBitmap(file);
	const side = Math.min(picture.width, picture.height);
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = SIDE * 2;
	canvas.getContext("2d")!.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
	picture.close();
	return canvas.toDataURL("image/webp", 0.82);
}
