import { expect, test } from "vitest";
import { kindOf } from "./kinds.ts";

test("what a URL points at is told by the URL alone", () => {
	expect(["#canvas/plan", "#card/seats", "#item/plan/box.png", "#app/documents?open=%23asset/a.pdf", "#agent/7f3c"].map(kindOf)).toEqual(["canvas", "card", "item", "app", "agent"]);
});

test("a file's kind is told by how its name ends, whatever the case", () => {
	expect(["#asset/a/shot.PNG", "#asset/a/b/film.mp4", "file:///tmp/talk.m4a", "#asset/a/plan.pdf", "#asset/a/plan.md", "#asset/a/seats.csv", "#asset/a/run.py", "#asset/a/LICENSE"].map(kindOf)).toEqual(["picture", "video", "sound", "pdf", "document", "table", "code", "file"]);
});
