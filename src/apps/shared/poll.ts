// Reading the core again and again while the app is awake. An app hears only its own view and
// state through the bridge, so what must stay current (stories, exposed values, a file's hash) is
// read on a clock: once at the start, then after each wait, never two reads at once, and not at
// all while the app is asleep or taken down.

import type { Bridge } from "./app.ts";

export interface Poll {
	/** Reads now, without waiting for the clock. */
	now(): void;
	stop(): void;
}

export function whileAwake(zimmo: Pick<Bridge, "view" | "on" | "signal">, wait: number, read: () => Promise<void> | void): Poll {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reading = false;
	let again = false;
	let stopped = false;

	const run = async () => {
		timer = undefined;
		if (stopped || !zimmo.view.awake) return;
		if (reading) return void (again = true);
		reading = true;
		try {
			await read();
		} catch (error) {
			// One failed read is not the end: the next one may get through.
			console.warn(error);
		}
		reading = false;
		if (stopped) return;
		if (again) {
			again = false;
			return void run();
		}
		if (zimmo.view.awake) timer = setTimeout(run, wait);
	};
	const stop = () => {
		stopped = true;
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
	};

	zimmo.on("view", (_view, changed) => {
		if (changed.includes("awake") && zimmo.view.awake && timer === undefined) void run();
	});
	zimmo.signal.addEventListener("abort", stop);
	void run();
	return {
		now() {
			if (timer !== undefined) clearTimeout(timer);
			void run();
		},
		stop,
	};
}
