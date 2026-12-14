// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { h, KEY, part } from "./dom.ts";

test("a kept part brings its elements up to date in place, listeners and all", () => {
	const host = document.createElement("div");
	const pressed: string[] = [];
	const draw = part(host, (shown: { title: string; busy: boolean }) => [
		h("img", { src: "data:image/svg+xml,face", alt: "" }),
		h("h1", null, shown.title),
		h("button", { onclick: () => pressed.push(shown.title) }, "Talk"),
		shown.busy && h("button", { class: "stop" }, "Stop"),
	], { keep: true });
	draw({ title: "Reading", busy: true });
	const [face, title, talk] = [host.querySelector("img"), host.querySelector("h1"), host.querySelector("button")];
	draw({ title: "Writing", busy: false });
	expect(host.querySelector("img")).toBe(face);
	expect(host.querySelector("h1")).toBe(title);
	expect(title!.textContent).toBe("Writing");
	expect(host.querySelector(".stop")).toBeNull();
	talk!.click();
	expect(pressed).toEqual(["Writing"]);
});

test("a part without keep is drawn afresh, for code that holds on to what it drew", () => {
	const host = document.createElement("div");
	const draw = part(host, (shown: { n: number }) => h("p", null, String(shown.n)));
	draw({ n: 1 });
	const first = host.firstChild;
	draw({ n: 2 });
	expect(host.firstChild).not.toBe(first);
});

test("a field being typed in keeps its words when its part is drawn again", () => {
	const host = document.createElement("div");
	document.body.append(host);
	const draw = part(host, (shown: { n: number }) => [h("span", null, String(shown.n)), h("input", { name: "answer", value: "" })], { keep: true });
	draw({ n: 1 });
	const field = host.querySelector("input")!;
	field.focus();
	field.value = "half typed";
	draw({ n: 2 });
	expect(host.querySelector("input")).toBe(field);
	expect(field.value).toBe("half typed");
	host.remove();
});

test("a keyed element is replaced when its key changes and left alone when it does not", () => {
	const host = document.createElement("div");
	const own = (key: string, words: string) => {
		const box = h("div", { [KEY]: key });
		box.attachShadow({ mode: "open" }).textContent = words;
		return box;
	};
	const draw = part(host, (shown: { key: string; words: string; at: number }) => h("section", { "data-at": String(shown.at) }, own(shown.key, shown.words)), { keep: true });
	draw({ key: "a", words: "first", at: 1 });
	const first = host.querySelector(`[${KEY}]`)!;
	draw({ key: "a", words: "first", at: 2 });
	expect(host.querySelector(`[${KEY}]`)).toBe(first);
	expect(host.querySelector("section")!.dataset.at).toBe("2");
	draw({ key: "b", words: "second", at: 3 });
	const second = host.querySelector(`[${KEY}]`)!;
	expect(second).not.toBe(first);
	expect(second.shadowRoot!.textContent).toBe("second");
});
