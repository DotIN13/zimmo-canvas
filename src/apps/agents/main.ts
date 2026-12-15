// The Agents app (spec 3.10): the agents in a list, the narrator apart; a page for each; and a
// form for a new one. Its own state says what to show: `view` ("new" opens the New agent form,
// "chat" the chat with `agent`) and `agent` (an #agent/ URL). The accounts agents are paid by are
// a page of Settings.
//
// Talk opens an agent's chat beside its face on the canvas, in this app's layer (layer.ts). Where
// the layer does not show (switched off in Settings, or this page in a tab of its own) the same
// chat, made of the same kit, opens here in the window.

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "../../kit/agents/agents.css";
import "./agents.css";

import { ArrowLeft, KeyRound, Plus, UserPlus, Users } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import { layerOn } from "../../bridge/layers.ts";
import { aboutDesk, agentsOf, chat, type Chat } from "../../kit/agents/index.ts";
import { useAccent } from "../shared/accent.ts";
import { agentId, openApp, openUrl, said, startApp, stateText } from "../shared/app.ts";
import { button, iconButton } from "../shared/controls.ts";
import { fill, h, icon, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { count } from "../shared/values.ts";
import { agentPage } from "./agent-page.ts";
import { matches } from "./crowd.ts";
import { agentFields, modelLister } from "./fields.ts";
import { apart, createArgs, isAssistant, newDraft, statusWord, type ListedFolder, type Runtime } from "./model.ts";

const accent = useAccent("agents");
const zimmo = await startApp();
const listModels = modelLister(zimmo);
accent(zimmo);
const root = document.getElementById("app")!;

/** What the app shows. */
type View = { kind: "none" } | { kind: "agent"; id: string } | { kind: "new" } | { kind: "chat"; id: string };
let view: View = { kind: "none" };
let agents: Agent[] = [];
let stories: Story[] = [];
let runtimes: Runtime[] = [];
/** With the agents' sandbox on, the person's folder list, which each agent's settings narrow (3.23); null with it off. */
let sandbox: ListedFolder[] | null = null;
let failure = "";
/** What the page beside the list was last made for; an agent's own page is kept and only told the agent anew. */
let made = "";

const counted = h("span", { class: "g-count" });
/** Opens Settings on its Accounts page, where what agents are paid by is added and removed. */
const manageAccounts = () => void attempt(openApp(zimmo, "settings", { view: "accounts" }));
/** More agents than this, and the list has a field to find one in. */
const MANY = 8;
const find = h("input", { class: "z-input g-find", type: "search", "aria-label": "Find an agent", placeholder: "Find an agent", hidden: true, oninput: () => draw() });
const unfound = h("p", { class: "a-hint g-unfound", hidden: true }, "No agent matches");
const rows = h("div", { class: "g-rows" });
const narratorRows = h("div", { class: "g-rows" });
const side = h(
	"nav",
	{ class: "a-side", "aria-label": "Agents" },
	find,
	rows,
	unfound,
	h("div", { class: "a-side-foot" }, narratorRows, button("New agent", () => choose({ kind: "new" }), { icon: Plus, small: true })),
);
side.querySelector(".z-button")!.classList.add("g-new");
const main = h("div", { class: "a-main" });
const split = h("div", { class: "a-split", "data-show": "side" }, side, main);
root.append(h("header", { class: "a-top" }, counted, h("span", { class: "z-space" }), button("Accounts", manageAccounts, { icon: KeyRound, small: true, title: "Manage accounts in Settings" })), split);

/** True when this app's layer shows on the page that holds this window: an agent's chat opens there, beside its face. */
async function layerShows(): Promise<boolean> {
	if (!window.frameElement) return false;
	const [apps, settings] = await Promise.all([zimmo.call("app.list", {}), zimmo.call("settings.read", {}) as Promise<{ layers?: Record<string, boolean> }>]);
	const mine = apps.find((app) => `#app/${app.name}` === zimmo.self);
	return mine !== undefined && layerOn(mine, settings.layers);
}
/** Opens an agent's chat: beside its face on the canvas, or here where the faces do not show. */
const talk = (id: string) =>
	void attempt(
		layerShows().then((shows) => (shows ? zimmo.call("workspace.update", { set: { composer: { agent: `#agent/${id}`, open: true } } }).then(() => undefined) : choose({ kind: "chat", id }))),
	);
/** The chat open in this window, when the view is one. */
let chatting: Chat | undefined;
function chatPage(id: string): Child {
	chatting = chat(zimmo, agentsOf(zimmo), {
		agent: id,
		about: () => aboutDesk(zimmo, agentsOf(zimmo)),
		selection: () => (zimmo.desk.window ? [] : zimmo.desk.selection),
		project: () => zimmo.desk.canvas,
		open: (url) => void attempt(openUrl(zimmo, url)),
		progress: () => void attempt(openApp(zimmo, "progress", { task: null, agent: `#agent/${id}` })),
		settings: () => choose({ kind: "agent", id }),
		usage: () => void attempt(openApp(zimmo, "settings", { view: "usage" })),
		close: () => choose({ kind: "agent", id }),
	});
	queueMicrotask(() => chatting?.focus());
	return h("div", { class: "g-chat z-rise" }, chatting.element);
}

const page = agentPage(zimmo, { reread: () => reading.now(), gone: () => choose({ kind: "none" }), back: () => choose({ kind: "none" }), manageAccounts, talk });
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
			h("div", { class: "a-fields" }, agentFields(draft, { runtimes, chooseRuntime: true, changed: valid, settled: valid, listModels, sandbox, manageAccounts })),
		),
		h("div", { class: "a-foot" }, make),
	);
}

function draw(): void {
	// an agent that is gone has no page
	if ((view.kind === "agent" || view.kind === "chat") && agents.length && !agents.some((agent) => agent.id === (view as { id: string }).id)) view = { kind: "none" };
	const listed = apart(agents);
	counted.textContent = failure || `${count(listed.agents.length, "agent")}${listed.narrator ? " and the narrator" : ""}`;
	counted.classList.toggle("z-bad", !!failure);
	const chosen = view.kind === "agent" || view.kind === "chat" ? view.id : undefined;
	find.hidden = listed.agents.length <= MANY;
	const found = find.hidden ? listed.agents : listed.agents.filter((agent) => matches(agent, statusWord(agent.status), find.value.trim()));
	unfound.hidden = found.length > 0 || listed.agents.length === 0;
	showRows(found.map(row), chosen);
	showNarrator(listed.narrator ? [{ key: "head", shown: 0, draw: () => h("div", { class: "a-side-head" }, "Narrator") }, row(listed.narrator)] : [], chosen);
	split.dataset.show = view.kind === "none" ? "side" : "main";
	const key = view.kind === "agent" || view.kind === "chat" ? `${view.kind} ${view.id}` : view.kind;
	if (key !== made) {
		chatting?.dispose();
		chatting = undefined;
	}
	if (view.kind === "agent") {
		const agent = agents.find((one) => one.id === chosen);
		if (key !== made) fill(main, page.element);
		if (agent) page.show(agent, runtimes, stories.find((story) => story.agent === `#agent/${agent.id}`), sandbox);
	} else if (key !== made) {
		page.stop();
		if (view.kind === "new") fill(main, newAgentPage());
		else if (view.kind === "chat") fill(main, chatPage(view.id));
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
	void zimmo.state.set("view", next.kind === "new" || next.kind === "chat" ? next.kind : "");
	void zimmo.state.set("agent", next.kind === "agent" || next.kind === "chat" ? `#agent/${next.id}` : "");
	draw();
}

/** What the app's state asks for: the New agent form, or one agent's page. Accounts, which
 * were a page here once and may still be asked for by a link, open in Settings. */
function wanted(): View {
	const named = stateText(zimmo, "view");
	if (named === "accounts") {
		void zimmo.state.set("view", "");
		manageAccounts();
	}
	if (named === "new") return { kind: "new" };
	const agent = agentId(stateText(zimmo, "agent"));
	return agent ? { kind: named === "chat" ? "chat" : "agent", id: agent } : { kind: "none" };
}

let first = true;
const reading = whileAwake(zimmo, 3000, async () => {
	try {
		let settings: { agents?: { sandbox?: { on?: boolean; folders?: ListedFolder[] } } };
		[agents, runtimes, stories, settings] = await Promise.all([zimmo.call("agent.list", {}), zimmo.call("runtime.list", {}), zimmo.call("progress.read", {}), zimmo.call("settings.read", {}) as Promise<typeof settings>]);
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
