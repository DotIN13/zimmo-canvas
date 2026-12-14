import { expect, test } from "vitest";
import { routeOf } from "./echo.ts";

test("an echo assistant reads \"route <task> to <agent>\" from a message's first line (3.21)", () => {
	expect(routeOf("route Fix the typo in the handout to Ada")).toEqual({ task: "Fix the typo in the handout", to: "Ada" });
	expect(routeOf("Route the pricing slide to Bo Lee.\nthanks")).toEqual({ task: "the pricing slide", to: "Bo Lee" });
	expect(routeOf("please route this")).toBeUndefined();
});
