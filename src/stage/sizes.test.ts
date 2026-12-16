import { afterEach, expect, test, vi } from "vitest";
import { fitted, smaller } from "./sizes.ts";

afterEach(() => vi.unstubAllGlobals());

test("a picture is made smaller by its longer side, keeping its shape", () => {
	expect(fitted(2880, 1600, 1440)).toEqual({ width: 1440, height: 800 });
	expect(fitted(400, 4000, 1000)).toEqual({ width: 100, height: 1000 });
	expect(fitted(8000, 2, 100)).toEqual({ width: 100, height: 1 });
});

test("one that is no larger is left as it is", async () => {
	expect(fitted(300, 200, 300)).toBeNull();
	const bitmap = { width: 300, height: 200, close: vi.fn() } as unknown as ImageBitmap;
	expect(await smaller(bitmap, 512)).toBe(bitmap);
	expect(bitmap.close).not.toHaveBeenCalled();
});

test("the larger one is let go once the smaller is made, and also when it cannot be", async () => {
	const bitmap = { width: 2000, height: 1000, close: vi.fn() } as unknown as ImageBitmap;
	const made = vi.fn(async (_: ImageBitmap, how: ImageBitmapOptions) => ({ width: how.resizeWidth, height: how.resizeHeight }));
	vi.stubGlobal("createImageBitmap", made);
	expect(await smaller(bitmap, 500)).toEqual({ width: 500, height: 250 });
	expect(bitmap.close).toHaveBeenCalledTimes(1);
	vi.stubGlobal("createImageBitmap", async () => Promise.reject(new Error("No memory")));
	await expect(smaller(bitmap, 500)).rejects.toThrow("No memory");
	expect(bitmap.close).toHaveBeenCalledTimes(2);
});
