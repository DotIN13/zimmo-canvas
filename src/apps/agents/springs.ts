// How the Agents layer moves (spec 3.6, rules/agents.json): on springs, not on timed glides. What
// moves keeps its speed when it is sent somewhere else on the way, goes a hair past where it was
// sent, and settles. One loop steps everything that moves, and stops once all of it is at rest.

import rules from "../../../rules/agents.json";

/** The longest step worked out at once, in seconds: a slow frame is taken in several. */
const STEP = 1 / 120;
/** Nearer than this, and slower than a hundred times it a second, it has arrived. */
const NEAR = 0.02;

/** One number on a spring. `near` is how close counts as there: less for a size than for a place. `pull` is how the spring pulls, as everything here does when left out. */
export class Spring {
	goal: number;
	speed = 0;

	constructor(public value: number, private readonly near = NEAR, private readonly pull: { stiff: number; damp: number } = rules.spring) {
		this.goal = value;
	}

	/** Moves on by some seconds and answers whether it still moves. For ever (`Infinity`) is there at once. */
	step(seconds: number): boolean {
		if (this.value === this.goal && this.speed === 0) return false;
		for (let left = seconds; left > 0 && Number.isFinite(seconds); left -= STEP) {
			const by = Math.min(left, STEP);
			this.speed += ((this.goal - this.value) * this.pull.stiff - this.speed * this.pull.damp) * by;
			this.value += this.speed * by;
		}
		if (Number.isFinite(seconds) && (Math.abs(this.goal - this.value) > this.near || Math.abs(this.speed) > this.near * 100)) return true;
		this.put(this.goal);
		return false;
	}

	/** Puts it there, at rest. */
	put(value: number): void {
		this.value = this.goal = value;
		this.speed = 0;
	}
}

/** Runs `step` every frame while it answers that something moves; `wake` starts it again. For a person who asked for less motion every step is the last. */
export function motion(step: (seconds: number) => boolean): { wake(): void } {
	const less = matchMedia("(prefers-reduced-motion: reduce)");
	let frame = 0;
	let before = 0;
	const run = (now: number) => {
		const seconds = before ? Math.min(0.05, (now - before) / 1000) : 1 / 60;
		before = now;
		frame = 0;
		if (step(less.matches ? Infinity : seconds)) frame = requestAnimationFrame(run);
		else before = 0;
	};
	return { wake: () => void (frame ||= requestAnimationFrame(run)) };
}
