// Preview (spec 3.19, D.13) in this machine's Chrome against the real core and the built page:
// each check does what a person would do in the app's page, then reads the file on disk back with
// pdf.js as another reader would. The PDFs are made here with pdf-lib: a contract of three pages
// with a link, a form, an outline and a highlight it came with; a locked one; a signed one.

import assert from "node:assert/strict";
import { copyFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFString, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { connect, openPage, startCore, until } from "./lib.mjs";

let core;
let me;
let browser;
let page;
let outside;
let pristine;

/** The contract: three pages, headings in an outline, a link to page 3, a form, and a highlight it came with. */
async function contract() {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	const pages = [0, 1, 2].map(() => doc.addPage([612, 792]));
	const say = (p, words, y, size = 12, f = font) => p.drawText(words, { x: 72, y, size, font: f, color: rgb(0.1, 0.1, 0.12) });
	say(pages[0], "Studio services agreement", 700, 22, bold);
	say(pages[0], "The studio will design and build a reading app for the client.", 660);
	say(pages[0], "Who owns the work is set out in section four.", 630);
	say(pages[0], "Both parties agree to it in writing.", 600);
	say(pages[1], "Fees and payment", 700, 16, bold);
	say(pages[1], "The fee is 84,000 US dollars, paid in four parts.", 660);
	say(pages[1], "Interest of one percent a month is charged on late invoices.", 630);
	say(pages[2], "Ownership", 700, 16, bold);
	say(pages[2], "Once the last payment is made, the client owns the app.", 660);
	const ctx = doc.context;
	pages[0].node.addAnnot(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [72, 626, 400, 642], Border: [0, 0, 0], Dest: [pages[2].ref, PDFName.of("XYZ"), PDFNull, PDFNumber.of(720), PDFNull] })));
	const quad = [72, 672, 300, 672, 72, 657, 300, 657];
	pages[2].node.addAnnot(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Highlight", Rect: [72, 657, 300, 672], QuadPoints: quad, C: [1, 0.83, 0.23], T: PDFHexString.fromText("M. Okafor"), Contents: PDFHexString.fromText("Per stage instead?"), F: 4 })));
	const form = doc.getForm();
	const name = form.createTextField("client.name");
	name.addToPage(pages[2], { x: 180, y: 500, width: 300, height: 22, font });
	const root = ctx.nextRef();
	const items = ["Scope", "Fees and payment", "Ownership"].map(() => ctx.nextRef());
	items.forEach((ref, i) => ctx.assign(ref, ctx.obj({ Title: PDFHexString.fromText(["Scope", "Fees and payment", "Ownership"][i]), Parent: root, Dest: [pages[i].ref, PDFName.of("XYZ"), PDFNull, PDFNumber.of(720), PDFNull], ...(i ? { Prev: items[i - 1] } : {}), ...(i < 2 ? { Next: items[i + 1] } : {}) })));
	ctx.assign(root, ctx.obj({ Type: "Outlines", First: items[0], Last: items[2], Count: 3 }));
	doc.catalog.set(PDFName.of("Outlines"), root);
	return doc.save({ useObjectStreams: false });
}

/** A PDF of Chinese and Japanese words in fonts it does not carry (STSong-Light, HeiseiMin-W3): readers stand them in themselves, from character maps. */
function cjkPdf() {
	const hex = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()).join("");
	const font = (n, name, ordering, map) => `${n} 0 obj << /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /${map} /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (${ordering}) /Supplement 2 >> /FontDescriptor << /Type /FontDescriptor /FontName /${name} /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> /DW 1000 >>] >> endobj`;
	const content = `BT /C 28 Tf 72 700 Td <${hex("中文批注")}> Tj ET BT /J 28 Tf 72 640 Td <${hex("日本語のテキスト")}> Tj ET`;
	const objects = [
		"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
		"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
		"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /C 4 0 R /J 5 0 R >> >> /Contents 6 0 R >> endobj",
		font(4, "STSong-Light", "GB1", "UniGB-UCS2-H"),
		font(5, "HeiseiMin-W3", "Japan1", "UniJIS-UCS2-H"),
		`6 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
	];
	let out = "%PDF-1.4\n";
	const offsets = [];
	for (const o of objects) {
		offsets.push(out.length);
		out += `${o}\n`;
	}
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}

/** A long PDF: a page of words each, numbered. */
async function long(count) {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (let i = 1; i <= count; i++) {
		const p = doc.addPage([612, 792]);
		p.drawText(`Page ${i} of the long one`, { x: 72, y: 700, size: 20, font });
		for (let l = 0; l < 30; l++) p.drawText(`Line ${l + 1}: words to read on page ${i}.`, { x: 72, y: 660 - l * 18, size: 11, font });
	}
	return doc.save({ useObjectStreams: false });
}

async function short(title, words, { password, signed } = {}) {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const p = doc.addPage([480, 600]);
	p.drawText(title, { x: 48, y: 540, size: 18, font });
	p.drawText(words, { x: 48, y: 500, size: 12, font });
	if (signed) doc.catalog.set(PDFName.of("ZimmoSignature"), doc.context.obj({ ByteRange: [0, 10, 20, 30], Contents: PDFString.of("signed") }));
	if (password) doc.encrypt({ userPassword: password, ownerPassword: `${password}-owner`, permissions: { modifying: true, annotating: true, fillingForms: true, copying: true } });
	return doc.save({ useObjectStreams: false });
}

/** The file on disk read back as another reader would: each page's annotations. */
async function annotations(path, password) {
	const task = getDocument({ data: new Uint8Array(readFileSync(path)), password, isEvalSupported: false, verbosity: 0 });
	const pdf = await task.promise;
	const out = [];
	for (let i = 1; i <= pdf.numPages; i++) out.push(await (await pdf.getPage(i)).getAnnotations());
	const pages = pdf.numPages;
	const rotations = [];
	for (let i = 1; i <= pages; i++) rotations.push((await pdf.getPage(i)).rotate);
	await task.destroy();
	return { pages, annots: out, rotations, kinds: out.flat().filter((a) => a.subtype !== "Link" && a.subtype !== "Widget").map((a) => a.subtype) };
}

const papers = () => join(core.deck, "assets", "papers");
const CONTRACT = "#asset/papers/contract.pdf";
const AGENT = "#asset/papers/agent.pdf";
const instance = (url) => `#app/preview?open=${url.replace(/[#?&%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

before(async () => {
	core = await startCore();
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	mkdirSync(papers(), { recursive: true });
	pristine = await contract();
	writeFileSync(join(papers(), "contract.pdf"), pristine);
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "agent.pdf"));
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "heard.pdf"));
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "adding.pdf"));
	writeFileSync(join(papers(), "cjk.pdf"), cjkPdf());
	writeFileSync(join(papers(), "long.pdf"), await long(60));
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "several.pdf"));
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "heard-original.pdf"));
	for (let i = 1; i <= 10; i++) copyFileSync(join(papers(), "contract.pdf"), join(papers(), `first-${i}.pdf`));
	writeFileSync(join(papers(), "receipt.pdf"), await short("Receipt 2041", "Paid 21,000.00 US dollars.", { signed: true }));
	outside = mkdtempSync(join(tmpdir(), "zc-preview-outside-"));
	writeFileSync(join(outside, "minutes.pdf"), await short("Board minutes", "Next meeting: 12 January.", { password: "zimmo" }));
	writeFileSync(join(outside, "rules.pdf"), await short("House rules", "Lights off by eight."));
	chmodSync(join(outside, "rules.pdf"), 0o444);
	browser = await openPage(core.address);
	page = browser.page;
});
after(async () => {
	await browser?.close();
	me?.close();
	await core?.stop();
	if (outside) rmSync(outside, { recursive: true, force: true });
});

/** Opens a PDF in Preview's page, in a tab of its own (D.10: the address says what it is opened on). */
async function openPdf(url, wait = true) {
	await page.goto(`${core.address}/app/preview/?open=${encodeURIComponent(url)}`);
	if (wait) await page.waitForSelector(".p-sheet .textLayer span", { timeout: 15_000 });
}
/** A point of page `pos` (points from its top left) on the screen. */
async function at(pos, x, y, scroll = true) {
	return page.evaluate(([pos, x, y, scroll]) => {
		const sheet = document.querySelectorAll(".p-sheet")[pos - 1];
		const pages = document.querySelector(".p-pages");
		const z = () => sheet.getBoundingClientRect().width / Number(sheet.querySelector("svg").viewBox.baseVal.width);
		// the point itself in the middle of the window, so a press lands on it
		const b0 = sheet.getBoundingClientRect();
		const p0 = pages.getBoundingClientRect();
		if (scroll) {
			pages.scrollTop += b0.top + y * z() - (p0.top + p0.height / 2);
			pages.scrollLeft += b0.left + x * z() - (p0.left + p0.width / 2);
		}
		const b = sheet.getBoundingClientRect();
		return { x: b.left + x * z(), y: b.top + y * z() };
	}, [pos, x, y, scroll]);
}
/** A drag on one page from one point to another, in its points: the page is scrolled once, to the first. */
async function dragOn(pos, x1, y1, x2, y2, steps = 8) {
	const from = await at(pos, (x1 + x2) / 2, (y1 + y2) / 2);
	void from;
	await drag(await at(pos, x1, y1, false), await at(pos, x2, y2, false), steps);
}
async function drag(from, to, steps = 8) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps });
	await page.mouse.up();
}
/** Selects words on a page by dragging over them, found by their text in the words layer. */
async function selectWords(words, pos = 1) {
	await at(pos, 300, 160);
	await page.waitForFunction((words) => [...document.querySelectorAll(".textLayer span")].some((s) => s.textContent.includes(words)), words, { timeout: 5000 });
	const box = await page.evaluate((words) => {
		const span = [...document.querySelectorAll(".textLayer span")].find((s) => s.textContent.includes(words));
		span.scrollIntoView({ block: "center", inline: "center" });
		const range = document.createRange();
		const at = span.textContent.indexOf(words);
		range.setStart(span.firstChild, at);
		range.setEnd(span.firstChild, at + words.length);
		const r = range.getBoundingClientRect();
		return { x: r.left, y: r.top, w: r.width, h: r.height };
	}, words);
	await drag({ x: box.x + 1, y: box.y + box.h / 2 }, { x: box.x + box.w - 1, y: box.y + box.h / 2 });
}
const tool = (name) => page.click(`.p-tool[data-tool="${name}"]`);
/** Opens the side panel on a tab, whether it was open or not. */
async function sideOn(tab) {
	if (await page.locator(".p-side").isHidden()) await page.click("[aria-label^='Side panel']");
	await page.click(`.p-side .z-choice button:has-text('${tab}')`);
}
const marks = async (url = CONTRACT) => Object.values((await me.call("pdf.open", { url })).state.marks ?? {});
const written = async (url, check, what) => until(async () => check(await annotations(url.startsWith("file://") ? url.slice(7) : join(core.deck, "assets", url.replace("#asset/", "")))), 5000, what);
let copies = 0;
/** A copy of the contract as it came, of a check's own: a check that rearranges pages starts from its own pages, whatever ran before. */
function ownCopy(stem) {
	const name = `${stem}-${++copies}.pdf`;
	writeFileSync(join(papers(), name), pristine);
	return `#asset/papers/${name}`;
}
/** Waits on what the page shows, as long as a cold start needs: 20 s at most. */
const shows = (selectorOrFn, arg) => (typeof selectorOrFn === "string" ? page.waitForSelector(selectorOrFn, { timeout: 20_000 }) : page.waitForFunction(selectorOrFn, arg, { timeout: 20_000 }));
const fresh = async (url = CONTRACT) => {
	// each check starts from the PDF as it came: no marks, no fields, no turns
	const now = (await me.call("pdf.open", { url })).state;
	const set = {};
	for (const part of ["marks", "fields", "turns", "gone"]) if (now[part]) set[part] = Object.fromEntries(Object.keys(now[part]).map((k) => [k, null]));
	if (Object.keys(set).length) await me.call("pdf.change", { url, set });
};

// ---- D.10: one window per PDF

test("D.10 a PDF's URL opens Preview on it, one window per PDF", async () => {
	const a = await me.call("window.open", { url: CONTRACT });
	assert.equal(a.url, instance(CONTRACT));
	assert.equal((await me.call("window.open", { url: CONTRACT })).window, a.window, "opened again, it comes forward");
	const b = await me.call("window.open", { url: "#asset/papers/receipt.pdf" });
	assert.notEqual(b.window, a.window);
	const openers = await me.call("app.openers", { url: CONTRACT });
	assert.equal(openers[0].app, "#app/preview");
	assert.equal(openers[0].chosen, true);
	for (const w of [a, b]) await me.call("window.close", { window: w.window });
});

// ---- 3.19

test("3.19 the library lists the deck's PDFs; in a tab of its own, pressing one opens it in a window", async () => {
	await page.goto(`${core.address}/app/preview/`);
	await page.waitForSelector(".p-library .a-item");
	const names = await page.locator(".p-library .a-item b").allTextContents();
	assert.ok(names.includes("contract.pdf") && names.includes("receipt.pdf"), names.join(", "));
	await page.click(`.p-library .a-item[data-url="${CONTRACT}"]`);
	await until(async () => (await me.call("window.list", {})).some((w) => w.url === instance(CONTRACT)), 5000, "a window on the contract");
	for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
});

test("3.19 a PDF's window: pages in a column, the page being read in the top row, zoom, words to select", async () => {
	await openPdf(CONTRACT);
	assert.equal(await page.locator(".p-sheet").count(), 3);
	assert.equal(await page.textContent(".p-pageno"), "page 1 of 3");
	assert.equal(await page.textContent(".p-top .a-title"), "contract.pdf");
	const third = await at(3, 100, 100);
	await page.mouse.move(third.x, third.y);
	await until(async () => (await page.textContent(".p-pageno")) === "page 3 of 3", 3000, "the page being read");
	await page.click(".p-zoom");
	await page.click(".z-menu-item:has-text('Fit a page')");
	await until(async () => (await me.call("state.read", { url: instance(CONTRACT) })).zoom === "page", 3000, "fit a page is the instance's own");
	await page.mouse.move(400, 400);
	await page.keyboard.down("Control");
	await page.mouse.wheel(0, -300);
	await page.keyboard.up("Control");
	await until(async () => typeof (await me.call("state.read", { url: instance(CONTRACT) })).zoom === "number", 3000, "a zoom by wheel");
	await selectWords("reading app");
	assert.equal(await page.evaluate(() => document.getSelection().toString()), "reading app", "words select");
	// an agent reads what is marked from the page's state, as it does in Documents
	await until(async () => (await me.call("state.read", { url: instance(CONTRACT) })).selected === "reading app", 3000, "the words selected, shared");
});

test("3.19 links work and the PDF's own outline is one press away", async () => {
	await openPdf(CONTRACT);
	await page.evaluate(() => document.querySelector(".p-pages").scrollTo(0, 0));
	await page.click(".p-link");
	await until(async () => (await page.textContent(".p-pageno")) === "page 3 of 3", 3000, "the link went to page 3");
	await sideOn("Outline");
	const titles = await page.locator(".p-side .a-item b").allTextContents();
	assert.deepEqual(titles, ["Scope", "Fees and payment", "Ownership"]);
	await page.click(".p-side .a-item:has-text('Fees and payment')");
	await until(async () => (await page.textContent(".p-pageno")) === "page 2 of 3", 3000, "the outline went to page 2");
	assert.equal((await me.call("state.read", { url: instance(CONTRACT) })).side, "outline", "the side panel is the instance's own");
	await page.click("[aria-label^='Side panel']");
});

test("3.19 marks on words: select and press the mark, or pick the mark and drag; each is a real annotation in the file", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await selectWords("reading app");
	await tool("highlight");
	await tool("underline");
	await selectWords("84,000 US dollars", 2);
	await tool("strike");
	await selectWords("one percent a month", 2);
	await until(async () => (await marks()).length === 3, 3000, "three marks").catch(async (e) => { console.log("MARKS", JSON.stringify((await marks()).map((m) => [m.kind, m.text]))); throw e; });
	assert.deepEqual((await marks()).map((m) => m.kind).sort(), ["highlight", "strike", "underline"]);
	await written(CONTRACT, (f) => ["Highlight", "Underline", "StrikeOut"].every((k) => f.kinds.includes(k)), "the three in the file");
	const file = readFileSync(join(papers(), "contract.pdf"));
	assert.ok(file.includes("%ZIMMO-MARKS 1 "), "the line between the PDF as it came and the update");
});

test("3.19 marks anywhere: pen, box, oval, line, arrow, typed words and a sticky note with a comment", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await tool("pen");
	await dragOn(1, 100, 400, 200, 450);
	await tool("box");
	await dragOn(1, 260, 400, 340, 460);
	await tool("oval");
	await dragOn(1, 360, 400, 440, 460);
	await tool("line");
	await dragOn(1, 100, 500, 220, 500);
	await tool("arrow");
	await dragOn(1, 260, 500, 380, 540);
	await tool("text");
	const p = await at(1, 100, 580);
	await page.mouse.click(p.x, p.y);
	await page.keyboard.type("Looks fine");
	await page.keyboard.press("Escape");
	await tool("note");
	const n = await at(1, 520, 120);
	await page.mouse.click(n.x, n.y);
	await page.waitForSelector(".p-comment textarea:focus");
	await page.keyboard.type("Check this date");
	await page.keyboard.press("Enter");
	await until(async () => (await marks()).length === 7 && (await marks()).find((m) => m.kind === "note")?.comment === "Check this date", 4000, "seven marks").catch(async (e) => { console.log("MARKS", JSON.stringify((await marks()).map((m) => [m.kind, m.comment ?? m.text ?? ""]))); throw e; });
	await written(CONTRACT, (f) => ["Ink", "Square", "Circle", "Line", "FreeText", "Text"].every((k) => f.kinds.includes(k)), "each a real annotation");
	assert.equal(await page.locator(".p-tool.p-on").getAttribute("data-tool"), "select", "after a note the tool is select again");
});

test("D.13 a tool keeps the colour it was last used with; recolouring a mark is not a use", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await tool("box");
	await page.click(".p-color");
	await page.click(".p-color-menu .p-swatch[title=Green]");
	assert.equal((await me.call("state.read", { url: "#app/preview" })).tools.box.color, "#2fb36d", "chosen with the tool in hand");
	await dragOn(1, 260, 400, 340, 460);
	await page.click(".p-bar .p-swatch[title=Blue]");
	await until(async () => (await marks())[0]?.color === "#2f6fec", 3000, "recoloured");
	assert.equal((await me.call("state.read", { url: "#app/preview" })).tools.box.color, "#2fb36d", "the tool keeps green");
});

test("3.19 a mark is an object: it lights up, one press selects and moves it, round handles resize, Delete removes, Command Z brings back", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await tool("box");
	await dragOn(1, 260, 400, 340, 460);
	await page.keyboard.press("Escape");
	const edge = await at(1, 260, 430);
	await page.mouse.move(edge.x + 4, edge.y);
	await page.mouse.move(edge.x, edge.y);
	if ((await page.locator(".p-over .p-hover").count()) !== 1) { await page.screenshot({ path: "/tmp/folio/hover-fail.png" }); console.log("HOVER", JSON.stringify(await marks()), JSON.stringify(edge)); }
	assert.equal(await page.locator(".p-over .p-hover").count(), 1, "what a press would take lights up");
	await drag(edge, await at(1, 300, 450, false), 6);
	await until(async () => Math.abs((await marks())[0].box.x - 300) < 3, 3000, "moved by the same press");
	assert.equal(await page.locator(".p-over .p-handle").count(), 4, "four round handles");
	const corner = await at(1, 380, 480);
	await drag(corner, await at(1, 420, 520, false), 6);
	await until(async () => Math.abs((await marks())[0].box.w - 120) < 3, 3000, "resized");
	await page.keyboard.press("Delete");
	await until(async () => (await marks()).length === 0, 3000, "removed");
	await page.keyboard.press("Meta+z");
	await until(async () => (await marks()).length === 1, 3000, "back");
});

test("D.13 a mark on words is selected and recoloured but not moved; a mark the PDF came with is picked up as a mark", async () => {
	await fresh();
	await openPdf(CONTRACT);
	const came = await at(3, 150, 128);
	await drag(came, { x: came.x + 60, y: came.y + 30 }, 6);
	await until(async () => (await marks()).length === 1, 3000, "picked up");
	const [mark] = await marks();
	assert.equal(mark.from !== undefined && mark.caller.name, "M. Okafor");
	assert.ok(Object.keys((await me.call("pdf.open", { url: CONTRACT })).state.gone ?? {}).length === 1, "the PDF's own is taken away in the same change");
	assert.deepEqual(mark.rects, (await marks())[0].rects, "a mark on words stays on its words");
	await written(CONTRACT, (f) => f.annots[2].filter((a) => a.subtype === "Highlight").length === 1, "one highlight on page 3, not two");
});

test("3.19 basic edits: fill a form's field, written with NeedAppearances", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await page.locator(".p-field[data-field='client.name']").scrollIntoViewIfNeeded();
	await page.fill(".p-field[data-field='client.name']", "Ines Halden");
	await page.keyboard.press("Tab");
	await until(async () => (await me.call("pdf.open", { url: CONTRACT })).state.fields?.["client.name"] === "Ines Halden", 3000, "the field's value");
	await written(CONTRACT, (f) => f.annots[2].some((a) => a.fieldName === "client.name" && a.fieldValue === "Ines Halden"), "another reader sees the value");
	assert.ok(readFileSync(join(papers(), "contract.pdf")).includes("NeedAppearances"));
});

test("3.19 sign: drawn once in a sheet, kept, then pressed into place; no control places it", async () => {
	await fresh();
	await openPdf(CONTRACT);
	await me.call("signature.keep", { signature: null });
	await openPdf(CONTRACT);
	await tool("sign");
	const pad = await page.locator(".p-pad").boundingBox();
	await drag({ x: pad.x + 40, y: pad.y + 80 }, { x: pad.x + 200, y: pad.y + 40 });
	await page.click(".p-sign .z-button-primary");
	const p = await at(1, 300, 700);
	await page.mouse.click(p.x, p.y);
	await until(async () => (await marks()).some((m) => m.kind === "signature"), 3000, "placed").catch(async (e) => { await page.screenshot({ path: "/tmp/folio/sign-fail.png" }); console.log("SIGN", await page.locator(".p-tool.p-on").getAttribute("data-tool"), await page.locator(".p-pad").count()); throw e; });
	await tool("sign");
	assert.equal(await page.locator(".p-pad").count(), 0, "kept: not asked again");
	await page.keyboard.press("Escape");
	const exposure = await me.call("exposure.read", { url: instance(CONTRACT) });
	assert.ok(!Object.keys(exposure.controls ?? {}).some((c) => /sign/i.test(c)), "no control signs");
	assert.ok(!JSON.stringify(await me.call("state.read", { url: "#app/preview" })).includes("paths"), "the signature is not in state");
	assert.ok(existsSync(join(core.deck, ".zc", "apps", "preview", "signature.json")), "the core keeps it in Preview's own folder");
	assert.ok(!(await page.evaluate(() => Object.keys(localStorage).join(" "))).includes("signature"), "nothing in the browser's storage");
});

test("3.19 pages: turn, remove, move by dragging small pictures, add a blank page", async () => {
	const url = ownCopy("pages");
	await openPdf(url);
	await sideOn("Pages");
	await shows(() => document.querySelectorAll(".p-thumb").length === 3);
	await page.locator(".p-thumb").first().hover();
	await page.locator(".p-thumb").first().locator("[aria-label^='Turn']").click();
	await written(url, (f) => f.rotations[0] === 90, "turned with /Rotate");
	await page.click(".p-add-page");
	await until(async () => (await me.call("pdf.open", { url: url })).pages === 4, 20_000, "a blank page");
	// the small pictures of the PDF as rewritten are on the page before one is dragged
	await shows(() => document.querySelectorAll(".p-thumb").length === 4 && document.querySelectorAll(".p-sheet").length === 4);
	const first = await page.locator(".p-thumb").nth(0).boundingBox();
	const last = await page.locator(".p-thumb").nth(3).boundingBox();
	await drag({ x: last.x + last.width / 2, y: last.y + 20 }, { x: first.x + first.width / 2, y: first.y + 6 }, 12);
	await until(async () => (await me.call("pdf.versions", { url: url })).length >= 2, 20_000, "moved: a second version kept");
	await shows((n) => document.querySelectorAll(".p-thumb").length === 4 && !document.querySelector(".p-thumb.p-lifted"), null);
	await page.locator(".p-thumb").nth(0).hover();
	await page.locator(".p-thumb").nth(0).locator("[aria-label^='Remove']").click();
	await until(async () => (await me.call("pdf.open", { url: url })).pages === 3, 20_000, "a page removed");
	await written(url, (f) => f.pages === 3, "the file has three pages");
});

test("3.19 the side panel lists every mark with who made it; pressing one goes to it; one press removes an agent's", async () => {
	const url = ownCopy("side");
	await openPdf(url);
	const obj = await page.evaluate(() => Number(document.querySelectorAll(".p-sheet")[2].dataset.obj));
	const ada = { kind: "agent", id: "ada", name: "Ada", color: "#a347d6" };
	await me.call("pdf.change", { url: url, set: { marks: {
		a1: { id: "a1", page: obj, kind: "note", color: "#f5c400", box: { x: 500, y: 80, w: 20, h: 20 }, comment: "From Ada", caller: ada, time: 1 },
		a2: { id: "a2", page: obj, kind: "box", color: "#2fb36d", width: 2, box: { x: 100, y: 300, w: 80, h: 40 }, caller: ada, time: 2 },
	} } });
	await openPdf(url);
	await sideOn("Marks");
	await until(async () => (await page.locator(".p-mark-row").count()) === 3, 20_000, "two of Ada\'s and the PDF\'s own");
	assert.ok((await page.textContent(".p-side")).includes("Ada"));
	await page.click(".p-mark-row:has-text('From Ada')");
	await until(async () => (await page.textContent(".p-pageno")) === "page 3 of 3", 20_000, "went to it");
	await page.click(".p-marks-head button:has-text('Remove Ada')");
	await until(async () => (await marks(url)).length === 0, 3000, "Ada's marks gone in one press");
	await page.keyboard.press("Meta+z");
	await until(async () => (await marks(url)).length === 2, 3000, "one Undo brings both back");
});

test("3.19 find on Command F, across the whole PDF", async () => {
	await openPdf(CONTRACT);
	await page.keyboard.press("Meta+f");
	await page.keyboard.type("the");
	await until(async () => /^1 of \d+$/.test((await page.textContent(".p-find-count")) ?? ""), 3000, "matches counted");
	assert.ok((await page.locator(".p-over .p-found").count()) > 2, "matches lit");
	await page.keyboard.press("Escape");
});

test("D.13 an agent marks a passage by quoting it; control.run on a PDF with no window opens one behind the others", async () => {
	// a PDF of its own, as it came: the checks before rearranged the contract's pages
	await page.goto("about:blank");
	await browser.page.goto(core.address);
	await page.waitForSelector(".z-desktop-name", { timeout: 15_000 });
	for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
	await me.call("window.open", { url: "#app/settings" });
	const answer = await me.call("control.run", { url: instance(AGENT), control: "mark_text", args: { page: 2, text: "84,000 US dollars", kind: "underline", comment: "Matches the estimate" } });
	assert.equal(answer.ok, true);
	const list = await me.call("window.list", {});
	const pdf = list.find((w) => w.url === instance(AGENT));
	assert.ok(pdf && pdf.z < list.find((w) => w.url === "#app/settings").z, "opened behind the others");
	const [mark] = await marks(AGENT);
	assert.equal(mark.kind, "underline");
	assert.equal(mark.text, "84,000 US dollars");
	const missing = await me.call("control.run", { url: instance(AGENT), control: "mark_text", args: { page: 1, text: "words that are not there" } }).catch((e) => e);
	assert.match(missing.message ?? "", /not on page 1/);
	for (const [name, args] of [["info", {}], ["text", { page: 2 }], ["find", { query: "payment" }], ["marks", {}], ["fields", {}], ["go_to", { page: 3 }], ["note", { page: 1, text: "Hello" }], ["write", { page: 1, text: "Approved", x: 300, y: 700 }], ["fill", { field: "client.name", value: "Ada" }], ["turn", { pages: [2], by: 90 }]]) {
		const ran = await me.call("control.run", { url: instance(AGENT), control: name, args });
		assert.equal(ran.ok, true, name);
	}
	const listed = (await me.call("control.run", { url: instance(AGENT), control: "marks", args: {} })).value;
	assert.ok(listed.every((m) => typeof m.page === "number" && typeof m.at === "number"), "marks answers both page numbers");
	await page.goto("about:blank");
});

test("D.13 a control waits for the PDF and its page's words: mark_text first on a PDF with no window, three fresh times", async () => {
	await page.goto(core.address);
	await page.waitForSelector(".z-desktop-name", { timeout: 15_000 });
	for (let i = 1; i <= 3; i++) {
		for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
		const url = `#asset/papers/first-${i}.pdf`;
		assert.equal((await me.call("state.instances", { url: "#app/preview" })).some((x) => x.open === url), false, `first-${i} has never been opened`);
		const answer = await me.call("control.run", { url: instance(url), control: "mark_text", args: { page: 2, text: "84,000 US dollars", kind: "highlight" } });
		assert.equal(answer.ok, true, `first-${i}`);
		const [mark] = await marks(url);
		assert.equal(mark?.text, "84,000 US dollars", `first-${i}: the passage quoted`);
		// the controls that read words answer at once too
		const found = (await me.call("control.run", { url: instance(url), control: "find", args: { query: "Ownership" } })).value;
		assert.ok(found.length >= 1, `first-${i}: find`);
	}
	await page.goto("about:blank");
});

test("D.10 two pages on one PDF hear each other at once, and an agent's mark shows without a reload", async () => {
	const url = "#asset/papers/heard.pdf";
	const other = await page.context().browser().newPage();
	await other.setViewportSize({ width: 1100, height: 800 });
	await openPdf(url);
	await other.goto(`${core.address}/app/preview/?open=${encodeURIComponent(url)}`);
	await other.waitForSelector(".p-sheet .textLayer span", { timeout: 15_000 });
	await page.bringToFront();
	await tool("box");
	await dragOn(1, 260, 400, 340, 460);
	const made = Date.now();
	await other.waitForFunction(() => document.querySelectorAll(".p-sheet")[0].querySelectorAll(".p-marks .p-box").length === 1, null, { timeout: 2000 });
	const took = Date.now() - made;
	assert.ok(took < 300, `the other page showed it in ${took} ms`);
	// an agent's mark, run in one page, shows in the other
	await me.call("control.run", { url: instance(url), control: "note", args: { page: 1, text: "From an agent" } });
	await Promise.all([page, other].map((p) => p.waitForFunction(() => document.querySelectorAll(".p-marks .p-note").length === 1, null, { timeout: 2000 })));
	// another program's write: both pages read the file again
	writeFileSync(join(papers(), "heard.pdf"), readFileSync(join(papers(), "heard-original.pdf")));
	await Promise.all([page, other].map((p) => p.waitForFunction(() => document.querySelectorAll(".p-marks [data-mark]:not([data-mark^='pdf:'])").length === 0, null, { timeout: 15_000 })));
	await other.close();
});

test("3.19 another PDF's pages are added: picked from the library or dropped, chosen ones, before a page; marks stay on their pages", async () => {
	const url = ownCopy("adding");
	await openPdf(url);
	await tool("box");
	await dragOn(1, 260, 400, 340, 460);
	await until(async () => (await marks(url)).length === 1, 3000, "a mark on page 1");
	const markedPage = (await marks(url))[0].page;
	await sideOn("Pages");
	await shows(() => document.querySelectorAll(".p-thumb").length === 3);
	await page.click(".p-add-pdf");
	await page.click(".p-adding .a-item[data-url='#asset/papers/receipt.pdf']");
	await page.waitForSelector(".p-adding-page input");
	await page.selectOption(".p-adding-before", "2");
	await page.click(".p-adding .z-button-primary");
	await until(async () => (await me.call("pdf.open", { url })).pages === 4, 20_000, "four pages");
	assert.equal((await me.call("pdf.versions", { url })).length, 1, "the old file kept as a version first");
	const after = await annotations(join(papers(), url.split("/").pop()));
	assert.equal(after.pages, 4);
	assert.equal((await marks(url))[0].page, markedPage, "the mark stays on its page");
	assert.equal(await page.evaluate((obj) => [...document.querySelectorAll(".p-sheet")].findIndex((s) => Number(s.dataset.obj) === obj) + 1, markedPage), 1, "its page is still the first");
	await shows(() => document.querySelectorAll(".p-thumb").length === 4);
	// a PDF dropped on the small pictures: one chosen page of three, before page 1
	const bytes = readFileSync(join(papers(), "contract.pdf")).toString("base64");
	await page.evaluate((bytes) => {
		const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
		const drop = new DataTransfer();
		drop.items.add(new File([data], "dropped.pdf", { type: "application/pdf" }));
		const target = document.querySelector(".p-thumb");
		target.dispatchEvent(new DragEvent("dragover", { dataTransfer: drop, bubbles: true, cancelable: true }));
		target.dispatchEvent(new DragEvent("drop", { dataTransfer: drop, bubbles: true, cancelable: true }));
	}, bytes);
	await page.waitForSelector(".p-adding-page input");
	const boxes = page.locator(".p-adding-page input");
	assert.equal(await boxes.count(), 3);
	await boxes.nth(1).uncheck();
	await boxes.nth(2).uncheck();
	assert.equal(await page.inputValue(".p-adding-before"), "1", "before the page it was dropped on");
	await page.click(".p-adding .z-button-primary");
	await until(async () => (await me.call("pdf.open", { url })).pages === 5, 20_000, "five pages");
	assert.equal((await marks(url))[0].page, markedPage, "the mark is still on its page");
});

test("3.19 several small pictures are chosen with Shift and Command, then taken out as a PDF, turned or removed together", async () => {
	const url = "#asset/papers/several.pdf";
	await openPdf(url);
	await sideOn("Pages");
	const thumbs = page.locator(".p-thumb");
	await thumbs.nth(0).click();
	await thumbs.nth(2).click({ modifiers: ["Meta"] });
	assert.equal(await page.locator(".p-thumb.p-chosen").count(), 2);
	await page.click(".p-chosen-bar button:has-text('Take out as a PDF')");
	const out = join(papers(), "several, pages 1 and 3.pdf");
	await until(async () => existsSync(out), 5000, "the PDF of the two pages");
	assert.equal((await annotations(out)).pages, 2);
	await page.click(".p-chosen-bar button:has-text('Turn')");
	await written(url, (f) => f.rotations[0] === 90 && f.rotations[2] === 90 && f.rotations[1] === 0, "both turned, the other not");
	// Shift chooses a run
	await thumbs.nth(0).click();
	await thumbs.nth(1).click({ modifiers: ["Shift"] });
	assert.equal(await page.locator(".p-thumb.p-chosen").count(), 2);
	await page.click(".p-chosen-bar button:has-text('Remove')");
	await until(async () => (await me.call("pdf.open", { url })).pages === 1, 8000, "two removed together");
});

test("D.13 a Chinese or Japanese PDF without its own fonts draws, from the character maps built beside the page", async () => {
	await openPdf("#asset/papers/cjk.pdf");
	const words = await page.evaluate(() => document.querySelector(".textLayer").textContent);
	assert.ok(words.includes("中文批注") && words.includes("日本語のテキスト"), `its words: ${words}`);
	await page.waitForFunction(() => document.querySelector(".p-sheet canvas").width > 10);
	const inked = await page.evaluate(() => {
		const canvas = document.querySelector(".p-sheet canvas");
		const g = canvas.getContext("2d");
		const k = canvas.width / 612;
		const { data } = g.getImageData(72 * k, (792 - 730) * k, 200 * k, 40 * k);
		let dark = 0;
		for (let i = 0; i < data.length; i += 4) if (data[i] < 128) dark++;
		return dark;
	});
	assert.ok(inked > 200, `the Chinese words are drawn (${inked} dark pixels)`);
});

test("D.13 a long PDF draws only the pages near the window, however far it is scrolled", async () => {
	await openPdf("#asset/papers/long.pdf");
	assert.equal(await page.locator(".p-sheet").count(), 60);
	await page.evaluate(async () => {
		const s = document.querySelector(".p-pages");
		while (s.scrollTop + s.clientHeight < s.scrollHeight - 2) {
			s.scrollTop += s.clientHeight * 3;
			await new Promise((r) => setTimeout(r, 40));
		}
	});
	await until(async () => (await page.textContent(".p-pageno")) === "page 60 of 60", 5000, "at the end");
	await page.waitForTimeout(400);
	const drawn = await page.evaluate(() => [...document.querySelectorAll(".p-sheet canvas[data-drawn]")].map((c) => Number(c.closest(".p-sheet").dataset.pos)));
	assert.ok(drawn.length >= 1 && drawn.length <= 8, `pages drawn: ${drawn.join(", ")}`);
	assert.ok(drawn.every((n) => n >= 50), `only those near the end: ${drawn.join(", ")}`);
});

/** The page's own numbers of the PDF open in the page, as they stand. */
const objs = () => page.evaluate(() => [...document.querySelectorAll(".p-sheet")].map((s) => Number(s.dataset.obj)));
const ADA = { kind: "agent", id: "ada", name: "Ada", color: "#a347d6" };

test("D.13 pages added from another PDF bring its marks and form values; another reader shows them", async () => {
	const giver = ownCopy("giver");
	await openPdf(giver);
	const [g1, , g3] = await objs();
	await me.call("pdf.change", { url: giver, set: { marks: { gm: { id: "gm", page: g1, kind: "box", color: "#2fb36d", width: 2, box: { x: 100, y: 100, w: 120, h: 60 }, comment: "Ada's box", caller: ADA, time: 7 } }, fields: { "client.name": "Given name" } } });
	const taker = ownCopy("taker");
	await openPdf(taker);
	const mine = await objs();
	await sideOn("Pages");
	await shows(() => document.querySelectorAll(".p-thumb").length === 3);
	await page.click(".p-add-pdf");
	await page.click(`.p-adding .a-item[data-url='${giver}']`);
	await page.waitForSelector(".p-adding-page input");
	await page.selectOption(".p-adding-before", "1");
	await page.click(".p-adding .z-button-primary");
	await until(async () => (await marks(taker)).length === 1, 20_000, "the added page's mark");
	const [mark] = await marks(taker);
	assert.deepEqual([mark.kind, mark.color, mark.comment, mark.caller.name, mark.time], ["box", "#2fb36d", "Ada's box", "Ada", 7], "the same mark");
	assert.notEqual(mark.id, "gm", "under a new id");
	assert.ok(!mine.includes(mark.page) && mark.page !== g1, "on the added page, under this PDF's number for it");
	await shows((page) => document.querySelectorAll(".p-sheet")[0].dataset.obj === String(page), mark.page);
	assert.equal((await me.call("pdf.open", { url: taker })).state.fields?.["client.name"], "Given name", "the form value on an added page comes too");
	void g3;
	await written(taker, (f) => f.annots[0].some((a) => a.subtype === "Square"), "another reader shows it on the added first page");
	assert.equal((await marks(giver)).length, 1, "the PDF they came from keeps its own");
});

test("D.13 pages taken out as a PDF of their own carry their marks: it opens with them, and another reader shows them", async () => {
	const url = ownCopy("out");
	await openPdf(url);
	const [p1, p2, p3] = await objs();
	await me.call("pdf.change", { url, set: { marks: {
		o1: { id: "o1", page: p1, kind: "box", color: "#e5484d", width: 2, box: { x: 80, y: 80, w: 100, h: 50 }, caller: { kind: "person", name: "You" }, time: 1 },
		o2: { id: "o2", page: p2, kind: "oval", color: "#e5484d", width: 2, box: { x: 80, y: 80, w: 100, h: 50 }, caller: { kind: "person", name: "You" }, time: 2 },
		o3: { id: "o3", page: p3, kind: "note", color: "#f5c400", box: { x: 500, y: 60, w: 20, h: 20 }, comment: "Kept", caller: ADA, time: 3 },
	} } });
	await sideOn("Pages");
	await shows(() => document.querySelectorAll(".p-thumb").length === 3);
	await page.locator(".p-thumb").nth(0).click();
	await page.locator(".p-thumb").nth(2).click({ modifiers: ["Meta"] });
	await page.click(".p-chosen-bar button:has-text('Take out as a PDF')");
	const name = `${url.split("/").pop().replace(/\.pdf$/, "")}, pages 1 and 3.pdf`;
	const out = `#asset/papers/${name}`;
	await until(async () => existsSync(join(papers(), name)), 20_000, "the new PDF");
	const state = (await me.call("pdf.open", { url: out })).state;
	assert.deepEqual(Object.keys(state.marks ?? {}).sort(), ["o1", "o3"], "the marks of pages 1 and 3, not 2");
	const read = await annotations(join(papers(), name));
	assert.equal(read.pages, 2);
	assert.ok(read.annots[0].some((a) => a.subtype === "Square") && read.annots[1].some((a) => a.subtype === "Text"), "another reader shows them");
	await openPdf(out);
	await shows(() => document.querySelectorAll(".p-marks [data-mark]:not([data-mark^='pdf:'])").length === 2);
	assert.equal((await marks(url)).length, 3, "the PDF they were taken from keeps its own");
});

test("D.13 Undo takes back a page change alone: the page and its marks come back, an agent's mark made since stays; Redo does it again", async () => {
	const url = ownCopy("undo");
	await openPdf(url);
	const [p1, p2, p3] = await objs();
	await tool("box");
	await dragOn(1, 260, 400, 340, 460);
	await until(async () => (await marks(url)).length === 1, 20_000, "a mark on page 1");
	const [mine] = await marks(url);
	await sideOn("Pages");
	await shows(() => document.querySelectorAll(".p-thumb").length === 3);
	await page.locator(".p-thumb").nth(0).hover();
	await page.locator(".p-thumb").nth(0).locator("[aria-label^='Remove']").click();
	await until(async () => (await me.call("pdf.open", { url })).pages === 2, 20_000, "page 1 removed");
	assert.equal((await marks(url)).length, 0, "its mark went with it");
	// an agent marks another page meanwhile, from elsewhere
	await me.call("pdf.change", { url, set: { marks: { agent1: { id: "agent1", page: p3, kind: "note", color: "#f5c400", box: { x: 500, y: 60, w: 20, h: 20 }, comment: "From Ada", caller: ADA, time: Date.now() } } } });
	await shows(() => document.querySelectorAll(".p-marks .p-note").length === 1);
	await page.locator(".p-pages").click({ position: { x: 5, y: 5 } });
	await page.keyboard.press("Meta+z");
	await until(async () => (await me.call("pdf.open", { url })).pages === 3, 20_000, "the page is back");
	await shows((order) => [...document.querySelectorAll(".p-sheet")].map((s) => Number(s.dataset.obj)).join() === order.join(), [p1, p2, p3]);
	await until(async () => (await marks(url)).length === 2, 20_000, "its mark is back, and the agent's stays");
	const back = await marks(url);
	assert.deepEqual(back.find((m) => m.id === mine.id)?.page, p1, "on its page, under its own number");
	assert.ok(back.some((m) => m.id === "agent1"), "the agent's mark stays");
	assert.equal(await page.textContent(".p-pageno").then((t) => t.endsWith("of 3")), true);
	await page.keyboard.press("Meta+Shift+z");
	await until(async () => (await me.call("pdf.open", { url })).pages === 2, 20_000, "Redo removes it again");
	await until(async () => (await marks(url)).map((m) => m.id).join() === "agent1", 20_000, "with its mark; the agent's stays");
});

test("D.10 a PDF or a markdown file dropped on a canvas is its app there, live, not a link", async () => {
	await me.call("canvas.create", { title: "Dropped files" });
	for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
	await me.call("desktop.show", { canvas: "dropped-files" });
	await page.goto(core.address);
	await page.waitForSelector(".z-desktop-name", { timeout: 20_000 });
	await page.waitForFunction(() => document.querySelector(".z-desktop-name")?.textContent?.includes("Dropped files"), null, { timeout: 20_000 });
	// the canvas has drawn: its stage takes what is dropped
	await page.waitForSelector(".z-desktop-front .z-stage[data-canvas='dropped-files']", { timeout: 20_000 });
	await page.waitForTimeout(500);
	await page.evaluate(([pdf, md]) => {
		const drop = new DataTransfer();
		drop.items.add(new File([Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0))], "dropped.pdf", { type: "application/pdf" }));
		drop.items.add(new File([md], "dropped.md", { type: "text/markdown" }));
		document.querySelector(".z-desktop-front").dispatchEvent(new DragEvent("drop", { dataTransfer: drop, bubbles: true, cancelable: true }));
	}, [Buffer.from(pristine).toString("base64"), "# Dropped\n\nOn the canvas.\n"]);
	let items = [];
	await until(async () => (items = (await me.call("canvas.read", { canvas: "dropped-files" })).children ?? []).length === 2, 10_000, "two items placed");
	assert.deepEqual(items.map((item) => [item.type, item.url.replace(/\?open=.*/, "")]).sort(), [["browser", "#app/documents"], ["browser", "#app/preview"]], "each file is its app, not a link chip");
	// both run on the canvas: Preview draws the PDF's words, Documents the document written as it reads
	let pdf, doc;
	await until(async () => (pdf = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/preview/") && f.url().includes("dropped.pdf"))) !== undefined, 20_000, "Preview on the canvas");
	await until(async () => (doc = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/documents/") && f.url().includes("dropped.md"))) !== undefined, 20_000, "Documents on the canvas");
	await pdf.waitForSelector(".p-sheet .textLayer span", { timeout: 20_000, state: "attached" });
	await doc.waitForSelector(".md-h1:has-text('Dropped')", { timeout: 20_000, state: "attached" });
	// opened on its file, Documents shows it alone, its sidebar folded, and leaves the app's own windows be
	assert.equal(await doc.evaluate(() => document.querySelector(".d-split")?.dataset.side), "folded");
	assert.notEqual((await me.call("state.read", { url: "#app/documents" })).file, "assets/dropped-files/dropped.md");
});

test("D.10 a PDF placed on a canvas hears a change at once, shows a mark made through control.run, and stays sharp as the canvas zooms in (D.13)", async () => {
	{
		const url = ownCopy("placed");
		await me.call("canvas.create", { title: "Preview placed" });
		await me.call("canvas.insert", { canvas: "preview-placed", item: { type: "browser", name: "Placed PDF", url: instance(url), x: 60, y: 60, width: 640, height: 760 } });
		for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
		await me.call("desktop.show", { canvas: "preview-placed" });
		await page.goto(core.address);
		await page.waitForSelector(".z-desktop-name", { timeout: 20_000 });
		// the frame of this PDF's item on the canvas: its address names the file
		const named = encodeURIComponent(url.split("/").pop());
		let frame;
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/preview/") && f.url().includes(named))) !== undefined, 20_000, "the app on the canvas");
		// on the canvas the app may sit outside the camera: its words are there whether or not they show
		await frame.waitForSelector(".p-sheet .textLayer span", { timeout: 20_000, state: "attached" });
		const obj = await frame.evaluate(() => Number(document.querySelector(".p-sheet").dataset.obj));
		const made = Date.now();
		await me.call("pdf.change", { url, set: { marks: { far: { id: "far", page: obj, kind: "box", color: "#e5484d", width: 2, box: { x: 60, y: 60, w: 80, h: 40 }, caller: ADA, time: made } } } });
		await frame.waitForFunction(() => document.querySelectorAll(".p-marks .p-box").length === 1, null, { timeout: 2000, polling: 10 });
		const took = Date.now() - made;
		assert.ok(took < 300, `the canvas showed it in ${took} ms`);
		const ran = await me.call("control.run", { url: instance(url), control: "note", args: { page: 1, text: "From control.run" } });
		assert.equal(ran.ok, true);
		await frame.waitForFunction(() => document.querySelectorAll(".p-marks .p-note").length === 1, null, { timeout: 5000 });
	}
	{
		const url = ownCopy("sharp");
		await me.call("canvas.create", { title: "Preview sharp" });
		await me.call("canvas.insert", { canvas: "preview-sharp", item: { type: "browser", name: "Sharp PDF", url: instance(url), x: 0, y: 0, width: 400, height: 520 } });
		for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
		await me.call("desktop.show", { canvas: "preview-sharp" });
		await page.goto(core.address);
		await page.waitForSelector(".z-desktop-name", { timeout: 20_000 });
		const named = encodeURIComponent(url.split("/").pop());
		let frame;
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/preview/") && f.url().includes(named))) !== undefined, 20_000, "the app on the canvas");
		await frame.waitForSelector(".p-sheet canvas[data-drawn]", { timeout: 20_000, state: "attached" });
		// pixels drawn per CSS pixel of the page, and the scale the app was told
		const density = () => frame.evaluate(() => { const c = document.querySelector(".p-sheet canvas[data-drawn]"); return { pixels: c.width / c.offsetWidth, scale: window.zimmo.view.scale }; });
		const before = await density();
		await page.click(".z-corner button[title='Zoom in']");
		await page.click(".z-corner button[title='Zoom in']");
		await until(async () => (await density()).scale > before.scale * 1.4, 5000, "told it is shown larger");
		let after;
		await until(async () => (after = await density()).pixels > before.pixels * 1.4, 5000, "its pages drawn finer");
		assert.ok(Math.abs(after.pixels / before.pixels - after.scale / before.scale) < 0.08, `drawn ${after.pixels / before.pixels} times finer for a scale ${after.scale / before.scale} times larger`);
		await page.goto("about:blank");
	}
});

test("D.10 Preview and Documents placed on a canvas open what is picked in their lists in place; Preview goes back to its library", async () => {
	{
		const url = ownCopy("in-place");
		await me.call("canvas.create", { title: "Preview in place" });
		await me.call("canvas.insert", { canvas: "preview-in-place", item: { type: "browser", name: "Preview", url: "#app/preview", x: 60, y: 60, width: 640, height: 760 } });
		for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
		await me.call("desktop.show", { canvas: "preview-in-place" });
		await page.goto(core.address);
		await page.waitForSelector(".z-desktop-name", { timeout: 20_000 });
		let frame;
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/preview/") && !f.url().includes("?open="))) !== undefined, 20_000, "the library on the canvas");
		await frame.waitForSelector(`.a-item[data-url="${url}"]`, { timeout: 20_000, state: "attached" });
		await frame.evaluate((u) => document.querySelector(`.a-item[data-url="${u}"]`).click(), url);
		// the item itself becomes Preview on that PDF: no window opens
		await until(async () => (await me.call("canvas.read", { canvas: "preview-in-place" })).children?.[0]?.url === instance(url), 10_000, "the item opened on the PDF");
		assert.equal((await me.call("window.list", {})).length, 0, "no window");
		const named = encodeURIComponent(url.split("/").pop());
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/preview/") && f.url().includes(named))) !== undefined, 20_000, "Preview on the PDF, in place");
		await frame.waitForSelector(".p-sheet .textLayer span", { timeout: 20_000, state: "attached" });
		// Open another PDF, in its More menu, brings the library back where it was
		await frame.evaluate(() => document.querySelector(".p-top button[aria-label='More']").click());
		await frame.evaluate(() => [...document.querySelectorAll("[role=menuitem], .z-menu-item, button")].find((b) => b.textContent.trim() === "Open another PDF").click());
		await until(async () => (await me.call("canvas.read", { canvas: "preview-in-place" })).children?.[0]?.url === "#app/preview", 10_000, "back to the library");
	}
	{
		await me.call("file.write", { url: "assets/in-place/note.md", content: "# Note\n\nIn place.\n" });
		await me.call("canvas.create", { title: "Documents in place" });
		await me.call("canvas.insert", { canvas: "documents-in-place", item: { type: "browser", name: "Documents", url: "#app/documents", x: 60, y: 60, width: 640, height: 560 } });
		for (const w of await me.call("window.list", {})) await me.call("window.close", { window: w.window });
		await me.call("desktop.show", { canvas: "documents-in-place" });
		await page.goto(core.address);
		await page.waitForSelector(".z-desktop-name", { timeout: 20_000 });
		let frame;
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/documents/") && !f.url().includes("?open="))) !== undefined, 20_000, "the list on the canvas");
		await frame.waitForSelector(".a-item:has-text('in-place')", { timeout: 20_000, state: "attached" });
		await frame.evaluate(() => [...document.querySelectorAll(".a-item")].find((b) => b.textContent.includes("in-place")).click());
		await frame.waitForSelector(".a-item:has-text('note.md')", { timeout: 20_000, state: "attached" });
		await frame.evaluate(() => [...document.querySelectorAll(".a-item")].find((b) => b.textContent.includes("note.md")).click());
		await until(async () => (await me.call("canvas.read", { canvas: "documents-in-place" })).children?.[0]?.url === "#app/documents?open=%23asset/in-place/note.md", 10_000, "the item opened on the file");
		assert.equal((await me.call("window.list", {})).length, 0, "no window");
		await until(async () => (frame = page.frames().find((f) => !f.isDetached() && f.url().includes("/app/documents/") && f.url().includes("note.md"))) !== undefined, 20_000, "Documents on the file, in place");
		await frame.waitForSelector(".md-h1:has-text('Note')", { timeout: 20_000, state: "attached" });
		assert.equal(await frame.evaluate(() => document.querySelector(".d-split")?.dataset.side), "open", "the list kept beside it");
		await page.goto("about:blank");
	}
});

test("3.19 a selection of words starts anywhere: in a margin, between lines, above the words; highlighting too", async () => {
	await fresh();
	// fitted to the width, as it opens at first: a zoom left by another check would put the margins out of sight
	await me.call("state.set", { url: instance(CONTRACT), key: "zoom", value: "width" });
	await openPdf(CONTRACT);
	await page.click(".p-tool[data-tool='select']").catch(() => undefined);
	const said = () => page.evaluate(() => document.getSelection().toString().replace(/\s+/g, " ").trim());
	// each page's words are laid once it comes near the window: wait for them before pressing beside them
	const wordsOn = async (pos) => {
		await at(pos, 300, 100);
		await page.waitForFunction((pos) => document.querySelectorAll(".p-sheet")[pos - 1].querySelectorAll(".textLayer span").length > 0, pos, { timeout: 10_000 });
	};
	// from the left margin, level with the first line of words, to the right margin of the second
	await wordsOn(1);
	await dragOn(1, 20, 128, 590, 158);
	assert.equal(await said(), "The studio will design and build a reading app for the client. Who owns the work is set out in section four.");
	// from the blank space between two lines, backwards to the margin above the words: the heading is taken too
	await dragOn(1, 300, 145, 300, 30);
	assert.match(await said(), /^Studio services agreement The studio will design and build/);
	// from the top margin of the second page, above its words: from their start (once its words are laid)
	await wordsOn(2);
	await dragOn(2, 300, 30, 590, 158);
	assert.equal(await said(), "Fees and payment The fee is 84,000 US dollars, paid in four parts. Interest of one percent a month is charged on late invoices.");
	// the highlighter takes words the same way
	await tool("highlight");
	await wordsOn(1);
	await dragOn(1, 20, 158, 590, 158);
	await until(async () => (await marks()).some((m) => m.kind === "highlight"), 4000, "a highlight made from the margin");
	await tool("select");
});

test("D.13 a locked PDF asks for its password once; its marks are written enciphered", async () => {
	const url = `file://${join(outside, "minutes.pdf")}`;
	await openPdf(url, false);
	await page.waitForSelector("input[type=password]");
	await page.fill("input[type=password]", "zimmo");
	await page.keyboard.press("Enter");
	await page.waitForSelector(".p-sheet .textLayer span", { timeout: 15_000 });
	await selectWords("Next meeting");
	await tool("highlight");
	await until(async () => readFileSync(join(outside, "minutes.pdf")).includes("%ZIMMO-MARKS 2 "), 5000, "the sealed line");
	const added = readFileSync(join(outside, "minutes.pdf")).subarray(-2000).toString("latin1");
	assert.ok(!added.includes("Next meeting"), "nothing written in the clear");
	assert.deepEqual((await annotations(join(outside, "minutes.pdf"), "zimmo")).kinds, ["Highlight"], "another reader with the password sees it");
	assert.equal((await me.call("pdf.open", { url })).opened, true, "the core knows its password now");
});

test("D.13 a file that cannot be written keeps its marks beside it, and says so", async () => {
	const url = `file://${join(outside, "rules.pdf")}`;
	const before = readFileSync(join(outside, "rules.pdf"));
	await openPdf(url);
	assert.match(await page.textContent(".p-strip"), /cannot be written/);
	await selectWords("Lights off");
	await tool("highlight");
	await until(async () => (await marks(url)).length === 1, 3000, "kept in the history");
	await new Promise((resolve) => setTimeout(resolve, 600));
	assert.deepEqual(readFileSync(join(outside, "rules.pdf")), before, "the file is as it was");
});

test("D.13 a signed PDF asks before its first page change; keeping the signature changes nothing", async () => {
	const url = "#asset/papers/receipt.pdf";
	await openPdf(url);
	await sideOn("Pages");
	await page.click(".p-add-page");
	await page.waitForSelector(".a-ask:has-text('signature')");
	await page.click(".a-ask .z-button:has-text('Cancel')");
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal((await me.call("pdf.open", { url })).pages, 1, "nothing changed");
	await page.click(".p-add-page");
	await page.click(".a-ask .z-button-danger");
	await until(async () => (await me.call("pdf.open", { url })).pages === 2, 8000, "changed after yes");
});

test("D.12 the page and zoom a PDF was left at are its instance's own: opened again, it is where it was", async () => {
	const url = ownCopy("left");
	await openPdf(url);
	await page.click(".p-zoom");
	await page.click(".z-menu-item:has-text('100%')");
	const third = await at(3, 100, 300);
	await page.mouse.move(third.x, third.y);
	await until(async () => (await me.call("state.read", { url: instance(url) })).page === 3, 20_000, "left at page 3");
	await openPdf(url);
	await until(async () => (await page.textContent(".p-pageno")) === "page 3 of 3", 20_000, "back on page 3").catch(async (e) => { console.log("LEFT", await page.textContent(".p-pageno"), JSON.stringify(await me.call("state.read", { url: instance(url) }))); throw e; });
	assert.equal(await page.textContent(".p-zoom"), "100%");
	const listed = await me.call("state.instances", { url: "#app/preview" });
	assert.ok(listed.some((i) => i.open === url));
});

test("D.13 a file read back is no change, and a copy made elsewhere keeps its marks as marks", async () => {
	await fresh();
	await openPdf(CONTRACT);
	const obj = await page.evaluate(() => Number(document.querySelector(".p-sheet").dataset.obj));
	await me.call("pdf.change", { url: CONTRACT, set: { marks: { c1: { id: "c1", page: obj, kind: "pen", color: "#1f2430", width: 2, points: [[10, 10, 50, 50]] } } } });
	await new Promise((resolve) => setTimeout(resolve, 700));
	const version = (await me.call("pdf.open", { url: CONTRACT })).version;
	assert.equal((await me.call("pdf.open", { url: CONTRACT })).version, version, "read back: no change");
	copyFileSync(join(papers(), "contract.pdf"), join(papers(), "copy.pdf"));
	assert.deepEqual(Object.keys((await me.call("pdf.open", { url: "#asset/papers/copy.pdf" })).state.marks), ["c1"]);
});
