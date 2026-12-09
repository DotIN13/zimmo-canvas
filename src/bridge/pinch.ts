// Keeps a trackpad pinch from zooming the browser's page.
//
// A pinch reaches a page as a wheel event with the Control key held (Chrome, Firefox, Edge) or as
// gesture events (Safari). Over the canvas the stage takes it and zooms the canvas; anywhere else
// in ZimmoCanvas (the toolbars, a panel, a window, an app in its frame) the browser would zoom the
// whole page, toolbars and all. This turns that off for one window. What the page's own code does
// with the event is untouched: a map in an app still hears the wheel and may zoom itself.

/** Stops pinches and Control or Command with the wheel from zooming the page of `target`. The answer takes the guard away. */
export function guardPinch(target: Window): () => void {
	const stop = new AbortController();
	const options = { passive: false, signal: stop.signal } as const;
	target.addEventListener("wheel", (event) => {
		if (event.ctrlKey || event.metaKey) event.preventDefault();
	}, options);
	for (const name of ["gesturestart", "gesturechange", "gestureend"]) target.document.addEventListener(name, (event) => event.preventDefault(), options);
	return () => stop.abort();
}
