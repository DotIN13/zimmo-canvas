// Which agents' chats are open on the canvas in front, for the layer of faces (spec 3.6). A chat
// is a window of this app opened on its agent (3.5, src/canvas/core/chats.ts): the page opens and
// draws it, and this only follows the windows, so that a face knows whether its chat is there.

import type { Bridge } from "../../bridge/face.ts";
import { instanceOpen } from "../../bridge/bridge.ts";
import { idOf, urlOf, type ChatTab } from "../../kit/agents/index.ts";
import { openUrl } from "../shared/app.ts";
import { attempt } from "../shared/panels.ts";
import { overlap, type Box } from "./panel.ts";

interface Listed extends Box {
	window: string;
	url: string;
	z: number;
	mode: string;
}

export interface OpenChats {
	open(id: string, how?: { tab?: ChatTab }): void;
	/** Closes the chat in front. */
	closeFront(): void;
	/** The agent whose chat is the window in front, when it is one. */
	front(): string | null;
	/** The agent spoken to last. */
	last(): string | null;
	/** The agents whose chats are on the screen. */
	showing(): string[];
	/** True when a chat lies over any of a box. */
	covers(box: Box): boolean;
	/** Reads them again: the canvas in front may be another. */
	read(): void;
}

export function openChats(zimmo: Bridge, changed: () => void): OpenChats {
	let windows: Listed[] = [];
	let last: string | null = null;
	let turn = 0;
	const agentIn = (one: Listed | undefined): string | null => {
		const open = one?.url.startsWith(`${zimmo.self}?`) ? instanceOpen(one.url) : null;
		return open?.startsWith("#agent/") ? idOf(open) : null;
	};
	const chats = () => windows.filter((one) => agentIn(one));
	const read = () => {
		const mine = ++turn;
		void zimmo.call("window.list", {}).then((list) => {
			if (mine !== turn) return;
			const now = (list as unknown as Listed[]).filter((one) => one.mode !== "minimized").sort((a, b) => a.z - b.z);
			const same = JSON.stringify(now) === JSON.stringify(windows);
			windows = now;
			if (!same) changed();
		}).catch(() => undefined);
	};
	const heard = (composer: { agent?: string | null } | undefined) => {
		const now = composer?.agent ? idOf(composer.agent) : null;
		if (now === last) return;
		last = now;
		changed();
	};
	zimmo.hear(["window.changed"], read);
	zimmo.hear(["workspace.changed"], (_name, data) => heard((data as { workspace?: { composer?: { agent?: string | null } } }).workspace?.composer));
	void zimmo.call("workspace.read", {}).then((workspace) => heard((workspace as { composer?: { agent?: string | null } }).composer)).catch(() => undefined);
	read();
	return {
		open: (id, how = {}) => void attempt(openUrl(zimmo, `${urlOf(id)}${how.tab ? `?tab=${how.tab}` : ""}`)),
		closeFront() {
			const top = windows.at(-1);
			if (top && agentIn(top)) void attempt(zimmo.call("window.close", { window: top.window }));
		},
		front: () => agentIn(windows.at(-1)),
		last: () => last,
		showing: () => chats().map((one) => agentIn(one)!),
		covers: (box) => chats().some((one) => overlap(one, box)),
		read,
	};
}
