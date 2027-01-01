// An agent's chat as a window of its own (spec 3.5): this app opened on one agent (D.10). The
// window round it has the agent's face and name, and moves, sizes, minimizes and closes it; the
// kit's chat fills the page.

import type { Bridge } from "../../bridge/face.ts";
import { aboutDesk, agentsOf, chat, urlOf, type ChatTab } from "../../kit/agents/index.ts";
import { openApp, openUrl } from "../shared/app.ts";
import { attempt } from "../shared/panels.ts";

export async function chatWindow(zimmo: Bridge, root: HTMLElement, id: string): Promise<void> {
	const agents = agentsOf(zimmo);
	// the chat reads what its agent can do as it is made, and has nobody to write to until it knows it
	await agents.ready.catch(() => undefined);
	const made = chat(zimmo, agents, {
		agent: id,
		framed: true,
		about: () => aboutDesk(zimmo, agents),
		selection: () => (zimmo.desk.window ? [] : zimmo.desk.selection),
		project: () => zimmo.desk.canvas,
		open: (url) => void attempt(openUrl(zimmo, url)),
		progress: () => void attempt(openApp(zimmo, "progress", { task: null, agent: urlOf(id) })),
		settings: () => void attempt(openApp(zimmo, "agents", { agent: urlOf(id), view: null })),
		usage: () => void attempt(openApp(zimmo, "settings", { view: "usage" })),
		accounts: () => void attempt(openApp(zimmo, "settings", { view: "accounts" })),
	});
	root.classList.add("g-window");
	root.append(made.element);

	// what a message is about changed: the canvas, what is selected on it, or the window in front
	let was = "";
	zimmo.on("desk", (desk) => {
		const words = `${desk.canvas}\n${desk.camera ? "drawn" : ""}\n${desk.selection.join(" ")}\n${desk.window ?? ""}`;
		if (words === was) return;
		was = words;
		made.draw();
	});

	const say = () =>
		zimmo.expose({
			title: agents.get(id)?.name ?? "Chat",
			controls: {
				show: {
					label: "Bring the chat forward: a tab, a message, or with a file attached",
					args: {
						tab: { type: "text", label: "chat, feed or progress", required: false },
						at: { type: "number", label: "A message to show, by its place in the conversation", required: false },
						attach: { type: "text", label: "A file to put with the message, by its URL", required: false },
					},
					run(args) {
						if (args.tab === "chat" || args.tab === "feed" || args.tab === "progress") made.show(args.tab as ChatTab);
						if (typeof args.at === "number") made.reveal(args.at);
						if (typeof args.attach === "string" && args.attach) made.attach(args.attach);
						window.focus();
						made.focus();
					},
				},
			},
		});
	let named = agents.get(id)?.name ?? "";
	const name = () => {
		const now = agents.get(id)?.name ?? "";
		if (now === named) return;
		named = now;
		say();
	};
	say();
	agents.on(name);
}
