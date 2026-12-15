// @vitest-environment node

import { describe, expect, test } from "vitest";
import { bubblewrapArgs, confinedCommand, keepOf } from "./sandbox.ts";

describe("the sandbox", () => {
	const rules = { deck: "/d/deck", temp: ["/tmp"], home: "/home/me", folders: [{ path: "/home/me/notes", access: "read" as const }, { path: "/home/me/out", access: "write" as const }, { path: "/d/deck/secret", access: "block" as const }, { path: "/d/deck/key.pem", access: "block" as const }] };
	const keep = { state: ["/home/me/.local/share/opencode"], read: ["/home/me/.config/opencode"] };
	const same = (path: string) => path;

	test("OpenCode keeps its state where XDG says, and reads its configuration, program and git's settings", () => {
		const kept = keepOf("/zc/runtimes/opencode/node_modules/.bin/opencode", "/zc/db/opencode.db", { XDG_CACHE_HOME: "/var/cache/me", XDG_DATA_HOME: "relative" }, "/home/me");
		expect(kept.state).toEqual(["/home/me/.local/share/opencode", "/var/cache/me/opencode", "/home/me/.local/state/opencode", "/zc/db"]);
		expect(kept.read).toContain("/home/me/.config/opencode");
		expect(kept.read).toContain("/zc/runtimes/opencode/node_modules/.bin");
		expect(kept.read).toContain("/home/me/.gitconfig");
	});

	test("on Linux bubblewrap hides the home folder, binds back the open folders, and hides blocked paths last", () => {
		const args = bubblewrapArgs(rules, keep, same, (path) => (path.endsWith(".pem") ? "file" : "dir"), "/tmp");
		expect(args.slice(0, 8)).toEqual(["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"]);
		const at = (...seq: string[]) => args.findIndex((_, i) => seq.every((one, j) => args[i + j] === one));
		expect(at("--tmpfs", "/home/me")).toBeGreaterThan(0);
		expect(at("--ro-bind-try", "/home/me/notes", "/home/me/notes")).toBeGreaterThan(at("--tmpfs", "/home/me"));
		expect(at("--ro-bind-try", "/home/me/.config/opencode", "/home/me/.config/opencode")).toBeGreaterThan(0);
		for (const path of ["/d/deck", "/tmp", "/home/me/out", "/home/me/.local/share/opencode"]) expect(at("--bind-try", path, path)).toBeGreaterThan(at("--tmpfs", "/home/me"));
		expect(at("--tmpfs", "/d/deck/secret")).toBeGreaterThan(at("--bind-try", "/d/deck", "/d/deck"));
		expect(at("--ro-bind", "/dev/null", "/d/deck/key.pem")).toBeGreaterThan(at("--bind-try", "/d/deck", "/d/deck"));
		// nothing to hide where a blocked path is not there
		expect(bubblewrapArgs(rules, keep, same, () => null, "/tmp")).not.toContain("/d/deck/secret");
	});

	test("the server's command goes inside sandbox-exec on macOS and bwrap on Linux; nowhere else", () => {
		const mac = confinedCommand(["/bin/opencode", "serve"], rules, keep, "darwin")!;
		expect(mac.slice(0, 2)).toEqual(["/usr/bin/sandbox-exec", "-p"]);
		expect(mac[2]).toContain('(deny file-write*)');
		expect(mac.slice(3)).toEqual(["/bin/opencode", "serve"]);
		const linux = confinedCommand(["/bin/opencode", "serve"], rules, keep, "linux")!;
		expect(linux[0]).toBe("bwrap");
		expect(linux.slice(-3)).toEqual(["--", "/bin/opencode", "serve"]);
		expect(confinedCommand(["x"], rules, keep, "win32")).toBeNull();
	});
});
