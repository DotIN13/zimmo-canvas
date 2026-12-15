// @vitest-environment node

import { expect, test } from "vitest";
import type { Json } from "../contract.ts";
import { configOf, threadParamsOf } from "./options.ts";
import { isOwnSkill, skillsConfigOf, skillsOffOf } from "./skills.ts";
import { LISTED, OWN } from "./testing.ts";

test("the person's own Codex skills are turned off for a thread unless allowed; ZimmoCanvas's own are told by their folder", () => {
	expect(isOwnSkill(OWN)).toBe(true);
	expect(isOwnSkill("/Users/me/.agents/skills/mine/SKILL.md")).toBe(false);
	const off = (options: Json) => skillsConfigOf(options, LISTED).map((one) => one.path);
	// Codex's bundled ("system") skills are its own and stay on
	expect(off({ permission: "edit" })).toEqual(["/Users/me/.agents/skills/mine/SKILL.md"]);
	expect(off({ permission: "edit", skills: ["own"] })).toEqual(["/Users/me/.agents/skills/mine/SKILL.md"]);
	expect(off({ permission: "edit", skills: ["own", "user"] })).toEqual([]);
	// a narrator gets none, ZimmoCanvas's own included
	expect(off({ role: { narrates: true }, skills: ["user"] })).toEqual(LISTED.map((one) => one.path));
	expect(skillsConfigOf({}, LISTED).every((one) => one.enabled === false)).toBe(true);
	// Codex could not list them: a narrator still turns ZimmoCanvas's off by their folders
	expect(skillsConfigOf({}, null)).toEqual([]);
	expect(skillsConfigOf({ role: { narrates: true } }, null)).toEqual(skillsOffOf());
	expect(configOf({ permission: "edit", skills: ["user"] }, [], {}, LISTED).skills).toBeUndefined();
	expect(threadParamsOf({ permission: "edit" }, [], {}, LISTED).config.skills.config).toHaveLength(1);
});
