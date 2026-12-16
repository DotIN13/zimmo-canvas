import { describe, expect, it } from "vitest";
import type { Bridge } from "../shared/app.ts";
import { addAccount } from "./add-account.ts";

describe("closing the wizard while a sign-in starts", () => {
	it("stops the sign-in once its start has answered, not before", async () => {
		const calls: string[] = [];
		let answerStart!: (value: unknown) => void;
		const zimmo = {
			call: (name: string, args: { action?: string }) => {
				calls.push(args.action ? `${name} ${args.action}` : name);
				if (name === "runtime.list") return Promise.resolve([]);
				if (args.action === "start") return new Promise((resolve) => (answerStart = resolve));
				return Promise.resolve({});
			},
		} as unknown as Bridge;
		const closed = addAccount(zimmo);
		// Claude subscription is chosen first: Continue starts its sign-in
		const continueButton = [...document.querySelectorAll<HTMLButtonElement>(".s-wiz-foot button")].find((one) => one.textContent === "Continue")!;
		continueButton.click();
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		expect(await closed).toBe(false);
		await Promise.resolve();
		expect(calls).not.toContain("account.signin cancel");
		answerStart({ phase: "link", url: "https://claude.test/login" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls.filter((one) => one === "account.signin cancel")).toHaveLength(1);
		expect(document.querySelector(".s-wiz")).toBeNull();
	});
});
