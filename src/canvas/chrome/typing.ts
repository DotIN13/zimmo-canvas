// Whether the person is typing somewhere on the page, for what should not come in over their words
// (a notification's banner, 3.20). Nothing here reads the deck, so it is checked on its own.

/** Whether an element takes typing. Read by its tag, not instanceof: an element in a frame is of the frame's own HTMLElement. */
const takesTyping = (element: Element | null): boolean => !!element && ((element as HTMLElement).isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));

/**
 * True while the person is typing somewhere: no banner then. An app's window is a frame of this
 * page's own: what has the keyboard inside it is asked, so a window merely pressed last does not
 * keep every banner away. A frame that cannot be looked into counts as typing.
 */
export function typing(root: Document = document): boolean {
	let active = root.activeElement;
	// a card's field is inside its shadow root
	while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
	if (active?.tagName === "IFRAME") {
		let inner: Document | null = null;
		try {
			inner = (active as HTMLIFrameElement).contentDocument;
		} catch {
			return true;
		}
		return inner ? typing(inner) : true;
	}
	return takesTyping(active);
}
