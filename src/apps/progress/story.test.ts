import { expect, test } from "vitest";
import type { Story } from "../../api/gen/api.ts";
import { progressCardHtml, progressCardName } from "./card.ts";
import { chosenTask, questionOf, standing } from "./story.ts";

const story = (given: Partial<Story>): Story => ({ id: "t_1", agent: "#agent/a1", agents: ["#agent/a1"], task: "Redesign the pricing page", status: "working", steps: [], ...given });

test("where the work stands: a question comes before everything, then failing, then the story's own word", () => {
	expect(standing(story({ question: { text: "Go on?", ask: "a1" } }))).toEqual({ words: "Asks a question", tone: "ask" });
	expect(standing(story({}), { status: "failed" })).toEqual({ words: "Failed", tone: "stuck" });
	expect(standing(story({ status: "stuck" }))).toEqual({ words: "Stuck", tone: "stuck" });
	expect(standing(story({ status: "done" }), { status: "idle" })).toEqual({ words: "Done", tone: "done" });
	expect(standing(story({}), { status: "stopped" })).toEqual({ words: "Stopped", tone: "stuck" });
	expect(standing(story({}), { status: "working" })).toEqual({ words: "Working", tone: "work" });
});

test("a window shows the task asked for, else the agent's newest, else one that needs the person or is at work, else the newest", () => {
	const tasks = [
		story({ id: "t_a", agent: "#agent/a1", status: "done", updated: 10 }),
		story({ id: "t_b", agent: "#agent/a2", agents: ["#agent/a1", "#agent/a2"], status: "done", updated: 30 }),
		story({ id: "t_c", agent: "#agent/a3", status: "working", updated: 20 }),
	];
	expect(chosenTask(tasks, "t_a")?.id).toBe("t_a");
	expect(chosenTask(tasks, "", "#agent/a1")?.id).toBe("t_a");
	expect(chosenTask(tasks.slice(1), "", "#agent/a1")?.id).toBe("t_b"); // a task the agent worked on
	expect(chosenTask(tasks, "")?.id).toBe("t_c");
	expect(chosenTask([...tasks, story({ id: "t_d", status: "stuck", updated: 5 })], "")?.id).toBe("t_d"); // what needs the person first
	expect(chosenTask([], "")).toBeUndefined();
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

test("a question written as plain words is shown, answered as a message", () => {
	expect(questionOf(story({ question: "Check the rest of the slides?" as never }))).toEqual({ text: "Check the rest of the slides?", ask: "" });
	expect(questionOf(story({ question: "  " as never }))).toBeUndefined();
});
