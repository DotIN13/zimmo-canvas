import { expect, test } from "vitest";
import { childOf, crumbsOf, parentOf, pathOf, placeOf } from "./places.ts";

test("a folder is a file:/// URL, written the server's way on any system", () => {
	expect(placeOf("/Users/me/My Notes/")).toBe("file:///Users/me/My%20Notes");
	expect(placeOf("C:\\Users\\me\\Notes")).toBe("file:///C:/Users/me/Notes");
	expect(placeOf("d:/work/")).toBe("file:///d:/work");
	expect(placeOf("C:\\")).toBe("file:///C:/");
	expect(placeOf("file:///Volumes/Media")).toBe("file:///Volumes/Media");
	expect(placeOf("Notes")).toBeNull();
	expect(placeOf("/")).toBeNull();
});

test("a folder's URL gives its path, its parent and the folders it goes through, on any system", () => {
	expect(pathOf("file:///Users/me/My%20Notes")).toBe("/Users/me/My Notes");
	expect(pathOf("file:///C:/Users/me")).toBe("C:/Users/me");
	expect(childOf("file:///Users/me", "a b")).toBe("file:///Users/me/a%20b");
	expect(childOf("file:///", "Users")).toBe("file:///Users");
	expect(childOf("file:///C:/", "Users")).toBe("file:///C:/Users");
	expect(parentOf("file:///Users/me")).toBe("file:///Users");
	expect(parentOf("file:///Users")).toBe("file:///");
	expect(parentOf("file:///")).toBeNull();
	expect(parentOf("file:///C:/Users")).toBe("file:///C:/");
	expect(parentOf("file:///C:/")).toBeNull();
	expect(crumbsOf("file:///Users/me").map((one) => one.name)).toEqual(["/", "Users", "me"]);
	expect(crumbsOf("file:///C:/Users").map((one) => one.name)).toEqual(["C:", "Users"]);
});
