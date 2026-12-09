// Fills a running core's deck with a small example to look around in: a canvas "Launch plan" with
// a title, a note linked by an arrow to a live pricing card, a drawn flow, and two agents on the
// echo runtime (which needs no account).
//
//   node tools/demo-deck.mjs [port]        the core must be running; 4747 unless a port is given

const port = process.argv[2] ?? "4747";
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
const waiting = new Map();
let calls = 0;
const call = (name, args = {}) =>
	new Promise((resolve, reject) => {
		const id = `demo-${++calls}`;
		waiting.set(id, { resolve, reject });
		ws.send(JSON.stringify({ type: "call", id, name, args }));
	});
ws.onmessage = (message) => {
	if (typeof message.data !== "string") return;
	const said = JSON.parse(message.data);
	const asked = said.type === "answer" ? waiting.get(said.id) : undefined;
	if (!asked) return;
	waiting.delete(said.id);
	said.ok ? asked.resolve(said.value) : asked.reject(new Error(`${said.error.code}: ${said.error.message}`));
};
await new Promise((open, fail) => {
	ws.onopen = open;
	ws.onerror = () => fail(new Error(`No core answers on port ${port}. Start one: cargo run -p zimmod -- --deck <folder> --port ${port}`));
});
ws.send(JSON.stringify({ type: "hello", version: 1, session: `demo-${Date.now()}` }));

const PRICING = `<title>Team earns most at 12 seats</title>
<style>
	.doc { display: flex; flex-direction: column; gap: 14px; height: 100%; box-sizing: border-box; padding: 20px; font: 14px/1.4 var(--z-font); color: var(--z-ink); }
	h1 { margin: 0; font-size: 15px; white-space: nowrap; }
	.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
	.bars { flex: 1; display: flex; align-items: flex-end; justify-content: center; gap: 26px; }
	.col { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 13px; color: var(--z-muted); }
	.bar { width: 56px; border-radius: 6px 6px 0 0; background: var(--z-line); transition: height 0.25s; }
	.bar.on { background: var(--z-accent); }
	button { font: inherit; padding: 4px 9px; border-radius: 8px; border: 1px solid var(--z-line); background: var(--z-paper); color: inherit; cursor: pointer; }
	button.on { background: var(--z-ink); color: var(--z-paper); }
</style>
<div class="doc">
	<div class="row"><h1>Team earns most at 12 seats</h1><span id="plans"></span></div>
	<div class="bars" id="bars"></div>
	<div class="row"><span>Earned a month</span><span><button id="less">−</button> <b id="seats"></b> <button id="more">+</button></span></div>
</div>
<script type="module">
	const PRICES = { Solo: 20, Team: 120, Business: 96 };
	export default function (zimmo) {
		const root = zimmo.root;
		const plan = () => zimmo.state.get("plan") ?? "Team";
		const seats = () => zimmo.state.get("seats") ?? 12;
		const total = (name) => (name === "Solo" ? PRICES.Solo * 12 : PRICES[name] * seats());
		// a change made here is drawn here; on("state") hears changes made elsewhere (another placement, an agent)
		const set = (key, value) => { zimmo.state.set(key, value); draw(); exposure.changed(["total"]); };
		const draw = () => {
			root.getElementById("seats").textContent = seats() + " seats";
			root.getElementById("plans").replaceChildren(...Object.keys(PRICES).map((name) => Object.assign(document.createElement("button"), { textContent: name, className: name === plan() ? "on" : "", onclick: () => set("plan", name) })));
			root.getElementById("bars").replaceChildren(...Object.keys(PRICES).map((name) => {
				const column = document.createElement("div");
				column.className = "col";
				column.innerHTML = "<span>US$" + total(name).toLocaleString() + "</span><div class='bar " + (name === plan() ? "on" : "") + "' style='height:" + Math.min(150, total(name) / 12) + "px'></div><span>" + name + "</span>";
				return column;
			}));
		};
		root.getElementById("less").onclick = () => set("seats", Math.max(1, seats() - 1));
		root.getElementById("more").onclick = () => set("seats", seats() + 1);
		const exposure = zimmo.expose({
			title: "Pricing",
			computed: () => ({ total: total(plan()) }),
			controls: { setPlan: { label: "Set plan", args: { plan: ["Solo", "Team", "Business"] }, run: ({ plan }) => set("plan", plan) } },
		});
		zimmo.on("state", () => { draw(); exposure.changed(["total"]); });
		draw();
	}
</script>
`;

const ink = "#16181d";
const plan = await call("canvas.create", { title: "Launch plan", group: "Launch" });
const canvas = plan.name;
await call("canvas.insert", { canvas, item: { type: "text", name: "Canvas title", content: "Launch plan", x: 112, y: 92, fontFamily: "Inter", fontSize: 34, fontWeight: "700", fill: ink } });
await call("canvas.insert", { canvas, item: { type: "text", name: "Subtitle", content: "Ship the Team tier by March", x: 112, y: 138, fontFamily: "Inter", fontSize: 16, fill: "#666c76" } });
const card = await call("card.create", { title: "Team earns most at 12 seats", name: "pricing", html: PRICING, size: { width: 470, height: 310 } });
await call("canvas.insert", { canvas, item: { type: "card", name: "Pricing card", url: card.url, x: 400, y: 200, width: 470, height: 310 } });
await call("canvas.insert", {
	canvas,
	item: { type: "frame", name: "Sticky note", x: 112, y: 200, width: 200, layout: "vertical", padding: 16, cornerRadius: 4, fill: "#fff2a6", links: [{ href: `#item/${canvas}/pricing-card`, show: "arrow" }], children: [{ type: "text", content: "Do teams of 12 convert better than teams of 8?", textGrowth: "fixed-width", width: "fill_container", fontFamily: "Inter", fontSize: 15, fontWeight: "500", fill: "#3d3606", lineHeight: 1.4 }] },
});
await call("canvas.insert", {
	canvas,
	item: { type: "frame", name: "Checkout flow", x: 400, y: 556, layout: "horizontal", gap: 10, alignItems: "center", children: ["Cart", "Pay", "Seats", "Done"].map((label) => ({ type: "frame", name: label, layout: "horizontal", padding: [10, 18], cornerRadius: 8, fill: "#ffffff", stroke: ink, strokeWidth: 1.5, children: [{ type: "text", content: label, fontFamily: "Inter", fontSize: 14, fontWeight: "500", fill: ink }] })) },
});
await call("agent.create", { name: "Ada", brief: "Pricing and launch pages", runtime: "echo", face: { color: "#17a673" } });
await call("agent.create", { name: "Bo", brief: "Checkout copy", runtime: "echo", face: { color: "#7c5cf5" } });
await call("settings.update", { set: { firstRun: { done: true } } });
await call("desktop.show", { canvas });
console.log(`The example is in the deck: open http://127.0.0.1:${port}`);
ws.close();
