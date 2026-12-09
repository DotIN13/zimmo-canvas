// Saying what a card or app exposes: its title, state, computed values and controls. A report goes
// out a little after something changed, so a slider that sets state sixty times a second makes ten
// reports, and only when what would be said differs from what was said last.

export interface Reporter {
	/** Something it exposes may have changed. */
	changed(): void;
	/** Stops for good; a report still waiting is dropped. */
	stop(): void;
}

/** How long changes gather before one report, in milliseconds. */
const GATHER = 100;

/** `read` gives what is exposed now, or undefined when there is nothing to say; `send` takes a report that differs from the last. */
export function makeReporter(read: () => unknown, send: (exposure: unknown) => void, gather: number = GATHER): Reporter {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last: string | undefined;
	let stopped = false;

	const report = () => {
		timer = undefined;
		if (stopped) return;
		const exposure = read();
		if (exposure === undefined) return;
		let text: string;
		try {
			text = JSON.stringify(exposure);
		} catch (error) {
			console.warn("What it exposes is not plain JSON, so nothing was reported:", error);
			return;
		}
		if (text === last) return;
		last = text;
		send(exposure);
	};

	return {
		changed() {
			if (stopped || timer !== undefined) return;
			timer = setTimeout(report, gather);
		},
		stop() {
			stopped = true;
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
		},
	};
}
