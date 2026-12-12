//! What cards and apps expose (spec D.6): a title, values computed from their state, and controls
//! with labelled arguments. A card's bridge reports it from the page; the core keeps the newest
//! report of each, so an agent can read it without a page in between.
//!
//! The core also remembers which pages have each card or app running: a control can only run
//! where its code is, so `control.run` asks one of those pages (controls.rs).

use crate::Core;
use crate::api::Caller;
use crate::calls::{Answer, Table, text};
use crate::canvas::cards;
use crate::urls::Url;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Default)]
pub struct Exposures {
	/// By the card's or app's URL: its newest report, and the pages it runs in, newest last.
	reports: Mutex<HashMap<String, (Value, Vec<u64>)>>,
}

impl Exposures {
	pub fn reported(&self, url: &str) -> Option<Value> {
		self.reports.lock().get(url).map(|(report, _)| report.clone())
	}

	/// The page that most lately said it runs this card or app.
	pub fn page_of(&self, url: &str) -> Option<u64> {
		self.reports.lock().get(url).and_then(|(_, pages)| pages.last().copied())
	}

	/// A page went away: what only it was running exposes nothing more.
	pub fn page_gone(&self, core: &Core, page: u64) {
		let mut gone = vec![];
		{
			let mut reports = self.reports.lock();
			for (url, (_, pages)) in reports.iter_mut() {
				pages.retain(|p| *p != page);
				if pages.is_empty() {
					gone.push(url.clone());
				}
			}
			for url in &gone {
				reports.remove(url);
			}
		}
		for url in gone {
			core.emit("exposure.changed", json!({ "url": url, "exposure": {} }), Some(&url));
		}
	}
}

pub fn bind(table: &mut Table) {
	table.now("exposure.read", read);
	table.now("exposure.report", report);
}

fn read(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	// each page exposes under its instance's URL (D.12): an app opened on a file has its own
	let instance = crate::instances::Instance::of(text(args, "url"))?;
	let holder = instance.holder.clone();
	let state = match &instance.open {
		Some(open) => core.cards.with(core, &holder, |o| Ok(o.history.instance_state(open)))?,
		None => core.cards.with(core, &holder, |open| Ok(open.history.state()))?,
	};
	let mut exposure = core.exposures.reported(&instance.url()).unwrap_or_else(|| json!({}));
	exposure["state"] = Value::Object(state);
	if instance.open.is_some() {
		exposure["app"] = Value::Object(core.cards.with(core, &holder, |open| Ok(open.history.state()))?);
	}
	if exposure.get("title").and_then(Value::as_str).is_none() {
		exposure["title"] = json!(match &holder {
			Url::Card { name, .. } => cards::manifest(core, name).get("title").and_then(Value::as_str).unwrap_or(name).to_string(),
			Url::App { name, .. } => crate::apps::title(core, name),
			_ => String::new(),
		});
	}
	Ok(exposure)
}

fn report(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let url = crate::instances::Instance::of(text(args, "url"))?.url();
	// the state is the core's own to say: only what the code adds is kept from the report
	let mut report = json!({});
	for key in ["title", "computed", "controls"] {
		if let Some(value) = args["exposure"].get(key).filter(|v| !v.is_null()) {
			report[key] = value.clone();
		}
	}
	let changed = {
		let mut reports = core.exposures.reports.lock();
		let entry = reports.entry(url.clone()).or_insert_with(|| (Value::Null, vec![]));
		if let Some(page) = caller.page {
			entry.1.retain(|p| *p != page);
			entry.1.push(page);
		}
		let changed = entry.0 != report;
		entry.0 = report.clone();
		changed
	};
	if changed {
		core.emit("exposure.changed", json!({ "url": url, "exposure": report }), Some(&url));
	}
	Ok(Value::Null)
}
