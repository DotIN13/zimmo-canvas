import { describe, expect, it } from "vitest";
import type { Json } from "../../api/gen/api.ts";
import { agentsOf, idOf, urlOf } from "./live.ts";
import { agent, deck, settled, story } from "./testing.ts";

describe("the deck's agents, kept live (D.17)", () => {
	it("lists every agent but the narrator, in the order they were made", async () => {
		const { zimmo } = deck({ agents: [agent("narrator", { created: 0 }), agent("bo", { created: 5 }), agent("ada", { created: 2 }), agent("cy", { created: 5 })] });
		const agents = agentsOf(zimmo);
		await agents.ready;
		expect(agents.all().map((one) => one.id)).toEqual(["ada", "bo", "cy"]);
		expect(agents.get("narrator")?.id).toBe("narrator");
	});

	it("is one for a page, however many parts ask", () => {
		const { zimmo } = deck();
		expect(agentsOf(zimmo)).toBe(agentsOf(zimmo));
	});

	it("gives each agent the task its record says it is on, and none while that has no report", async () => {
		const { zimmo } = deck({
			agents: [agent("ada", { work: { id: "t_new", asked: "Tidy the plan", status: "working" } }), agent("bo", { work: { id: "t_asked", asked: "Thanks", status: "done" } })],
			stories: [story("t_new", "ada"), story("t_old", "ada", { status: "done" }), story("t_bo", "bo", { status: "done" })],
		});
		const agents = agentsOf(zimmo);
		await agents.ready;
		expect(agents.story("ada")?.id).toBe("t_new");
		expect(agents.story("bo")).toBeUndefined();
	});

	it("follows the core's events, and tells its listeners once for changes that come together", async () => {
		const made = deck({ agents: [agent("ada")] });
		const agents = agentsOf(made.zimmo);
		await agents.ready;
		await settled();
		let told = 0;
		agents.on(() => told++);
		made.changed(agent("ada", { status: "working", work: { id: "t_1", asked: "Tidy the plan", status: "working" } }));
		made.core.tell("progress.changed", { task: story("t_1", "ada") } as unknown as Json);
		made.core.tell("agent.changed", { agent: agent("bo", { created: 9 }) } as unknown as Json);
		await settled();
		expect(told).toBe(1);
		expect(agents.get("ada")?.status).toBe("working");
		expect(agents.story("ada")?.id).toBe("t_1");
		expect(agents.all().map((one) => one.id)).toEqual(["ada", "bo"]);
		made.core.tell("agent.changed", { agent: agent("bo"), removed: true } as unknown as Json);
		expect(agents.get("bo")).toBeUndefined();
	});

	it("says what a deck URL is called", async () => {
		const { zimmo } = deck();
		const agents = agentsOf(zimmo);
		await agents.ready;
		await settled();
		expect(agents.title("#canvas/plans")).toBe("Plans");
		expect(agents.title("#app/notes/state/count")).toBe("Notes");
		expect(agents.title("#canvas/home")).toBe("Home");
		expect(agents.title("#item/plans/first-box")).toBe("First box");
		expect(agents.title("#card/chart", [{ url: "#card/chart", title: "Sales chart" }])).toBe("Sales chart");
	});

	it("turns an agent's URL into its id and back", () => {
		expect(idOf("#agent/ada?at=4")).toBe("ada");
		expect(urlOf("ada")).toBe("#agent/ada");
	});
});
