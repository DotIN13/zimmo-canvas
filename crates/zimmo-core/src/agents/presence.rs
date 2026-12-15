//! Agent presence (spec E.5): what shows an agent at work on a canvas. The core sends a mark
//! whenever an agent's call changes items there; an agent may also say where it is itself.

use crate::Core;
use crate::agents::{progress, url};
use crate::api::{ApiError, Caller, Who};
use crate::calls::{Answer, Table, text};
use crate::now;
use serde_json::{Value, json};
use std::sync::Arc;
use zimmo_history::pen;

/// How long a mark stays after the last touch.
const LASTS: u64 = 5000;

pub fn bind(table: &mut Table) {
	table.now("presence.set", set);
}

fn status_of(core: &Core, agent: &str) -> String {
	core.agents
		.live
		.lock()
		.get(agent)
		.map(|live| live.line.clone())
		.filter(|line| !line.is_empty())
		.or_else(|| progress::at_hand(core, agent).and_then(|story| story["task"].as_str().map(str::to_string)))
		.unwrap_or_default()
}

/// An agent's call changed items on a canvas: those items, the middle of the last one, and what
/// the agent is doing.
pub fn touched(core: &Core, agent: &str, canvas: &str, items: &[&str], document: &Value) {
	let position = items.last().and_then(|id| pen::find(document, id)).and_then(|item| {
		let (x, y) = (item.get("x")?.as_f64()?, item.get("y")?.as_f64()?);
		let size = |key: &str| item.get(key).and_then(Value::as_f64).unwrap_or(0.0);
		Some(json!({ "x": x + size("width") / 2.0, "y": y + size("height") / 2.0 }))
	});
	core.emit(
		"agent.presence",
		json!({ "agent": url(agent), "canvas": canvas, "items": items, "position": position, "status": status_of(core, agent), "expires": now() + LASTS }),
		None,
	);
}

fn set(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let agent = caller.id.clone().filter(|_| caller.kind == Who::Agent).ok_or_else(|| ApiError::refused("presence.set is an agent's own call"))?;
	let canvas = text(args, "canvas");
	if !core.canvases.exists(core, canvas) {
		return Err(ApiError::not_found(format!("the canvas {canvas}")));
	}
	let status = args.get("status").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| status_of(core, &agent));
	core.emit("agent.presence", json!({ "agent": url(&agent), "canvas": canvas, "items": args.get("items").cloned().unwrap_or_else(|| json!([])), "position": args.get("position"), "status": status, "expires": now() + LASTS }), None);
	Ok(Value::Null)
}
