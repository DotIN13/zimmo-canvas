// What main.ts uses of the editor carried from the Documents mockup (editor.js).
import type { EditorView } from "@codemirror/view";

export interface EditOutside {
	from: number;
	removed: string;
	added: string;
}

export interface DocumentEditor {
	view: EditorView;
	text(): string;
	setMode(mode: "formatted" | "plain"): void;
	setReadOnly(readOnly: boolean): void;
	setCaller(key: string, who: { name: string; color: string }): void;
	land(edits: EditOutside[], by?: string): void;
	restore(next: string): void;
	find(): void;
	findWords(words: string): number;
	replace(next: string): void;
	edits(): { id: string; caller: string; from: number; to: number; added: string; removed: string }[];
	step(direction: 1 | -1): boolean;
	all(accept: boolean): void;
	place(at: number): void;
	caret(): number;
	focus(): void;
	destroy(): void;
}

export function createEditor(
	parent: HTMLElement,
	options: {
		text: string;
		readOnly?: boolean;
		mode?: "formatted" | "plain";
		pictureAddress?: (src: string) => string;
		findPanel?: (view: EditorView) => import("@codemirror/view").Panel;
		onChange?: (text: string, byPerson: boolean) => void;
		onReview?: (waiting: number) => void;
		onCaret?: (at: number) => void;
		onSettle?: (caller: string, accept: boolean) => void;
	},
): DocumentEditor;
