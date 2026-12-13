// Versions (D.11): one is kept when typing pauses for a second, and on both sides of every write
// from outside. Looking at one changes nothing; putting one back is one change by the person, made
// as the smallest change between the two texts, so nothing round it is rewritten.

const words = (t) => t.split(/\s+/).filter(Boolean);

/** How many words came and went between two texts, for the version's line. */
function wordsChanged(a, b) {
	const x = words(a), y = words(b);
	let p = 0;
	while (p < x.length && p < y.length && x[p] === y[p]) p++;
	let s = 0;
	while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
	return { added: y.length - p - s, removed: x.length - p - s };
}

/** The smallest single change turning `a` into `b`: { from, to, insert }. */
export function smallestChange(a, b) {
	let p = 0;
	while (p < a.length && p < b.length && a[p] === b[p]) p++;
	let s = 0;
	while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
	return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

export function createVersions(doc, { onChange }) {
	doc.versions ??= [];
	let timer = 0;
	let n = doc.versions.length;

	function keep(text, who, why) {
		const last = doc.versions[doc.versions.length - 1];
		if (last && last.text === text) return last;
		const v = { n: ++n, time: Date.now(), who, why, text, ...wordsChanged(last?.text ?? "", text) };
		doc.versions.push(v);
		onChange?.();
		return v;
	}
	if (!doc.versions.length) keep(doc.text, "file", "as opened");

	return {
		keep,
		/** Typing goes on: a version is kept one second after it pauses. */
		typed(getText) {
			clearTimeout(timer);
			timer = setTimeout(() => keep(getText(), "you", "typing paused"), 1000);
		},
		/** Before a write from outside, what was typed so far is kept at once. */
		flush(text) { clearTimeout(timer); keep(text, "you", "before an outside write"); },
		list: () => [...doc.versions].reverse(),
		stop() { clearTimeout(timer); },
	};
}
