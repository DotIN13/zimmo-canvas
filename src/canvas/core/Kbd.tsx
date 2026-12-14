// A keystroke hint: the keys to press, in a small box. Letters are set in the interface font. The
// symbols (⌘ ⇧ ⌥ ↵ and the arrows) are not in that font's file, so a browser would borrow them
// from another face at another size and weight; they are drawn as icons instead, sized to the
// letters beside them.

import { For, Show } from "solid-js";
import { ArrowBigUp, ArrowDown, ArrowUp, Command, CornerDownLeft, Delete, Option } from "lucide";
import type { IconNode } from "lucide";
import { Icon } from "./Icon.tsx";

const SYMBOLS: Record<string, [IconNode, string]> = {
	"⌘": [Command, "Command"],
	"⇧": [ArrowBigUp, "Shift"],
	"⌥": [Option, "Option"],
	"↵": [CornerDownLeft, "Enter"],
	"↑": [ArrowUp, "Up"],
	"↓": [ArrowDown, "Down"],
	"⌫": [Delete, "Delete"],
};

/** Whether the page runs on a Mac (or an iPad or iPhone), where the shortcuts' key is Command. */
export const onMac = /Mac|iPhone|iPad/i.test((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent);

/** The shortcuts' key in words, before the key it goes with: "⌘" on a Mac, "Ctrl+" elsewhere. */
export const modKey = (): string => (onMac ? "⌘" : "Ctrl+");

/** The keys as they are said aloud: "Command K". */
function spoken(keys: string): string {
	return [...keys].map((key) => SYMBOLS[key]?.[1] ?? key).join(" ").replace(/([a-z]) (?=[a-z])/g, "$1");
}

/** `keys` is written as on a Mac's menu: "⌘K", "⇧⌘G", "↵", "esc". `plain` leaves the box out, for a menu's right column. */
export function Kbd(props: { keys: string; plain?: boolean }) {
	const parts = () => props.keys.split(/([⌘⇧⌥↵↑↓⌫])/).filter(Boolean);
	return (
		<kbd class={["z-kbd", { "z-kbd-plain": props.plain }]} aria-label={spoken(props.keys)}>
			<For each={parts()}>{(part) => <Show when={SYMBOLS[part]} fallback={<span>{part}</span>}>{(symbol) => <Icon icon={symbol()[0]} size={11} stroke={2.25} />}</Show>}</For>
		</kbd>
	);
}
