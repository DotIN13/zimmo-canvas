// A video and a sound in a card load and play (spec D.3), in this machine's Chrome. A card is parsed in
// a template, where Chrome refuses to load media and never tries again by itself.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, openPage, startCore, until } from "./lib.mjs";

/** Two seconds of one colour, 16 by 16. */
const FILM = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALcEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggLG7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDFXQYxMYXZmNjMuMS4xMDFEiYhAn0AAAAAAABZUrmvXrgEAAAAAAABO14EBc8WI1I524OC29UacgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgRC6gRCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAxc3PVY8CLY8WI1I524OC29UZnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAxIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnVBD+eBAKO7gQAAgLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9+wD++2iX/z0zXmD/Jz/9uR/tyP9uR/+2wgCjlYEAyACxAQABEBAAGAAYWC/0AAgAAKOVgQGQALEBAAEQEAAYABhYL/QACAAAo5WBAlgAsQEAARAQABgAGFgv9AAIAACjlYEDIACxAQABEBAAGAAYWC/0AAgAAKOVgQPoALEBAAEQEAAYABhYL/QACAAAo5WBBLAAsQEAARAQABgAGFgv9AAIAACjlYEFeACxAQABEBAUYABhYL/QACAAAKOVgQZAALEBAAEQEAAYABhYL/QACAAAo5WBBwgAsQEAARAQABgAGFgv9AAIAAAcU7trkbuPs4EAt4r3gQHxggGx8IED", "base64");

/** Two seconds of silence: 8000 samples a second, one byte each. */
function silence() {
	const samples = 16_000;
	const head = Buffer.alloc(44);
	head.write("RIFF", 0);
	head.writeUInt32LE(36 + samples, 4);
	head.write("WAVEfmt ", 8);
	head.writeUInt32LE(16, 16);
	head.writeUInt16LE(1, 20);
	head.writeUInt16LE(1, 22);
	head.writeUInt32LE(8000, 24);
	head.writeUInt32LE(8000, 28);
	head.writeUInt16LE(1, 32);
	head.writeUInt16LE(8, 34);
	head.write("data", 36);
	head.writeUInt32LE(samples, 40);
	return Buffer.concat([head, Buffer.alloc(samples, 128)]);
}

const CARD = `<title>Film</title>
<video id="film" src="#asset/media/film.webm" muted controls preload="metadata"></video>
<audio id="sound" src="#asset/media/sound.wav" controls preload="metadata"></audio>
<script type="module">export default function () {}</script>`;

let core;
let me;
let web;

before(async () => {
	core = await startCore();
	mkdirSync(join(core.deck, "assets", "media"), { recursive: true });
	writeFileSync(join(core.deck, "assets", "media", "film.webm"), FILM);
	writeFileSync(join(core.deck, "assets", "media", "sound.wav"), silence());
	me = await connect(core.port);
	await me.call("settings.update", { set: { firstRun: { done: true } } });
	await me.call("canvas.create", { title: "Board" });
	await me.call("card.create", { title: "Film", name: "film", html: CARD, size: { width: 400, height: 400 } });
	await me.call("canvas.insert", { canvas: "board", item: { type: "card", id: "film", url: "#card/film", x: 0, y: 0, width: 400, height: 400 } });
	web = await openPage(core.address);
	await me.call("desktop.show", { canvas: "board" });
});
after(async () => {
	await web?.close();
	me?.close();
	await core?.stop();
});

for (const id of ["film", "sound"]) {
	test(`the ${id === "film" ? "video" : "sound"} of a card knows its length and plays`, async () => {
		const media = web.page.locator(`.zimmo-host[data-item='film'] #${id}`);
		await media.waitFor({ state: "attached", timeout: 15_000 });
		await until(() => media.evaluate((element) => element.readyState >= 1), 5000, `the ${id} loaded`);
		assert.equal(Math.round(await media.evaluate((element) => element.duration)), 2);
		await media.evaluate((element) => { element.muted = true; return element.play(); });
		await until(() => media.evaluate((element) => element.currentTime > 0.2), 5000, `the ${id} playing`);
	});
}
