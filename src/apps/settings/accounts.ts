// Accounts in Settings (spec 3.10): what agents can be paid by, grouped by runtime (Claude's apart
// from Codex's and Antigravity's), which agents use which, how much of its plan each has used
// when its runtime has said (3.22), Add account (a modal wizard: a sign-in into a folder the core
// manages, the runtime's own login on the server, or an API key, add-account.ts), and removing
// one, asked first. An agent's own page chooses among these under Paid by, in the Agents app.

import { KeyRound, Plus, Trash2 } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { button, ICON, iconButton } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { askFirst, attempt } from "../shared/panels.ts";
import { count } from "../shared/values.ts";
import { accountTag } from "../../kit/agents/paying.ts";
import { accountGroups, accountWords, type Account, type Runtime } from "./account-words.ts";
import { addAccount } from "./add-account.ts";
import { meter, tightest, windowWords, type Limit } from "./usage.ts";

/** What the list is drawn from: drawn again only when one of these changes. */
interface Shown {
	accounts: Account[];
	/** By account id, the plan window it has used most of. */
	limits: Record<string, Limit | undefined>;
	agents: string[];
	runtimes: string[];
}

/** The section's body, filled by `read`. */
export function accountsPane(zimmo: Bridge): { element: HTMLElement; read(): Promise<void> } {
	let agents: Agent[] = [];
	let runtimes: Runtime[] = [];
	const runtimeTitle = (id: string | undefined) => runtimes.find((one) => one.runtime === (id ?? "claude"))?.title ?? id ?? "Claude";
	const users = (ids: string[] | undefined) => (ids ?? []).map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is Agent => !!agent);

	const remove = async (account: Account) => {
		const used = users(account.agents).map((agent) => agent.name);
		const agreed = await askFirst({
			title: `Remove ${account.title ?? account.id}?`,
			words: used.length ? `${used.join(", ")} ${used.length === 1 ? "uses" : "use"} it and will go back to the server's ${runtimeTitle(account.runtime)} login.` : "No agent uses it.",
			action: "Remove",
			danger: true,
		});
		if (agreed && (await attempt(zimmo.call("account.remove", { account: account.id }), "Removed"))) void read();
	};

	const limitOf = (limit: Limit | undefined): Child => {
		if (typeof limit?.used !== "number") return null;
		const percent = Math.round(limit.used * 100);
		const window = windowWords(limit.window);
		return h("span", { class: "s-account-limit", title: `${window}: ${percent}% used` }, meter(limit.used, limit.status !== "allowed" || limit.used >= 0.8), h("span", null, `${percent}% used`));
	};
	const row = (account: Account, limit: Limit | undefined) => {
		const used = users(account.agents);
		// the runtime's ways to sign in (its Descriptor's auth.login), which the generated type leaves out
		const runtime = runtimes.find((one) => one.runtime === (account.runtime ?? "claude")) as Parameters<typeof accountWords>[1];
		const tag = accountTag(account);
		return h(
			"div",
			{ class: "s-account", "data-account": account.id },
			h("span", { class: "s-key" }, icon(KeyRound, ICON.row)),
			h(
				"div",
				{ class: "a-item-words" },
				h("div", { class: "s-account-name" }, h("b", null, account.title ?? account.id), tag && h("span", { class: "s-account-tag", "data-kind": tag === "API" ? "api" : "plan" }, tag)),
				h("span", null, `${accountWords(account, runtime)}, ${used.length ? `used by ${count(used.length, "agent")}` : "not in use"}`),
			),
			limitOf(limit),
			used.length > 0 && h("span", { class: "s-users", title: `Used by ${used.map((agent) => agent.name).join(", ")}` }, used.slice(0, 5).map((agent) => face(agent, 24))),
			account.kind !== "machine" && iconButton(Trash2, `Remove ${account.title ?? account.id}`, () => void remove(account), { danger: true }),
		);
	};

	const failed = h("p", { class: "a-error", hidden: true });
	const list = h("div", { class: "s-accounts" });
	const drawList = part(list, (shown: Shown): Child =>
		shown.accounts.length
			? accountGroups(shown.accounts, runtimes).map((group) =>
					h("section", { class: "s-account-group", "data-runtime": group.runtime }, h("h2", { class: "s-account-runtime" }, group.title), group.accounts.map((account) => row(account, shown.limits[account.id]))),
				)
			: h("p", { class: "a-hint" }, "No accounts yet"),
	);

	async function read(): Promise<void> {
		try {
			const [accounts, known, listed, used] = await Promise.all([
				zimmo.call("account.list", {}),
				zimmo.call("agent.list", {}),
				zimmo.call("runtime.list", {}),
				// a plan's limits are told only once an agent on it has run: the rows are drawn without them until then
				(zimmo.call("usage.read", { days: 1 }) as Promise<{ accounts?: { account: string; limits: Limit[] }[] }>).catch(() => ({ accounts: [] })),
			]);
			agents = known;
			runtimes = listed;
			failed.hidden = true;
			const limits = Object.fromEntries(accounts.map((account) => [account.id, tightest((used.accounts ?? []).find((one) => one.account === account.id)?.limits ?? [])]));
			drawList({ accounts, limits, agents: known.map((agent) => `${agent.name} ${JSON.stringify(agent.face)}`), runtimes: listed.map((one) => `${one.runtime} ${one.title ?? ""}`) });
		} catch (error) {
			failed.textContent = said(error);
			failed.hidden = false;
		}
	}

	const add = button("Add account", () => void addAccount(zimmo).then((added) => (added ? read() : undefined)), { icon: Plus, primary: true, small: true });
	const element = h("div", { class: "s-accounts-pane" }, h("div", { class: "s-accounts-head" }, h("p", { class: "a-hint" }, "Who pays for your agents' work. Sign-ins and keys stay on this server and are never synced."), add), failed, list);
	return { element, read };
}
