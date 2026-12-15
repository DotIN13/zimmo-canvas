import { expect, test } from "vitest";
import { h } from "./dom.ts";
import { glideList, keptRows } from "./rows.ts";

const row = (key: string, words = key) => ({ key, shown: words, draw: () => h("button", { class: "a-item", "data-key": key }, words) });
const keysOf = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".a-item")].map((one) => one.dataset.key);

test("a row stays the element it was; one that changed is brought up to date in place, so nothing in it blinks", () => {
	const host = h("div");
	const show = glideList(host);
	show([row("a"), row("b"), row("c")], "a");
	const [a, b] = [...host.querySelectorAll(".a-item")];
	show([row("a"), row("b", "b changed"), row("c")], "b");
	const again = [...host.querySelectorAll(".a-item")];
	expect(again[0]).toBe(a);
	expect(again[1]).toBe(b);
	expect(again[1]!.textContent).toBe("b changed");
	expect(again.map((one) => one.getAttribute("aria-current"))).toEqual(["false", "true", "false"]);
});

test("rows keep the order given, gone ones leave, and one that arrives later rises", () => {
	const host = h("div");
	const show = glideList(host);
	show([row("a"), row("b")]);
	expect(host.querySelector(".a-item.z-rise")).toBeNull();
	show([row("c"), row("b"), row("a")]);
	expect(keysOf(host)).toEqual(["c", "b", "a"]);
	expect(host.querySelector<HTMLElement>(".a-item.z-rise")?.dataset.key).toBe("c");
	show([row("b")]);
	expect(keysOf(host)).toEqual(["b"]);
});

test("the highlight is one element under the rows, there from the start", () => {
	const host = h("div");
	glideList(host)([row("a")], "a");
	expect(host.firstElementChild?.className).toBe("a-glide");
	expect(host.classList.contains("a-glide-list")).toBe(true);
});

test("a list whose rows hold their own controls keeps each the element it was, on the page the whole time, as others come and go", () => {
	const host = h("div", null);
	const told: string[] = [];
	const show = keptRows<{ path: string; access: string }>(host, (one) => one.path, (one) => ({ element: h("p", null, one.path), show: (now) => void told.push(`${now.path} ${now.access}`) }));
	const words = () => [...host.children].map((one) => one.textContent);
	show([{ path: "a", access: "read" }, { path: "b", access: "read" }, { path: "c", access: "read" }]);
	const [, b, c] = [...host.children];
	let left = 0;
	const remove = b!.remove.bind(b);
	b!.remove = () => (left++, remove());
	show([{ path: "b", access: "write" }, { path: "c", access: "read" }, { path: "d", access: "read" }]);
	expect(words()).toEqual(["b", "c", "d"]);
	expect([host.children[0], host.children[1]]).toEqual([b, c]);
	expect(left).toBe(0);
	expect(told).toContain("b write");
	show([{ path: "d", access: "read" }, { path: "b", access: "write" }]);
	expect(words()).toEqual(["d", "b"]);
	show([]);
	expect(words()).toEqual([]);
});
