// The progress card (spec 3.7): one agent's story kept on a canvas, the steps on one side and the
// log on the other. Its index.html is made here as text and saved with card.create. The card reads
// the story and the agent's events itself, again every 2 seconds while it is awake, so it stays
// current with no page of ours open.

import { logLines } from "./log.ts";

/** The card's folder name for an agent: one card for each agent, placed as often as wanted. */
export function progressCardName(agent: string): string {
	return `progress-${agent.replace(/^#agent\//, "").replace(/[^a-z0-9-]/gi, "-")}`;
}

/** Text made safe to sit inside HTML. */
function safe(text: string): string {
	return text.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]!);
}

export function progressCardHtml(agent: string, name: string): string {
	return `<title>${safe(name)}'s progress</title>
<style>
	.pc { display: flex; flex-direction: column; gap: 12px; height: 100cqh; padding: 20px; font: 14px/1.4 var(--z-font); color: var(--z-ink); }
	.pc-head { display: flex; align-items: center; gap: 12px; }
	.pc-head h1 { font-size: 16px; font-weight: 700; margin: 0; flex: 1; min-width: 0; }
	.pc-told { color: var(--z-muted); font-size: 12px; }
	.pc-bar { display: flex; gap: 4px; height: 4px; }
	.pc-bar i { flex: 1; border-radius: 2px; background: var(--z-line); }
	.pc-bar .held { background: var(--z-green); }
	.pc-bar .failed { background: var(--z-red); }
	.pc-bar .now { background: var(--z-accent); }
	.pc-shots { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 8px; flex: none; }
	.pc-shots:empty { display: none; }
	.pc-shots img { display: block; width: 100%; height: clamp(64px, 24cqh, 180px); object-fit: cover; object-position: top; border-radius: 8px; border: 1px solid var(--z-line); background: var(--z-paper); }
	.pc-step span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
	.pc-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; flex: 1; min-height: 0; }
	@container card (width < 420px) { .pc-cols { grid-template-columns: 1fr; } .pc-cols .pc-log { display: none; } }
	.pc-cols > * { margin: 0; padding: 0; list-style: none; overflow: auto; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
	.pc-step { display: grid; grid-template-columns: 16px 1fr; gap: 0 8px; }
	.pc-step::before { content: ""; width: 8px; height: 8px; margin: 5px 4px; border-radius: 50%; background: var(--z-line-strong); }
	.pc-step.held::before { background: var(--z-green); }
	.pc-step.failed::before { background: var(--z-red); }
	.pc-step.now::before { background: var(--z-accent); box-shadow: 0 0 0 3px var(--z-accent-soft); }
	.pc-step b { font-weight: 600; }
	.pc-step.todo b { font-weight: 500; color: var(--z-muted); }
	.pc-step span { grid-column: 2; color: var(--z-muted); font-size: 12.5px; }
	.pc-log li { display: grid; grid-template-columns: 40px 1fr; gap: 0 8px; font-size: 12.5px; }
	.pc-log time { font: 11px/18px var(--z-mono); color: var(--z-faint); }
	.pc-log b { font-weight: 600; }
	.pc-log .came { grid-column: 2; color: var(--z-muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
	.pc-log .more { grid-column: 2; display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
	.pc-log button { font: inherit; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--z-line); background: var(--z-paper); color: var(--z-accent); cursor: pointer; }
	.pc-log button:hover { background: var(--z-raised); }
	.pc-log img { height: 44px; border-radius: 6px; border: 1px solid var(--z-line); }
	.pc-ask { padding: 8px 12px; border-radius: 10px; background: var(--z-accent-soft); font-weight: 600; }
	.chip { flex: none; }
</style>
<div class="pc">
	<div class="pc-head"><h1 id="task">${safe(name)} has no story yet</h1><span class="chip" id="status"></span></div>
	<div class="pc-told" id="told"></div>
	<div class="pc-bar" id="bar"></div>
	<div class="pc-ask" id="ask" hidden></div>
	<div class="pc-shots" id="shots"></div>
	<div class="pc-cols"><ol class="pc-steps" id="steps" aria-label="Steps"></ol><ul class="pc-log" id="log" aria-label="Log"></ul></div>
</div>
<script type="application/json" id="agent">${JSON.stringify(agent).replace(/</g, "\\u003c")}</script>
<script type="module">
	const logLines = ${logLines.toString()};
	const WORD = { you: "You", said: "Said", did: "Did", asked: "Asked", changed: "Changed" };
	const TOLD = { agent: "The agent's own plan", narrator: "Told by the narrator", person: "Told by you" };
	export default function (zimmo) {
		const part = (id) => zimmo.root.getElementById(id);
		const agent = JSON.parse(part("agent").textContent).replace(/^#agent\\//, "");
		const make = (tag, className, words) => {
			const element = document.createElement(tag);
			if (className) element.className = className;
			if (words !== undefined) element.textContent = words;
			return element;
		};
		const clock = (time) => new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
		const tone = (step) => (step.verdict === "failed" ? "failed" : step.status === "done" ? "held" : step.status === "active" ? "now" : "todo");
		// a link opens by its kind: a canvas becomes the desktop, a card or an app a window, a web address a tab
		const open = (url) => {
			const canvas = /^#canvas\\/([^/]+)/.exec(url) || /^#item\\/([^/]+)\\//.exec(url);
			if (canvas) return zimmo.call("desktop.show", { canvas: decodeURIComponent(canvas[1]) });
			if (/^https?:/.test(url)) return window.open(url, "_blank", "noopener");
			const whole = /^#(?:card|app)\\/[^/]+/.exec(url);
			if (whole) return zimmo.call("window.open", { url: whole[0] });
		};
		let timer;
		let reading = false;
		// what was drawn last: a read that finds the same leaves the card alone, so nothing in it blinks
		let drawn = "";

		// how the work looked, the latest last: the pictures kept with its steps, then what it made
		const stills = (picture) => (!picture ? [] : [picture, picture.before, picture.after].concat(picture.items || []).map((one) => one && one.still).filter(Boolean));
		const shots = (story) => [...new Set(story.steps.flatMap((step) => stills(step.picture)).concat((story.made || []).map((one) => one.still).filter(Boolean)))].slice(-3);

		function draw(story, events) {
			part("task").textContent = story.title || story.task || "No task named";
			part("status").textContent = story.question ? "Asks a question" : story.status === "done" ? "Done" : story.status === "stuck" ? "Stuck" : "Working";
			part("told").textContent = (TOLD[story.by] || TOLD.narrator) + (story.updated ? ", last changed " + clock(story.updated) : "");
			part("bar").replaceChildren(...story.steps.map((step) => make("i", tone(step))));
			part("ask").hidden = !story.question;
			part("ask").textContent = story.question ? story.question.text : "";
			part("shots").replaceChildren(...shots(story).map((src) => Object.assign(make("img", ""), { src, alt: "" })));
			part("steps").replaceChildren(
				...story.steps.slice(-6).map((step) => {
					const line = make("li", "pc-step " + tone(step));
					line.append(make("b", "", step.title));
					const says = step.result || (step.status === "active" ? step.goal : "");
					if (says) line.append(make("span", "", says));
					return line;
				}),
			);
			if (!story.steps.length) part("steps").replaceChildren(make("li", "pc-told", "No steps yet."));
			// the step in hand, or the last, is the one in sight
			part("steps").scrollTop = part("steps").scrollHeight;
			const lines = logLines(events).slice(-12);
			part("log").replaceChildren(
				...lines.map((line) => {
					const row = make("li", "");
					const words = make("span", "");
					words.append(make("b", "", (line.verb ?? WORD[line.kind]) + " "), line.words, line.times ? ", " + line.times + " times" : "");
					row.append(make("time", "", clock(line.time)), words);
					// how far it got: what came of it, or that nothing has yet
					const running = line.running && line === lines.at(-1) && story.status === "working";
					if (line.kind === "did" && (running || line.result)) row.append(make("span", "came", running ? "Still running" : "Came to: " + line.result));
					if (line.links.length || line.pictures.length) {
						const more = make("span", "more");
						for (const picture of line.pictures) more.append(Object.assign(make("img", ""), { src: zimmo.file(picture), alt: "" }));
						for (const link of line.links) more.append(Object.assign(make("button", "", link.replace(/^#(\\w+)\\//, "")), { type: "button", title: link, onclick: () => open(link) }));
						row.append(more);
					}
					return row;
				}),
			);
			if (!lines.length) part("log").replaceChildren(make("li", "pc-told", "Nothing said or done yet."));
		}

		async function read() {
			clearTimeout(timer);
			if (reading || !zimmo.view.awake || zimmo.signal.aborted) return;
			reading = true;
			try {
				const [stories, events] = await Promise.all([zimmo.call("progress.read", { agent }), zimmo.call("agent.events", { agent, brief: true })]);
				const now = JSON.stringify([stories[0], events]);
				if (stories[0] && now !== drawn) {
					drawn = now;
					draw(stories[0], events);
				}
			} catch (error) {
				part("told").textContent = (error && error.message) || "The story could not be read.";
			}
			reading = false;
			if (zimmo.view.awake && !zimmo.signal.aborted) timer = setTimeout(read, 2000);
		}

		zimmo.on("view", (view, changed) => {
			if (changed.includes("awake") && view.awake) read();
		});
		zimmo.signal.addEventListener("abort", () => clearTimeout(timer));
		read();
	}
</script>
`;
}
