// The Agents app (spec 3.10): the agents in a list, the narrator apart; a page for each; a form
// for a new one; and Accounts. Its own state says what to show: `view` ("new" opens the New agent
// form, "accounts" the accounts) and `agent` (an #agent/ URL).

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "./agents.css";

import { ArrowLeft, Plus, UserPlus, Users } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import { useAccent } from "../shared/accent.ts";
import { agentId, said, startApp, stateText } from "../shared/app.ts";
import { button, choice, iconButton } from "../shared/controls.ts";
import { fill, h, icon, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { count } from "../shared/values.ts";
import { accountsPage } from "./accounts.ts";
import { agentPage } from "./agent-page.ts";
import { agentFields, modelLister } from "./fields.ts";
import { apart, createArgs, isAssistant, newDraft, statusWord, type Account, type ListedFolder, type Runtime } from "./model.ts";

const accent = useAccent("agents");
const zimmo = await startApp();
const listModels = modelLister(zimmo);
accent(zimmo);
const root = document.getElementById("app")!;

/** What the app shows. */
type View = { kind: "none" } | { kind: "agent"; id: string } | { kind: "new" } | { kind: "accounts" };
let view: View = { kind: "none" };
let agents: Agent[] = [];
let stories: Story[] = [];
let runtimes: Runtime[] = [];
let accounts: Account[] = [];
/** With the agents' sandbox on, the person's folder list, which each agent's settings narrow (3.23); null with it off. */
let sandbox: ListedFolder[] | null = null;
let failure = "";
/** What the page beside the list was last made for; an agent's own page is kept and only told the agent anew. */
let made = "";

const counted = h("span", { class: "g-count" });
const tabs = choice(
	[
		{ value: "agents", label: "Agents" },
		{ value: "accounts", label: "Accounts" },
	],
	"agents",
	(value) => choose(value === "accounts" ? { kind: "accounts" } : { kind: "none" }),
	"Agents or accounts",
);
const rows = h("div", { class: "g-rows" });
const narratorRows = h("div", { class: "g-rows" });
const side = h(
	"nav",
	{ class: "a-side", "aria-label": "Agents" },
	rows,
	h("div", { class: "a-side-foot" }, narratorRows, button("New agent", () => choose({ kind: "new" }), { icon: Plus, small: true })),
);
side.querySelector(".z-button")!.classList.add("g-new");
const main = h("div", { class: "a-main" });
const split = h("div", { class: "a-split", "data-show": "side" }, side, main);
const whole = h("div", { class: "a-main" });
root.append(h("header", { class: "a-top" }, counted, h("span", { class: "z-space" }), tabs.element), split, whole);

const page = agentPage(zimmo, { reread: () => reading.now(), gone: () => choose({ kind: "none" }), back: () => choose({ kind: "none" }) });
const accountsShown = accountsPage(zimmo, () => reading.now());
const showRows = glideList(rows);
const showNarrator = glideList(narratorRows);

const row = (agent: Agent) => ({
	key: agent.id,
	shown: [agent.name, agent.brief, agent.status, agent.face, isAssistant(agent)],
	draw: () =>
		h(
			"button",
			{ class: "a-item", type: "button", onclick: () => choose({ kind: "agent", id: agent.id }) },
			face(agent, 28),
			h("span", { class: "a-item-words" }, h("b", null, agent.name), h("span", null, agent.brief || statusWord(agent.status))),
			isAssistant(agent) ? h("span", { class: "z-chip g-assistant-chip" }, "Assistant") : null,
		),
});

/** The form for a new agent; made once when it opens, so a read of the core does not take away what was typed. */
function newAgentPage(): Child {
	const draft = newDraft(runtimes, agents.length);
	const make = button("Make the agent", null, { icon: UserPlus, primary: true, type: "submit", disabled: true });
	const submit = async (event: SubmitEvent) => {
		event.preventDefault();
		if (!draft.name.trim()) return;
		try {
			const agent = await zimmo.call("agent.create", createArgs(draft));
			agents = [...agents, agent];
			choose({ kind: "agent", id: agent.id });
			reading.now();
		} catch (error) {
			void attempt(Promise.reject(error));
		}
	};
	const valid = () => (make.disabled = !draft.name.trim());
	return h(
		"form",
		{ class: "a-main z-rise", onsubmit: submit },
		h(
			"div",
			{ class: "a-page" },
			h("header", { class: "g-head a-head" }, iconButton(ArrowLeft, "Back to the agents", () => choose({ kind: "none" }), { className: "a-back" }), h("div", { class: "a-title" }, h("h1", null, "New agent"),)),
			h("div", { class: "a-fields" }, agentFields(draft, { runtimes, chooseRuntime: true, changed: valid, settled: valid, listModels, sandbox })),
		),
		h("div", { class: "a-foot" }, make),
	);
}

function draw(): void {
	// an agent that is gone has no page
	if (view.kind === "agent" && agents.length && !agents.some((agent) => agent.id === (view as { id: string }).id)) view = { kind: "none" };
	const listed = apart(agents);
	counted.textContent = failure || (view.kind === "accounts" ? count(accounts.length, "account") : `${count(listed.agents.length, "agent")}${listed.narrator ? " and the narrator" : ""}`);
	counted.classList.toggle("z-bad", !!failure);
	tabs.set(view.kind === "accounts" ? "accounts" : "agents");
	split.hidden = view.kind === "accounts";
	whole.hidden = view.kind !== "accounts";
	if (view.kind === "accounts") {
		if (made !== "accounts") fill(whole, accountsShown.element);
		accountsShown.show(accounts, agents, runtimes);
		page.stop();
		made = "accounts";
		return;
	}
	const chosen = view.kind === "agent" ? view.id : undefined;
	showRows(listed.agents.map(row), chosen);
	showNarrator(listed.narrator ? [{ key: "head", shown: 0, draw: () => h("div", { class: "a-side-head" }, "Narrator") }, row(listed.narrator)] : [], chosen);
	split.dataset.show = view.kind === "none" ? "side" : "main";
	const key = view.kind === "agent" ? `agent ${view.id}` : view.kind;
	if (view.kind === "agent") {
		const agent = agents.find((one) => one.id === chosen);
		if (key !== made) fill(main, page.element);
		if (agent) page.show(agent, runtimes, stories.find((story) => story.agent === `#agent/${agent.id}`), sandbox);
	} else if (key !== made) {
		page.stop();
		if (view.kind === "new") fill(main, newAgentPage());
		else {
			fill(
				main,
				h(
					"div",
					{ class: "a-empty" },
					h("span", { class: "a-mark" }, icon(Users, 22)),
					h("b", null, listed.agents.length ? "Choose an agent" : "No agents yet"),
					listed.agents.length ? "Its settings and its conversations show here." : "An agent works on your canvases and cards. Give it a name, a runtime and a short brief.",
					listed.agents.length ? null : button("New agent", () => choose({ kind: "new" }), { icon: Plus, primary: true }),
				),
			);
		}
	}
	made = key;
}

/** Shows something, and keeps the choice in the app's state, where the shell sets it too. */
function choose(next: View): void {
	view = next;
	void zimmo.state.set("view", next.kind === "new" || next.kind === "accounts" ? next.kind : "");
	void zimmo.state.set("agent", next.kind === "agent" ? `#agent/${next.id}` : "");
	draw();
}

/** What the app's state asks for: the New agent form, the accounts, or one agent's page. */
function wanted(): View {
	const named = stateText(zimmo, "view");
	if (named === "new" || named === "accounts") return { kind: named };
	const agent = agentId(stateText(zimmo, "agent"));
	return agent ? { kind: "agent", id: agent } : { kind: "none" };
}

let first = true;
const reading = whileAwake(zimmo, 3000, async () => {
	try {
		let settings: { agents?: { sandbox?: { on?: boolean; folders?: ListedFolder[] } } };
		[agents, runtimes, accounts, stories, settings] = await Promise.all([zimmo.call("agent.list", {}), zimmo.call("runtime.list", {}), zimmo.call("account.list", {}), zimmo.call("progress.read", {}), zimmo.call("settings.read", {}) as Promise<typeof settings>]);
		sandbox = settings.agents?.sandbox?.on === true ? (settings.agents.sandbox.folders ?? []) : null;
		failure = "";
	} catch (error) {
		failure = said(error);
	}
	// in a wide window an agent is chosen from the start, as a list with nothing beside it says little
	if (first && view.kind === "none" && window.innerWidth >= 600) {
		const one = apart(agents).agents[0];
		if (one) view = { kind: "agent", id: one.id };
	}
	first = false;
	draw();
});
view = wanted();
zimmo.on("state", () => {
	const next = wanted();
	if (JSON.stringify(next) !== JSON.stringify(view)) {
		view = next;
		draw();
	}
});
