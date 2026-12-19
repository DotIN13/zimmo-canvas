// What an agent is told about where it is, after its runtime's own instructions (spec E.2), and the
// words of a turn with what it is about: the same for every adapter, with the few differences that
// are real between runtimes (how the deck's tools and the skills are named, whether the agent has a
// question tool of its own) given by the adapter.

import type { Json } from "./contract.ts";
import { type Rules, sandboxGuide } from "./sandbox.ts";

/** The narrator and a personal assistant only read and route through the deck's tools (3.21). */
export function isBare(options: Json): boolean {
	return !!options?.role?.narrates || (!!options?.assistant && typeof options.assistant === "object");
}

/** What a personal assistant is told (spec 3.21): who it is and how its plans go; how it works is its skill. */
function assistantGuide(options: Json): string {
	const sends: Record<string, string> = {
		ask: "Every plan waits for the person's yes: they send it from the card.",
		sure: "A plan you are sure of in every row goes at once; any other waits for the person's yes.",
		always: "Your plans go at once, except one that proposes a new agent, which always waits for the person.",
	};
	return [
		`You are ${options.name ?? "the assistant"}, the personal assistant of the one person who uses this ZimmoCanvas deck. ${options.brief ?? ""}`.trim(),
		"You do no work on the deck yourself: you hand the person's work to their agents with assistant_plan, follow it, answer their questions you can, and tell the person what came back. Before your first plan, read how with skill_read { name: \"assisting\" }.",
		sends[options.assistant?.send ?? "sure"] ?? sends.sure,
		"Keep chat short and plain: a sentence or two.",
	].join("\n\n");
}

/**
 * What an agent still called after its runtime is told (spec 3.10): to give itself a name and a
 * face, once, before anything else. The core says which names are taken, and stops saying any of
 * this once the agent, or the person, has set either.
 */
function namingGuide(options: Json, prefix: string | undefined): string {
	const taken = (Array.isArray(options.namesItself?.taken) ? options.namesItself.taken : []).filter((name: unknown) => typeof name === "string" && name);
	return [
		`You are new here and have no name or face of your own yet: "${options.name ?? "an agent"}" is only what you are called until you choose.`,
		`Before anything else in your next turn, give yourself both with one call: ${prefix ?? ""}zimmo_call { call: "agent.update", args: { agent: "${options.agent ?? ""}", set: { name: "…", face: { color: "#rrggbb", emoji: "…" } } } }.`,
		`The name is one short word that suits you${taken.length ? `, and none of these, which are taken: ${taken.join(", ")}` : ""}.`,
		'The face is a colour of your own and one emoji; or, in place of emoji, svg: a small drawing of your own as an SVG string with viewBox "0 0 96 96", which fills a round disc some 30 pixels across, so a few bold shapes and no letters.',
		"Choose by yourself and do not ask. Say no more of it than your new name, then go on with what was asked.",
	].join(" ");
}

/** How one runtime names what the agent is told of. */
export interface GuideHow {
	/** What the deck's tool names start with, when the runtime names them its own way (OpenCode's zimmo_<tag>_, pi's mcp__zimmo__). */
	toolPrefix?: string;
	/** What ZimmoCanvas's skills are named under ("zimmo:" for Codex), or `files` when the agent reads them as files in .zc/skills. */
	skills?: { prefix: string } | "files";
	/** Whether the agent has a question tool of its own, to ask the person with rather than notify_send. */
	asks?: boolean;
	/** Words of the runtime's own, said last (the deck's MCP instructions, for pi). */
	extra?: string;
}

/** What the agent is told about where it is: who it is, the deck and its tools, its skills, and the sandbox's folders when it is on. */
export function guideFor(options: Json, how: GuideHow = {}): string {
	const rules = options?.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
	const prefix = how.toolPrefix;
	if (options?.assistant && typeof options.assistant === "object") {
		return [assistantGuide(options), ...(prefix ? [`The ZimmoCanvas tools are named ${prefix}<call>.`] : []), ...(rules ? [sandboxGuide(rules)] : [])].join("\n\n");
	}
	const narrator = !!options?.role?.narrates;
	const skills = how.skills ?? { prefix: "" };
	const named = (name: string) => (skills === "files" ? name : `${skills.prefix}${name}`);
	const skillWords =
		skills === "files"
			? `Your skills say how to work here: they are files in .zc/skills/<name>/SKILL.md of your working folder (drawing before drawing on a canvas, card-authoring and app-authoring before making a card or an app, and the references canvas-items, bridge and api). Read the one the job needs.`
			: `Your skills say how to work here: ${named("drawing")} (before drawing on a canvas), ${named("card-authoring")} and ${named("app-authoring")} (before making a card or an app), and the references ${named("canvas-items")}, ${named("bridge")} and ${named("api")}. Load the one the job needs.`;
	return [
		`You are ${options?.name ?? "an agent"}, working inside ZimmoCanvas for one person. ${options?.brief ?? ""}`.trim(),
		"ZimmoCanvas is a deck: a folder of canvases, cards, apps and assets. A canvas is a desktop the person pans and zooms; cards are small HTML pieces placed on canvases; apps open as windows.",
		`${prefix ? `The zimmo tools (named ${prefix}<call>, such as ${prefix}canvas_read)` : "The zimmo tools"} are the deck. Things are named by URL: #canvas/<name>, #item/<canvas>/<id>, #card/<name>, #app/<name>, #asset/<project>/<path>, #agent/<id>. A value a card exposes is #card/<name>/state/<key>. The everyday calls are tools of their own; zimmo_call makes any other by name, and the api skill lists them.`,
		"A card's code is the files in cards/<name>/ of your working folder (index.html, css, js, jsx, json). Edit them with your own tools and the card refreshes; its state is kept. Everything that is not a card's own part goes in assets/<project>/.",
		narrator
			? "You are the narrator. Each turn names new events of other agents: read them with agent_events (brief), read the task with progress_read, and write its report with progress_update. Progress lists only the tasks you add: add one for work with something to tell, and none for small talk or a short question. A report is looked at before it is read: few steps, few words, and pictures of the work, most of which the core finds by itself. Before your first report, read how with skill_read { name: \"narrating\" }. Write nothing else and never ask."
			: how.asks === false
				? "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made without asking anything, send one notify_send of kind info or review with where the exact item."
				: "Answer on the canvas when the answer is something to look at: a card, a drawing, a note. Keep chat to a sentence or two naming what you made. To have the person look at something you made without asking anything, send one notify_send of kind info or review with where the exact item; ask questions through your own question tool, never with notify_send.",
		...(narrator ? [] : [skillWords]),
		...(!narrator && options?.namesItself ? [namingGuide(options, prefix)] : []),
		...(rules ? [sandboxGuide(rules)] : []),
		...(how.extra ? [how.extra] : []),
	].join("\n\n");
}

/** What the card or app a message is about exposes, as an index: short values as they are, longer ones by
 *  name and size to read with state.read, and controls by name to run with control.run. */
export function exposedWords(exposed: Json): string {
	const url = String(exposed?.url ?? "");
	const named = exposed?.title ? `${exposed.title} (${url})` : url;
	const values = Object.entries(exposed?.values ?? {}).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
	const larger = Object.entries(exposed?.larger ?? {}).map(([key, size]) => `${key} (${size} characters)`);
	const controls = Array.isArray(exposed?.controls) ? exposed.controls.map(String) : [];
	return [
		`It is ${named}.`,
		values.length ? `Its values: ${values.join("; ")}.` : "",
		larger.length ? `Longer values, read with state.read { url: "${url}", pointer }: ${larger.join(", ")}.` : "",
		controls.length ? `Its controls, run with control.run: ${controls.join(", ")}.` : "",
	]
		.filter(Boolean)
		.join(" ");
}

/** The words of a turn with what it is about: the canvas it is on, what is selected and attached, what a card exposes, new events. */
export function wordsOf(message: string, context: Json): string {
	const about = [
		context?.subject ? `This is about ${context.subject}.` : "",
		Array.isArray(context?.selection) && context.selection.length ? `Selected on the canvas: ${context.selection.join(", ")}.` : "",
		Array.isArray(context?.attachments) && context.attachments.length ? `Attached: ${context.attachments.join(", ")}.` : "",
		context?.exposed ? exposedWords(context.exposed) : "",
		context?.events ? `Ranges of new events, by agent: ${JSON.stringify(context.events)}` : "",
		context?.show && Object.keys(context.show).length ? `What there is to show of it, by agent, each ready to be a picture as it is: ${JSON.stringify(context.show)}` : "",
	].filter(Boolean);
	return about.length ? `${message}\n\n<context>\n${about.join("\n")}\n</context>` : message;
}
