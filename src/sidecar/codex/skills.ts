// The skills a Codex agent may use, as Codex lists them and turns them off, and the commands it is
// offered by name: /compact, /review and a skill each.

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Json } from "../contract.ts";
import { isBare } from "../instructions.ts";
import { summaryOf } from "./events.ts";

/** ZimmoCanvas's own skills, the same ones the Claude adapter loads. */
export const SKILLS = fileURLToPath(new URL("../../../plugin/skills", import.meta.url));

/**
 * Those skills turned off, as a thread's `skills.config`: the folder is a skill root of the whole
 * app-server, and a narrator or an assistant on it reads and routes through the deck's tools alone.
 * Used when Codex could not list its skills (skillsConfigOf).
 */
export function skillsOffOf(root: string = SKILLS): Json[] {
	try {
		return readdirSync(root, { withFileTypes: true })
			.filter((one) => one.isDirectory() && existsSync(join(root, one.name, "SKILL.md")))
			.map((one) => ({ path: join(root, one.name, "SKILL.md"), enabled: false }));
	} catch {
		return [];
	}
}

/** Whether a skill Codex listed is one of ZimmoCanvas's own: under its skill root, however the path is spelled. */
export function isOwnSkill(path: unknown, root: string = SKILLS): boolean {
	const text = String(path ?? "");
	if (!text) return false;
	const roots = new Set([resolve(root)]);
	try {
		roots.add(realpathSync(root));
	} catch {}
	let real = resolve(text);
	try {
		real = realpathSync(text);
	} catch {}
	return [...roots].some((one) => real.startsWith(one + sep) || resolve(text).startsWith(one + sep));
}

/**
 * The skills a thread turns off, as its `skills.config`, from what `skills/list` said. Codex lists
 * ZimmoCanvas's own root as scope "user", like the person's own skills (~/.codex/skills,
 * ~/.agents/skills), so ZimmoCanvas's are told apart by their folder. A narrator or an assistant gets
 * none at all. Any other agent keeps ZimmoCanvas's own, the working folder's (scope "repo") and the
 * administrator's; the person's own and Codex's bundled ones (scope "system") only when the person
 * allowed their own skills ("user" in `skills`).
 */
export function skillsConfigOf(options: Json, listed: Json[] | null, root: string = SKILLS): Json[] {
	const bare = isBare(options);
	// Codex did not list them: only ZimmoCanvas's own are known, by their folders
	if (!listed) return bare ? skillsOffOf(root) : [];
	const user = Array.isArray(options?.skills) && options.skills.includes("user");
	const off = listed.filter((skill) => {
		if (!skill || typeof skill.path !== "string") return false;
		if (bare) return true;
		if (isOwnSkill(skill.path, root)) return false;
		if (user) return false;
		// the person's own are off unless allowed; Codex's bundled ("system") skills are its own and stay, as OpenCode's built-in ones do
		return skill.scope === "user";
	});
	return [...new Set(off.map((skill) => String(skill.path)))].map((path) => ({ path, enabled: false }));
}

/** A skill the agent may run as a command: its name and the SKILL.md Codex loads it from. */
export interface SkillCommand {
	name: string;
	path: string;
	about: string;
}

/** The skills an agent may run by name: those Codex listed, less the ones its thread turns off (skillsConfigOf). */
export function skillCommandsOf(options: Json, listed: Json[] | null): SkillCommand[] {
	if (!listed) return [];
	const off = new Set(skillsConfigOf(options, listed).map((one) => String(one.path)));
	const seen = new Set<string>();
	const out: SkillCommand[] = [];
	for (const skill of listed) {
		const name = String(skill?.name ?? "").trim();
		if (!name || /\s/.test(name) || typeof skill.path !== "string" || skill.enabled === false || off.has(skill.path) || seen.has(name)) continue;
		// Codex's own commands keep their names
		if (name === "compact" || name === "review") continue;
		seen.add(name);
		out.push({ name, path: skill.path, about: summaryOf(skill.shortDescription || skill.interface?.shortDescription || skill.description).slice(0, 160) });
	}
	return out;
}

/** The commands line: Codex's own two, then the skills. */
export function commandsOf(skills: SkillCommand[]): Json[] {
	return [
		{ name: "compact", args: "", about: "Shorten the conversation, keeping a summary of it", from: "runtime" },
		{ name: "review", args: "[what to look at]", about: "Review the uncommitted changes, or what you name, and list the findings", from: "runtime" },
		...skills.map((one) => ({ name: one.name, args: "", about: one.about, from: "skill" })),
	];
}

/** A turn's words as one of Codex's commands, or null for words to send as they are. */
export type Slash = { kind: "compact" } | { kind: "review"; target: Json } | { kind: "skill"; skill: SkillCommand; rest: string };

export function slashOf(message: string, skills: SkillCommand[]): Slash | null {
	const found = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(String(message ?? "").trim());
	if (!found) return null;
	const name = found[1]!;
	const rest = (found[2] ?? "").trim();
	if (name === "compact") return { kind: "compact" };
	if (name === "review") return { kind: "review", target: rest ? { type: "custom", instructions: rest } : { type: "uncommittedChanges" } };
	const skill = skills.find((one) => one.name === name);
	return skill ? { kind: "skill", skill, rest } : null;
}
