// The Agents app (spec 3.10): the agents in a list, the narrator apart; a page for each; and the
// one question a new one needs. Its own state says what to show: `view` ("new" asks which runtime
// a new agent runs on, "chat" the chat with `agent`) and `agent` (an #agent/ URL). The accounts agents are paid by are
// a page of Settings.
//
// Talk opens an agent's chat, a window of its own (chat-window.ts). In a tab of its own, with no
// page of windows round it, the same chat opens here.

import { ArrowLeft, KeyRound, Plus, UserPlus, Users } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";
import { aboutDesk, agentsOf, chat, type Chat } from "../../kit/agents/index.ts";
import { agentId, openApp, openUrl, said, stateText } from "../shared/app.ts";
import { button, iconButton } from "../shared/controls.ts";
import { fill, h, icon, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { attempt } from "../shared/panels.ts";
import { whileAwake } from "../shared/poll.ts";
import { glideList } from "../shared/rows.ts";
import { count } from "../shared/values.ts";
import { agentPage } from "./agent-page.ts";
import { matches } from "./crowd.ts";
import { apart, isAssistant, runtimeNote, statusWord, type ListedFolder, type Runtime } from "./model.ts";
import { makeAgent, runtimeRows } from "./new-agent.ts";

/** What the app shows. */
type View = { kind: "none" } | { kind: "agent"; id: string } | { kind: "new" } | { kind: "chat"; id: string };

export function listPage(zimmo: Bridge, root: HTMLElement): void {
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

	/** Opens an agent's chat: in its window, or here where no page holds this one. */
	const talk = (id: string) => (window.frameElement ? void attempt(openUrl(zimmo, `#agent/${id}`)) : choose({ kind: "chat", id }));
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
			accounts: manageAccounts,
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

	/** Which runtime a new agent runs on is all that is asked: the agent is made and its chat opens. */
	function newAgentPage(any: boolean): Child {
		const make = async (runtime: Runtime) => {
			const agent = await makeAgent(zimmo, runtime);
			agents = [...agents.filter((one) => one.id !== agent.id), agent];
			choose({ kind: "agent", id: agent.id });
			talk(agent.id);
			reading.now();
		};
		return h(
			"div",
			{ class: "a-empty z-rise g-ask" },
			any && iconButton(ArrowLeft, "Back to the agents", () => choose({ kind: "none" }), { className: "a-back" }),
			h("span", { class: "a-mark" }, icon(any ? UserPlus : Users, 22)),
			h("b", null, any ? "New agent" : "No agents yet"),
			any ? "Choose a runtime" : "Choose a runtime for your first agent",
			h("div", { class: "g-runtimes", role: "menu", "aria-label": "Choose a runtime" }, runtimeRows(runtimes, (runtime) => void attempt(make(runtime)))),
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
		// with no agent yet the question is what there is to see
		const asks = view.kind === "new" || (view.kind === "none" && !listed.agents.length && !first);
		const key = view.kind === "agent" || view.kind === "chat" ? `${view.kind} ${view.id}` : asks ? `new ${listed.agents.length > 0} ${JSON.stringify(runtimes.map((one) => [one.runtime, one.ready, runtimeNote(one)]))}` : view.kind;
		split.dataset.show = view.kind === "none" && !asks ? "side" : "main";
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
			if (asks) fill(main, newAgentPage(listed.agents.length > 0));
			else if (view.kind === "chat") fill(main, chatPage(view.id));
			else {
				fill(
					main,
					h(
						"div",
						{ class: "a-empty" },
						h("span", { class: "a-mark" }, icon(Users, 22)),
						h("b", null, "Choose an agent"),
						"Its settings and its conversations show here.",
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

	/** What the app's state asks for: the question a new agent needs, or one agent's page. Accounts, which
	 * were a page here once and may still be asked for by a link, open in Settings. */
	function wanted(): View {
		const named = stateText(zimmo, "view");
		if (named === "accounts") {
			void zimmo.state.set("view", "");
			manageAccounts();
		}
		if (named === "new") return { kind: "new" };
		const agent = agentId(stateText(zimmo, "agent"));
		if (agent && named === "chat" && window.frameElement) {
			void zimmo.state.set("view", "");
			talk(agent);
			return { kind: "agent", id: agent };
		}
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
}
