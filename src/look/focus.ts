// Putting the keys into a field that was just made. A ref runs while the field is being made,
// before it is on the page, and focusing a field that is not on the page does nothing: so this
// waits until it is there, a frame at a time, and then focuses it and selects what is in it.

/** Focuses a field as soon as it is on the page, and selects its words; gives up after a second. */
export function focusWhenShown(field: HTMLInputElement | HTMLTextAreaElement, select = true): void {
	let frames = 0;
	const go = () => {
		if (!field.isConnected) {
			if (++frames < 60) requestAnimationFrame(go);
			return;
		}
		field.focus();
		if (select) field.select();
	};
	queueMicrotask(go);
}
