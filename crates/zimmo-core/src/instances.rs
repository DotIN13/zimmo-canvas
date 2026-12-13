//! Instances (spec D.10): an app or a card opened on something. What it is opened on is part of its
//! URL ("#app/preview?open=%23asset/launch/contract.pdf"), so one window per URL per desktop gives
//! one window per file. This file finds which app opens a file (`app.openers`, the `openWith`
//! setting), turns a file's URL into the instance that shows it, and keeps the figures of
//! `rules/instances.json`.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, text};
use crate::urls::{Url, split_open, with_open};
use crate::{Core, settings};
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock};

/// The rules for instances, read once from `rules/instances.json`.
pub static RULES: LazyLock<Value> =
	LazyLock::new(|| serde_json::from_str(include_str!("../../../rules/instances.json")).expect("rules/instances.json is JSON"));

pub fn rule(path: &str) -> u64 {
	RULES.pointer(path).and_then(Value::as_u64).unwrap_or_else(|| panic!("rules/instances.json has no {path}"))
}

/// A card or an app, and what it is opened on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Instance {
	/// The card or app itself: "#app/preview".
	pub holder: Url,
	/// What it is opened on, as a URL: "#asset/launch/contract.pdf", or None for the app itself.
	pub open: Option<String>,
}

impl Instance {
	/// The instance a URL names; "#app/preview/state/page?open=…" names the same one as "#app/preview?open=…".
	pub fn of(written: &str) -> ApiResult<Instance> {
		let holder = crate::canvas::cards::holder(written)?;
		Ok(Instance { holder, open: split_open(written).1 })
	}

	/// Its own URL, as windows, exposures and state events name it.
	pub fn url(&self) -> String {
		with_open(&self.holder.to_string(), self.open.as_deref())
	}
}

/// Whether a URL names a file, which opens in the app set for its kind: an #asset/ or a file:/// one.
pub fn names_file(written: &str) -> bool {
	written.starts_with("file:///") || matches!(Url::parse(written), Url::Asset(_))
}

/// A file's ending, lowered: "pdf".
fn ending(url: &str) -> Option<String> {
	let path = url.split(['?', '#']).rfind(|s| !s.is_empty()).unwrap_or(url);
	let name = path.rsplit('/').next()?;
	name.rsplit_once('.').map(|(_, end)| end.to_lowercase()).filter(|e| !e.is_empty())
}

/// Every app that opens a file like this one, with the kind it calls it.
fn opening(core: &Core, url: &str) -> Vec<(String, String, String)> {
	let Some(end) = ending(url) else { return vec![] };
	crate::apps::all(core)
		.into_iter()
		.filter_map(|app| {
			let name = app["name"].as_str()?.to_string();
			let opens = crate::apps::opens(core, &name);
			let kind = opens
				.iter()
				.find(|o| o["extensions"].as_array().is_some_and(|e| e.iter().any(|x| x.as_str().is_some_and(|x| x.eq_ignore_ascii_case(&end)))))?["kind"]
				.as_str()?
				.to_string();
			Some((format!("#app/{name}"), app["title"].as_str().unwrap_or(&name).to_string(), kind))
		})
		.collect()
}

/// The apps that open a file, the chosen one first: the one Settings names for its kind, else the
/// first that opens it.
pub fn openers(core: &Core, url: &str) -> Vec<Value> {
	let found = opening(core, url);
	let chosen_by_setting = found.first().and_then(|(_, _, kind)| settings::read(core)["openWith"][kind].as_str().map(str::to_string));
	let chosen = chosen_by_setting.filter(|c| found.iter().any(|(app, _, _)| app == c)).or_else(|| found.first().map(|(app, _, _)| app.clone()));
	let mut out: Vec<Value> =
		found.iter().map(|(app, title, kind)| json!({ "app": app, "title": title, "kind": kind, "chosen": Some(app) == chosen.as_ref() })).collect();
	out.sort_by_key(|o| o["chosen"] != true);
	out
}

/// The instance that shows a file: the chosen app opened on it.
pub fn for_file(core: &Core, url: &str) -> ApiResult<String> {
	let chosen = openers(core, url).into_iter().find(|o| o["chosen"] == true);
	match chosen {
		Some(o) => Ok(with_open(o["app"].as_str().unwrap_or_default(), Some(url))),
		None => Err(ApiError::new("no-app", format!("no app opens {url}: no app lists its kind of file in its app.json \"opens\""))),
	}
}

pub fn bind(table: &mut Table) {
	table.now("app.openers", openers_call);
}

fn openers_call(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	Ok(Value::Array(openers(core, text(args, "url"))))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn an_instance_is_its_holder_and_what_it_is_opened_on() {
		let i = Instance::of("#app/preview/state/page?open=%23asset/a.pdf").unwrap();
		assert_eq!((i.holder.to_string(), i.open.as_deref()), ("#app/preview".to_string(), Some("#asset/a.pdf")));
		assert_eq!(i.url(), "#app/preview?open=%23asset/a.pdf");
		assert_eq!(Instance::of("#app/preview").unwrap().url(), "#app/preview");
		assert!(Instance::of("#canvas/plan").is_err());
	}

	#[test]
	fn a_file_is_known_by_its_ending() {
		assert_eq!(ending("#asset/launch/Contract.PDF").as_deref(), Some("pdf"));
		assert_eq!(ending("file:///Users/me/notes.md").as_deref(), Some("md"));
		assert_eq!(ending("file:///Users/me/README"), None);
		assert!(names_file("#asset/a.pdf") && names_file("file:///a.pdf") && !names_file("#app/preview"));
	}

	#[test]
	fn the_rules_are_read() {
		assert_eq!(rule("/keep/daysAfterShown"), 90);
		assert_eq!(rule("/limits/instanceStateBytes"), 65536);
	}
}

#[cfg(test)]
#[path = "instances_tests.rs"]
mod calls_tests;
