// Add account (spec 3.10): a modal wizard over the Agents app, as Decks has it. First the kind of
// account: each way a runtime signs in (its Descriptor's auth.login: a Claude subscription, an
// Anthropic Console account, ChatGPT for Codex, a Google account for Antigravity),
// run by the runtime's own CLI into a folder the core manages (account.signin), or an API key.
// A sign-in opens the runtime's page in the browser and takes back the code it shows at the end,
// or, signing in by a device code, shows the code to enter there and waits; either is noticed when
// it finishes in the browser alone. It ends signed in, or with what went wrong and a way to try
// again. Closing it mid-way stops the sign-in.

import { Check, CircleAlert, CircleCheck, Copy, ExternalLink } from "lucide";
import type { Bridge } from "../shared/app.ts";
import { said } from "../shared/app.ts";
import { button, ICON } from "../shared/controls.ts";
import { fill, h, icon } from "../shared/dom.ts";

/** The account a sign-in answers. */
interface Signed {
	title?: string;
	shared?: boolean;
}

/** One choice of the first step: a provider's subscription, signed in to, or its API, paid by a key. */
export interface Kind {
	/** "runtime/method" for a sign-in, "runtime/key" for a key. */
	id: string;
	runtime: string;
	/** The sign-in a subscription runs. */
	method?: string;
	/** An API choice: a key, and the sign-ins billed by use that take its place (Claude's Anthropic Console). */
	key?: boolean;
	signIns?: { method: string; title: string }[];
	title: string;
	sub: string;
}

/** A runtime as runtime.list answers it, as far as the wizard needs. */
export interface Signable {
	runtime: string;
	title?: string;
	auth?: { key?: string; keyTitle?: string; login?: { method: string; title: string; sub?: string; shared?: boolean; api?: boolean }[] };
}

/** Claude's two, before the runtime list has answered. */
const CLAUDE: Kind[] = [
	{ id: "claude/subscription", runtime: "claude", method: "subscription", title: "Claude subscription", sub: "Pro, Max, Team or Enterprise" },
	{ id: "claude/key", runtime: "claude", key: true, signIns: [{ method: "api", title: "Anthropic Console" }], title: "Claude API", sub: "Pay as you go, with a key or a Console sign-in" },
];

/** The choices, two words each: "<provider> subscription" for each sign-in a runtime offers, and "<provider> API"
 *  for its key (the provider named by its key's title: "OpenAI API key" is OpenAI). Runtime by runtime, Claude's first. */
export function kindsOf(listed: Signable[]): Kind[] {
	const kinds = listed.flatMap((one): Kind[] => {
		const ways = one.auth?.login ?? [];
		const runtimeTitle = one.title ?? one.runtime;
		const subscriptions: Kind[] = ways.filter((way) => !way.api).map((way) => ({ id: `${one.runtime}/${way.method}`, runtime: one.runtime, method: way.method, title: way.title, sub: way.sub ?? "" }));
		const signIns = ways.filter((way) => way.api).map(({ method, title }) => ({ method, title }));
		if (!one.auth?.key && !signIns.length) return subscriptions;
		const provider = one.auth?.keyTitle?.replace(/\s*API key$/i, "") || runtimeTitle;
		const sub = signIns.length ? `Pay as you go, with a key or a ${signIns[0]!.title.replace(/^Anthropic /, "")} sign-in` : one.runtime === "claude" ? "Pay as you go, with a key" : `Pay as you go, for ${runtimeTitle}`;
		return [...subscriptions, { id: `${one.runtime}/key`, runtime: one.runtime, key: true, ...(signIns.length ? { signIns } : {}), title: `${provider} API`, sub }];
	});
	const claude = kinds.filter((kind) => kind.runtime === "claude");
	return [...(claude.length ? claude : CLAUDE), ...kinds.filter((kind) => kind.runtime !== "claude")];
}

/** How often a sign-in waiting on the browser is asked whether it finished there. */
const POLL_MS = 2000;

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Opens the wizard. Resolves once it is closed: true when an account was added. */
export function addAccount(zimmo: Bridge): Promise<boolean> {
	return new Promise((resolve) => {
		let kinds = kindsOf([]);
		let kind: Kind = kinds[0]!;
		/** Runtimes as runtime.list answered them, once it has. */
		let listed: Signable[] | null = null;
		let added = false;
		/** A sign-in under way in the core, which closing has to stop. */
		let signing = false;
		/** The core's answer to a sign-in's start, while it has not come. */
		let starting: Promise<unknown> | null = null;
		/** Bumped by every step, so an answer to a step no longer on screen is dropped. */
		let step = 0;
		let poll: ReturnType<typeof setInterval> | undefined;

		const title = h("h2", { class: "g-wiz-title" }, "Add an account");
		const body = h("div", { class: "g-wiz-body" });
		const foot = h("div", { class: "g-wiz-foot" });
		const panel = h("div", { class: "z-panel g-wiz z-pop", role: "dialog", "aria-modal": "true", "aria-labelledby": "g-wiz-title" }, title, body, foot);
		title.id = "g-wiz-title";
		const veil = h("div", { class: "a-veil", onpointerdown: (event: PointerEvent) => event.target === veil && close() }, panel);

		const stopPoll = () => (poll !== undefined && clearInterval(poll), (poll = undefined));
		const close = () => {
			stopPoll();
			step++;
			// a sign-in still starting has nothing in the core to stop yet (it may be installing its
			// runtime first): it is stopped once its start has answered, or it would run on alone
			if (signing) void (starting ?? Promise.resolve()).catch(() => undefined).then(() => zimmo.call("account.signin", { action: "cancel" })).catch(() => undefined);
			signing = false;
			veil.remove();
			document.removeEventListener("keydown", onKey, true);
			resolve(added);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				close();
			} else if (event.key === "Tab") {
				const all = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((one) => one.offsetParent !== null);
				if (!all.length) return;
				const [first, last] = [all[0]!, all.at(-1)!];
				if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) (event.preventDefault(), last.focus());
				else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) (event.preventDefault(), first.focus());
			}
		};
		/** Shows one step: its words, its controls, its buttons, and what takes the keyboard. */
		const show = (heading: string, content: (Node | null)[], buttons: HTMLElement[], focus?: HTMLElement) => {
			step++;
			title.textContent = heading;
			fill(body, content);
			fill(foot, buttons);
			(focus ?? panel.querySelector<HTMLElement>(FOCUSABLE))?.focus();
		};
		const waiting = (words: string) => h("span", { class: "g-wiz-wait" }, h("span", { class: "z-spinner" }), words);
		const cancelButton = () => button("Cancel", close);

		// ---- one: which kind of account
		const choose = () => {
			// back from a step that changed the choice (a Console sign-in from the API step): it is the listed one again
			kind = kinds.find((one) => one.id === kind.id) ?? kinds[0]!;
			const options = h(
				"div",
				{ class: "g-wiz-options", role: "radiogroup", "aria-label": "Account type" },
				kinds.map((one) =>
					h(
						"button",
						{ class: "g-wiz-option", type: "button", role: "radio", "aria-checked": String(one.id === kind.id), onclick: (event: MouseEvent) => pick(one, event.currentTarget as HTMLElement), ondblclick: () => go() },
						h("span", { class: "g-wiz-radio", "aria-hidden": "true" }),
						h("span", { class: "g-wiz-option-words" }, h("b", null, one.title), h("span", null, one.sub)),
					),
				),
			);
			const pick = (next: Kind, pressed: HTMLElement) => {
				kind = next;
				for (const option of options.children) option.setAttribute("aria-checked", String(option === pressed));
			};
			const go = () => (kind.key ? byKey() : void signIn());
			show("Add an account", [options], [h("span", { class: "z-space" }), cancelButton(), button("Continue", go, { primary: true })], options.querySelector<HTMLElement>("[aria-checked='true']") ?? undefined);
			if (listed) return;
			const mine = step;
			void zimmo
				.call("runtime.list", {})
				.then((answer) => {
					listed = answer as unknown as Signable[];
					kinds = kindsOf(listed);
					kind = kinds.find((one) => one.id === kind.id) ?? kinds[0]!;
					// still choosing: the list grows to every runtime's ways
					if (mine === step) choose();
				})
				.catch(() => undefined);
		};

		/** The runtime's name, as the wizard says it. */
		const runtimeName = () => listed?.find((one) => one.runtime === kind.runtime)?.title ?? (kind.runtime === "claude" ? "Claude" : (kind.runtime ?? ""));

		// ---- two, for a sign-in: the runtime's page in the browser, and the code it shows at the end
		// (or the device code to enter there)
		const signIn = async () => {
			const mine = step + 1;
			show(kind.title, [h("p", { class: "g-wiz-lead" }, `Starting ${runtimeName()}'s sign-in…`)], [waiting("Starting"), h("span", { class: "z-space" }), cancelButton()]);
			signing = true;
			const asked = zimmo.call("account.signin", { action: "start", runtime: kind.runtime, method: kind.method });
			starting = asked;
			try {
				const started = (await asked) as { phase: string; url?: string; code?: string; paste?: boolean; account?: Signed };
				if (mine !== step) return;
				if (started.phase === "done") return signedIn(started.account);
				if (started.paste === false) device(started.url ?? "", started.code ?? "");
				else link(started.url ?? "");
			} catch (error) {
				if (mine === step) failed(said(error));
			} finally {
				if (starting === asked) starting = null;
			}
		};
		/** A Copy button that says so for a moment. */
		const copyButton = (text: string, words = "Copy") => {
			const copy = button(words, () => void navigator.clipboard?.writeText(text).then(() => {
				fill(copy, [icon(Check, ICON.small), "Copied"]);
				setTimeout(() => fill(copy, [icon(Copy, ICON.small), words]), 1600);
			}), { icon: Copy, small: true });
			return copy;
		};
		const openButton = (url: string) => h("a", { class: "z-button z-button-primary g-wiz-open", href: url, target: "_blank", rel: "noopener noreferrer" }, icon(ExternalLink, ICON.small), "Open sign-in page");
		/** Asks now and then whether the sign-in finished in the browser. */
		const watch = () => {
			const mine = step;
			stopPoll();
			poll = setInterval(() => {
				void zimmo.call("account.signin", { action: "status" }).then((now) => {
					const at = now as { phase: string; account?: Signed; message?: string };
					if (mine !== step) return stopPoll();
					if (at.phase === "done") signedIn(at.account);
					else if (at.phase === "failed") failed(at.message ?? "");
				}).catch(() => undefined);
			}, POLL_MS);
		};
		/** A device code: the person opens the page on any device and enters the code; nothing comes back here to paste. */
		const device = (url: string, code: string) => {
			const open = openButton(url);
			const address = h("input", { class: "z-input g-wiz-url", readonly: true, value: url, "aria-label": "Sign-in link", onfocus: (event: FocusEvent) => (event.target as HTMLInputElement).select() }) as HTMLInputElement;
			show(
				kind.title,
				[
					h("p", { class: "g-wiz-lead" }, `Open the sign-in page on any device, sign in to ${runtimeName()}, and enter this code. This finishes by itself.`),
					h("div", { class: "g-wiz-device" }, h("span", { class: "g-wiz-device-code", "aria-label": "Device code" }, code), copyButton(code, "Copy code")),
					open,
					h("label", { class: "g-wiz-label" }, "Sign-in link"),
					h("div", { class: "g-wiz-link" }, address, copyButton(url)),
				],
				[waiting("Waiting for you to sign in"), h("span", { class: "z-space" }), cancelButton()],
				open,
			);
			watch();
		};
		const link = (url: string) => {
			const code = h("input", { class: "z-input g-wiz-code", autocomplete: "off", spellcheck: false, placeholder: "Paste the code here", "aria-label": "Authorization code", oninput: () => (finish.disabled = !code.value.trim()), onkeydown: (event: KeyboardEvent) => event.key === "Enter" && code.value.trim() && void submit() }) as HTMLInputElement;
			const address = h("input", { class: "z-input g-wiz-url", readonly: true, value: url, "aria-label": "Sign-in link", onfocus: (event: FocusEvent) => (event.target as HTMLInputElement).select() }) as HTMLInputElement;
			const copy = copyButton(url);
			const open = openButton(url);
			const finish = button("Finish", () => void submit(), { primary: true });
			finish.disabled = true;
			const status = h("span", { class: "g-wiz-status" });
			const submit = async () => {
				const mine = step;
				finish.disabled = true;
				code.disabled = true;
				fill(status, waiting("Finishing"));
				stopPoll();
				try {
					const ended = (await zimmo.call("account.signin", { action: "code", code: code.value.trim() })) as { account?: Signed };
					if (mine === step) signedIn(ended.account);
				} catch (error) {
					if (mine === step) failed(said(error));
				}
			};
			show(
				kind.title,
				[
					h("p", { class: "g-wiz-lead" }, `Sign in to ${runtimeName()} in your browser, then paste the code shown at the end.`),
					open,
					h("label", { class: "g-wiz-label" }, "Sign-in link"),
					h("div", { class: "g-wiz-link" }, address, copy),
					h("label", { class: "g-wiz-label" }, "Code"),
					code,
				],
				[status, h("span", { class: "z-space" }), cancelButton(), finish],
				open,
			);
			// it may finish in the browser alone
			watch();
		};

		// ---- two, for a key: which runtime it pays for, a name and the key (E.2: each runtime names the variable its key goes in)
		const byKey = () => {
			const name = h("input", { class: "z-input", placeholder: "Account name", "aria-label": "Account name" }) as HTMLInputElement;
			const key = h("input", { class: "z-input", type: "password", autocomplete: "off", placeholder: kind.runtime === "claude" ? "sk-ant-…" : "API key", "aria-label": "API key" }) as HTMLInputElement;
			const add = button("Add account", () => void save({ title: name.value.trim(), key: key.value.trim(), runtime: kind.runtime }, [name, key]), { primary: true });
			// a sign-in billed by use goes in place of a key
			const instead = (kind.signIns ?? []).map((way) =>
				h("p", { class: "g-wiz-note" }, "No key? ", h("button", { class: "g-wiz-inline", type: "button", onclick: () => ((kind = { ...kind, key: false, method: way.method, title: way.title }), void signIn()) }, `Sign in with ${way.title}`)),
			);
			show(kind.title, [h("label", { class: "g-wiz-label" }, "Name"), name, h("label", { class: "g-wiz-label" }, "API key"), key, h("p", { class: "g-wiz-note" }, "Stored on the server only."), ...instead], [h("span", { class: "z-space" }), button("Back", choose), add], name);
		};
		const save = async (args: { title: string; key: string; runtime: string }, fields: HTMLInputElement[]) => {
			const empty = fields.find((field) => !field.value.trim());
			if (empty) return empty.focus();
			const mine = step;
			try {
				await zimmo.call("account.add", args);
				if (mine === step) done(args.title, false);
			} catch (error) {
				if (mine === step) failed(said(error));
			}
		};

		// ---- the ends: signed in, or what went wrong
		/** Signed in: to an account kept for agents to choose, or to the runtime's own login on the server (`shared`). */
		const signedIn = (account: Signed | undefined) => done(account?.title, true, account?.shared ? `${runtimeName()} agents without an account of their own use this sign-in.` : undefined);
		const done = (who: string | undefined, signedIn = true, note = "Choose it under Paid by in an agent's settings.") => {
			stopPoll();
			signing = false;
			added = true;
			const ok = button("Done", close, { primary: true });
			show(
				signedIn ? "Signed in" : "Account added",
				[h("div", { class: "g-wiz-end" }, h("span", { class: "g-wiz-end-icon g-wiz-ok" }, icon(CircleCheck, 20)), h("div", null, h("b", null, signedIn && who ? `Signed in as ${who}` : (who ?? "Account added")), h("p", null, note)))],
				[h("span", { class: "z-space" }), ok],
				ok,
			);
		};
		const failed = (message: string) => {
			stopPoll();
			signing = false;
			const again = button("Try again", choose, { primary: true });
			show("Couldn't add the account", [h("div", { class: "g-wiz-end" }, h("span", { class: "g-wiz-end-icon g-wiz-bad" }, icon(CircleAlert, 20)), h("div", null, h("b", null, "Something went wrong"), message ? h("p", null, message) : null))], [h("span", { class: "z-space" }), button("Close", close), again], again);
		};

		document.addEventListener("keydown", onKey, true);
		document.body.append(veil);
		choose();
	});
}
