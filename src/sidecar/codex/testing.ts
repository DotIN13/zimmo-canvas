// What the Codex tests share: the programs they start, a sandbox's rules, and the skills Codex lists.

import { fileURLToPath } from "node:url";
import type { Rules } from "../sandbox.ts";

/** The sidecar program, and the stand-in app-server run in place of Codex. */
export const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
export const STAND_IN = fileURLToPath(new URL("../stand-ins/codex-app-server.mjs", import.meta.url));

/** The sandbox as a person might set it: a folder to read, one to write, and a file inside it blocked. */
export const rules: Rules = {
	deck: "/Users/me/ZimmoCanvas",
	temp: ["/var/folders/x/T"],
	home: "/Users/me",
	folders: [
		{ path: "/Users/me/Research", access: "read" },
		{ path: "/Users/me/Projects/site", access: "write" },
		{ path: "/Users/me/Projects/site/.env", access: "block" },
	],
};

/** One of ZimmoCanvas's own skills, by its file. */
export const OWN = fileURLToPath(new URL("../../../plugin/skills/drawing/SKILL.md", import.meta.url));

/** Skills as skills/list tells them, one of each scope. */
export const LISTED = [
	{ name: "zimmo:drawing", path: OWN, scope: "user" },
	{ name: "mine", path: "/Users/me/.agents/skills/mine/SKILL.md", scope: "user" },
	{ name: "imagegen", path: "/Users/me/.codex/skills/.system/imagegen/SKILL.md", scope: "system" },
	{ name: "deck-skill", path: "/deck/.agents/skills/deck-skill/SKILL.md", scope: "repo" },
	{ name: "policy", path: "/etc/codex/skills/policy/SKILL.md", scope: "admin" },
];
