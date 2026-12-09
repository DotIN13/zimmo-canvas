// An icon from the lucide set, drawn as the set draws it: 24 units, 2 unit strokes, round ends.
// One size per place keeps a row even: 16 in a control, 14 beside small words, 12 in a chip.

import type { IconNode } from "lucide";

const drawn = new WeakMap<IconNode, string>();

function markup(icon: IconNode): string {
	let made = drawn.get(icon);
	if (made === undefined) {
		made = icon.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([name, value]) => `${name}="${String(value)}"`).join(" ")}/>`).join("");
		drawn.set(icon, made);
	}
	return made;
}

/** `stroke` is the line's width in the icon's own 24 units; a very small icon wants a little more than 2 to read as heavy as the letters beside it. */
export function Icon(props: { icon: IconNode; size?: number; class?: string; stroke?: number }) {
	return <svg class={["z-icon", props.class]} width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={props.stroke ?? 2} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" innerHTML={markup(props.icon)} />;
}
