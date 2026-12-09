import { expect, test } from "vitest";
import type { Story } from "../../api/gen/api.ts";
import { progressCardHtml, progressCardName } from "./card.ts";
import { chosenStory, fraction, listLine, questionOf, relationWords, standing, stepNumber, stepTone, stepWords, TOLD_BY, toldBy } from "./story.ts";

const story = (given: Partial<Story>): Story => ({ agent: "#agent/a1", task: "Redesign the pricing page", status: "working", steps: [], ...given });
const steps = [
	{ id: 1, title: "Read", status: "done" as const },
	{ id: 2, title: "Draft", status: "done" as const },
	{ id: 7, title: "Compare", status: "active" as const },
	{ id: 8, title: "Write", status: "todo" as const },
	{ id: 9, title: "Publish", status: "todo" as const },
];
const agents = [{ id: "a1", name: "Ada" }, { id: "b2", name: "Bo" }];

test("who told a story is what the story says; an older story is read from whether it was inferred", () => {
	expect(toldBy({ by: "narrator" })).toBe("narrator");
	expect(toldBy({ by: "agent", inferred: false })).toBe("agent");
	expect(toldBy({ by: "person" })).toBe("person");
	expect(toldBy({ by: "core", inferred: true })).toBe("core");
	expect(toldBy({ inferred: true })).toBe("core");
	expect(toldBy({})).toBe("narrator");
	expect(TOLD_BY.narrator).toBe("Told by the narrator");
});

test("how far the work has got is the steps done out of the steps there are", () => {
	expect(fraction(story({ steps }))).toBe(0.4);
	expect(fraction(story({}))).toBe(0);
	expect(fraction(story({ status: "done" }))).toBe(1);
});

test("the step in hand is counted from one, by the current step or the first not done", () => {
	expect(stepNumber(story({ steps, current: 7 }))).toBe(3);
	expect(stepNumber(story({ steps }))).toBe(3);
	expect(stepNumber(story({ steps: steps.slice(0, 2) }))).toBe(2);
	expect(stepNumber(story({}))).toBe(0);
	expect(stepWords(story({ steps, current: 7 }))).toBe("Step 3 of 5");
	expect(stepWords(story({}))).toBe("No steps yet");
	expect(stepWords(story({ steps: steps.slice(0, 2), status: "done" }))).toBe("2 of 2 steps done");
	expect(stepWords(story({ steps: steps.slice(0, 1), status: "done" }))).toBe("1 of 1 step done");
});

test("where the work stands: a question comes before everything, then failing, then the story's own word", () => {
	expect(standing(story({ question: { text: "Go on?", ask: "a1" } }))).toEqual({ words: "Asks a question", tone: "ask" });
	expect(standing(story({}), { status: "failed" })).toEqual({ words: "Failed", tone: "stuck" });
	expect(standing(story({ status: "stuck" }))).toEqual({ words: "Stuck", tone: "stuck" });
	expect(standing(story({ status: "done" }), { status: "idle" })).toEqual({ words: "Done", tone: "done" });
	expect(standing(story({}), { status: "stopped" })).toEqual({ words: "Stopped", tone: "stuck" });
	expect(standing(story({}), { status: "working" })).toEqual({ words: "Working", tone: "work" });
});

test("a story's line in the list says how it connects, what stops it, or where it is", () => {
	const now = 10_000_000;
	expect(listLine(story({ steps, current: 7 }), { status: "working" }, agents, now)).toBe("Step 3 of 5");
	expect(listLine(story({ steps, relations: [{ agent: "#agent/a1", relation: "waits on" }] }), { status: "working" }, agents, now)).toBe("Waits on Ada");
	expect(listLine(story({ status: "stuck" }), { status: "idle" }, agents, now)).toBe("Stuck");
	expect(listLine(story({}), { status: "stopped" }, agents, now)).toBe("Stopped");
	expect(listLine(story({ question: { text: "Go on?", ask: "q" }, relations: [{ agent: "#agent/a1", relation: "waits on" }] }), { status: "asking" }, agents, now)).toBe("Asks a question");
	expect(listLine(story({ status: "done", updated: now - 3_600_000 }), { status: "idle" }, agents, now)).toBe("Done 1 h ago");
	expect(listLine(story({}), { status: "working" }, agents, now)).toBe("Working");
	expect(relationWords({ agent: "#agent/gone", relation: "same canvas as" }, agents)).toBe("Same canvas as an agent that is gone");
});

test("a step is held, failed, the one in hand, or still to do", () => {
	expect(stepTone({ status: "done" }, false)).toBe("held");
	expect(stepTone({ status: "done", verdict: "failed" }, false)).toBe("failed");
	expect(stepTone({ status: "active" }, false)).toBe("now");
	expect(stepTone({ status: "todo" }, true)).toBe("now");
	expect(stepTone({ status: "todo" }, false)).toBe("todo");
});

test("a window shows the story asked for, else one at work, else the one that changed last", () => {
	const stories = [story({ agent: "#agent/a1", status: "done", updated: 10 }), story({ agent: "#agent/a2", status: "done", updated: 30 }), story({ agent: "#agent/a3", status: "working", updated: 20 })];
	expect(chosenStory(stories, "#agent/a1")?.agent).toBe("#agent/a1");
	expect(chosenStory(stories, "")?.agent).toBe("#agent/a3");
	expect(chosenStory(stories.slice(0, 2), "#agent/gone")?.agent).toBe("#agent/a2");
	expect(chosenStory([], "")).toBeUndefined();
});

test("a question is its words and the id to answer it by; an empty one is no question", () => {
	expect(questionOf(story({ question: { text: "Go on?", ask: "a1" } }))).toEqual({ text: "Go on?", ask: "a1" });
	expect(questionOf(story({ question: null }))).toBeUndefined();
	expect(questionOf(story({ question: { text: "" } }))).toBeUndefined();
});

test("the progress card is a card of its own for each agent, with the agent written in safely", () => {
	expect(progressCardName("#agent/yf5p59rq")).toBe("progress-yf5p59rq");
	const html = progressCardHtml("#agent/a</script>1", 'Ada <b>"L"</b>');
	expect(html).toContain("<title>Ada &lt;b&gt;&quot;L&quot;&lt;/b&gt;'s progress</title>");
	expect(html).toContain('<script type="application/json" id="agent">"#agent/a\\u003c/script>1"</script>');
	expect(html).toContain('<script type="module">');
	expect(html).toContain('zimmo.call("progress.read", { agent })');
	// it reads again every 2 seconds, and only while it is awake
	expect(html).toContain("setTimeout(read, 2000)");
	expect(html).toContain("!zimmo.view.awake");
	// the steps on one side and the log on the other
	expect(html).toContain('id="steps"');
	expect(html).toContain('id="log"');
	// one module; the agent's own "</script>" was written so that it ends nothing
	expect(html.match(/<script type="module">/g)).toHaveLength(1);
	expect(html.match(/<\/script>/g)).toHaveLength(2);
});
