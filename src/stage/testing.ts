// A holder made in memory (spec C.9): a stage, or a bar, on a canvas nobody keeps but the test.
// What the stage sends is kept to be read; what the test says is heard as a holder's events.

import { placeOf, type Holder, type Listed, type Place, type PlaceName } from "./holder.ts";

export interface MemoryHolder extends Holder {
	/** Every update the stage sent, by canvas. */
	readonly sent: { canvas: string; bytes: Uint8Array }[];
	/** Every link followed. */
	readonly opened: string[];
	/** Every line said to the person. */
	readonly noticed: string[];
	/** Every call made, with its arguments. */
	readonly calls: { name: string; args: unknown }[];
	/** Says an event, as the holder's server would. */
	say(event: string, data: unknown): void;
	/** Gives a canvas's followers an update: the whole of it first, then changes. */
	give(canvas: string, bytes: Uint8Array): void;
}

export function memoryHolder(options: { place?: PlaceName; trusted?: boolean; canvases?: Listed[]; answers?: Record<string, (args: never) => unknown> } = {}): MemoryHolder {
	const place: Place = placeOf(options.place ?? "machine", options.trusted);
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	const followers = new Map<string, Set<(bytes: Uint8Array) => void>>();
	const held = new Map<string, Uint8Array[]>();
	const holder: MemoryHolder = {
		sent: [],
		opened: [],
		noticed: [],
		calls: [],
		say(event, data) {
			for (const hear of [...(listeners.get(event) ?? [])]) hear(data);
		},
		give(canvas, bytes) {
			held.set(canvas, [...(held.get(canvas) ?? []), bytes]);
			for (const take of [...(followers.get(canvas) ?? [])]) take(bytes);
		},
		watch(canvas, take) {
			let following = followers.get(canvas);
			if (!following) followers.set(canvas, (following = new Set()));
			following.add(take);
			for (const bytes of held.get(canvas) ?? []) take(bytes);
			return () => void following.delete(take);
		},
		send(canvas, bytes) {
			if (!place.edit) throw new Error("A place that may not edit sent a change");
			holder.sent.push({ canvas, bytes });
		},
		on(event, hear) {
			let heard = listeners.get(event);
			if (!heard) listeners.set(event, (heard = new Set()));
			heard.add(hear);
			return () => void heard.delete(hear);
		},
		call(name, args) {
			holder.calls.push({ name, args });
			const answer = options.answers?.[name];
			return answer ? Promise.resolve(answer(args as never) as never) : Promise.reject(new Error(`${name} is not served here`));
		},
		page: () => 1,
		may: () => place,
		who: () => "ada",
		theme: () => "light",
		settings: () => ({ screenReader: false, accent: null }),
		setScreenReader: () => undefined,
		canvases: () => options.canvases ?? [],
		presence: () => [],
		broken: () => Promise.resolve([]),
		open: (href) => void holder.opened.push(href),
		hosts: null,
		notice: (text) => void holder.noticed.push(text),
		offers: {},
	};
	return holder;
}
