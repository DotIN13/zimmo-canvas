import { expect, test } from "vitest";
import { commandsOf, readShell } from "./shell.ts";

const HOME = "/Users/me";
const read = (command: string) => readShell(command, `${HOME}/deck`, HOME);

test("a line is its commands, with quotes, variables and folders worked out", () => {
	const found = commandsOf(`cd ~/code && D=out; cp "a b.txt" $D/x.txt | tee log >/dev/null 2>&1 # a note\nls`, `${HOME}/deck`, HOME);
	expect(found.map((one) => [one.words, one.folder])).toEqual([
		[["cd", "~/code"], `${HOME}/deck`],
		[["cp", "a b.txt", "out/x.txt"], `${HOME}/code`],
		[["tee", "log"], `${HOME}/code`],
		[["ls"], `${HOME}/code`],
	]);
});

test("a heredoc into a file wrote it, and one added to its end added to it", () => {
	expect(read("cat > src/a.ts <<'E'\nconst a = 1; // it's\nE\necho done").changes).toEqual([{ path: `${HOME}/deck/src/a.ts`, after: "const a = 1; // it's\n" }]);
	expect(read("cat <<E >> notes.md\nmore\nE").changes).toEqual([{ path: `${HOME}/deck/notes.md`, after: "more\n", added: true }]);
});

test("a script that puts one text in place of another changed the file it opened", () => {
	const script = [
		"cd ~/code; python3 - <<'E'",
		"p='src/a.ts';s=open(p).read()",
		"s=s.replace('one','two').replace(\"say \\\"hi\\\"\", '''say",
		"bye''')",
		"open(p,'w').write(s)",
		"def r(p,*prs):",
		"    for a,b in prs: s=s.replace(a,b)",
		"r('src/b.ts',(\"x = 1\",\"x = 2\"))",
		"print('left','alone')",
		"E",
	].join("\n");
	expect(read(script)).toMatchObject({
		changes: [
			{ path: `${HOME}/code/src/a.ts`, before: "one", after: "two" },
			{ path: `${HOME}/code/src/a.ts`, before: 'say "hi"', after: "say\nbye" },
			{ path: `${HOME}/code/src/b.ts`, before: "x = 1", after: "x = 2" },
		],
		words: "Edited a.ts, b.ts",
		folder: `${HOME}/code`,
	});
});

test("sed in place changed each file it was given", () => {
	expect(read("sed -i '' 's/red/blue/g; s|a/b|c|' x.css y.css").changes).toEqual([
		{ path: `${HOME}/deck/x.css`, before: "red", after: "blue" },
		{ path: `${HOME}/deck/x.css`, before: "a/b", after: "c" },
		{ path: `${HOME}/deck/y.css`, before: "red", after: "blue" },
		{ path: `${HOME}/deck/y.css`, before: "a/b", after: "c" },
	]);
	expect(read("sed -n '1,20p' x.css")).toMatchObject({ changes: [], words: "Read x.css" });
});

test("what a command did is said in a few words", () => {
	expect(read("cd app; grep -rn 'needle' src | head").words).toBe("Searched for needle");
	expect(read("npx tsc --noEmit && npx vitest run").words).toBe("Checked the code");
	expect(read("cd x && node --test suite/a.test.mjs").words).toBe("Ran the tests");
	expect(read("cat > /tmp/try.py <<'E'\nprint(1)\nE\npython3 /tmp/try.py").words).toBe("Ran try.py");
	expect(read("./deploy.sh --now").words).toBe("Ran deploy.sh --now");
});

test("the pictures a command names are told, whether it made them or not", () => {
	expect(read("D=/tmp/shots; shoot --out $D/home.png; sips $(ls *.png) https://x.org/a.png").pictures).toEqual(["/tmp/shots/home.png"]);
});
