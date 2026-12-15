import { describe, expect, it, vi } from "vitest";
import { h } from "../../apps/shared/dom.ts";
import { markdown } from "./markdown.ts";
import { plainLine } from "./words.ts";

const open = vi.fn();
const drawn = (text: string) => h("div", null, markdown(text, { open, file: (url) => `/assets/${url.slice(7)}` }));
/** What it draws, without the buttons that copy code. */
const html = (text: string) => {
	const made = drawn(text);
	for (const button of made.querySelectorAll(".z-md-copy")) button.remove();
	return made.innerHTML;
};

describe("an agent's words as markdown (3.5)", () => {
	it("draws emphasis, code, headings and rules", () => {
		expect(html("**Bold**, *leaning*, ~~gone~~ and `a * b`")).toBe("<p><strong>Bold</strong>, <em>leaning</em>, <s>gone</s> and <code>a * b</code></p>");
		expect(html("# Plan\n\n## Seats")).toBe('<h3 data-level="1">Plan</h3><h4 data-level="2">Seats</h4>');
		expect(html("One\n\n---\n\nTwo")).toBe("<p>One</p><hr><p>Two</p>");
	});

	it("keeps a line break a line break, without the indent of the line after it", () => {
		expect(html("One\nTwo")).toBe("<p>One<br>Two</p>");
		expect(html("- One\n  and more")).toBe("<ul><li><p>One<br>and more</p></li></ul>");
	});

	it("draws lists in lists, a list that starts at another number, and tasks", () => {
		expect(html("- One\n  - Inner\n- Two")).toBe("<ul><li><p>One</p><ul><li><p>Inner</p></li></ul></li><li><p>Two</p></li></ul>");
		expect(drawn("3. Three\n4. Four").querySelector("ol")!.getAttribute("start")).toBe("3");
		const tasks = drawn("- [x] Done\n- [ ] To do").querySelectorAll("li.z-md-task");
		expect([...tasks].map((task) => task.textContent)).toEqual(["Done", "To do"]);
	});

	it("draws code as it was written, in a list and a quote too, and while its end is still to come", () => {
		expect(drawn("```ts\nconst a = 1;\n\n  b();\n```").querySelector("code")!.textContent).toBe("const a = 1;\n\n  b();");
		expect(drawn("- Run\n\n  ```sh\n  ls\n  cd a\n  ```").querySelector("li code")!.textContent).toBe("ls\ncd a");
		expect(drawn("> ```\n> a\n> b\n> ```").querySelector("blockquote code")!.textContent).toBe("a\nb");
		expect(drawn("Look:\n\n```js\nlet half").querySelector("code")!.textContent).toBe("let half");
	});

	it("draws a table with its empty cells in place and its columns as they lean", () => {
		const table = drawn("| Plan | Seats |\n|---|--:|\n| Team | 12 |\n| | 3 |\n| Solo | |");
		const cells = [...table.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => cell.textContent));
		expect(cells).toEqual([["Plan", "Seats"], ["Team", "12"], ["", "3"], ["Solo", ""]]);
		expect(table.querySelector("td:last-child")!.getAttribute("style")).toContain("right");
	});

	it("draws a quote over several lines as one, without its signs", () => {
		expect(html("> One\n> two")).toBe("<blockquote><p>One<br>two</p></blockquote>");
	});

	it("follows links to the deck and the web, written out or named, through the app", () => {
		const made = drawn("See [the plan](#canvas/launch-plan), #app/documents?open=%23asset/launch/plan.md. And https://example.com/a.");
		expect([...made.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent])).toEqual([
			["#canvas/launch-plan", "the plan"],
			["#app/documents?open=%23asset/launch/plan.md", "#app/documents?open=%23asset/launch/plan.md"],
			["https://example.com/a", "https://example.com/a"],
		]);
		made.querySelector("a")!.click();
		expect(open).toHaveBeenCalledWith("#canvas/launch-plan");
	});

	it("runs nothing a message says: HTML is words, and only known addresses are links", () => {
		const made = drawn('<img src=x onerror="alert(1)">\n\nHi <b>there</b> [press](javascript:alert(1)) &amp; go');
		expect(made.querySelector("img, b, a")).toBeNull();
		expect(made.textContent).toContain('<img src=x onerror="alert(1)">');
		expect(made.textContent).toContain("Hi <b>there</b> press & go");
	});

	it("shows a picture of the deck's, and only links to one on the web", () => {
		expect(drawn("![Faces](#asset/agent-chat/faces.png)").querySelector("img")!.getAttribute("src")).toBe("/assets/agent-chat/faces.png");
		const web = drawn("![Seen](https://example.com/a.png)");
		expect(web.querySelector("img")).toBeNull();
		expect(web.querySelector("a")!.textContent).toBe("Seen");
	});

	it("leaves names and sums as they are", () => {
		expect(html("read_only_file and 2 * 3 * 4")).toBe("<p>read_only_file and 2 * 3 * 4</p>");
	});
});

describe("a line of it as plain words", () => {
	it("takes the signs away and leaves the words", () => {
		expect(plainLine("## **Done**: see [the plan](#canvas/plan)")).toBe("Done: see the plan");
		expect(plainLine("- `npm test` *passes*")).toBe("npm test passes");
		expect(plainLine("2 * 3 * 4 and read_only_file")).toBe("2 * 3 * 4 and read_only_file");
	});
});
