// What this page is changing of the windows right now, and the core does not know yet (spec 3.3).
//
// A drag is shown from the page at once and told to the core when it ends, while the whole workspace
// is read again at any time: a window brought to the front is enough. What was read then still has
// the window where it was before. So whatever this page changes of a window is held here from the
// moment it changes until the workspace has been read after the core took it, and is laid over every
// workspace that comes meanwhile: nothing the person holds moves but by their hand.

export interface Held<W> {
	/** Holds these fields of a window as the page shows them. The answer lets them go: call it once the core has them, or never will. */
	hold(id: string, fields: Partial<W>): () => void;
	/** Holds more of a window already held, for as long as what holds it does. */
	more(id: string, fields: Partial<W>): void;
	/** A read of the workspace begins: pass its number on with what it answered. */
	begin(): number;
	/** Lays what is held over the windows that came, in place. `read` is the number of the read they came with; left out, they came by themselves. */
	lay(windows: (W & { id: string })[], read?: number): void;
}

/** `again` is asked for a fresh read once something was let go. */
export function createHeld<W extends object>(again: () => void): Held<W> {
	const held = new Map<string, { fields: Partial<W>; holds: number; /** The first read that has what the core took. */ from: number }>();
	let reads = 0;
	const keep = (id: string, fields: Partial<W>) => {
		const one = held.get(id) ?? { fields: {}, holds: 0, from: 0 };
		Object.assign(one.fields, fields);
		held.set(id, one);
		return one;
	};
	return {
		hold(id, fields) {
			const one = keep(id, fields);
			one.holds++;
			let over = false;
			return () => {
				if (over) return;
				over = true;
				if (--one.holds > 0) return;
				one.from = reads + 1;
				again();
			};
		},
		more: (id, fields) => void keep(id, fields),
		begin: () => ++reads,
		lay(windows, read = 0) {
			for (const [id, one] of held) if (one.holds === 0 && read >= one.from) held.delete(id);
			for (const window of windows) {
				const one = held.get(window.id);
				if (one) Object.assign(window, one.fields);
			}
		},
	};
}
