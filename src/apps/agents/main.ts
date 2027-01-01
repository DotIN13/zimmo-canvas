// The Agents app's page: opened on an agent it is the chat with that agent (spec 3.5), else the
// list of agents with a page for each (3.10).

import "../../look/tokens.css";
import "../../look/kit.css";
import "../shared/shared.css";
import "../../kit/agents/agents.css";
import "./agents.css";

import { useAccent } from "../shared/accent.ts";
import { startApp } from "../shared/app.ts";

const accent = useAccent("agents");
const zimmo = await startApp();
accent(zimmo);
const root = document.getElementById("app")!;
const agent = /^#agent\/([^/?]+)$/.exec(zimmo.instance.open ?? "")?.[1];
if (agent) await (await import("./chat-window.ts")).chatWindow(zimmo, root, agent);
else (await import("./list-page.ts")).listPage(zimmo, root);
