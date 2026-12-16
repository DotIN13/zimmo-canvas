// Who can pay for an agent (spec 3.10), for every place that asks: the composer's picker and the
// settings rows of the Agents app. A runtime's own login on the server is always the first choice,
// and is kept as no account at all, under the empty id.

import type { Agent, Answer } from "../../api/gen/api.ts";
import type { Bridge } from "../../bridge/face.ts";

type Runtime = Answer<"runtime.list">[number];
type Account = NonNullable<Runtime["accounts"]>[number] & { method?: string; plan?: string };

const reading = new WeakMap<Bridge, Promise<Runtime[]>>();
/** The runtimes with their accounts. Several chats that ask at once, as when a page opens, share one read: the core may start a program to answer it. */
export function readRuntimes(zimmo: Bridge): Promise<Runtime[]> {
	const now = reading.get(zimmo);
	if (now) return now;
	const asked = zimmo.call("runtime.list", {}).finally(() => reading.delete(zimmo));
	reading.set(zimmo, asked);
	return asked;
}

export interface Payer {
	/** What agent.update is given; empty for the runtime's own login on the server. */
	id: string;
	title: string;
	/** How it pays, in a word: API, Max, Subscription. */
	tag?: string;
}

/** The accounts an agent of this runtime can be paid by. */
export function payersOf(runtime: Runtime | undefined): Payer[] {
	const accounts = (runtime?.accounts ?? []) as Account[];
	const general = `Server's ${runtime?.title ?? "Claude"} login`;
	// the server's own login is named by who signed in to it from here (Antigravity's), when known
	const server = accounts.find(isServer);
	const named = accounts.find((one) => one.kind === "machine" && one.title && one.title !== general);
	return [payer({ ...server, id: "", title: named?.title ?? general }), ...accounts.filter((one) => one.id && !isServer(one)).map(payer)];
}

/** Which of them pays for an agent now. */
export function payerOf(agent: Pick<Agent, "account">, payers: Payer[]): string {
	return payers.some((one) => one.id === agent.account) ? (agent.account ?? "") : "";
}

/** How an account pays, in one word for its tag, as Decks shows it: "API" for a key or a Console
 * sign-in, else its plan ("Max", "Plus", "Pro"), else "Subscription" for a sign-in whose plan is not known. */
export function accountTag(account: { kind?: string; method?: string; plan?: string }): string | undefined {
	if (account.kind === "api" || (account.kind === "login" && account.method === "api")) return "API";
	// a runtime may write a plan of two words as one name: edu_plus
	if (account.plan) return account.plan.charAt(0).toUpperCase() + account.plan.slice(1).replaceAll("_", " ");
	if (account.kind === "login") return "Subscription";
	return undefined;
}

const isServer = (account: Account): boolean => account.kind === "machine" || account.id === "machine";

function payer(account: Account): Payer {
	const tag = accountTag(account);
	return { id: account.id, title: account.title ?? account.id, ...(tag ? { tag } : {}) };
}
