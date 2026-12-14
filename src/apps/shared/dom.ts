// Making page elements in plain TypeScript: one function for an element with its attributes,
// listeners and children, an icon from the lucide set, and a part of the page that is drawn again
// only when what it shows has changed.

import type { IconNode } from "lucide";

export type Child = Node | string | number | null | undefined | false | Child[];
type Listener = (event: never) => void;
/** Attributes by name; `class` is the class list, `on…` adds a listener, true and false set or leave out a bare attribute. */
export type Props = Record<string, string | number | boolean | null | undefined | Listener>;

/** The listeners h() gave each element, by event name, so a part drawn again can move them to the element it keeps. */
const LISTENERS = new WeakMap<Element, Map<string, EventListener>>();

/** Properties that must be set on the element itself: as attributes they only say how it starts. */
const AS_PROPERTY = new Set(["value", "checked", "disabled", "selected", "readOnly", "hidden", "open", "indeterminate"]);

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(props ?? {})) {
		if (value === null || value === undefined) continue;
		if (typeof value === "function") {
			const type = name.slice(2).toLowerCase();
			element.addEventListener(type, value as EventListener);
			if (!LISTENERS.has(element)) LISTENERS.set(element, new Map());
			LISTENERS.get(element)!.set(type, value as EventListener);
		}
		else if (name === "class") element.className = String(value);
		else if (AS_PROPERTY.has(name)) (element as unknown as Record<string, unknown>)[name] = value;
		else if (value === true) element.setAttribute(name, "");
		else if (value !== false) element.setAttribute(name, String(value));
	}
	append(element, children);
	return element;
}

export function append(parent: Node, children: Child): void {
	if (Array.isArray(children)) for (const child of children) append(parent, child);
	else if (children instanceof Node) parent.appendChild(children);
	else if (children !== null && children !== undefined && children !== false) parent.appendChild(document.createTextNode(String(children)));
}

/** Puts new children in an element in place of what it held. */
export function fill(parent: Element, ...children: Child[]): void {
	parent.replaceChildren();
	append(parent, children);
}

const SVG = "http://www.w3.org/2000/svg";

/** An icon as the lucide set draws it: 24 units, strokes 2 units wide, round ends. */
export function icon(drawing: IconNode, size = 16): SVGSVGElement {
	const svg = document.createElementNS(SVG, "svg");
	const attributes: Record<string, string> = { class: "z-icon", width: String(size), height: String(size), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
	for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value);
	for (const [tag, shape] of drawing) {
		const part = document.createElementNS(SVG, tag);
		for (const [name, value] of Object.entries(shape)) part.setAttribute(name, String(value));
		svg.appendChild(part);
	}
	return svg;
}

/**
 * A part of the page that is drawn again only when what it shows differs from what it showed, so
 * an app that reads the core every second leaves the page alone while nothing changes: no field
 * loses its focus and nothing flickers. What it shows rises into place the first time only.
 */
export function part<T>(host: HTMLElement, draw: (shown: T) => Child, options: { keep?: boolean } = {}): (shown: T) => void {
	let last: string | undefined;
	return (shown) => {
		const key = JSON.stringify(shown);
		if (key === last) return;
		if (last === undefined) host.classList.add("z-rise");
		last = key;
		// with keep, the elements already there are brought up to date in place (morph); without it the
		// part is drawn afresh, for code that holds on to the elements it draws and writes to them later
		if (options.keep && host.childNodes.length > 0) morph(host, draw(shown));
		else fill(host, draw(shown));
	};
}

/**
 * Makes an element's children what newly drawn ones say, keeping every element that stays the same
 * kind in the same place: its words, attributes and listeners are brought up to date, and only what
 * differs in kind is replaced. So a part drawn again does not flicker: a picture is not decoded
 * again, a spinning icon does not start over, a button under the pointer stays under it, and a
 * field being typed in keeps its words.
 */
export function morph(parent: Element, ...children: Child[]): void {
	const fresh = document.createDocumentFragment();
	append(fresh, children);
	patchChildren(parent, fresh);
}

/** Brings one element up to date with a newly drawn one in place, as morph does for children; answers the element now on the page (the new one when the two differ in kind). */
export function morphElement(kept: Element, made: Element): Element {
	if (!sameKind(kept, made)) {
		kept.replaceWith(made);
		return made;
	}
	patchNode(kept, made);
	return kept;
}

function patchChildren(old: Node, fresh: Node): void {
	const news = Array.from(fresh.childNodes);
	let at = 0;
	for (; at < news.length; at++) {
		const before = old.childNodes[at];
		const after = news[at]!;
		if (!before) old.appendChild(after);
		else if (!sameKind(before, after)) old.replaceChild(after, before);
		else patchNode(before, after);
	}
	while (old.childNodes.length > at) old.lastChild!.remove();
}

function sameKind(before: Node, after: Node): boolean {
	if (before.nodeType !== after.nodeType) return false;
	if (before.nodeType !== Node.ELEMENT_NODE) return true;
	return (
		(before as Element).tagName === (after as Element).tagName &&
		(before as Element).namespaceURI === (after as Element).namespaceURI &&
		(before as Element).getAttribute(KEY) === (after as Element).getAttribute(KEY)
	);
}

/**
 * An element that owns what is in it (a shadow root, a picture that loads later) carries this key,
 * made from what it shows: drawn again with another key it is replaced, with the same key it is left
 * as it is, since patching would leave its own contents behind.
 */
export const KEY = "data-owns";

function patchNode(before: Node, after: Node): void {
	if (before.nodeType !== Node.ELEMENT_NODE) {
		if (before.nodeValue !== after.nodeValue) before.nodeValue = after.nodeValue;
		return;
	}
	const [kept, made] = [before as Element, after as Element];
	if (made.hasAttribute(KEY)) return;
	for (const { name } of Array.from(kept.attributes)) if (!made.hasAttribute(name)) kept.removeAttribute(name);
	for (const { name, value } of Array.from(made.attributes)) if (kept.getAttribute(name) !== value) kept.setAttribute(name, value);
	// what the person is typing stays theirs; every other property follows the drawing
	const typing = kept === document.activeElement;
	for (const name of AS_PROPERTY) {
		if (typing && name === "value") continue;
		const value = (made as unknown as Record<string, unknown>)[name];
		if (value !== undefined && (kept as unknown as Record<string, unknown>)[name] !== value) (kept as unknown as Record<string, unknown>)[name] = value;
	}
	const [had, has] = [LISTENERS.get(kept), LISTENERS.get(made)];
	for (const [type, listener] of had ?? []) kept.removeEventListener(type, listener);
	for (const [type, listener] of has ?? []) kept.addEventListener(type, listener);
	if (has) LISTENERS.set(kept, has);
	else LISTENERS.delete(kept);
	patchChildren(kept, made);
}

/** Copies words to the clipboard; false when the browser would not. */
export async function copy(words: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(words);
		return true;
	} catch {
		// A page without the clipboard's leave: the old way, through a field that is selected and copied.
		const field = h("textarea", { style: "position:fixed;opacity:0", value: words });
		document.body.append(field);
		field.select();
		const done = document.execCommand("copy");
		field.remove();
		return done;
	}
}
