// Accounts (spec 3.10): what agents can be paid by, which agents use which, Add account (a modal
// wizard: a Claude sign-in into a folder the core manages, or an API key, add-account.ts), and
// removing one, asked first.

import { KeyRound, Plus, Trash2 } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { button, ICON, iconButton } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { askFirst, attempt } from "../shared/panels.ts";
import { addAccount } from "./add-account.ts";
import { accountWords, type Account } from "./model.ts";

export interface AccountsPage {
	element: HTMLElement;
	/** The accounts and the agents as the core has them now. */
	show(accounts: Account[], agents: Agent[]): void;
}

export function accountsPage(zimmo: Bridge, reread: () => void): AccountsPage {
	let agents: Agent[] = [];
	const users = (ids: string[] | undefined) => (ids ?? []).map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is Agent => !!agent);

	const remove = async (account: Account) => {
		const used = users(account.agents).map((agent) => agent.name);
		const agreed = await askFirst({
			title: `Remove ${account.title ?? account.id}?`,
			words: used.length ? `${used.join(", ")} ${used.length === 1 ? "uses" : "use"} it and will go back to the server's Claude login.` : "No agent uses it.",
			action: "Remove",
			danger: true,
		});
		if (agreed && (await attempt(zimmo.call("account.remove", { account: account.id }), "Removed"))) reread();
	};

	const list = h("div", { class: "g-accounts" });
	const drawList = part(list, (shown: { accounts: Account[]; names: string[] }): Child =>
		shown.accounts.map((account) => {
			const used = users(account.agents);
			return h(
				"div",
				{ class: "g-account" },
				h("span", { class: "g-key" }, icon(KeyRound, ICON.row)),
				h("div", { class: "a-item-words" }, h("b", null, account.title ?? account.id), h("span", null, `${accountWords(account)}${used.length ? "" : ", not in use"}`)),
				used.length > 0 && h("span", { class: "g-users", title: `Used by ${used.map((agent) => agent.name).join(", ")}` }, used.slice(0, 5).map((agent) => face(agent, 24))),
				account.kind !== "machine" && iconButton(Trash2, `Remove ${account.title ?? account.id}`, () => void remove(account), { danger: true }),
			);
		}),
	);

	const element = h(
		"div",
		{ class: "a-page g-accounts-page z-rise" },
		h("header", { class: "a-title g-accounts-head" }, h("div", null, h("h1", null, "Accounts"), h("div", { class: "a-sub" }, "Accounts your agents use")), button("Add account", () => void addAccount(zimmo).then((added) => added && reread()), { icon: Plus, primary: true, small: true })),
		list,
	);
	return {
		element,
		show(accounts, known) {
			agents = known;
			drawList({ accounts, names: known.map((agent) => `${agent.name} ${JSON.stringify(agent.face)}`) });
		},
	};
}
