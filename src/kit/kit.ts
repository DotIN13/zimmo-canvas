// zimmo/kit (spec D.14): what the built-in apps share, served to every app at /zimmo/kit.js with
// its styles at /zimmo/kit.css, so an app of the deck looks and behaves like ZimmoCanvas's own
// without copying a file. Every app page the core serves has an import map naming it, so
//
//   import { start, h, icon, button, askFirst } from "zimmo/kit";
//
// works from any module of the app, compiled or not. What is exported here is listed in the bridge
// schema with a since; an export that has to change takes a new name, so an old app keeps working.

import { icons as lucide, type IconNode } from "lucide";
import { useAccent } from "../apps/shared/accent.ts";
import { startApp, type Bridge } from "../apps/shared/app.ts";
import { button as kitButton, iconButton as kitIconButton, type ButtonOptions } from "../apps/shared/controls.ts";
import { icon as drawIcon } from "../apps/shared/dom.ts";

export type { Bridge, IconNode };
export { h, fill, append, part, morph, copy } from "../apps/shared/dom.ts";
export { askFirst, askWords, notice, attempt } from "../apps/shared/panels.ts";
export { choice, toggle, fieldRow, keys, ICON } from "../apps/shared/controls.ts";
export { glideList } from "../apps/shared/rows.ts";
export { divider } from "../apps/shared/divider.ts";
export { withMenu } from "../apps/shared/menu.ts";
export { whileAwake } from "../apps/shared/poll.ts";
export { ago, day, moment, clock, shortWhen, dayWhen } from "../apps/shared/time.ts";
export { size, count, cut } from "../apps/shared/values.ts";
export { said, openUrl, fileUrl } from "../apps/shared/app.ts";
export { chooseOnServer } from "../apps/shared/chooser.ts";
export { accentFor } from "../apps/shared/accent.ts";
export { keepSolid } from "../apps/shared/solid.ts";

/** A lucide icon's drawing by its name ("hard-drive", "trash"), as lucide's site names it. */
export function iconNode(name: string): IconNode {
	const pascal = name.replace(/(^|-)([a-z0-9])/g, (_all, _dash, letter: string) => letter.toUpperCase());
	const found = (lucide as Record<string, IconNode>)[pascal];
	if (!found) throw new Error(`zimmo/kit: no lucide icon is called "${name}"`);
	return found;
}
const drawing = (named: string | IconNode): IconNode => (typeof named === "string" ? iconNode(named) : named);

/** An icon as the built-in apps draw it: by its lucide name, or a lucide drawing. */
export function icon(named: string | IconNode, size = 16): SVGSVGElement {
	return drawIcon(drawing(named), size);
}

/** A kit button; `icon` may be a lucide name. */
export function button(label: string, press: (() => void) | null, options: Omit<ButtonOptions, "icon"> & { icon?: string | IconNode } = {}): HTMLButtonElement {
	return kitButton(label, press, { ...options, icon: options.icon === undefined ? undefined : drawing(options.icon) });
}

/** A kit button that is only an icon; `label` is what it does. */
export function iconButton(named: string | IconNode, label: string, press: () => void, options: { danger?: boolean; className?: string } = {}): HTMLButtonElement {
	return kitIconButton(drawing(named), label, press, options);
}

/**
 * Starts an app as a built-in one starts: waits for the bridge /zimmo.js puts on the window, keeps
 * the page's theme in step, and gives it the app's own colour (from its app.json) or the accent
 * the person chose for every app. `name` is the app's folder's name.
 */
export async function start(name: string): Promise<Bridge> {
	const accent = useAccent(name);
	const zimmo = await startApp();
	accent(zimmo);
	return zimmo;
}
