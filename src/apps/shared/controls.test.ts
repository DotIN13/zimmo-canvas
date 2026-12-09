import { expect, test } from "vitest";
import { button, choice, fieldRow, keys, keyWords, toggle } from "./controls.ts";

test("keys are written as signs on a Mac and as words elsewhere", () => {
	expect(keyWords("Command K", true)).toBe("⌘K");
	expect(keyWords("Shift Command G", true)).toBe("⇧⌘G");
	expect(keyWords("Escape", true)).toBe("esc");
	expect(keyWords("Command `", true)).toBe("⌘`");
	expect(keyWords("Command K", false)).toBe("Ctrl K");
	expect(keyWords("Shift Command G", false)).toBe("Shift Ctrl G");
	expect(keyWords("E", true)).toBe("E");
});

test("a keystroke hint is one box; its signs are marked so they can be sized with the letters", () => {
	const hint = keys("Command K");
	expect(hint.tagName).toBe("KBD");
	expect(hint.className).toBe("a-kbd");
	expect(hint.textContent === "⌘K" || hint.textContent === "Ctrl K").toBe(true);
});

test("a button is one of two sizes, with its icon sized to match", () => {
	const plain = button("Save", () => undefined);
	const small = button("Stop", () => undefined, { small: true, danger: true });
	expect(plain.className).toBe("z-button");
	expect(small.className).toBe("z-button z-button-small z-button-danger");
	expect(button("Go", null, { primary: true, type: "submit", disabled: true })).toMatchObject({ type: "submit", disabled: true, className: "z-button z-button-primary" });
});

test("a choice marks the chosen one, tells a pick, and can be set from outside", () => {
	const picked: string[] = [];
	const made = choice([{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }], "light", (value) => picked.push(value), "Theme");
	const checked = () => [...made.element.querySelectorAll("button")].map((one) => one.getAttribute("aria-checked"));
	expect(checked()).toEqual(["true", "false"]);
	made.element.querySelectorAll("button")[1]!.click();
	expect(picked).toEqual(["dark"]);
	expect(checked()).toEqual(["false", "true"]);
	made.set(undefined);
	expect(checked()).toEqual(["false", "false"]);
});

test("a switch moves at once when pressed and can be put where the core says it is", () => {
	const heard: boolean[] = [];
	const made = toggle("Sandbox", false, (next) => heard.push(next));
	made.element.click();
	expect(made.element.getAttribute("aria-checked")).toBe("true");
	expect(heard).toEqual([true]);
	made.set(false);
	expect(made.element.getAttribute("aria-checked")).toBe("false");
});

test("a row is a label, its control, and what follows", () => {
	const row = fieldRow("Theme", "Light", "Not built yet");
	expect([...row.children].map((part) => [part.className, part.textContent])).toEqual([
		["a-field-name", "Theme"],
		["a-field-value", "Light"],
		["a-field-extra", "Not built yet"],
	]);
	expect(fieldRow("Name", "Ada").children).toHaveLength(2);
});
