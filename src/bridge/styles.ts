// One stylesheet for many shadow roots. A canvas holds many cards, and each root needs the same
// base styles: the sheet is made once from its text and every root adopts that one object, so the
// browser parses it once and keeps one copy.

/** Answers a function that gives the stylesheet to a root. A browser that cannot construct sheets gets a style element in each root instead. */
export function sharedStyles(css: string): (root: ShadowRoot) => void {
	let sheet: CSSStyleSheet | null | undefined;
	return (root) => {
		if (sheet === undefined) sheet = constructed(css);
		if (sheet) {
			root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
			return;
		}
		const style = document.createElement("style");
		style.textContent = css;
		root.prepend(style);
	};
}

function constructed(css: string): CSSStyleSheet | null {
	try {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		return sheet;
	} catch {
		return null;
	}
}
