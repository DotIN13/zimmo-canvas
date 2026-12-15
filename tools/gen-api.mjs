// Generates everything that follows from the schemas in api/: the TypeScript types the shell, the
// bridge and the apps use (src/api/gen), the Rust table the core dispatches from
// (crates/zimmo-core/src/api/gen), and the three reference skills agents read (plugin/skills/api,
// canvas-items and bridge).
// Run it after changing the schema: `node tools/gen-api.mjs`. `--check` fails when an output is stale.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schema = JSON.parse(readFileSync(join(root, "api/zimmo.api.json"), "utf8"));
const check = process.argv.includes("--check");

// ---- JSON Schema to TypeScript: only the parts the schema uses

/** A schema as a TypeScript type. */
function ts(s, indent = "") {
	if (!s || typeof s !== "object") return "unknown";
	if (s.$ref) return s.$ref.split("/").at(-1);
	if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
	if (s.type === "string") return "string";
	if (s.type === "number" || s.type === "integer") return "number";
	if (s.type === "boolean") return "boolean";
	// a list of a set length, each place its own type: a tuple, each place named by its title
	if (s.type === "array" && s.prefixItems) return `[${s.prefixItems.map((place) => `${place.title ? `${place.title}: ` : ""}${ts(place, indent)}`).join(", ")}]`;
	if (s.type === "array") {
		const item = ts(s.items, indent);
		return /[ |]/.test(item) && !item.startsWith("{") ? `(${item})[]` : `${item}[]`;
	}
	if (s.type === "object") {
		const props = Object.entries(s.properties ?? {});
		if (!props.length) return s.additionalProperties && typeof s.additionalProperties === "object" ? `Record<string, ${ts(s.additionalProperties, indent)}>` : "Record<string, unknown>";
		const required = new Set(s.required ?? []);
		const inner = indent + "\t";
		const lines = props.map(([name, p]) => `${p.description ? `${inner}/** ${p.description} */\n` : ""}${inner}${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}${required.has(name) ? "" : "?"}: ${ts(p, inner)};`);
		const open = s.additionalProperties ? `${inner}[key: string]: unknown;\n` : "";
		return `{\n${lines.join("\n")}\n${open}${indent}}`;
	}
	return "unknown";
}

function typescript() {
	let out = "// Generated from api/zimmo.api.json by tools/gen-api.mjs. Do not edit: change the schema and run the tool.\n\n";
	out += `export const API_VERSION = ${schema.version};\n\n`;
	for (const [name, s] of Object.entries(schema.types)) {
		out += `${s.description ? `/** ${s.description} */\n` : ""}`;
		out += s.type === "object" && Object.keys(s.properties ?? {}).length ? `export interface ${name} ${ts(s)}\n\n` : `export type ${name} = ${name === "Json" ? "null | boolean | number | string | Json[] | { [key: string]: Json }" : ts(s)};\n\n`;
	}
	out += "/** Every call: its arguments and what it answers. */\nexport interface Calls {\n";
	for (const [name, c] of Object.entries(schema.calls)) out += `\t/** ${c.description} */\n\t${JSON.stringify(name)}: { args: ${ts(c.args, "\t")}; answer: ${c.answer ? ts(c.answer, "\t") : "void"} };\n`;
	out += "}\n\n/** Every event: what it carries. */\nexport interface Events {\n";
	for (const [name, e] of Object.entries(schema.events)) out += `\t/** ${e.description} */\n\t${JSON.stringify(name)}: ${ts(e.data, "\t")};\n`;
	out += "}\n\nexport type CallName = keyof Calls;\nexport type Args<N extends CallName> = Calls[N][\"args\"];\nexport type Answer<N extends CallName> = Calls[N][\"answer\"];\nexport type EventName = keyof Events;\n";
	out += `\n/** The calls that change something, by what they change. */\nexport const CHANGES: Partial<Record<CallName, "document" | "deck">> = ${JSON.stringify(Object.fromEntries(Object.entries(schema.calls).filter(([, c]) => c.changes !== "none").map(([n, c]) => [n, c.changes])), null, "\t")};\n`;
	return out;
}

// ---- the Rust table

function rust() {
	const who = (list) => `&[${list.map((w) => `Who::${w[0].toUpperCase()}${w.slice(1)}`).join(", ")}]`;
	const changes = (c) => `Changes::${c[0].toUpperCase()}${c.slice(1)}`;
	const audience = (a) => `Audience::${{ watchers: "Watchers", "the person": "Person", everyone: "Everyone" }[a]}`;
	let out = "// Generated from api/zimmo.api.json by tools/gen-api.mjs. Do not edit: change the schema and run the tool.\n\n";
	out += "use crate::api::{Audience, CallInfo, Changes, EventInfo, Who};\n\n";
	out += `pub const VERSION: u32 = ${schema.version};\n\n`;
	// the formatter leaves the two tables alone, so `cargo fmt` never makes this file stale
	out += "/// Every call, in the schema's order.\n#[rustfmt::skip]\npub static CALLS: &[CallInfo] = &[\n";
	for (const [name, c] of Object.entries(schema.calls)) out += `    CallInfo { name: ${JSON.stringify(name)}, description: ${JSON.stringify(c.description)}, who: ${who(c.who)}, changes: ${changes(c.changes)} },\n`;
	out += "];\n\n/// Every event, in the schema's order.\n#[rustfmt::skip]\npub static EVENTS: &[EventInfo] = &[\n";
	for (const [name, e] of Object.entries(schema.events)) out += `    EventInfo { name: ${JSON.stringify(name)}, audience: ${audience(e.audience)} },\n`;
	out += "];\n";
	return out;
}

// ---- the reference

function reference() {
	const args = (c) => Object.entries(c.args.properties ?? {}).map(([n, p]) => `\`${n}${(c.args.required ?? []).includes(n) ? "" : "?"}\``).join(", ") || "none";
	let out = "# The API\n\nGenerated from `api/zimmo.api.json` by `tools/gen-api.mjs`. Every call can be made by the shell, a card or app through its bridge, and an agent as a tool, unless its Who says otherwise.\n\n";
	let group = "";
	for (const [name, c] of Object.entries(schema.calls)) {
		const g = name.split(".")[0];
		if (g !== group) { group = g; out += `\n## ${g}\n\n| Call | What it does | Arguments | Who | Changes |\n|---|---|---|---|---|\n`; }
		out += `| \`${name}\` | ${c.description} | ${args(c)} | ${c.who.join(", ")} | ${c.changes} |\n`;
	}
	out += "\n## Events\n\n| Event | What it says | Heard by |\n|---|---|---|\n";
	for (const [name, e] of Object.entries(schema.events)) out += `| \`${name}\` | ${e.description} | ${e.audience} |\n`;
	return out;
}

// ---- the items of a canvas (api/canvas.schema.json), as the reference agents read before they draw

const canvas = JSON.parse(readFileSync(join(root, "api/canvas.schema.json"), "utf8"));

/** The canvas-items skill: every item type with the fields the engine reads, the shapes of fills, effects and links, and an example. */
function canvasReference() {
	const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
	const table = (fields) => `| Field | Value | What it does |\n|---|---|---|\n${Object.entries(fields).map(([name, f]) => `| \`${name}\` | ${cell(f.type)} | ${cell(f.description)} |`).join("\n")}\n`;
	let out = "# Canvas items\n\nGenerated from `api/canvas.schema.json` by `tools/gen-api.mjs`. Do not edit: change the schema and run the tool.\n\n";
	out += `${canvas.description}\n\nA canvas is a tree of these items. canvas_insert takes one (with everything inside it), canvas_update sets its fields, canvas_read gives them back.\n\n`;
	out += "## Every item\n\n" + table(canvas.common);
	for (const [name, t] of Object.entries(canvas.types)) {
		out += `\n## ${name}\n\n${t.description}\n\n`;
		if (Object.keys(t.fields).length) out += table(t.fields);
	}
	for (const [name, shape] of Object.entries(canvas.shapes)) {
		out += `\n## ${name}\n\n${shape.description}\n\n${shape.variants.map((v) => `- \`${v}\``).join("\n")}\n`;
	}
	out += `\n## Example\n\n${canvas.example.description}\n\n\`\`\`json\n${JSON.stringify(canvas.example.item, null, 2)}\n\`\`\`\n`;
	return out;
}

/** The fields the schema names that the engine never reads: naming one would teach a mistake, since it would draw nothing. */
function canvasFieldsTheEngineIgnores() {
	const sources = [];
	const walk = (folder) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith(".rs") && !entry.name.includes("test") && entry.name !== "fixtures.rs") sources.push(readFileSync(path, "utf8"));
		}
	};
	walk(join(root, "crates/zimmo-engine"));
	const engine = sources.join("\n");
	const named = new Set([...Object.keys(canvas.common), ...Object.values(canvas.types).flatMap((t) => Object.keys(t.fields))]);
	return [...named].filter((field) => !engine.includes(`"${field}"`));
}

// ---- the bridge cards and apps are given (api/bridge.schema.json), and their manifests

const bridge = JSON.parse(readFileSync(join(root, "api/bridge.schema.json"), "utf8"));

/** The bridge skill: how a card and an app receive the bridge, its members, the shapes they use, and the two manifests. */
function bridgeReference() {
	const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
	let out = "# The bridge\n\nGenerated from `api/bridge.schema.json` by `tools/gen-api.mjs`. Do not edit: change the schema and run the tool.\n\n";
	out += `${bridge.description}\n\n`;
	for (const [who, how] of Object.entries(bridge.receiving)) out += `## How ${who === "card" ? "a card" : "an app"} gets it\n\n${how.description}\n\n\`\`\`html\n${how.example}\n\`\`\`\n\n`;
	out += "## Its members\n\n| Member | Value | What it does |\n|---|---|---|\n";
	for (const [name, m] of Object.entries(bridge.members)) out += `| \`${name}\` | ${cell(m.type)} | ${cell(m.description)} |\n`;
	for (const [name, shape] of Object.entries(bridge.shapes)) {
		out += `\n## ${name}\n\n${shape.description}\n\n| Field | What it is |\n|---|---|\n`;
		for (const [field, what] of Object.entries(shape.fields)) out += `| \`${field}\` | ${cell(what)} |\n`;
	}
	for (const [file, manifest] of Object.entries(bridge.manifests)) {
		out += `\n## ${file}\n\n${manifest.description}\n\n| Field | Value | What it does |\n|---|---|---|\n`;
		for (const [field, f] of Object.entries(manifest.fields)) out += `| \`${field}\` | ${cell(f.type)} | ${cell(f.description)} |\n`;
	}
	for (const [module, section] of [["zimmo/kit", bridge.kit], ["zimmo/agents", bridge.agents]]) {
		out += `\n## ${module}\n\n${section.description}\n\n| Export | Value | What it does |\n|---|---|---|\n`;
		for (const [name, e] of Object.entries(section.exports)) out += `| \`${name}\` | ${cell(e.type)} | ${cell(e.description)} |\n`;
	}
	return out;
}

/** What differs between the schema and the code: the bridge's members against src/bridge/face.ts, each manifest field against the core files that read it. */
function bridgeDrift() {
	const face = readFileSync(join(root, "src/bridge/face.ts"), "utf8");
	const block = face.slice(face.indexOf("export interface Bridge {"), face.indexOf("\n}", face.indexOf("export interface Bridge {")));
	const inCode = new Set([...block.matchAll(/^\t(?:readonly )?([a-z]\w*)[?(<:]/gm)].map((m) => m[1]));
	const inSchema = new Set(Object.keys(bridge.members));
	const problems = [...inCode].filter((name) => !inSchema.has(name)).map((name) => `bridge member ${name} is in face.ts but not the schema`);
	problems.push(...[...inSchema].filter((name) => !inCode.has(name)).map((name) => `bridge member ${name} is in the schema but not face.ts`));
	const core = (files) => files.map((file) => readFileSync(join(root, "crates/zimmo-core/src", file), "utf8")).join("\n");
	const readers = { "card.json": core(["canvas/cards.rs", "canvas/state.rs"]), "app.json": core(["apps.rs"]) };
	for (const [file, manifest] of Object.entries(bridge.manifests)) {
		for (const field of Object.keys(manifest.fields)) if (!readers[file].includes(`"${field}"`)) problems.push(`${file} field ${field} is never read by the core`);
	}
	// what zimmo/kit and zimmo/agents export against the files that make them
	for (const [module, file, section] of [["zimmo/kit", "src/kit/kit.ts", bridge.kit], ["zimmo/agents", "src/kit/agents/index.ts", bridge.agents]]) {
		const code = readFileSync(join(root, file), "utf8");
		const exported = new Set([...code.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]));
		for (const list of code.matchAll(/^export \{([^}]*)\} from/gm)) for (const name of list[1].split(",")) exported.add(name.trim().split(/\s+as\s+/).pop());
		const listed = new Set(Object.keys(section.exports));
		problems.push(...[...exported].filter((name) => name && !listed.has(name)).map((name) => `${module} export ${name} is in ${file} but not the schema`));
		problems.push(...[...listed].filter((name) => !exported.has(name)).map((name) => `${module} export ${name} is in the schema but not ${file}`));
	}
	return problems;
}

/** A generated skill: the header Claude reads to know when to load it, then the reference. */
function skill(name, description, body) {
	return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
}

// ---- write, or check

const ignored = canvasFieldsTheEngineIgnores();
if (ignored.length) {
	console.error(`api/canvas.schema.json names fields the engine never reads: ${ignored.join(", ")}`);
	process.exit(1);
}
const drift = bridgeDrift();
if (drift.length) {
	console.error(`api/bridge.schema.json is out of step with the code:\n  ${drift.join("\n  ")}`);
	process.exit(1);
}

const outputs = [
	["src/api/gen/api.ts", typescript()],
	["crates/zimmo-core/src/api/gen/table.rs", rust()],
	["plugin/skills/api/SKILL.md", skill("api", "Every call of ZimmoCanvas, by group, with its arguments and who may make it, and every event. Read when you need a call your tools do not explain, or write code (a card, an app, a server) that makes calls; the tool canvas_insert is the call canvas.insert.", reference())],
	["plugin/skills/canvas-items/SKILL.md", skill("canvas-items", "Every canvas item type and every field the engine draws (frames and layout, text, shapes, notes, icons, cards, links, refs, fills, strokes, shadows, arrows), with a worked example. Read before drawing anything beyond a note; a field not listed draws nothing.", canvasReference())],
	["plugin/skills/bridge/SKILL.md", skill("bridge", "The bridge every card and app is handed (self, view, signal, root, call, expose, on, frame, file, state), the shapes it uses, and the card.json and app.json manifests. Read with card-authoring or app-authoring when writing their code.", bridgeReference())],
];
let stale = 0;
for (const [path, text] of outputs) {
	const file = join(root, path);
	const before = existsSync(file) ? readFileSync(file, "utf8") : null;
	if (before === text) continue;
	if (check) { console.error(`stale: ${path} (run node tools/gen-api.mjs)`); stale++; continue; }
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	console.log(`wrote ${path}`);
}
if (check && stale) process.exit(1);
if (!stale) console.log(`${Object.keys(schema.calls).length} calls, ${Object.keys(schema.events).length} events, ${Object.keys(schema.types).length} types`);
