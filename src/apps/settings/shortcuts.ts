// The keyboard shortcuts of ZimmoCanvas, as a list to read (spec 3.13). They are what the shell
// and the editor answer to today (docs/EDITOR.md, "Keys"). The settings may name other keys for a
// shortcut by its id; where they do, the list shows the person's keys.

export interface Shortcut {
	id: string;
	/** Each way to do it, as the keys pressed together: "Shift Command G". */
	keys: string[];
	does: string;
}

export const SHORTCUTS: { group: string; shortcuts: Shortcut[] }[] = [
	{
		group: "Anywhere",
		shortcuts: [
			{ id: "launcher", keys: ["Command K"], does: "Open anything" },
			{ id: "find", keys: ["Command F"], does: "Find on this canvas" },
			{ id: "composer", keys: ["Command J", "/"], does: "Open or close the composer" },
			{ id: "windows", keys: ["Command `"], does: "Go round the windows of this desktop" },
			{ id: "escape", keys: ["Escape"], does: "Close what is open, or step out of one thing" },
		],
	},
	{
		group: "On a canvas",
		shortcuts: [
			{ id: "edit", keys: ["E"], does: "Edit mode" },
			{ id: "hand", keys: ["Space"], does: "Pan with the pointer, while held" },
			{ id: "fit", keys: ["0"], does: "Zoom to fit" },
			{ id: "actual", keys: ["1"], does: "Zoom to 100 percent" },
			{ id: "selection", keys: ["2"], does: "Zoom to the selection" },
		],
	},
	{
		group: "In edit mode",
		shortcuts: [
			{ id: "tools", keys: ["V", "H", "F", "T", "N", "R", "O", "A", "L", "K"], does: "Select, hand, frame, text, note, rectangle, ellipse, arrow, link, card" },
			{ id: "enter", keys: ["Enter"], does: "Go into the selected item" },
			{ id: "delete", keys: ["Delete", "Backspace"], does: "Remove the selection" },
			{ id: "nudge", keys: ["Arrows"], does: "Nudge by 1, with Shift by 10" },
			{ id: "order", keys: ["]", "["], does: "Forward and backward one step, with Option to the front and the back" },
			{ id: "all", keys: ["Command A"], does: "Select everything" },
			{ id: "duplicate", keys: ["Command D"], does: "Duplicate" },
			{ id: "group", keys: ["Command G", "Shift Command G"], does: "Group, ungroup" },
			{ id: "undo", keys: ["Command Z", "Shift Command Z"], does: "Undo, redo" },
			{ id: "clipboard", keys: ["Command C", "Command X", "Command V"], does: "Copy, cut, paste" },
		],
	},
];

/** The list with the person's own keys in place of ours, where the settings name any. */
export function shortcutsWith(own: unknown): { group: string; shortcuts: (Shortcut & { changed: boolean })[] }[] {
	const named = own && typeof own === "object" && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
	return SHORTCUTS.map(({ group, shortcuts }) => ({
		group,
		shortcuts: shortcuts.map((shortcut) => {
			const keys = named[shortcut.id];
			return typeof keys === "string" && keys.trim() ? { ...shortcut, keys: [keys.trim()], changed: true } : { ...shortcut, changed: false };
		}),
	}));
}
