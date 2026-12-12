// The echo runtime: it says back what it is told. It needs no account, so ZimmoCanvas can be
// tried out, and its checks run, with nothing signed in. A message that starts with "ask" makes
// it ask a question first, so asks can be seen end to end; one that starts with "slow" takes three
// seconds over three steps, so work in progress can be seen.

import type { Runtime, Wire } from "./main.ts";

export function echo(wire: Wire): Runtime {
	let stopped = false;
	let turns = 0;
	let current = "";
	let asking: { withdraw(): void } | null = null;
	return {
		async start() {
			wire.say({ type: "session", session: `echo-${Date.now().toString(36)}` });
		},
		async turn(turn, message, context) {
			stopped = false;
			current = turn;
			turns += 1;
			const started = Date.now();
			const event = (kind: string, data: unknown) => wire.say({ type: "event", turn, kind, data });
			if (/^ask\b/i.test(message.trim())) {
				const question = wire.ask(turn, "Shall I say it back?", ["Yes", "No"]);
				asking = question;
				const answer = await question.answer;
				asking = null;
				if (stopped) return;
				if (String(answer).toLowerCase() !== "yes") {
					event("message", { text: "Then I will keep quiet." });
					return wire.say({ type: "done", turn, usage: { tokens: 0, ms: Date.now() - started } });
				}
			}
			event("tool.call", { id: `t${turns}`, name: "Think", title: "Reading the message", input: { about: context?.subject ?? null } });
			await new Promise((resolve) => setTimeout(resolve, 350));
			if (stopped) return;
			event("tool.result", { use: `t${turns}`, content: `${message.length} letters`, error: false });
			if (/^slow\b/i.test(message.trim())) {
				// two more steps, slowly, so that what is happening now can be watched changing
				for (const [at, title] of [[1, "Thinking it over"], [2, "Writing it back"]] as const) {
					event("tool.call", { id: `t${turns}-${at}`, name: at === 1 ? "Think" : "Write", title, input: {} });
					await new Promise((resolve) => setTimeout(resolve, 1500));
					if (stopped) return;
					event("tool.result", { use: `t${turns}-${at}`, content: "done", error: false });
				}
			}
			event("message", { text: `You said: ${message}${context?.subject ? `\n\nIt was about ${context.subject}.` : ""}` });
			wire.say({ type: "done", turn, usage: { tokens: message.length, ms: Date.now() - started, cost: 0 } });
		},
		async stop() {
			stopped = true;
			asking?.withdraw();
			wire.say({ type: "done", turn: current, stopped: true, usage: {} });
		},
		close() {
			stopped = true;
		},
	};
}
