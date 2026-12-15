// One temporary folder for a whole run of the page's tests (vite.config.ts, `globalSetup`): every test
// that asks the system for a temporary folder gets one inside it, and it is deleted when they end.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default function setup() {
	const before = process.env.TMPDIR;
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "zc-tests-")));
	process.env.TMPDIR = folder;
	return () => {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
	};
}
