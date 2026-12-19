// The Pi runtime: Mario Zechner's pi coding agent (pi.dev), driven through its SDK for the core
// (spec E.2). One pi AgentSession per agent, kept in pi's own session files so a restart resumes
// it; each turn is one prompt. What the session says (its assistant messages and tool runs) becomes
// the events of E.2: message, tool.call, tool.result, file.changed, and exactly one done per turn.
//
// The package is @earendil-works/pi-coding-agent (it moved there from @mariozechner/ in 2026),
// installed by ZimmoCanvas into its own runtimes folder (installs.ts) and loaded from there.
//
// The deck's tools: pi is handed ZimmoCanvas's MCP endpoint (start.mcp) through a bridge of our own.
// At start the endpoint's tools are listed and each becomes a pi custom tool, declared to the model
// directly, whose run is a `tools/call` with the agent's key. Pi has MCP support of its own now,
// but it reads the person's ~/.pi/agent/mcp.json too and reaches most servers through its code mode;
// the bridge keeps the deck's tools plain, always declared, and nothing else.
//
// Permission: pi asks nothing by design, but its extension pipeline lets a `tool_call` handler block
// a call. ZimmoCanvas's three permissions become a gate there, as Claude Code's modes do: ask asks
// before every tool but pi's reading ones (read, grep, find, ls), edit asks before every tool but
// those and pi's file writers (edit, write), auto asks nothing. So a tool an extension of the
// person's own adds is asked for too, since nothing says what it does. The deck's own tools are never
// asked for: the core checks those itself.
//
// The person's own MCP servers (start.servers, null while sandboxed) come in through pi's own MCP
// extension, given those servers alone (never ~/.pi/agent/mcp.json), every tool declared to the
// model directly. Their calls run through pi's tool pipeline, so the permission gate asks for them.
//
// Sandbox (E.9): pi has none of its own, and every pi agent of an account shares one sidecar
// process, so the whole process cannot be put in the system's sandbox as an ACP agent is. Its tools
// are confined one by one instead: the bash tool is replaced by pi's own bash tool with a spawn hook
// that runs each command inside the system's sandbox (Seatbelt through sandbox-exec on macOS, with
// seatbelt.ts's profile; bubblewrap on Linux), and the gate refuses read, write, edit, grep, find
// and ls on a path outside the rules, and any other tool but the deck's. No extension of the person's
// own loads and no MCP server of theirs runs. Where commands cannot be confined (Windows, or Linux
// without bubblewrap) `can.sandbox` says so, and a sandboxed agent's turn stops rather than run them.
//
// Rewind and fork: a pi session is a tree of entries in one file. At each `done` the turn's mark is
// the entry of the words that began it; rewinding goes back to just before that entry in the same
// file (navigateTree, which pi keeps across a restart by a label on the dropped words), and a fork
// writes the conversation up to the turn's last entry into a new file (createBranchedSession, on a
// second view of the file, so this agent's own session stays where it is), which the new agent resumes.
//
// The / menu: pi's prompt templates, skills (/skill:name) and extension commands are listed as
// `commands`, with /compact. A turn whose words start with one runs it: prompt expands templates and
// skills and runs extension commands itself.
//
// Accounts: pi reads each provider's key from its usual variable (ANTHROPIC_API_KEY, OPENAI_API_KEY,
// …) and from its own sign-in, ~/.pi/agent/auth.json, so an agent on the server's own login uses
// whatever pi on this server is signed in to. An API-key account in ZimmoCanvas puts its key in
// PI_API_KEY, which this adapter hands pi for the one provider the key belongs to: the one its form
// names (sk-ant- is Anthropic's), else, for a key of no known form, the provider of the model the
// agent starts on. It is never handed to another provider: a model of another provider, chosen
// later, is paid for by pi's own sign-in or variables for that provider, or says it has no key.
//
// Context files: pi reads AGENTS.md (or CLAUDE.md) from its own folder and from the working folder
// up to the root. Those are the person's own set-up, so they come along only with the person's own
// skills ("user"); otherwise the agent reads the AGENTS.md of its working folder alone, the deck's.
//
// Steering: words added to a running turn go into pi's queue and are read after its running step.
// They are followed there until pi reads them (`steered`), and can be given back until then
// (steers.ts); what pi never read when the turn ends is given back to the core, as the next turn.
//
// Compacting: pi compacts by itself when the window fills (its autoCompactionEnabled, on unless the
// person's settings turn it off), told as `compacted`; /compact as a turn's words compacts at once.
//
// One process, many agents (`node main.ts pi --shared`): pi has no server, but its SDK holds many
// sessions in one process, so the module is `shared` and the SDK is loaded once for all of them (most
// of an agent's memory is the loaded code). Everything else is each agent's own: its session and
// session file, its model runtime (with the key overlay, and providers its extensions may add), its
// settings, resources and extension runner, its bridge to the deck with its own key, its permission
// gate and its working folder, always passed to pi and never taken from the process. What pi keeps
// for the whole process, read from its code (1.10): caches of auth.json and models-store.json, read
// again whenever the file changes and written under a file lock, so agents share them safely; one
// queue of file writes by path, which keeps two agents from writing one file at once; the loaded
// code of the person's own extensions, by path (their module-level state is shared, the factory runs
// per agent). The SDK changes nothing of the process when used this way: the global fetch, proxy
// variables and stdout are changed only by pi's own CLI modes, and the API-provider registry is reset
// only by a session's reload: /reload is the interactive mode's alone (a turn's /reload is words to the
// model), and an extension command's ctx.reload does nothing, since no command actions are bound here.
//
//   ZIMMO_PI_SDK   another module to load in place of the SDK (the suite's stand-in)

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { asks } from "../asks.ts";
import type { Json, Runtime, RuntimeModule, Wire } from "../contract.ts";
import { deltas } from "../deltas.ts";
import { guideFor, isBare, wordsOf } from "../instructions.ts";
import { takeMarks } from "../marks.ts";
import type { Rules } from "../sandbox.ts";
import { changedOf, commandNameOf, commandsOf, contentOf, deckContextOf, effortOf, endOf, failureOf, imagesOf, KEY_VARIABLE, keyProviderOf, levelOf, modelOf, modelsOf, needsLeave, PREFIX, SKILLS, startOf, titleOf, usageOf } from "./events.ts";
import { canOf, piListed, piModels } from "./listing.ts";
import { confinedCommand, FILE_TOOLS, fileRefusal } from "./sandbox.ts";
import { loadSdk, PI_INSTALL, shutdown, supportedOf } from "./sdk.ts";
import { bridge, mcpConfigOf } from "./servers.ts";
import { steersOf } from "./steers.ts";

/** The label pi keeps on the words a rewind dropped, so the conversation resumes where it was rewound to. */
const REWOUND = "Rewound in ZimmoCanvas";

/** The agents of this process still running, so `closeAll` can end them. */
const live = new Set<Runtime>();

/** The state of the turn running now. */
interface Turn {
	id: string;
	started: number;
	before: Json;
	ended: boolean;
	error?: string;
	/** The entry the session's branch ended on as the turn began, to find the turn's mark at its end. */
	leafBefore: string | null;
	/** Whether the turn said words of its own, so a command that says none still closes with a message. */
	spoke: boolean;
	/** The extension command the turn runs, if it is one. */
	command?: string;
}

export function pi(wire: Wire): Runtime {
	let options: Json = {};
	/** The agent's working folder, absolute: pi is always handed it, so nothing hangs on the process's own. */
	let cwd = process.cwd();
	/** Set once the agent is ended: nothing more is said for it, and a start still running lets go of what it made. */
	let closed = false;
	let session: Json = null;
	let models: Json = null;
	/** Pi's SDK, once loaded: for a second view of the session file when forking. */
	let sdk: Json = null;
	/** The sandbox's rules for this agent, or null when it is off. */
	let rules: Rules | null = null;
	/** What else a sandboxed agent may read: ZimmoCanvas's skills, and the person's own when they come along. */
	let extraReads: string[] = [];
	/** Where each turn began in pi's session: the entry of its words, by turn (`mark`, kept by the core too). */
	const marks = new Map<string, string>();
	/** The extension commands and prompt templates of the / menu, by name, to send their words as they are. */
	let verbatim = new Set<string>();
	let current: Turn | null = null;
	let stopping = false;
	let refusal = "";
	let unsubscribe: () => void = () => undefined;
	/** The names of the deck's own tools, bridged from its endpoint: never asked for, since the core checks them. */
	let deckTools = new Set<string>();
	/** The agent's settings view, for the default model pi's settings name. */
	let settings: Json = null;
	/** Set by a `compacted` said for the turn running now, so a manual compaction is told once. */
	let compactedSaid = "";
	/** Tools the person said "Always allow" to, for this process. */
	const allowed = new Set<string>();
	const questions = asks(wire);
	/** Tool inputs by call, so a result can say which file it wrote. */
	const inputs = new Map<string, Json>();
	let effortSaid = "";

	/** Says a line for this agent, until it is ended. */
	const say = (line: Json) => {
		if (!closed) wire.say(line);
	};
	/** The words added to the running turn that pi has not read (can.recall). */
	const steers = steersOf({
		session: () => session,
		read: (steer) => say({ type: "steered", turn: current?.id ?? "", steer }),
		lost: (steer) => say({ type: "unsteered", steer, done: true }),
	});
	/** Gives back to the core the words pi never read: they wait in its queue, held when the turn was stopped. */
	const giveBack = () => {
		for (const steer of steers.left()) say({ type: "unsteered", steer, done: true, ...(stopping ? { held: true } : {}) });
	};
	const event = (turn: string, kind: string, data: Json) => say({ type: "event", turn, kind, data });
	/** The reply's words as pi streams them. */
	const words = deltas(say);

	/** Tells the core the thinking level the session runs at, when it changes. */
	function sayEffort() {
		const level = effortOf(session?.thinkingLevel);
		if (!level || level === effortSaid) return;
		effortSaid = level;
		say({ type: "effort", level, model: session?.model ? `${session.model.provider}/${session.model.id}` : "default" });
	}

	/** Why a sandboxed agent's tool call may not run, or null. The deck's tools are checked by the core, bash runs inside
	 *  the system's sandbox, pi's file tools keep to the rules; any other tool is refused, since nothing confines it. */
	function sandboxRefusal(tool: string, input: Json): string | null {
		if (!rules || deckTools.has(tool) || tool === "bash") return null;
		if (FILE_TOOLS.has(tool)) return fileRefusal(tool, input, cwd, rules, extraReads);
		return `${tool} is not confined by the sandbox, so it does not run while the sandbox is on.`;
	}

	/** The gate in pi's tool pipeline: the sandbox's rules first, then a tool that needs leave under the agent's permission is asked for. */
	async function mayUse(call: Json): Promise<Json> {
		const tool = String(call?.toolName ?? "");
		const refused = sandboxRefusal(tool, call?.input);
		if (refused) return { block: true, reason: refused };
		if (!needsLeave(options.permission, tool, deckTools) || allowed.has(tool)) return undefined;
		if (closed) return { block: true, reason: "The agent was ended." };
		const said = String((await questions.ask(current?.id ?? "", `Allow ${titleOf(tool, call.input)}?`, ["Allow", "Always allow", "Deny"], { tool, input: call.input ?? {} })) ?? "Deny");
		if (said === "Always allow") allowed.add(tool);
		if (said === "Deny") return { block: true, reason: stopping ? "The person stopped the turn." : "The person said no to this." };
		return undefined;
	}

	/** Passes on what the session says, for the turn running now. */
	function heard(e: Json) {
		steers.heard(e);
		const turn = current;
		if (!turn || turn.ended) {
			if (e?.type === "thinking_level_changed") sayEffort();
			return;
		}
		// calls a tool made from inside another (pi's code mode) are part of that one
		if (e?.parentToolCallId) return;
		if (e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta" && typeof e.assistantMessageEvent.delta === "string") {
			words.heard(turn.id, e.assistantMessageEvent.delta);
		} else if (e.type === "message_end" && e.message?.role === "assistant") {
			// the words streamed so far go first, then the whole message holds them all
			words.tell();
			const text = (e.message.content ?? []).filter((part: Json) => part?.type === "text").map((part: Json) => String(part.text ?? "")).join("").trim();
			if (text) {
				turn.spoke = true;
				event(turn.id, "message", { text });
			}
			if (e.message.stopReason === "error" && !stopping) turn.error = String(e.message.errorMessage ?? "The model's provider answered with an error");
		} else if (e.type === "tool_execution_start") {
			inputs.set(String(e.toolCallId), e.args ?? {});
			event(turn.id, "tool.call", { id: String(e.toolCallId), name: String(e.toolName), title: titleOf(String(e.toolName), e.args), input: e.args ?? {} });
		} else if (e.type === "tool_execution_end") {
			const input = inputs.get(String(e.toolCallId)) ?? e.args ?? {};
			inputs.delete(String(e.toolCallId));
			event(turn.id, "tool.result", { use: String(e.toolCallId), content: contentOf(e.result), error: !!e.isError });
			// what a tool wrote is told at once, so the change is kept under this agent's turn (B.5)
			const path = e.isError ? null : changedOf(String(e.toolName), input, cwd);
			if (path) event(turn.id, "file.changed", { path, tool: String(e.toolName) });
		} else if (e.type === "compaction_end" && e.result) {
			// pi says this for a compaction of its own and for /compact alike
			compactedSaid = turn.id;
			say({ type: "compacted", turn: turn.id, before: e.result.tokensBefore ?? null, after: e.result.estimatedTokensAfter ?? null });
		} else if (e.type === "auto_retry_start") {
			event(turn.id, "status", { retrying: e.attempt, of: e.maxAttempts, because: String(e.errorMessage ?? "") });
		} else if (e.type === "thinking_level_changed") {
			sayEffort();
		}
	}

	/** Ends a turn once: its figures, then its one `done`. */
	function finish(turn: Turn) {
		if (turn.ended) return;
		turn.ended = true;
		words.tell();
		giveBack();
		if (turn.command && !turn.spoke && !turn.error && !stopping) event(turn.id, "message", { text: `Ran /${turn.command}.` });
		sayMark(turn);
		let stats: Json = null;
		let window: Json = null;
		try {
			stats = session?.getSessionStats?.();
			window = session?.getContextUsage?.() ?? stats?.contextUsage ?? null;
		} catch {}
		const usage = usageOf(turn.before, stats, window);
		if (session) say({ type: "usage", turn: turn.id, ...usage });
		say({
			type: "done",
			turn: turn.id,
			session: session?.sessionFile ?? null,
			...(stopping ? { stopped: true } : turn.error ? { error: turn.error } : {}),
			usage: { ...usage, ms: Date.now() - turn.started },
		});
		if (current === turn) current = null;
	}

	/** Says where a turn began in pi's session, once it ended, so the core can rewind or fork from it. */
	function sayMark(turn: Turn) {
		try {
			const start = session ? startOf(session.sessionManager?.getBranch?.() ?? [], turn.leafBefore) : null;
			if (!start) return;
			marks.set(turn.id, start);
			say({ type: "mark", turn: turn.id, message: start });
		} catch (error) {
			console.error(`The turn's place in pi's session could not be read: ${(error as Error)?.message ?? error}`);
		}
	}

	/** The / menu as pi has it for this agent now. */
	function sayCommands() {
		try {
			const templates = [...(session.promptTemplates ?? [])];
			const skills = session.resourceLoader?.getSkills?.()?.skills ?? [];
			const extension = session.extensionRunner?.getRegisteredCommands?.() ?? [];
			const commands = commandsOf(templates, skills, extension);
			verbatim = new Set(commands.filter((one) => one.from === "user" && !one.name.startsWith("skill:")).map((one) => one.name));
			say({ type: "commands", commands });
		} catch (error) {
			console.error(`Pi's commands could not be listed: ${(error as Error)?.message ?? error}`);
		}
	}

	/** Runs one turn in the session, without holding up the lines after it. */
	async function run(turn: Turn, message: string, context: Json) {
		try {
			const command = /^\/compact\b\s*(.*)$/s.exec(message.trim());
			if (command) {
				const result = await session.compact(command[1] || undefined);
				// pi tells it as compaction_end, heard above; said here only if it did not
				if (compactedSaid !== turn.id) say({ type: "compacted", turn: turn.id, before: result?.tokensBefore ?? null, after: result?.estimatedTokensAfter ?? null });
				event(turn.id, "message", { text: "The conversation was compacted." });
			} else {
				const images = imagesOf(context?.attachments, cwd);
				// an extension command or a prompt template takes its words as they are, since what follows its name is
				// its arguments; a skill's arguments follow its text, so the canvas context goes with them
				const name = commandNameOf(message);
				const plain = !!name && verbatim.has(name);
				if (name && plain && (session.extensionRunner?.getCommand?.(name) ?? null)) turn.command = name;
				await session.prompt(plain ? message.trim() : wordsOf(message, context), { expandPromptTemplates: true, ...(images.length ? { images } : {}) });
			}
		} catch (error) {
			if (!stopping) turn.error = failureOf(error);
		}
		finish(turn);
	}

	/** The model the agent asked for, from pi's catalog; undefined leaves pi's own choice. */
	function modelFor(id: unknown): Json {
		const named = modelOf(id);
		if (!named) return undefined;
		const found = named.provider ? models.getModel(named.provider, named.id) : (models.getModels?.() ?? []).find((model: Json) => model.id === named.id);
		if (!found) throw new Error(`Pi does not know the model ${String(id)}. Pick one from the list, named provider/model.`);
		return found;
	}

	/** Opens the conversation to resume: a session file, or a session id pi can find for this deck. */
	function sessionFor(loaded: Json, resume: unknown): Json {
		if (typeof resume === "string" && resume) {
			// a session file named relative to the agent's folder, not the process's
			const file = resolve(cwd, resume);
			if (existsSync(file)) return loaded.SessionManager.open(file);
			const found = loaded.SessionManager.findById?.(cwd, resume);
			if (found) return loaded.SessionManager.open(found);
			console.error(`The pi session ${resume} was not found; a new conversation starts`);
		}
		return loaded.SessionManager.create(cwd);
	}

	/** The model pi's settings name as the default, from the catalog; undefined when they name none it knows. */
	function settingsDefault(): Json {
		const provider = settings?.getDefaultProvider?.();
		const id = settings?.getDefaultModel?.();
		return provider && id ? models?.getModel(provider, id) : undefined;
	}

	/** An API-key account's key, handed once at start to this agent's own model runtime, for the one provider it
	 *  belongs to (keyProviderOf); the overlay is the agent's alone. Other providers use pi's own sign-in. */
	async function keyFor(starting: string | undefined) {
		const key = process.env[KEY_VARIABLE];
		const provider = key ? keyProviderOf(key, starting) : null;
		if (key && provider && models) await models.setRuntimeApiKey(provider, key);
	}

	/** Pi's own bash tool, made to run each command inside the system's sandbox for the agent's rules, always with bash
	 *  (the settings' shell may be one the wrapping is not written for). A pi that cannot make one fails the start. */
	function confinedShell(loaded: Json, settingsManager: Json): Json[] {
		if (typeof loaded.createBashToolDefinition !== "function") throw new Error("This pi cannot confine its shell commands. Update pi from Settings > Agents.");
		const prefix = settingsManager?.getShellCommandPrefix?.();
		return [loaded.createBashToolDefinition(cwd, {
			shellPath: "/bin/bash",
			...(prefix ? { commandPrefix: prefix } : {}),
			spawnHook: (context: Json) => {
				const command = rules ? confinedCommand(String(context.command), String(context.cwd ?? cwd), rules) : null;
				// never run unconfined: a command that cannot be wrapped fails
				return { ...context, command: command ?? "echo 'The sandbox cannot confine commands on this server.' >&2; exit 126" };
			},
		})];
	}

	const runtime: Runtime = {
		async start(given) {
			options = given ?? {};
			cwd = resolve(String(options.cwd ?? process.cwd()));
			live.add(runtime);
			takeMarks(marks, options.marks);
			const can = canOf();
			rules = options.sandbox && typeof options.sandbox === "object" ? (options.sandbox as Rules) : null;
			// a sandboxed agent whose commands this server cannot confine runs no turn (E.9): it fails closed
			if (rules && can.sandbox.commands === "none") {
				refusal = can.sandbox.why ?? "Pi's shell commands cannot be confined on this server.";
				return say({ type: "ready", can });
			}
			const loaded = await loadSdk();
			if (!loaded) {
				refusal = "Pi is not installed, and could not be loaded from ZimmoCanvas's runtimes folder. Install it again from Settings > Agents.";
				return say({ type: "ready", can });
			}
			sdk = loaded;
			const bare = isBare(options);
			const own = Array.isArray(options.skills) && options.skills.includes("user") && !bare;
			let made: Json = null;
			try {
				// the agent's own model runtime: its key overlay and any provider its extensions register stay its own
				models = await loaded.ModelRuntime.create();
				const model = modelFor(options.model);
				const agentDir = loaded.getAgentDir();
				// one settings view for the agent, read by its resources and its session alike (pi writes settings only when told to persist)
				const settingsManager = loaded.SettingsManager?.create?.(cwd, agentDir);
				settings = settingsManager ?? null;
				await keyFor(model?.provider ?? settings?.getDefaultProvider?.());
				let deck: { tools: Json[]; instructions: string } = { tools: [], instructions: "" };
				try {
					deck = await bridge(options.mcp);
				} catch (error) {
					console.error(`The deck's tools could not be listed: ${(error as Error)?.message ?? error}`);
				}
				deckTools = new Set(deck.tools.map((tool) => String(tool.name)));
				const guide = guideFor(options, { toolPrefix: PREFIX, asks: false, extra: deck.instructions });
				// the person's own MCP servers, for an agent that may use them; none while sandboxed (the core sends none then too)
				const servers = !bare && !rules ? mcpConfigOf(options.servers) : null;
				for (const problem of servers?.errors ?? []) console.error(`An MCP server of the person's own was left out: ${problem}`);
				if (servers?.servers.length && typeof loaded.createMcpExtension !== "function") throw new Error("This pi has no MCP extension, so the person's own MCP servers cannot run in it. Update pi from Settings > Agents.");
				const mcp = servers?.servers.length
					? [{
						name: "zimmocanvas-mcp",
						hidden: true,
						factory: loaded.createMcpExtension({
							loadConfig: () => servers,
							// nothing is written to the person's mcp.json, and no browser is opened on the server
							updateConfig: () => undefined,
							openUrl: (url: string) => console.error(`An MCP server of the person's own asks for a sign-in at ${url}; sign in with pi's /mcp on the server.`),
						}),
					}]
					: [];
				// a sandboxed agent's shell: pi's own bash tool, each command run inside the system's sandbox
				const shell = rules && !bare ? confinedShell(loaded, settingsManager) : [];
				const resources = new loaded.DefaultResourceLoader({
					cwd,
					agentDir,
					...(settingsManager ? { settingsManager } : {}),
					// the permission gate (and the sandbox's), in pi's own tool pipeline, and the person's MCP servers
					extensionFactories: [{ name: "zimmocanvas", hidden: true, factory: (api: Json) => api.on("tool_call", (call: Json) => mayUse(call)) }, ...mcp],
					// nothing of the person's own pi set-up comes along, unless they allowed their own skills; no extension of
					// theirs while sandboxed, since nothing would confine what it does
					noExtensions: !own || !!rules,
					noSkills: !own,
					noPromptTemplates: !own,
					// the person's AGENTS.md files likewise; without them the deck's own is still read
					noContextFiles: !own,
					...(own ? {} : { agentsFilesOverride: () => ({ agentsFiles: deckContextOf(cwd) }) }),
					additionalSkillPaths: bare ? [] : [SKILLS],
					appendSystemPromptOverride: (base: string[]) => [...(own ? base : []), guide],
				});
				await resources.reload();
				// a sandboxed agent reads its skills' files: ZimmoCanvas's, and the person's own when they come along
				extraReads = [SKILLS, ...((resources.getSkills?.()?.skills ?? []) as Json[]).map((skill) => String(skill?.baseDir ?? "")).filter(Boolean)];
				made = await loaded.createAgentSession({
					cwd,
					agentDir,
					modelRuntime: models,
					...(settingsManager ? { settingsManager } : {}),
					...(model ? { model } : {}),
					...(levelOf(options.effort) ? { thinkingLevel: levelOf(options.effort) } : {}),
					resourceLoader: resources,
					sessionManager: sessionFor(loaded, options.session),
					// a tool given here takes the place of pi's own of that name: the confined bash
					customTools: [...deck.tools, ...shell],
					// the narrator and an assistant have the deck's tools and none of pi's: no files, no shell
					...(bare ? { noTools: "builtin" } : {}),
				});
				// ended while it started: what was made is let go, and nothing is said
				if (closed) return void shutdown(made.session, models);
				session = made.session;
				if (made.modelFallbackMessage) console.error(made.modelFallbackMessage);
				await session.bindExtensions?.({});
				unsubscribe = session.subscribe(heard);
			} catch (error) {
				if (made?.session && made.session !== session) void shutdown(made.session, null);
				// a start that fails says why at the first turn, in words a person can act on
				refusal = failureOf(error);
				console.error(error);
				return say({ type: "ready", can });
			}
			if (closed) return;
			if (session.sessionFile) say({ type: "session", session: session.sessionFile });
			say({ type: "ready", can: { ...can, ...(session.autoCompactionEnabled === false ? { compact: "manual" } : {}), recall: steers.recalls() } });
			sayEffort();
			sayCommands();
			try {
				const supported = await supportedOf();
				say({ type: "models", models: modelsOf([...(await models.getAvailable())], supported) });
			} catch {}
		},
		async turn(id, message, context) {
			const turn: Turn = { id, started: Date.now(), before: null, ended: false, leafBefore: null, spoke: false };
			stopping = false;
			if (refusal || !session) {
				turn.error = refusal || "Pi did not start";
				return finish(turn);
			}
			try {
				turn.before = session.getSessionStats?.();
				turn.leafBefore = session.sessionManager?.getLeafId?.() ?? null;
			} catch {}
			current = turn;
			void run(turn, message, context);
		},
		async steer(id, message, context, steer) {
			// taken by the running turn after its current step
			if (!current || current.id !== id || current.ended) throw new Error("There is no turn running to add this to");
			const images = imagesOf(context?.attachments, cwd);
			// under the core's name for them, they are followed until pi reads them
			if (steer && steers.recalls()) return steers.add(steer, wordsOf(message, context), images);
			await session.steer(wordsOf(message, context), images.length ? images : undefined);
		},
		unsteer: (steer) => steers.back(steer),
		async set(changes) {
			if ("model" in changes) {
				// "default" is the model pi's settings name; with none named, the session stays as it is and says so
				const model = modelFor(changes.model) ?? (session ? settingsDefault() : undefined);
				if (session && !model) {
					const now = session.model ? `${session.model.provider}/${session.model.id}` : "the model it has";
					throw new Error(`Pi's settings name no default model, so the agent stays on ${now}. Pick a model from the list.`);
				}
				options.model = changes.model;
				// the account's key stays with its own provider: another provider's model uses pi's own sign-in for it
				if (model && session) await session.setModel(model);
				effortSaid = "";
				sayEffort();
			}
			if ("effort" in changes) {
				options.effort = changes.effort;
				const level = levelOf(changes.effort);
				if (level && session) session.setThinkingLevel(level);
				sayEffort();
			}
			// the gate reads the permission at each call
			if ("permission" in changes) options.permission = changes.permission;
		},
		async rewind(toTurn, given) {
			takeMarks(marks, given);
			const target = marks.get(toTurn);
			if (!session) throw new Error(refusal || "Pi did not start");
			if (!target) throw new Error(`There is no turn ${toTurn} to go back to in this conversation`);
			if (current && !current.ended) throw new Error("The agent is in the middle of a turn: stop it first, then rewind");
			// back to just before the turn's words, in the same file; the label keeps it there across a restart
			const went = await session.navigateTree(target, { label: REWOUND });
			if (went?.cancelled) throw new Error("Pi did not go back: an extension of the person's own stopped it");
		},
		async fork(fromTurn, agent, given) {
			takeMarks(marks, given);
			if (!session) throw new Error(refusal || "Pi did not start");
			const end = endOf(session.sessionManager.getBranch(), marks.get(fromTurn), new Set(marks.values()));
			if (!end) throw new Error(`Turn ${fromTurn} is not in this conversation as it stands, so there is nothing to fork from`);
			const file = session.sessionFile;
			if (!file || !existsSync(file)) throw new Error("This conversation has no file yet to fork from");
			// the copy is written from a second view of the file, since createBranchedSession moves the view it is
			// called on to the new file: this agent's own session stays where it is
			const copy = sdk.SessionManager.open(file).createBranchedSession(end);
			if (typeof copy !== "string" || !copy) throw new Error("Pi did not write the fork's conversation");
			say({ type: "forked", agent, session: copy });
		},
		async stop() {
			const turn = current;
			if (!turn || turn.ended) return;
			stopping = true;
			questions.withdraw();
			// before pi's queue is emptied, which would read as pi having taken the words
			giveBack();
			try {
				session?.clearQueue?.();
				// a /compact running is cancelled too: abort alone does not reach it
				session?.abortCompaction?.();
				await session?.abort();
			} catch {}
			finish(turn);
		},
		close() {
			// this agent alone: the others of the process, and the SDK they share, go on
			if (closed) return;
			questions.withdraw();
			words.drop();
			closed = true;
			live.delete(runtime);
			unsubscribe();
			const ending = session;
			session = null;
			void shutdown(ending, models);
		},
	};
	return runtime;
}

export const piModule: RuntimeModule = {
	id: "pi",
	title: "Pi",
	install: PI_INSTALL,
	models: piModels,
	listed: piListed,
	make: pi,
	// many agents of one account in one process, sharing the loaded SDK (see the top of this file)
	shared: true,
	closeAll() {
		for (const one of [...live]) one.close();
	},
};
