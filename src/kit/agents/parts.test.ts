import { describe, expect, it } from "vitest";
import { morph } from "../../apps/shared/dom.ts";
import { agentFace } from "./face.ts";
import { peek } from "./peek.ts";
import { ringOf } from "./ring.ts";
import { agent } from "./testing.ts";

const does = { answer: () => undefined, progress: () => undefined };

describe("an agent's face (3.6)", () => {

	it("brought up to date in place, is the same face in another state", () => {
		const ada = agent("ada", { status: "working" });
		const host = document.createElement("div");
		host.append(agentFace(ada, ringOf(ada, undefined)));
		const [face, dot] = [host.firstElementChild!, host.querySelector(".z-agent-mark")!];
		const asking = agent("ada", { status: "asking" });
		morph(host, agentFace(asking, ringOf(asking, undefined)));
		expect(host.firstElementChild).toBe(face);
		expect(host.querySelector(".z-agent-mark")).toBe(dot);
		expect((face as HTMLElement).dataset.state).toBe("asking");
	});
});

describe("the peek: what an agent is doing now (3.6)", () => {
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
});
