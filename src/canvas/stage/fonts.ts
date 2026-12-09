// The font files the engine draws with, as bytes. The engine shapes and measures text itself
// (spec C.1), so it is handed the files; the page never measures.
//
// The files are served beside the page, from public/fonts. The engine starts with Inter, the face
// a text has when it names none, in the weights canvases use, and JetBrains Mono. Words in a
// script those lack need a file of their own, which is large, so it is fetched only when a canvas
// has such words: the engine says which scripts it has no font for, and `loadScriptFont` fetches
// the file for one. A text in another family is drawn in Inter.

/** The files, in the order the engine tries them: a letter a text's own face lacks comes from the first that has it. */
const FILES = [
	"inter/latin-400-normal.ttf",
	"inter/latin-500-normal.ttf",
	"inter/latin-600-normal.ttf",
	"inter/latin-700-normal.ttf",
	"inter/latin-400-italic.ttf",
	"jetbrains-mono/latin-400-normal.ttf",
	"jetbrains-mono/latin-500-normal.ttf",
	"jetbrains-mono/latin-600-normal.ttf",
	"jetbrains-mono/latin-700-normal.ttf",
] as const;

let loading: Promise<Uint8Array[]> | undefined;

/** The engine's fonts, fetched once for the page. A file that cannot be fetched fails the whole load: half the fonts would draw every canvas wrong. */
export function loadFonts(): Promise<Uint8Array[]> {
	loading ??= Promise.all(FILES.map(fetchFont));
	// a failed load is tried again the next time it is asked for
	loading.catch(() => (loading = undefined));
	return loading;
}

async function fetchFont(file: string): Promise<Uint8Array> {
	const address = `${import.meta.env.BASE_URL}fonts/${file}`;
	const response = await fetch(address);
	if (!response.ok) throw new Error(`The font ${file} could not be fetched (${response.status} from ${address})`);
	return new Uint8Array(await response.arrayBuffer());
}

/**
 * The file for each script the engine may ask for beyond the ones it starts with. Noto Sans SC
 * draws Chinese; Noto Color Emoji draws emoji as colour pictures (its CBDT build, which the
 * engine's glyph texture takes as they are).
 */
const SCRIPT_FILES: Record<string, string> = {
	chinese: "noto-sans-sc/chinese-simplified-400-normal.ttf",
	emoji: "noto-color-emoji/NotoColorEmoji.ttf",
};

const scripts = new Map<string, Promise<Uint8Array>>();

/** The font file for a script the engine has no font for ("chinese", "emoji"), fetched once for the page. Rejects for a script there is no file for. */
export function loadScriptFont(script: string): Promise<Uint8Array> {
	const file = SCRIPT_FILES[script];
	if (!file) return Promise.reject(new Error(`There is no font file for the script ${script}`));
	let loading = scripts.get(script);
	if (!loading) {
		loading = fetchFont(file);
		scripts.set(script, loading);
		loading.catch(() => scripts.delete(script));
	}
	return loading;
}
