import { expect, test } from "vitest";
import { inline, renderMarkdown, safeAddress } from "./markdown.ts";

test("headings, from one mark to six", () => {
	expect(renderMarkdown("# Launch plan")).toBe("<h1>Launch plan</h1>");
	expect(renderMarkdown("### Pricing ###")).toBe("<h3>Pricing</h3>");
	expect(renderMarkdown("###### Small")).toBe("<h6>Small</h6>");
	expect(renderMarkdown("#No space")).toBe("<p>#No space</p>");
});

test("lines that follow each other are one paragraph; an empty line starts another", () => {
	expect(renderMarkdown("One line\nand the next.\n\nA second paragraph.")).toBe("<p>One line and the next.</p>\n<p>A second paragraph.</p>");
});

test("bold, italic and code in a line", () => {
	expect(inline("**bold** and *italic* and `code`")).toBe("<strong>bold</strong> and <em>italic</em> and <code>code</code>");
	expect(inline("__bold__ and _italic_")).toBe("<strong>bold</strong> and <em>italic</em>");
	expect(inline("**bold with *italic* inside**")).toBe("<strong>bold with <em>italic</em> inside</strong>");
	expect(inline("snake_case_name and 2 * 3 * 4")).toBe("snake_case_name and 2 * 3 * 4");
	expect(inline("`**not bold**` stays code")).toBe("<code>**not bold**</code> stays code");
});

test("links, written out or bare", () => {
	expect(inline("See [the plan](https://example.com/plan?a=1&b=2).")).toBe('See <a href="https://example.com/plan?a=1&amp;b=2">the plan</a>.');
	expect(inline("Open [pricing](#card/pricing) or [notes](notes/today.md)")).toBe('Open <a href="#card/pricing">pricing</a> or <a href="notes/today.md">notes</a>');
	expect(inline("At https://example.com/a_b_c, then more.")).toBe('At <a href="https://example.com/a_b_c">https://example.com/a_b_c</a>, then more.');
	expect(inline("[**bold** link](https://example.com)")).toBe('<a href="https://example.com"><strong>bold</strong> link</a>');
});

test("bulleted and numbered lists, nested by their indent", () => {
	expect(renderMarkdown("- one\n- two\n- three")).toBe("<ul><li>one</li><li>two</li><li>three</li></ul>");
	expect(renderMarkdown("1. first\n2. second")).toBe("<ol><li>first</li><li>second</li></ol>");
	expect(renderMarkdown("- fruit\n  - apple\n  - pear\n- bread")).toBe("<ul><li>fruit<ul><li>apple</li><li>pear</li></ul></li><li>bread</li></ul>");
	expect(renderMarkdown("1. plan\n   - draft\n2. ship")).toBe("<ol><li>plan<ul><li>draft</li></ul></li><li>ship</li></ol>");
	expect(renderMarkdown("- a long item\n  that goes on\n- next")).toBe("<ul><li>a long item that goes on</li><li>next</li></ul>");
	expect(renderMarkdown("- bullets\n\n1. then numbers")).toBe("<ul><li>bullets</li></ul>\n<ol><li>then numbers</li></ol>");
});

test("quotes hold markdown of their own", () => {
	expect(renderMarkdown("> A **bold** claim\n> on two lines.")).toBe("<blockquote><p>A <strong>bold</strong> claim on two lines.</p></blockquote>");
	expect(renderMarkdown("> - one\n> - two")).toBe("<blockquote><ul><li>one</li><li>two</li></ul></blockquote>");
});

test("a fenced block of code is kept as written", () => {
	expect(renderMarkdown("```js\nconst a = 1 < 2;\n**not bold**\n```")).toBe('<pre><code class="language-js">const a = 1 &lt; 2;\n**not bold**</code></pre>');
	expect(renderMarkdown("```\nopen to the end")).toBe("<pre><code>open to the end</code></pre>");
});

test("a rule", () => {
	expect(renderMarkdown("above\n\n---\n\nbelow")).toBe("<p>above</p>\n<hr>\n<p>below</p>");
});

test("nothing a document says can run in the page that previews it", () => {
	expect(renderMarkdown("<script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
	expect(renderMarkdown('<img src=x onerror="alert(1)">')).toBe("<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>");
	expect(inline("[press](javascript:alert(1))")).not.toContain("<a");
	expect(inline("[press](data:text/html,x)")).not.toContain("<a");
	expect(inline('[x](https://a.b/"onmouseover="alert(1))')).not.toContain('"onmouseover');
	expect(inline("`<b>`")).toBe("<code>&lt;b&gt;</code>");
});

test("which addresses a link may have", () => {
	expect(["https://example.com", "http://a.b", "mailto:a@b.c", "#card/pricing", "notes/today.md", "/assets/x.png"].every(safeAddress)).toBe(true);
	expect(["javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,x", "vbscript:x", "file:///etc/passwd", " "].some(safeAddress)).toBe(false);
});

test("a whole small document", () => {
	const html = renderMarkdown("# Notes\n\nSome *words*.\n\n- [ ] a task\n- done\n\n> quoted\n\n```\ncode\n```\n");
	expect(html).toBe("<h1>Notes</h1>\n<p>Some <em>words</em>.</p>\n<ul><li>[ ] a task</li><li>done</li></ul>\n<blockquote><p>quoted</p></blockquote>\n<pre><code>code</code></pre>");
	expect(renderMarkdown("")).toBe("");
});
