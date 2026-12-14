// A stand-in for `codex login --device-auth` and `codex login status`, for the suite. What it does
// is set by ZIMMO_STAND_IN_LOGIN: "ok" signs in after a moment (an auth.json with a made-up id
// token), "fail" says an error and ends 1, "hang" waits for ever. With ZIMMO_STAND_IN_PID set it
// writes its process id there, so a test can see it was ended.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.CODEX_HOME ?? "";
const [, , command, sub] = process.argv;
if (command === "login" && sub === "status") {
	const yes = existsSync(join(home, "auth.json"));
	process.stdout.write(yes ? "Logged in using ChatGPT\n" : "Not logged in\n");
	process.exit(yes ? 0 : 1);
}
if (process.env.ZIMMO_STAND_IN_PID) writeFileSync(process.env.ZIMMO_STAND_IN_PID, String(process.pid));
const mode = process.env.ZIMMO_STAND_IN_LOGIN ?? "ok";
process.stdout.write("\nWelcome to Codex [v\u001b[90m0.0.0\u001b[0m]\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n");
process.stdout.write("1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n");
// the code comes in a later write, as a real terminal may split it
setTimeout(() => {
	process.stdout.write("2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mABCD-12345\u001b[0m\n\n");
	if (mode === "ok") {
		setTimeout(() => {
			const claims = { email: "ada@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } };
			const token = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
			writeFileSync(join(home, "auth.json"), JSON.stringify({ tokens: { id_token: token, access_token: "x", refresh_token: "y" } }));
			process.stdout.write("Successfully logged in\n");
			process.exit(0);
		}, 200);
	} else if (mode === "fail") {
		setTimeout(() => {
			process.stderr.write("Error logging in with device code: device code expired\n");
			process.exit(1);
		}, 100);
	} else setInterval(() => undefined, 1000);
}, 50);
