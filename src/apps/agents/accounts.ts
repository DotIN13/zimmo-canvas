// Accounts (spec 3.10): what agents can be paid by, which agents use which, a form to add one
// (an API key, or the folder of another Claude Code login), and removing one, asked first.

import { KeyRound, Trash2 } from "lucide";
import type { Agent } from "../../api/gen/api.ts";
import type { Bridge } from "../shared/app.ts";
import { button, choice, ICON, iconButton } from "../shared/controls.ts";
import { h, icon, part, type Child } from "../shared/dom.ts";
import { face } from "../shared/face.ts";
import { askFirst, attempt } from "../shared/panels.ts";
import { accountKind, type Account } from "./model.ts";

export interface AccountsPage {
	element: HTMLElement;
	/** The accounts and the agents as the core has them now. Only the list is drawn again: what is typed in the form stays. */
	show(accounts: Account[], agents: Agent[]): void;
}

export function accountsPage(zimmo: Bridge, reread: () => void): AccountsPage {
	let agents: Agent[] = [];
	const users = (ids: string[] | undefined) => (ids ?? []).map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is Agent => !!agent);

	const remove = async (account: Account) => {
		const used = users(account.agents).map((agent) => agent.name);
		const agreed = await askFirst({
			title: `Remove ${account.title ?? account.id}?`,
			words: used.length ? `${used.join(", ")} ${used.length === 1 ? "uses" : "use"} it and will go back to this Mac's own login.` : "No agent uses it.",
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
				h("div", { class: "a-item-words" }, h("b", null, account.title ?? account.id), h("span", null, `${accountKind(account.kind)}${used.length ? "" : ". No agent uses it"}`)),
				used.length > 0 && h("span", { class: "g-users", title: `Used by ${used.map((agent) => agent.name).join(", ")}` }, used.slice(0, 5).map((agent) => face(agent, 24))),
				account.kind !== "machine" && iconButton(Trash2, `Remove ${account.title ?? account.id}`, () => void remove(account), { danger: true }),
			);
		}),
	);

	// ---- the form that adds one: a key or a folder, whichever the person picks
	let kind: "key" | "folder" = "key";
	const title = h("input", { class: "z-input", placeholder: "A name to tell it from the others", required: true, "aria-label": "Its name" });
	const secret = h("input", { class: "z-input", type: "password", autocomplete: "off", placeholder: "sk-ant-…", "aria-label": "The API key" });
	const folder = h("input", { class: "z-input a-mono", placeholder: "/Users/you/.claude-work", "aria-label": "The folder of the login", hidden: true });
	const says = h("small", null);
	const drawKind = () => {
		secret.hidden = kind !== "key";
		folder.hidden = kind !== "folder";
		says.textContent = kind === "key" ? "The key is kept on this machine and is never shown again or answered by any call." : "The folder of another Claude Code login on this Mac (its CLAUDE_CONFIG_DIR).";
	};
	const pick = choice(
		[
			{ value: "key", label: "An API key" },
			{ value: "folder", label: "A Claude Code login" },
		],
		kind,
		(value) => ((kind = value), drawKind()),
		"What kind of account",
	);
	drawKind();
	const add = async (event: SubmitEvent) => {
		event.preventDefault();
		const value = (kind === "key" ? secret.value : folder.value).trim();
		if (!title.value.trim() || !value) return;
		if (!(await attempt(zimmo.call("account.add", { title: title.value.trim(), runtime: "claude", ...(kind === "key" ? { key: value } : { folder: value }) }), "Account added"))) return;
		title.value = secret.value = folder.value = "";
		reread();
	};

	const element = h(
		"div",
		{ class: "a-page g-accounts-page z-rise" },
		h("header", { class: "a-title" }, h("h1", null, "Accounts"), h("div", { class: "a-sub" }, "What agents are paid by, and which agents use which.")),
		list,
		h(
			"section",
			{ class: "a-section" },
			h("h2", null, "Add an account"),
			h("form", { class: "a-form", onsubmit: add }, h("div", null, pick.element), h("label", { class: "a-field" }, h("span", { class: "z-label" }, "Name"), title), h("div", { class: "a-field" }, secret, folder, says), h("div", { class: "a-actions" }, button("Add account", null, { primary: true, type: "submit" }))),
		),
		h("p", { class: "a-hint" }, "Signing in to a new login from here, and keys for apps, are not built yet."),
	);
	return {
		element,
		show(accounts, known) {
			agents = known;
			drawList({ accounts, names: known.map((agent) => `${agent.name} ${JSON.stringify(agent.face)}`) });
		},
	};
}
