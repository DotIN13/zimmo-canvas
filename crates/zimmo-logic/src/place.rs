//! What each place a canvas opens in may do (spec C.9), read from rules/places.json: the same
//! table the stage's bars read in the page. The bars hide what a place does not allow; a server
//! refuses it whatever a page says, and asks here.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// One row of the table.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
	/// The canvas may be changed here.
	pub edit: bool,
	/// Home is here, and the deck's other canvases are gone into from it.
	pub home: bool,
	/// Canvases are made, renamed and put in the trash here.
	pub make_canvases: bool,
	/// "live" where cards run, "still" where they are pictures and still pages (B.10).
	pub cards: String,
	/// "live", "tile" or "picture".
	pub apps: String,
	pub agents: bool,
	pub share: bool,
	pub fork: bool,
}

#[derive(Deserialize)]
struct Table {
	places: BTreeMap<String, Place>,
}

fn table() -> &'static BTreeMap<String, Place> {
	static TABLE: OnceLock<BTreeMap<String, Place>> = OnceLock::new();
	TABLE.get_or_init(|| {
		serde_json::from_str::<Table>(include_str!("../../../rules/places.json")).expect("rules/places.json reads as the table of places").places
	})
}

/// The row for a place by its name: "machine", "cloud-own", "cloud-look", "cloud-edit".
pub fn place(name: &str) -> Option<&'static Place> {
	table().get(name)
}

/// The names of the places.
pub fn names() -> impl Iterator<Item = &'static str> {
	table().keys().map(String::as_str)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn each_row_reads_as_the_spec_lays_it_out() {
		let machine = place("machine").unwrap();
		assert!(machine.edit && machine.home && machine.make_canvases && machine.agents && machine.share && machine.fork);
		assert_eq!((machine.cards.as_str(), machine.apps.as_str()), ("live", "live"));
		let own = place("cloud-own").unwrap();
		assert!(own.edit && own.home && own.make_canvases && !own.agents);
		assert_eq!((own.cards.as_str(), own.apps.as_str()), ("live", "tile"));
		let look = place("cloud-look").unwrap();
		assert!(!look.edit && !look.make_canvases && look.fork);
		assert_eq!(look.cards, "still");
		let edit = place("cloud-edit").unwrap();
		assert!(edit.edit && !edit.home && !edit.make_canvases && !edit.fork);
		assert!(place("nowhere").is_none());
	}

	#[test]
	fn nothing_on_the_cloud_has_agents_or_runs_an_app() {
		for name in names().filter(|name| *name != "machine") {
			let place = place(name).unwrap();
			assert!(!place.agents, "{name}");
			assert_ne!(place.apps, "live", "{name}");
		}
	}
}
