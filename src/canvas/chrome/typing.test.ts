import { afterEach, expect, test } from "vitest";
import { typing } from "./typing.ts";

afterEach(() => document.body.replaceChildren());

test("a field with the keyboard is typing; a button is not", () => {
	const field = document.createElement("input");
	const press = document.createElement("button");
	document.body.append(field, press);
	field.focus();
	expect(typing()).toBe(true);
	press.focus();
	expect(typing()).toBe(false);
});

test("an app's frame pressed last is not typing unless a field inside it has the keyboard", () => {
	// a frame's document as the page sees it: happy-dom gives a frame no document of its own
	const page = (inside: { tagName: string }) => ({ activeElement: { tagName: "IFRAME", contentDocument: { activeElement: inside } } }) as unknown as Document;
	expect(typing(page({ tagName: "BUTTON" }))).toBe(false);
	expect(typing(page({ tagName: "TEXTAREA" }))).toBe(true);
	// a frame that cannot be looked into counts as typing
	expect(typing({ activeElement: { tagName: "IFRAME", contentDocument: null } } as unknown as Document)).toBe(true);
});
