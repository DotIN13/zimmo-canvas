// When a card refreshes (spec D.9), as a small machine with no page in it: it is told what
// happened and answers what to do. `card.ts` feeds it and carries out what it says.
//
//   a code part changed       refresh: start again, state as it was
//   a style part changed      restyle in place
//   many changes at once      one refresh or restyle, 150 ms after the last
//   the person is typing      the refresh waits and a mark offers it; it happens once they stop,
//                             or when they press the mark
//   an asset it loads changed   refresh, once the assets have been still a little longer: what
//                             writes a model writes several files
//   someone else changed the state of a card that never listens for state
//                             refresh, by the same rules

/** What a change to a card's files asks of it. */
export type Need = "restyle" | "refresh";

export interface RefreshState {
	/** idle: nothing waits. settling: changes are still arriving. held: a refresh waits for the person to stop typing. */
	phase: "idle" | "settling" | "held";
	/** What the waiting changes need, the most of them. */
	need: Need | null;
	/** The newest version the changes named; null when only state changed, so the version stays as it is. */
	version: string | null;
}

export type RefreshEvent =
	/** A code part changed: html, js, jsx, json, the manifest, a picture it lists. */
	| { type: "code"; version: string }
	/** Only css parts changed. */
	| { type: "style"; version: string }
	/** An asset it loads changed. */
	| { type: "asset" }
	/** Someone else changed the state of a card that never listens for state. */
	| { type: "state" }
	/** The wait after the last change ran out; `typing` says whether the person is typing in the card now. */
	| { type: "settled"; typing: boolean }
	/** The person stopped typing in the card. */
	| { type: "left" }
	/** The person pressed the mark that offers the refresh. */
	| { type: "accepted" };

export type RefreshEffect =
	/** Start, or start again, the wait after the last change. */
	| { type: "wait"; ms: number }
	| { type: "refresh"; version: string | null }
	| { type: "restyle"; version: string }
	/** Show or take away the mark that offers a waiting refresh. */
	| { type: "mark"; shown: boolean };

export interface RefreshRules {
	/** How long after the last change, in milliseconds. */
	settle: number;
	/** The same after an asset changed. */
	assets: number;
	/** Whether a refresh waits while the person types in the card. */
	typingHold: boolean;
}

export const IDLE: RefreshState = { phase: "idle", need: null, version: null };

export function refreshStep(state: RefreshState, event: RefreshEvent, rules: RefreshRules): { state: RefreshState; effects: RefreshEffect[] } {
	switch (event.type) {
		case "code":
		case "style":
		case "asset":
		case "state": {
			const need: Need = event.type === "style" && state.need !== "refresh" ? "restyle" : "refresh";
			const version = event.type === "state" || event.type === "asset" ? state.version : event.version;
			// Held already: the refresh that waits will show the newest version, and no timer is needed.
			if (state.phase === "held") return { state: { phase: "held", need: "refresh", version }, effects: [] };
			return { state: { phase: "settling", need, version }, effects: [{ type: "wait", ms: event.type === "asset" ? rules.assets : rules.settle }] };
		}
		case "settled": {
			if (state.phase !== "settling" || !state.need) return { state, effects: [] };
			if (state.need === "restyle") return { state: IDLE, effects: state.version === null ? [] : [{ type: "restyle", version: state.version }] };
			if (event.typing && rules.typingHold) return { state: { ...state, phase: "held" }, effects: [{ type: "mark", shown: true }] };
			return { state: IDLE, effects: [{ type: "refresh", version: state.version }] };
		}
		case "left":
		case "accepted": {
			if (state.phase !== "held") return { state, effects: [] };
			return { state: IDLE, effects: [{ type: "mark", shown: false }, { type: "refresh", version: state.version }] };
		}
	}
}

/** What a `card.changed` event asks of a card: a restyle when every changed part is a stylesheet, a refresh otherwise. */
export function needOf(files: string[]): Need {
	return files.length > 0 && files.every((file) => /\.css$/i.test(file.replace(/[?#].*$/, ""))) ? "restyle" : "refresh";
}
