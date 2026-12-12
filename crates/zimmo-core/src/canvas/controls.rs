//! Running a control a card or app exposes (spec D.6). The control's code lives in a page, so the
//! core asks a page that has the card or app running, and answers when that page does.

use crate::Core;
use crate::api::{ApiError, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::urls::{Part, Url};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::oneshot;

/// How long a control may run before the core stops waiting for it.
const LONGEST: Duration = Duration::from_secs(600);

/// How long a window opened for a control has to start its page and say what it exposes.
const OPENS_WITHIN: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct Controls {
	/// The controls a page has been asked to run, by request: who waits for each, and which
	/// control of what it is, to say how far it has got.
	waiting: Mutex<HashMap<String, (oneshot::Sender<Answer>, String, String)>>,
}

pub fn bind(table: &mut Table) {
	table.waits("control.run", run);
	table.now("control.done", done);
	table.now("control.report", report);
}

async fn run(core: Arc<Core>, args: Value, caller: Caller) -> Answer {
	let written = text(&args, "url");
	let instance = crate::instances::Instance::of(written)?;
	let url = instance.url();
	// the control is an argument, or the URL's own end: "#app/notes/control/addNote"
	let control = match (maybe(&args, "control"), Url::parse(written)) {
		(Some(control), _) => control.to_string(),
		(None, Url::Card { part: Some(Part::Control(name)), .. } | Url::App { part: Some(Part::Control(name)), .. }) => name,
		_ => return Err(ApiError::bad_args("which control to run")),
	};
	// an app opened on something with no page yet gets a window behind the others first (D.13); one whose
	// page is still opening (it has said its title, not yet its controls) is waited for the same way
	let exposes = |core: &Core| core.exposures.reported(&url).and_then(|e| e["controls"].get(&control).cloned()).is_some();
	if instance.open.is_some() && !exposes(&core) {
		if core.exposures.page_of(&url).is_none() {
			core.call("window.open", json!({ "url": url, "behind": true }), Caller::core()).await?;
		}
		let until = tokio::time::Instant::now() + OPENS_WITHIN;
		while tokio::time::Instant::now() < until && !exposes(&core) {
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
	}
	let exposed = core.exposures.reported(&url);
	let Some(page) = core.exposures.page_of(&url) else {
		return Err(ApiError::new("not-open", format!("{url} is not running in any page, so its controls cannot run: open it first with window.open")));
	};
	if exposed.as_ref().and_then(|e| e["controls"].get(&control)).is_none() {
		let known: Vec<String> = exposed.as_ref().and_then(|e| e["controls"].as_object()).map(|c| c.keys().cloned().collect()).unwrap_or_default();
		return Err(ApiError::not_found(format!(
			"the control {control} of {url} (it exposes: {})",
			if known.is_empty() { "none".to_string() } else { known.join(", ") }
		)));
	}
	let request = crate::new_id(12);
	let (answer, waiting) = oneshot::channel();
	core.controls.waiting.lock().insert(request.clone(), (answer, url.clone(), control.clone()));
	core.emit(
		"control.request",
		json!({ "request": request, "url": url, "control": control, "args": args.get("args").cloned().unwrap_or_else(|| json!({})), "page": page, "caller": caller.to_json() }),
		Some(&url),
	);
	let answered = tokio::time::timeout(LONGEST, waiting).await;
	core.controls.waiting.lock().remove(&request);
	match answered {
		Ok(Ok(answer)) => answer,
		Ok(Err(_)) => Err(ApiError::new("control-failed", format!("the page running {url} went away before {control} answered"))),
		Err(_) => Err(ApiError::new("control-failed", format!("{control} of {url} did not answer in ten minutes"))),
	}
}

fn done(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let Some((waiting, ..)) = core.controls.waiting.lock().remove(text(args, "request")) else {
		// answered already, or given up on: nothing waits
		return Ok(Value::Null);
	};
	let answer = match args["ok"].as_bool() {
		Some(true) => Ok(json!({ "ok": true, "value": args.get("value").cloned().unwrap_or(Value::Null) })),
		_ => Err(ApiError::new("control-failed", maybe(args, "error").unwrap_or("the control failed").to_string())),
	};
	let _ = waiting.send(answer);
	Ok(Value::Null)
}

/// A running control says how far it has got (D.6): everyone watching hears it.
fn report(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let running = core.controls.waiting.lock().get(text(args, "request")).map(|(_, url, control)| (url.clone(), control.clone()));
	if let Some((url, control)) = running {
		core.emit(
			"control.progress",
			json!({ "url": url, "control": control, "fraction": args["fraction"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0), "message": maybe(args, "message") }),
			Some(&url),
		);
	}
	Ok(Value::Null)
}
