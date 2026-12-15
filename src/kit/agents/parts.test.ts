import { describe, expect, it } from "vitest";
import { agentFace } from "./face.ts";
import { peek } from "./peek.ts";
import { ringOf } from "./ring.ts";
import { agent, story } from "./testing.ts";

const steps = (done: number, all: number) => Array.from({ length: all }, (_, at) => ({ id: at + 1, title: `Step ${at + 1}`, status: at < done ? "done" : at === done ? "active" : "pending" }));
const does = { answer: () => undefined, progress: () => undefined };

describe("an agent's face in its ring (3.6)", () => {
	it("draws no ring for an agent with no task, and the face nearly as large as its circle", () => {
		const ada = agent("ada");
		const face = agentFace(ada, ringOf(ada, undefined), 36);
		expect(face.dataset.state).toBe("none");
		expect(face.querySelector(".z-agent-ring-arc")).toBeNull();
		expect(face.querySelector<HTMLElement>(".z-face")!.style.width).toBe("32px");
	});

	it("fills the ring as far as the steps are done, and says so in words", () => {
		const ada = agent("ada", { status: "working" });
		const told = story("t_1", "ada", { steps: steps(2, 4) as never });
		const face = agentFace(ada, ringOf(ada, told), 48);
		const arc = face.querySelector(".z-agent-ring-arc")!;
		const [drawn, around] = arc.getAttribute("stroke-dasharray")!.split(" ").map(Number);
		expect(drawn! / around!).toBeCloseTo(0.5, 5);
		expect(face.getAttribute("aria-label")).toBe("Ada: Working, 2 of 4");
	});

	it("carries a mark where a ring alone would not be seen", () => {
		for (const [status, state] of [["asking", "asking"], ["failed", "failed"], ["stopped", "stopped"]] as const) {
			const ada = agent("ada", { status });
			const face = agentFace(ada, ringOf(ada, undefined));
			expect(face.dataset.state).toBe(state);
			expect(face.querySelector(".z-agent-mark")).not.toBeNull();
		}
		const done = agentFace(agent("ada"), ringOf(agent("ada"), story("t_1", "ada", { status: "done" })));
		expect(done.dataset.state).toBe("finished");
		expect(done.querySelector(".z-agent-mark")).not.toBeNull();
	});
});

describe("the peek: what an agent is doing now (3.6)", () => {
	it("tells the task, the steps as a bar and the one thing running now", () => {
		const ada = agent("ada", { status: "working", line: "cargo test" });
		const told = story("t_1", "ada", { title: "Clean the code", steps: steps(1, 3) as never });
		const shown = peek(ada, told, ringOf(ada, told), undefined, does);
		expect(shown.dataset.state).toBe("working");
		expect(shown.querySelector(".z-peek-task")!.textContent).toBe("Clean the code");
		expect(shown.querySelectorAll(".z-steps-piece")).toHaveLength(3);
		expect(shown.querySelector(".z-peek-now")!.textContent).toBe("Now: cargo test");
	});

	it("shows a question with its answers, and answers it from there", () => {
		const ada = agent("ada", { status: "asking" });
		const answered: string[] = [];
		const shown = peek(ada, undefined, ringOf(ada, undefined), { ask: "a1", question: "Keep both?", choices: ["Yes", "No"] }, { ...does, answer: (ask, value) => void answered.push(`${ask} ${value}`) });
		expect(shown.querySelector(".z-peek-question")!.textContent).toBe("Keep both?");
		const buttons = [...shown.querySelectorAll<HTMLButtonElement>(".z-peek-answers button")];
		expect(buttons.map((button) => button.textContent)).toEqual(["Yes", "No"]);
		buttons[1]!.click();
		expect(answered).toEqual(["a1 No"]);
	});

	it("says what an agent with no task did last, and opens Progress on its task", () => {
		const ada = agent("ada");
		let opened = 0;
		const told = story("t_1", "ada", { status: "done", title: "Drew the diagram" });
		const shown = peek(ada, told, ringOf(ada, told, "t_1"), undefined, { ...does, progress: () => void opened++ });
		expect(shown.dataset.state).toBe("none");
		expect(shown.querySelector(".z-peek-step")!.textContent).toContain("Last: Drew the diagram");
		shown.querySelector<HTMLButtonElement>(".z-peek-progress")!.click();
		expect(opened).toBe(1);
		expect(peek(ada, undefined, ringOf(ada, undefined), undefined, does).querySelector(".z-peek-progress")).toBeNull();
	});

	it("says what an agent was asked, with no way to Progress, while no report is written on it", () => {
		const asked = (status: "working" | "done") => ({ id: "t_2", asked: "What is a ring?", status, started: Date.now() - 240_000, updated: Date.now() });
		const busy = agent("ada", { status: "working", line: "Looking it up", work: asked("working") });
		const shown = peek(busy, undefined, ringOf(busy, undefined), undefined, does);
		expect(shown.querySelector(".z-peek-task")!.textContent).toBe("What is a ring?");
		expect(shown.querySelector(".z-peek-chip")!.textContent).toBe("Working, 4 min");
		expect(shown.querySelector(".z-peek-progress")).toBeNull();
		const over = agent("ada", { work: asked("done") });
		expect(ringOf(over, undefined).state).toBe("finished");
		expect(ringOf(over, undefined, "t_2").state).toBe("none");
		expect(peek(over, undefined, ringOf(over, undefined, "t_2"), undefined, does).querySelector(".z-peek-step")!.textContent).toContain("Last: What is a ring?");
	});

	it("leaves the pointer's hints out where there is no pointer", () => {
		const ada = agent("ada");
		expect(peek(ada, undefined, ringOf(ada, undefined), undefined, does).querySelector(".z-peek-hint")).not.toBeNull();
		expect(peek(ada, undefined, ringOf(ada, undefined), undefined, does, false).querySelector(".z-peek-hint")).toBeNull();
	});
});
