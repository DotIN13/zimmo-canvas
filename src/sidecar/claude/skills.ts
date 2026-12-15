// The skills a Claude agent is given: ZimmoCanvas's own, as a plugin, and the person's own skills and
// commands when they allowed them, through a plugin made of links.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Json } from "../contract.ts";

/** ZimmoCanvas's own skills, all in one place: drawing, cards, apps, and the references they use. */
export const PLUGIN = fileURLToPath(new URL("../../../plugin", import.meta.url));
/** Every skill in the plugin and no other: Claude Code's own bundled skills (code review, design and the like) are left out. */
export const SKILLS = readdirSync(join(PLUGIN, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `zimmo:${entry.name}`);

/** The plugin name the person's own ~/.claude skills and commands go under when they are not the login's folder. */
const MINE = "mine";

/** The skills in a folder: each folder in it (or a link to one) that holds a SKILL.md, by its folder's name. */
function skillsIn(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => !name.startsWith("."))
		.filter((name) => {
			try {
				return statSync(join(folder, name)).isDirectory() && existsSync(join(folder, name, "SKILL.md"));
			} catch {
				return false;
			}
		})
		.sort();
}

/** Points `at` to `target`, replacing what was there; removes it when there is no target. */
function linkTo(at: string, target: string | null): void {
	let there: string | null = null;
	try {
		there = lstatSync(at).isSymbolicLink() ? readlinkSync(at) : "";
	} catch {}
	if (there === target) return;
	if (there !== null) rmSync(at, { recursive: true, force: true });
	if (target) symlinkSync(target, at, "dir");
}

/**
 * The skills an agent allowed the person's own ("user" in its skills) loads besides ZimmoCanvas's.
 * `settingSources: ["user"]` reads the login's folder (CLAUDE_CONFIG_DIR): for an account signed in
 * through ZimmoCanvas that is the account's own folder, so the skills there load by their bare names.
 * The person's ~/.claude is then another folder, whose skills and commands would never load: they come
 * as a plugin of their own, `mine`, made of links to ~/.claude/skills and ~/.claude/commands and
 * nothing else, so none of ~/.claude's settings, hooks, agents, MCP servers or credentials come along.
 * A plugin's skills and commands are named under it, so a skill both folders hold loads twice without
 * a clash: `name` is the account's, `mine:name` the person's.
 *
 * Every name is listed, as the SDK's `skills` option enables only the skills it names.
 */
export function ownSkills(env: Json, home: string = homedir()): { names: string[]; plugin: string | null } {
	const personal = join(home, ".claude");
	const login = typeof env?.CLAUDE_CONFIG_DIR === "string" && env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : personal;
	const names = skillsIn(join(login, "skills"));
	if (resolve(login) === resolve(personal)) return { names, plugin: null };
	const skills = existsSync(join(personal, "skills")) ? join(personal, "skills") : null;
	const commands = existsSync(join(personal, "commands")) ? join(personal, "commands") : null;
	if (!skills && !commands) return { names, plugin: null };
	// a folder of ZimmoCanvas's own per home, made again at each start so it follows ~/.claude as it is
	const plugin = join(tmpdir(), `zimmo-${MINE}-${createHash("sha256").update(resolve(personal)).digest("hex").slice(0, 12)}`);
	mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
	writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name: MINE, description: "The person's own skills and commands, from their ~/.claude.", version: "1.0.0" }, null, "\t")}\n`);
	linkTo(join(plugin, "skills"), skills);
	linkTo(join(plugin, "commands"), commands);
	return { names: [...names, ...(skills ? skillsIn(skills).map((name) => `${MINE}:${name}`) : [])], plugin };
}
