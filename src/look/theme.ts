// Light and dark fade as one (spec 3.13): every surface's colours ease to the new theme over the
// same time, the canvas's ground included. The engine leaves its drawing canvas clear, so the ground
// under it is the page's background and fades with the rest; what is drawn on the canvas changes at
// once. With reduced motion the kit's times are nothing, and everything switches at once.

/** The colours that ease, all over the same time, while the theme changes. */
const EASE = ["background-color", "color", "border-color", "outline-color", "fill", "stroke", "box-shadow", "text-decoration-color"].map((property) => `${property} var(--z-calm) var(--z-ease)`).join(", ");
const FADE = `*, *::before, *::after { transition: ${EASE} !important; }`;

/** How long the fade rule stays: the kit's calm time and a little. */
const FADE_FOR = 320;

/**
 * Puts a theme in, in `scope` (a document or a shadow root), with every colour easing to it over the
 * same time, whatever transitions its elements have of their own for hover and press; those are
 * theirs again once the fade is over.
 */
export function switchTheme(scope: Document | ShadowRoot, change: () => void): void {
	const owner = scope instanceof Document ? scope : scope.ownerDocument;
	const style = owner.createElement("style");
	style.textContent = FADE;
	(scope instanceof Document ? scope.head : scope).append(style);
	// the rule is in force before the colours change, so they ease from the old ones
	void (scope instanceof Document ? scope.documentElement : (scope.host as HTMLElement)).offsetHeight;
	change();
	(owner.defaultView ?? window).setTimeout(() => style.remove(), FADE_FOR);
}
