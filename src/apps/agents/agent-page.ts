// One agent's page (spec 3.10): its face, its name and what it is doing, with Talk; its settings
// as rows, each saved with agent.update the moment it is settled; its conversations, read from
// agent.events, a turn each; and reset and delete, each asked first. The narrator has a page too,
// without delete.

import { Activity, ArrowLeft, ChevronRight, MessageCircle, RotateCcw, Trash2 } from "lucide";
import type { Agent, Story } from "../../api/gen/api.ts";
import { markdown } from "../../kit/agents/markdown.ts";
import { workOf } from "../../kit/agents/ring.ts";
import { openUrl, type Bridge } from "../shared/app.ts";
import { button, ICON, iconButton } from "../shared/controls.ts";
import { fill, h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { askFirst, attempt } from "../shared/panels.ts";
import { whileAwake, type Poll } from "../shared/poll.ts";
import { clock, dayWhen, moment } from "../shared/time.ts";
import { agentFields, modelLister } from "./fields.ts";
import { changes, conversations, draftOf, isNarrator, workLine, type Conversation, type ListedFolder, type Runtime } from "./model.ts";

export interface AgentPage {
	element: HTMLElement;
	/** The agent as the core has it now; its settings are made again only when its saved settings differ from what the rows show. */
	/** With the agents' sandbox on, the person's folder list, which this agent's settings narrow (3.23); null with it off. */
	show(agent: Agent, runtimes: Runtime[], story: Story | undefined, sandbox: ListedFolder[] | null): void;
	stop(): void;
}

export function agentPage(zimmo: Bridge, done: { reread(): void; gone(): void; back(): void; manageAccounts(): void; talk(agent: string): void }): AgentPage {
	const listModels = modelLister(zimmo);
	const head = h("header", { class: "g-head a-head" });
	const fields = h("div", { class: "a-fields" });
	const talks = h("section", { class: "a-section" });
	const foot = h("div", { class: "a-foot" });
	const element = h("div", { class: "a-main" }, h("div", { class: "a-page" }, head, fields, talks), foot);

	let agent: Agent | undefined;
	let runtimes: Runtime[] = [];
	let sandbox: ListedFolder[] | null = null;
	/** What the rows were last made from, or saved as: the agent's settings and the runtimes on offer. */
	let rowsKey = "";
	/** The conversation that is open, by its turn. */
	let openTurn = "";
	let talk: Poll | undefined;
	let away = false;

	const drawHead = part(head, (shown: { agent: Agent; work: string }): Child => [
		iconButton(ArrowLeft, "Back to the agents", done.back, { className: "a-back" }),
		face(shown.agent, 56),
		h("div", { class: "a-title" }, h("h1", null, shown.agent.name), h("div", { class: "a-sub" }, shown.work)),
		h(
			"div",
			{ class: "g-head-buttons" },
			iconButton(Activity, "Its story in the Progress app", () => void attempt(zimmo.call("state.delete", { url: "#app/progress", key: "task" }).then(() => zimmo.call("state.set", { url: "#app/progress", key: "agent", value: `#agent/${shown.agent.id}` })).then(() => zimmo.call("window.open", { url: "#app/progress" })))),
			button("Talk", () => done.talk(shown.agent.id), { icon: MessageCircle, primary: true }),
		),
	]);

	/** The settings rows. Each is saved when it is settled, and only what differs is sent. */
	const drawRows = (shown: Agent) => {
		rowsKey = JSON.stringify([draftOf(shown), runtimes, sandbox]);
		const draft = draftOf(shown);
		let saved = shown;
		let saving = Promise.resolve();
		const save = () => {
			saving = saving.then(async () => {
				const set = changes(saved, draft);
				if (!Object.keys(set).length) return;
				try {
					saved = await zimmo.call("agent.update", { agent: saved.id, set });
					// the rows already show what was saved: they are not made again for it
					rowsKey = JSON.stringify([draftOf(saved), runtimes, sandbox]);
					done.reread();
				} catch (error) {
					void attempt(Promise.reject(error));
				}
			});
		};
		fill(fields, agentFields(draft, { runtimes, chooseRuntime: false, changed: () => undefined, settled: save, listModels, sandbox, manageAccounts: done.manageAccounts }));
	};

	const drawTalks = part(talks, (shown: { name: string; talks: Conversation[]; open: string }): Child => [
		h("h2", null, "Conversations"),
		shown.talks.length
			? h(
					"div",
					{ class: "g-talks" },
					shown.talks.map((one) => {
						const isOpen = one.turn === shown.open;
						return [
							h(
								"button",
								{ class: "g-talk-row", type: "button", "aria-expanded": String(isOpen), title: moment(one.time), onclick: () => ((openTurn = isOpen ? "" : one.turn), talk?.now()) },
								icon(MessageCircle, ICON.small),
								h("span", { class: "g-talk-title" }, one.title),
								h("span", { class: "g-talk-when" }, dayWhen(one.time)),
								h("span", { class: `g-talk-turn ${isOpen ? "g-open" : ""}` }, icon(ChevronRight, ICON.small)),
							),
							isOpen && h("div", { class: "g-talk z-rise" }, one.lines.map((line) => h("div", { class: `g-said g-${line.tone}`, title: moment(line.time) }, h("small", null, `${line.speaker}, ${clock(line.time)}`), line.tone === "agent" ? h("div", { class: "z-md" }, markdown(line.words, { open: (url) => void attempt(openUrl(zimmo, url)), file: (url) => zimmo.file(url) })) : h("span", null, line.words)))),
						];
					}),
				)
			: h("p", { class: "a-hint" }, "No conversations yet"),
	]);

	const drawFoot = part(foot, (shown: { id: string; name: string; narrator: boolean }): Child => {
		const reset = async () => {
			const agreed = await askFirst({ title: `Reset ${shown.name}?`, words: "Its conversations and its runtime's session are forgotten. The agent itself, its settings and what it made stay.", action: "Reset", danger: true });
			if (agreed && (await attempt(zimmo.call("agent.reset", { agent: shown.id }), "Reset"))) done.reread();
		};
		const remove = async () => {
			const agreed = await askFirst({ title: `Delete ${shown.name}?`, words: "The agent and its conversations are deleted. What it made on canvases and in cards stays.", action: "Delete", danger: true });
			if (agreed && (await attempt(zimmo.call("agent.remove", { agent: shown.id }), "Deleted"))) done.gone();
		};
		return [button("Reset", () => void reset(), { icon: RotateCcw, small: true }), shown.narrator ? h("span", { class: "a-hint" }, "The narrator can't be deleted") : button("Delete", () => void remove(), { icon: Trash2, small: true, danger: true })];
	});

	const readTalks = (shown: Agent) => {
		talk?.stop();
		talk = whileAwake(zimmo, 2000, async () => drawTalks({ name: shown.name, talks: conversations(await zimmo.call("agent.events", { agent: shown.id, brief: true }), shown.name), open: openTurn }));
	};

	return {
		element,
		show(next, offered, story, folders) {
			const other = agent?.id !== next.id;
			agent = next;
			runtimes = offered;
			sandbox = folders;
			const work = workOf(next, story);
			drawHead({ agent: next, work: workLine(next, work?.status === "working" ? work.title : undefined) });
			drawFoot({ id: next.id, name: next.name, narrator: isNarrator(next) });
			if (other) openTurn = "";
			// the rows are left alone, with what the person is typing, unless the saved settings themselves changed elsewhere
			if (other || rowsKey !== JSON.stringify([draftOf(next), offered, folders])) drawRows(next);
			if (other || away) readTalks(next);
			away = false;
		},
		stop() {
			talk?.stop();
			talk = undefined;
			away = true;
		},
	};
}
