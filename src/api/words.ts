// The words for an agent's model and thinking level, the same in the composer and in the Agents app
// (spec 3.22). The model the runtime picks when none is chosen is "Default". A thinking level is
// always a level: an agent with none takes the level its runtime runs it at.

/** The name of the model choice that leaves it to the runtime. */
export const DEFAULT = "Default";

/** Thinking levels as the SDK names them, in words. */
export const EFFORT_WORDS: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

/** A thinking level in words. */
export const effortWord = (level: string): string => EFFORT_WORDS[level] ?? level;
