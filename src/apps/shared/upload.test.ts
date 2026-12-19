// A file sent in parts (asset.put): what is sent, what is told of it, and stopping it.

import { expect, test } from "vitest";
import type { Json } from "../../api/gen/api.ts";
import { ASKS_PAST, LARGE_PART, LARGEST, PART, filesToSend, putFile, sizeWords } from "./upload.ts";
import type { Question } from "./panels.ts";

/** A core that keeps the parts it is sent, as the real one does, and the uploads it is told to give up. */
function core() {
	const calls: { name: string; bytes: number; more: boolean; upload: string | undefined }[] = [];
	const stopped: string[] = [];
	const call = async (_: "asset.put", args: Json) => {
		const sent = args as { name: string; base64: string; more?: boolean; upload?: string; stop?: boolean };
		if (sent.stop) return void stopped.push(sent.upload ?? "");
		calls.push({ name: sent.name, bytes: atob(sent.base64).length, more: sent.more === true, upload: sent.upload });
		return sent.more ? { upload: "u1", received: calls.reduce((sum, one) => sum + one.bytes, 0) } : { url: `#asset/launch/${sent.name}` };
	};
	return { call, calls, stopped };
}
const file = (bytes: number) => new File([new Uint8Array(bytes)], "plan.pdf");

test("a small file goes in one call, as it always did", async () => {
	const { call, calls } = core();
	const told: number[] = [];
	expect(await putFile(call, file(1000), "launch", (sent) => told.push(sent))).toBe("#asset/launch/plan.pdf");
	expect(calls).toEqual([{ name: "plan.pdf", bytes: 1000, more: false, upload: undefined }]);
	expect(told).toEqual([0, 1000]);
});

test("a large one goes in parts, in order, each naming the upload the first was answered, and says how far it is after each", async () => {
	const { call, calls } = core();
	const told: [number, number][] = [];
	const size = PART * 2 + 10;
	expect(await putFile(call, file(size), "launch", (sent, whole) => told.push([sent, whole]))).toBe("#asset/launch/plan.pdf");
	expect(calls.map((one) => [one.bytes, one.more, one.upload])).toEqual([[PART, true, undefined], [PART, true, "u1"], [10, false, "u1"]]);
	expect(told).toEqual([[0, size], [PART, size], [PART * 2, size], [size, size]]);
});

test("a file of exactly one part is not said to have more, and an empty one is saved empty", async () => {
	const { call, calls } = core();
	await putFile(call, file(PART), "launch");
	await putFile(call, file(0), "launch");
	expect(calls.map((one) => [one.bytes, one.more])).toEqual([[PART, false], [0, false]]);
});

test("stopped, it sends no more parts, answers nothing, and gives up the parts it sent", async () => {
	const { call, calls, stopped } = core();
	const stop = new AbortController();
	const answer = await putFile(call, file(PART * 4), "launch", (sent) => { if (sent === PART * 2) stop.abort(); }, stop.signal);
	expect(answer).toBeUndefined();
	expect(calls).toHaveLength(2);
	expect(stopped).toEqual(["u1"]);
});

test("a part that fails gives up the parts before it, and the failure is still heard", async () => {
	const { call, calls, stopped } = core();
	const failing = async (name: "asset.put", args: Json) => {
		if (calls.length === 2 && !(args as { stop?: boolean }).stop) throw new Error("the disk is full");
		return call(name, args);
	};
	await expect(putFile(failing, file(PART * 4), "launch")).rejects.toThrow("the disk is full");
	expect(stopped).toEqual(["u1"]);
});

/** A file that says it is as large as that, without holding the bytes. */
const sized = (name: string, size: number) => Object.defineProperty(new File([new Uint8Array(LARGE_PART + 10)], name), "size", { value: size });

test("a file the person was asked about goes in larger parts, and one cut short while it goes says so", async () => {
	const { call, calls, stopped } = core();
	// it says it is past 64 MB and holds one large part and a little: asked for more, it has none
	await expect(putFile(call, sized("film.mov", ASKS_PAST + 1), "launch")).rejects.toThrow("film.mov changed while it was uploading");
	expect(calls.map((one) => one.bytes)).toEqual([LARGE_PART, 10]);
	expect(stopped).toEqual(["u1"]);
});

test("a size is said in the unit that suits it", () => {
	expect([sizeWords(10), sizeWords(640 * 1024), sizeWords(ASKS_PAST), sizeWords(1.25 * 1024 ** 3), sizeWords(LARGEST)]).toEqual(["1 KB", "640 KB", "64 MB", "1.3 GB", "2 GB"]);
});

test("files up to 64 MB are sent without a question", async () => {
	const asked: Question[] = [];
	const files = [sized("a.png", 10), sized("b.mov", ASKS_PAST)];
	expect(await filesToSend(files, async (question) => (asked.push(question), true), () => undefined)).toEqual(files);
	expect(asked).toEqual([]);
});

test("a file over 64 MB is sent only when the person agrees, and the smaller ones either way", async () => {
	const asked: Question[] = [];
	const [small, film] = [sized("a.png", 10), sized("film.mov", 1.5 * 1024 ** 3)];
	const ask = (agreed: boolean) => async (question: Question) => (asked.push(question), agreed);
	expect(await filesToSend([film], ask(true), () => undefined)).toEqual([film]);
	expect(asked[0]).toEqual({ title: "Upload film.mov?", words: "It is 1.5 GB. That takes a while to upload, and as much room in the deck.", action: "Upload" });
	expect(await filesToSend([film], ask(false), () => undefined)).toEqual([]);
	expect(await filesToSend([small, film], ask(false), () => undefined)).toEqual([small]);
	expect(asked[2]!.words).toBe("It is 1.5 GB. That takes a while to upload, and as much room in the deck. The other file is uploaded either way.");
	// several large ones are one question, each named with its size
	const talk = sized("talk.mp4", 100 * 1024 ** 2);
	expect(await filesToSend([small, film, talk], ask(true), () => undefined)).toEqual([small, film, talk]);
	expect([asked[3]!.title, asked[3]!.words]).toEqual(["Upload 2 large files?", "film.mov (1.5 GB), talk.mp4 (100 MB): 1.6 GB in all. That takes a while to upload, and as much room in the deck. The other file is uploaded either way."]);
});

test("a file over 2 GB is not sent, the person is told why, and nothing is asked about it", async () => {
	const refused: string[] = [];
	const asked: Question[] = [];
	const [small, huge, other] = [sized("a.png", 10), sized("disk.img", 3 * 1024 ** 3), sized("b.img", LARGEST + 1)];
	const ask = async (question: Question) => (asked.push(question), true);
	expect(await filesToSend([small, huge], ask, (words) => refused.push(words))).toEqual([small]);
	expect(await filesToSend([huge, other], ask, (words) => refused.push(words))).toEqual([]);
	expect(await filesToSend([sized("just.img", LARGEST)], ask, (words) => refused.push(words))).toHaveLength(1);
	expect(await filesToSend([other], ask, (words) => refused.push(words))).toEqual([]);
	expect(refused).toEqual(["disk.img is 3 GB: the largest file the deck takes is 2 GB", "2 files are larger than 2 GB, the largest the deck takes", "b.img is 2.1 GB: the largest file the deck takes is 2 GB"]);
	expect(asked.map((question) => question.title)).toEqual(["Upload just.img?"]);
});
