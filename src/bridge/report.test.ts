import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { makeReporter } from "./report.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("many changes close together make one report, and a report that says nothing new is not sent", () => {
	let exposed: unknown = { state: { seats: 1 } };
	const sent: unknown[] = [];
	const reporter = makeReporter(() => exposed, (exposure) => sent.push(exposure));
	reporter.changed();
	reporter.changed();
	reporter.changed();
	expect(sent).toEqual([]);
	vi.advanceTimersByTime(100);
	expect(sent).toEqual([{ state: { seats: 1 } }]);

	reporter.changed();
	vi.advanceTimersByTime(100);
	expect(sent).toHaveLength(1);

	exposed = { state: { seats: 2 } };
	reporter.changed();
	vi.advanceTimersByTime(100);
	expect(sent).toHaveLength(2);
});

test("nothing is sent when there is nothing to say, or after it is stopped", () => {
	const sent: unknown[] = [];
	let exposed: unknown;
	const reporter = makeReporter(() => exposed, (exposure) => sent.push(exposure));
	reporter.changed();
	vi.advanceTimersByTime(100);
	exposed = { title: "Pricing" };
	reporter.changed();
	reporter.stop();
	vi.advanceTimersByTime(100);
	reporter.changed();
	vi.advanceTimersByTime(100);
	expect(sent).toEqual([]);
});
