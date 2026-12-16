// Usage in Settings (spec 3.22): what will stop the person's agents first, then how much they used
// and which of them used it. The plans' limits are asked of their runtimes when the page opens and
// every few minutes while it is in front (usage.limits); until they answer, the last known stand.
// The chart and the list are one reading of usage.read: the days of a month, kept here, so another
// stretch of days or one day alone is shown at once.

import { RotateCw } from "lucide";
import type { Answer } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { choice, iconButton } from "../shared/controls.ts";
import { h, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { ago } from "../shared/time.ts";
import { accountTag } from "../../kit/agents/paying.ts";
import type { Account, Runtime } from "./account-words.ts";
import { byAgent, costWords, dayName, lastDays, money, noonOf, sumOf, turnsWords, type Row } from "./activity.ts";
import { boxesOf, drawBox, payingAccounts, silentWords, type Box } from "./plans.ts";

type Agents = Answer<"agent.list">;
type Known = Answer<"usage.limits">;

/** How often the page reads its turns again while it is in front, and asks the runtimes again. */
const READ_EVERY = 30_000;
const ASK_EVERY = 5 * 60_000;
/** How many agents the list shows until the rest are asked for. */
const FEW = 3;

const longDay = (day: string): string => noonOf(day).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

export interface UsagePane {
	element: HTMLElement;
	/** How old the limits are and the button that asks again, for the section's title row. */
	aside: HTMLElement;
	/** Brings the page up to date; called every few seconds while it is in front, it does only what is due. */
	read(): Promise<void>;
}

export function usagePane(zimmo: Bridge): UsagePane {
	let rows: Row[] = [];
	let known: Known = [];
	let agents: Agents = [];
	let accounts: Account[] = [];
	let runtimes: Runtime[] = [];
	let readAt = 0;
	let askedAt = 0;
	let asking = false;
	/** How many days the chart shows, the one day chosen in it, and whether every agent is listed. */
	let days = 7;
	let chosen: string | null = null;
	let everyone = false;

	const failed = h("p", { class: "a-error", hidden: true });
	const age = h("span", { class: "s-usage-age", role: "status" });
	const again = iconButton(RotateCw, "Ask again", () => void ask(), { className: "s-usage-again" });
	const plans = h("div", { class: "s-plans" });
	const total = h("div", { class: "s-total" });
	const chart = h("div", { class: "s-chart" });
	const list = h("div", { class: "s-spenders" });
	const range = choice([{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }], "7", (value) => {
		days = Number(value);
		chosen = null;
		draw();
		// the columns grow when the person asks for other days, and only then; read in between, so they grow each time
		chart.removeAttribute("data-grow");
		void chart.offsetWidth;
		chart.setAttribute("data-grow", "");
	}, "How far back");
	const element = h("div", { class: "s-usage" }, failed, plans, h("div", { class: "s-usage-sum" }, total, range.element), chart, list);

	// ---- what is drawn, each part again only when what it shows changed

	const drawPlans = part(plans, ({ boxes, silent, now }: { boxes: Box[]; silent: string; now: number }): Child => [boxes.map((box) => drawBox(box, now, () => void ask())), silent && h("p", { class: "s-quiet-words" }, silent)], { keep: true });

	const drawTotal = part(total, ({ big, small }: { big: string; small: string }): Child => [h("span", { class: "s-total-big" }, big), h("span", { class: "s-quiet-words" }, small)], { keep: true });

	interface Column {
		day: string;
		tick: string;
		title: string;
		empty: boolean;
		pressed: boolean;
		parts: { agent: string; share: number }[];
	}
	const drawChart = part(chart, (columns: Column[]): Child =>
		columns.map((column, at) =>
			h(
				"button",
				{ class: "s-day", type: "button", title: column.title, "aria-label": column.title, "aria-pressed": String(column.pressed), disabled: column.empty, onclick: () => choose(column.day) },
				h("span", { class: "s-day-column", style: `--s-late:${at * (columns.length > 7 ? 10 : 30)}ms` }, column.parts.length ? column.parts.map((one) => h("i", { style: `height:${(one.share * 100).toFixed(1)}%;background:${colourOf(one.agent)}` })) : h("i", { class: "s-day-none" })),
				h("small", null, column.tick),
			),
		), { keep: true });

	interface Spender {
		agent: string;
		name: string;
		runtime: string;
		face: string;
		turns: string;
		cost: string;
		share: number;
	}
	const drawList = part(list, ({ shown, more }: { shown: Spender[]; more: number }): Child => [
		shown.map((one) =>
			h(
				"div",
				{ class: "s-spender", "data-agent": one.agent },
				face(agents.find((agent) => agent.id === one.agent), 28),
				h("span", { class: "s-spender-words" }, h("b", null, one.name), h("span", null, `${one.turns}${one.runtime ? ` on ${one.runtime}` : ""}`)),
				h("span", { class: "s-spender-share" }, one.share > 0 && h("i", { style: `width:${(one.share * 100).toFixed(1)}%;background:${colourOf(one.agent)}` })),
				h("span", { class: "s-spender-cost", "data-unknown": one.cost ? undefined : "" }, one.cost || "No price"),
			),
		),
		(more > 0 || everyone) && h("button", { class: "s-link s-spenders-more", type: "button", onclick: () => ((everyone = !everyone), draw()) }, everyone ? "Show fewer" : `${more} more ${more === 1 ? "agent" : "agents"}`),
	], { keep: true });

	const colourOf = (id: string): string => agents.find((agent) => agent.id === id)?.face?.color ?? "var(--z-muted)";

	function choose(day: string): void {
		chosen = chosen === day ? null : day;
		draw();
	}

	function draw(): void {
		const now = Date.now();
		const paying = payingAccounts(accounts, agents, runtimes);
		const byUse = paying.filter((account) => accountTag(account) === "API").map((account) => account.id ?? "");
		const month = dayName(new Date(now)).slice(0, 7);
		const { boxes, silent } = boxesOf({ accounts: paying, runtimes, known, month: rows.filter((row) => row.day?.startsWith(month)), now });
		// the words change by the minute at most
		drawPlans({ boxes, silent: silentWords(silent), now: Math.floor(now / 60_000) * 60_000 });

		const shownDays = lastDays(days, now);
		const of = (day: string) => rows.filter((row) => row.day === day);
		const inView = chosen ? of(chosen) : rows.filter((row) => row.day && shownDays.includes(row.day));
		const sum = sumOf(inView);
		drawTotal({ big: sum.cost === null ? turnsWords(sum.turns) : money(sum.cost), small: chosen ? longDay(chosen) : costWords(inView, byUse) });

		// an agent keeps its place in every column: the one that used most of all, at the foot
		const places = byAgent(rows.filter((row) => row.day && shownDays.includes(row.day))).map((one) => one.agent);
		const most = Math.max(0.01, ...shownDays.map((day) => sumOf(of(day)).cost ?? 0));
		chart.dataset.days = String(days);
		chart.toggleAttribute("data-chosen", chosen !== null);
		drawChart(
			shownDays.map((day, at) => {
				const back = shownDays.length - 1 - at;
				const spent = sumOf(of(day));
				return {
					day,
					tick: back === 0 ? "Today" : days === 7 ? noonOf(day).toLocaleDateString("en-US", { weekday: "short" }) : back % 7 === 0 ? noonOf(day).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "",
					title: `${longDay(day)}: ${spent.turns ? `${spent.cost === null ? "" : `${money(spent.cost)}, `}${turnsWords(spent.turns)}` : "no activity"}`,
					empty: spent.turns === 0,
					pressed: chosen === day,
					// a sliver no one could see is left to the list
					parts: byAgent(of(day)).filter((one) => (one.cost ?? 0) / most > 0.008).sort((a, b) => places.indexOf(b.agent) - places.indexOf(a.agent)).map((one) => ({ agent: one.agent, share: one.cost! / most })),
				};
			}),
		);

		const spenders = byAgent(inView);
		const top = Math.max(0.01, spenders[0]?.cost ?? 0);
		if (spenders.length <= FEW) everyone = false;
		const shown = everyone ? spenders : spenders.slice(0, FEW);
		drawList({
			more: spenders.length - shown.length,
			shown: shown.map((one) => {
				const agent = agents.find((other) => other.id === one.agent);
				return { agent: one.agent, name: agent?.name ?? "An agent that is gone", runtime: runtimes.find((other) => other.runtime === agent?.runtime)?.title ?? "", face: JSON.stringify(agent?.face ?? null), turns: turnsWords(one.turns), cost: one.cost === null ? "" : money(one.cost), share: (one.cost ?? 0) / top };
			}),
		});
		drawAge(now);
	}

	function drawAge(now: number): void {
		const told = Math.max(0, ...known.filter((one) => !one.failed).map((one) => one.at ?? 0));
		const words = asking ? "Asking…" : told ? ago(told, now) : "";
		if (age.textContent !== words) age.textContent = words;
		again.disabled = asking;
		again.toggleAttribute("data-busy", asking);
	}

	// ---- reading

	/** Asks every runtime how far its accounts' plans are used: no turn, no cost, a second or two. */
	async function ask(): Promise<void> {
		if (asking) return;
		asking = true;
		askedAt = Date.now();
		drawAge(askedAt);
		try {
			known = await zimmo.call("usage.limits", {});
			failed.hidden = true;
		} catch (error) {
			failed.textContent = said(error);
			failed.hidden = false;
		} finally {
			asking = false;
			draw();
		}
	}

	async function read(): Promise<void> {
		if (Date.now() - readAt >= READ_EVERY) {
			readAt = Date.now();
			try {
				// a month to show, and a day more: the first of them has begun already
				const [used, ...rest] = await Promise.all([zimmo.call("usage.read", { days: 31, offset: new Date().getTimezoneOffset() }), zimmo.call("agent.list", {}), zimmo.call("account.list", {}), zimmo.call("runtime.list", {})]);
				rows = used.days ?? [];
				// what the runtimes were asked for stands, with the ones that gave no answer, until newer words come
				const news = used.accounts ?? [];
				known = known.length ? [...known.filter((one) => !news.some((other) => other.account === one.account)), ...news.map((one) => known.find((had) => had.account === one.account && (had.at ?? 0) >= (one.at ?? 0)) ?? one)] : news;
				[agents, accounts, runtimes] = rest;
				failed.hidden = true;
			} catch (error) {
				readAt = 0;
				failed.textContent = said(error);
				failed.hidden = false;
				return;
			}
		}
		draw();
		if (Date.now() - askedAt >= ASK_EVERY) void ask();
	}

	return { element, aside: h("div", { class: "s-usage-aside" }, age, again), read };
}
