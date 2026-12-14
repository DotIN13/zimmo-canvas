// Accounts (spec 3.10): what agents can be paid by, grouped by runtime (Claude's apart from Codex's
// and Antigravity's), which agents use which, Add account (a modal wizard: a sign-in into a folder
// the core manages, the runtime's own login on the server, or an API key, add-account.ts), and
// removing one, asked first.

import { KeyRound, Plus, Trash2 } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { button, ICON, iconButton } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { askFirst, attempt } from "../shared/panels.ts";
import { addAccount } from "./add-account.ts";
import { accountGroups, accountTag, accountWords, type Account, type Runtime } from "./model.ts";

export interface AccountsPage {
	element: HTMLElement;
	/** The accounts, the agents and the runtimes as the core has them now. */
	show(accounts: Account[], agents: Agent[], runtimes: Runtime[]): void;
}

export function accountsPage(zimmo: Bridge, reread: () => void): AccountsPage {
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
		if (agreed && (await attempt(zimmo.call("account.remove", { account: account.id }), "Removed"))) reread();
	};

	const list = h("div", { class: "g-accounts" });
	const row = (account: Account) => {
		const used = users(account.agents);
		// the runtime's ways to sign in (its Descriptor's auth.login), which the generated type leaves out
		const runtime = runtimes.find((one) => one.runtime === (account.runtime ?? "claude")) as Parameters<typeof accountWords>[1];
		const tag = accountTag(account);
		return h(
			"div",
			{ class: "g-account" },
			h("span", { class: "g-key" }, icon(KeyRound, ICON.row)),
			h(
				"div",
				{ class: "a-item-words" },
				h("div", { class: "g-account-name" }, h("b", null, account.title ?? account.id), tag && h("span", { class: "g-account-tag", "data-kind": tag === "API" ? "api" : "plan" }, tag)),
				h("span", null, `${accountWords(account, runtime)}${used.length ? "" : ", not in use"}`),
			),
			used.length > 0 && h("span", { class: "g-users", title: `Used by ${used.map((agent) => agent.name).join(", ")}` }, used.slice(0, 5).map((agent) => face(agent, 24))),
			account.kind !== "machine" && iconButton(Trash2, `Remove ${account.title ?? account.id}`, () => void remove(account), { danger: true }),
		);
	};
	const drawList = part(list, (shown: { accounts: Account[]; names: string[]; runtimes: string[] }): Child =>
		accountGroups(shown.accounts, runtimes).map((group) =>
			h("section", { class: "g-account-group", "data-runtime": group.runtime }, h("h2", { class: "g-account-runtime" }, group.title), group.accounts.map(row)),
		),
	);

	const element = h(
		"div",
		{ class: "a-page g-accounts-page z-rise" },
		h("header", { class: "a-title g-accounts-head" }, h("div", null, h("h1", null, "Accounts"), h("div", { class: "a-sub" }, "Accounts your agents use")), button("Add account", () => void addAccount(zimmo).then((added) => added && reread()), { icon: Plus, primary: true, small: true })),
		list,
	);
	return {
		element,
		show(accounts, known, listed) {
			agents = known;
			runtimes = listed;
			drawList({ accounts, names: known.map((agent) => `${agent.name} ${JSON.stringify(agent.face)}`), runtimes: listed.map((one) => `${one.runtime} ${one.title ?? ""}`) });
		},
	};
}
