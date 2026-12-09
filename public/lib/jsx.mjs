// The kit's `h` and `Fragment` for a card's .jsx parts (spec D.3, D.9): JSX that makes real DOM
// elements, so a card can use it with no library. The core adds this import to a .jsx part that
// brings no `h` of its own.
//
//   const row = <li class="row" onClick={pick}>{name}</li>;   // an HTMLLIElement
//   list.append(row);

const SVG = "http://www.w3.org/2000/svg";
const SVG_TAGS = new Set(["svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "text", "tspan", "defs", "use", "clipPath", "linearGradient", "radialGradient", "stop", "mask", "pattern", "marker", "foreignObject", "title"]);

function append(parent, child) {
	if (child === null || child === undefined || child === false || child === true) return;
	if (Array.isArray(child)) for (const one of child) append(parent, one);
	else parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
}

/** An element (or what a function component answers) from JSX. */
export function h(tag, props, ...children) {
	if (typeof tag === "function") return tag({ ...(props ?? {}), children: children.length === 1 ? children[0] : children });
	const element = SVG_TAGS.has(tag) ? document.createElementNS(SVG, tag) : document.createElement(tag);
	for (const [name, value] of Object.entries(props ?? {})) {
		if (value === null || value === undefined || value === false) continue;
		if (name === "ref" && typeof value === "function") value(element);
		else if (name.startsWith("on") && typeof value === "function") element.addEventListener(name.slice(2).toLowerCase(), value);
		else if (name === "style" && typeof value === "object") Object.assign(element.style, value);
		else if (name === "class" || name === "className") element.setAttribute("class", Array.isArray(value) ? value.filter(Boolean).join(" ") : String(value));
		else if (name in element && !(element instanceof SVGElement) && name !== "list" && name !== "form") element[name] = value;
		else element.setAttribute(name, value === true ? "" : String(value));
	}
	append(element, children);
	return element;
}

/** Several elements with no parent of their own. */
export function Fragment(props) {
	const fragment = document.createDocumentFragment();
	append(fragment, props?.children);
	return fragment;
}
