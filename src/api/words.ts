// The words for an agent's model and thinking level, the same in the composer and in the Agents app
// (spec 3.22), and for a count of tokens. The model the runtime picks when none is chosen is "Default". A thinking level is
// always a level: an agent with none takes the level its runtime runs it at.

/** The name of the model choice that leaves it to the runtime. */
export const DEFAULT = "Default";

/** Thinking levels as the SDK names them, in words. */
const EFFORT_WORDS: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

/** A thinking level in words. */
export const effortWord = (level: string): string => EFFORT_WORDS[level] ?? level;

/** Tokens in a few letters: 840, 12k, 1.2M. The same in the composer, the thread and Settings. */
export function tokensWords(tokens: number): string {
	if (tokens < 1000) return String(Math.round(tokens));
	if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
	return `${(tokens / 1_000_000).toFixed(1)}M`;
}
