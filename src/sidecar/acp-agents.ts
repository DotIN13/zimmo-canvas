// The ACP agents ZimmoCanvas runs, one row each: how each is installed and started, how it is paid
// for and signed in to, and what it is known to offer before it is asked (the Descriptor's models
// and the thinking levels). Everything else the adapter learns from the agent itself when it starts
// (`initialize` and `session/new`), so a row is all a new ACP agent needs.

import { homedir } from "node:os";
import { join } from "node:path";
import type { Install } from "./installs.ts";
import type { LoginMethod } from "./runtimes.ts";

/** Who a sign-in is for, as far as it can be read without touching a token. */
export interface Who {
	email?: string;
}

/** A sign-in ZimmoCanvas runs for an agent: the agent's own ACP terminal sign-in (acp-login.ts). Asked at
 *  initialize, the agent names a method of type "terminal" and the arguments to add to its own command;
 *  run so, it shows its sign-in page, reads the code pasted back and ends. */
export interface AcpLogin extends LoginMethod {
	/** Who signed in, from what the agent said; null when it did not say. */
	signedIn(said: string): Who | null;
}

export interface AcpAgent {
	id: string;
	title: string;
	/** A sentence for the person: what it is and how it is signed in to. */
	about: string;
	/** npm packages ZimmoCanvas installs for it (installs.ts), and the program among them. */
	install?: Install;
	/** A vendor binary from the ACP registry, for an agent not on npm (acp-install.ts), and the systems it is built for. */
	binary?: { registry: string; platforms: string[] };
	/** Programs the person may already have on this server, used when ZimmoCanvas has not installed its own. */
	programs?: string[];
	/** The arguments that start its ACP server on stdio. */
	args: string[];
	/** The environment variable an API key goes in, what to call such a key, and the sign-ins it offers
	 *  (Descriptor.auth; `login` follows `logins`). */
	auth: { key?: string; keyTitle?: string; login?: LoginMethod[] };
	/** The sign-ins ZimmoCanvas runs for it, through its own ACP. */
	logins?: AcpLogin[];
	/** The ACP auth method that takes the key in `auth.key`, called when that variable is set. */
	keyMethod?: string;
	/** What to do when it says it needs signing in, in words a person can act on. */
	signIn: string;
	/** Folders it keeps its own data and conversations in: open to it, read and write, inside the sandbox. */
	state: string[];
	/** Folders it only reads inside the sandbox: on macOS the keychain's, where its Google sign-in is kept. */
	reads: string[];
	models: { id: string; title: string; effort?: string[] }[];
	/** Its session mode for a permission, where the usual names would pick the wrong one (acp-map.ts modeFor). */
	modes?: Record<string, string>;
	/** Whether its own /compact command shortens the conversation (said back as `compacted`). */
	compact: "manual" | "none";
}

/** The keychain's folder: a Google sign-in is kept there, read through the system's keychain service. */
const KEYCHAINS = process.platform === "darwin" ? [join(homedir(), "Library", "Keychains")] : [];

const GOOGLE_LEVELS = ["low", "medium", "high", "xhigh"];

/** An email in what a CLI said on signing in ("Logged in as ada@example.com"). */
export function emailIn(said: string): string | undefined {
	return /(?:logged|signed) in as\s+([^\s()<>"']+@[^\s()<>"']+?)[.,;:]?(?:\s|\(|$)/i.exec(said)?.[1];
}

// Antigravity is run only as Google documents it, unmodified and through its supported interfaces:
// Google's Antigravity terms (section 6) allow wrapping it with another interface over the Agent Client
// Protocol, and suspend Antigravity access for using its credentials outside its own program, modifying or
// bypassing it, or sharing one person's entitlement among several. So ZimmoCanvas never reads or moves its
// sign-in, sets none of its internal switches, and signs in only through the agent's own ACP terminal
// sign-in: the server's one Antigravity login, which the person's own `agy` shares.
const AGY_DATA = "zimmocanvas";
// `--disable-telemetry` is one of `agy acp`'s own documented flags (its --help): nothing of the person's
// work is sent to Google's telemetry. Its ACP terminal sign-in adds `--login` after these, so it holds there too.
const AGY_ARGS = ["acp", "--app-data-dir", AGY_DATA, "--disable-telemetry"];

const ROWS: AcpAgent[] = [
	{
		id: "antigravity",
		title: "Antigravity",
		about: "Google Antigravity's agent, over the Agent Client Protocol. It uses the Google account signed in to Antigravity on this server (signed in from ZimmoCanvas or with agy), or a Gemini API key.",
		// Antigravity's CLI is not on npm: the ACP registry lists Google's own signed builds
		binary: { registry: "antigravity-acp", platforms: ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "linux-aarch64", "windows-x86_64", "windows-aarch64"] },
		programs: ["agy", join(homedir(), ".local", "bin", "agy")],
		// its own data folder (~/.gemini/zimmocanvas): ZimmoCanvas's agents keep their conversations apart from the
		// person's, and the person's own Antigravity permission rules (which may let every tool through) do not
		// apply, so ZimmoCanvas's permission setting decides. The Google sign-in is the server's one, kept by
		// Antigravity itself and shared with the person's own agy.
		args: AGY_ARGS,
		// "auto" is Antigravity's own judgement inside its own terminal sandbox, which cannot start inside
		// ZimmoCanvas's (every command fails) and still asks at times: ZimmoCanvas's auto is accept-edits
		// with every remaining request allowed by the client
		modes: { auto: "accept-edits" },
		auth: { key: "GEMINI_API_KEY", keyTitle: "Gemini API key" },
		// its ACP terminal sign-in ("terminal-login", today `--login` after the agent's own arguments) prints
		// Google's page and reads back the code the page at antigravity.google/oauth-callback shows, so it
		// works with the browser on another device
		logins: [
			{
				method: "google",
				title: "Google AI subscription",
				sub: "Free, AI Pro or AI Ultra, for Antigravity",
				shared: true,
				signedIn: (said) => {
					const email = emailIn(said);
					return email ? { email } : null;
				},
			},
		],
		keyMethod: "gemini-api-key",
		signIn: "Sign in to Google for it in Settings (Add account), or add a Gemini API key account for it.",
		// only its own data folder (from `--app-data-dir zimmocanvas`): run under the sandbox it starts, finds its
		// sign-in (kept in the keychain) and works with nothing else of ~/.gemini open, so the person's own
		// Antigravity conversations, settings, MCP servers and skills stay shut to it
		state: [join(homedir(), ".gemini", AGY_DATA)],
		reads: KEYCHAINS,
		models: [
			{ id: "default", title: "Default" },
			{ id: "gemini-4-neon", title: "Gemini 4 Neon", effort: GOOGLE_LEVELS },
			{ id: "gemini-4-carbon", title: "Gemini 4 Carbon", effort: GOOGLE_LEVELS },
			{ id: "gemini-4-hydrogen", title: "Gemini 4 Hydrogen", effort: GOOGLE_LEVELS },
			{ id: "claude-opus-5-5", title: "Claude Opus 5.5", effort: GOOGLE_LEVELS },
			{ id: "claude-sonnet-5-5", title: "Claude Sonnet 5.5", effort: GOOGLE_LEVELS },
		],
		compact: "manual",
	},
];

/** Every agent, its Descriptor's `auth` saying the sign-ins it offers. */
export const AGENTS: AcpAgent[] = ROWS.map((agent) => ({
	...agent,
	auth: {
		...agent.auth,
		...(agent.logins?.length ? { login: agent.logins.map(({ method, title, sub, shared, api }) => ({ method, title, ...(sub ? { sub } : {}), ...(shared ? { shared } : {}), ...(api ? { api } : {}) })) } : {}),
	},
}));
