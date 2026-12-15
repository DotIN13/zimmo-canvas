// The cursors the engine names (spec 5.4, C.8) that CSS lacks, as small pictures: turn. Every other
// name is a CSS cursor already; "auto" leaves the cursor to what is under the pointer (a card's own).

const picture = (svg: string, x: number, y: number, fallback: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`;

/** Just outside a corner of the selection: a drag turns it. */
const TURN = picture(
	'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M5 14a7 7 0 1 0 2-7" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/><path d="M5 14a7 7 0 1 0 2-7" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round"/><path d="M3 4l5 3-5 3z" fill="black" stroke="white" stroke-width="1"/></svg>',
	12,
	12,
	"alias",
);

/** The CSS for a cursor the engine names. */
export function cursorCss(name: string): string {
	if (name === "turn") return TURN;
	if (name === "auto") return "";
	return name;
}
