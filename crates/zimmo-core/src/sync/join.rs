//! A machine that joins brings its deck with it (spec B.7).
//!
//! An account has one deck. A machine signed in to it may already hold canvases, cards and files
//! of its own, made before; joining merges the two decks, and nothing made on either side is lost:
//!
//! ```text
//! what only this machine holds        is pushed like anything made here
//! what only the account's deck holds  arrives like anything made elsewhere
//! a canvas made apart, the same name  both: the account's keeps the name, this machine's goes by
//!                                     the next free name, titled "… (from <this machine>)"
//! a card made apart, the same name    both, the same way; the canvases this machine brought show
//!                                     theirs still, under its new name
//! an empty canvas of a taken name     to the trash, and nobody is told
//! Home                                the account's; each canvas this machine brought gets a tile,
//!                                     in a group named as the one it stood in here
//! ```
//!
//! "Made apart" is found by the line (`line.rs`, `take`): the first time the cloud's copy of a
//! name reaches a machine that the cloud has confirmed nothing of under that name, and the two
//! share no beginning. This file is what is done about it.
//!
//! What this machine brought is never listed: it is every canvas and card the ledger does not
//! know, since the cloud has confirmed nothing of those. What the join has done so far is kept in
//! `state.json` as `joining`, so a join cut short by a restart or a lost line ends the same way.

use super::histories;
use crate::Core;
use crate::api::{ApiResult, Caller};
use crate::canvas::canvases::{HOME, place_tile};
use crate::canvas::cards::card_url;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use zimmo_sync::name::{kind_of, rest_of};

/// One thing kept under a new name beside the account's.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Beside {
	/// "canvas" or "card".
	pub kind: String,
	pub was: String,
	pub now: String,
	/// What it is called now, for the person.
	pub title: String,
	/// What it was called before, which is what the person knows the account's one by too.
	pub before: String,
}

/// What a join has done so far.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Joining {
	/// The account's deck already held something when this machine joined: two decks were merged.
	pub met: bool,
	/// Begun after the join was settled, by two machines making the same name while apart.
	pub late: bool,
	pub beside: Vec<Beside>,
	/// Where each canvas's tile stood on this machine's Home, by its group's name, noted when
	/// that Home gave way to the account's.
	pub stood: BTreeMap<String, String>,
}

impl Joining {
	pub(crate) fn to_json(&self) -> Value {
		let beside: Vec<Value> =
			self.beside.iter().map(|one| json!({ "kind": one.kind, "was": one.was, "now": one.now, "title": one.title, "before": one.before })).collect();
		json!({ "met": self.met, "late": self.late, "beside": beside, "stood": self.stood })
	}

	pub(crate) fn from_json(kept: &Value) -> Option<Joining> {
		let kept = kept.as_object()?;
		let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
		let beside = kept.get("beside").and_then(Value::as_array).into_iter().flatten();
		let stood = kept.get("stood").and_then(Value::as_object).into_iter().flatten();
		Some(Joining {
			met: kept.get("met").and_then(Value::as_bool).unwrap_or(false),
			late: kept.get("late").and_then(Value::as_bool).unwrap_or(false),
			beside: beside
				.map(|one| Beside {
					kind: text(one, "kind"),
					was: text(one, "was"),
					now: text(one, "now"),
					title: text(one, "title"),
					before: text(one, "before"),
				})
				.collect(),
			stood: stood.filter_map(|(canvas, group)| Some((canvas.clone(), group.as_str()?.to_string()))).collect(),
		})
	}
}

/// The cloud welcomed this machine to a deck it was never in: a join begins. One already under
/// way (the line was lost, or the core restarted) goes on from where it was.
pub(crate) fn begin(core: &Core) {
	{
		let mut joining = core.sync.joining.lock();
		if joining.is_some() {
			return;
		}
		*joining = Some(Joining::default());
	}
	let _ = core.sync.write_kept();
}

/// A change came from the account's deck: when this machine is joining, the deck held something.
pub(crate) fn met(core: &Core) {
	if let Some(joining) = core.sync.joining.lock().as_mut() {
		joining.met = true;
	}
}

/// The name this machine goes by in its account.
fn machine(core: &Core) -> String {
	core.sync.machine_name().unwrap_or_else(|| "this machine".to_string())
}

/// Where each canvas's tile stands on a Home, by its group's name.
fn tiles(home: &Value) -> BTreeMap<String, String> {
	let mut stood = BTreeMap::new();
	let canvas_of = |item: &Value| item.get("url").and_then(Value::as_str).and_then(|url| url.strip_prefix("#canvas/")).map(str::to_string);
	for group in home.get("children").and_then(Value::as_array).into_iter().flatten() {
		if let Some(canvas) = canvas_of(group) {
			stood.insert(canvas, "New".to_string());
		}
		let named = group.get("name").and_then(Value::as_str).unwrap_or("New");
		for tile in group.get("children").and_then(Value::as_array).into_iter().flatten() {
			if let Some(canvas) = canvas_of(tile) {
				stood.insert(canvas, named.to_string());
			}
		}
	}
	stood
}

/// The canvases this machine brought: the ones the cloud has confirmed nothing of. Home is one
/// of them for as long as it is this machine's own.
fn brought(core: &Core) -> Vec<String> {
	let ledger = core.sync.ledger.lock();
	std::iter::once(HOME.to_string()).chain(core.canvases.names(core)).filter(|name| !ledger.knows(&histories::canvas(name))).collect()
}

/// The names of a kind ("canvas" or "card") the account's deck is known to use, beyond the
/// folders here: what the cloud has confirmed, and for canvases every tile on the account's Home.
/// A name not heard of yet may still be taken there; what is kept under it is then kept again.
fn taken(core: &Core, kind: &str) -> HashSet<String> {
	let (mut taken, home_is_theirs) = {
		let ledger = core.sync.ledger.lock();
		let taken: HashSet<String> = ledger.known().filter(|history| kind_of(history) == kind).map(|history| rest_of(history).to_string()).collect();
		(taken, ledger.knows(HOME))
	};
	if kind == "canvas"
		&& home_is_theirs
		&& let Ok(home) = core.canvases.pen(core, HOME)
	{
		taken.extend(tiles(&home).into_keys());
	}
	taken
}

/// A history of this machine's and the account's of the same name were made apart. Makes room
/// for the account's to arrive under the name: this machine's is kept beside it, put in the
/// trash when it holds nothing, or, for what has no way to be kept twice, put aside and said.
pub(crate) fn made_apart(core: &Arc<Core>, history: &str) -> ApiResult<()> {
	// found after the join was settled (two machines made the same name while apart): noted the
	// same way, and told when the change has been taken
	core.sync.joining.lock().get_or_insert_with(|| Joining { met: true, late: true, ..Joining::default() });
	match (kind_of(history), rest_of(history)) {
		("home", _) => {
			if !histories::is_bare(core, history) {
				// where each tile stood is remembered: the canvases are still here, and get theirs back
				let stood = tiles(&core.canvases.pen(core, HOME)?);
				if let Some(joining) = core.sync.joining.lock().as_mut() {
					joining.stood.extend(stood);
				}
				let _ = core.sync.write_kept();
			}
			histories::set_aside(core, history)
		}
		("canvas", name) if core.canvases.is_empty(core, name) => histories::set_aside(core, history),
		("canvas", name) => {
			let (now, title, before) = core.canvases.keep_beside(core, name, &machine(core), &taken(core, "canvas"))?;
			// its tile: on this machine's own Home it follows the name with every other reference. On
			// the account's Home the tile of that name is the account's canvas's, and this one gets
			// its own when the join is settled and that Home is whole (`noted` keeps where)
			follow(core, &[(format!("#canvas/{name}"), format!("#canvas/{now}")), (format!("#item/{name}"), format!("#item/{now}"))]);
			// found after the join, the deck's Home holds a tile this machine made for it
			if core.sync.joining.lock().as_ref().is_some_and(|joining| joining.late) {
				own_tile_follows(core, name, &now)?;
			}
			noted(core, Beside { kind: "canvas".into(), was: name.to_string(), now, title, before });
			Ok(())
		}
		("card", name) => {
			let (now, title) = core.cards.keep_beside(core, name, &taken(core, "card"))?;
			follow(core, &[(card_url(name), card_url(&now))]);
			crate::canvas::outlines::card_changed(core, &now);
			noted(core, Beside { kind: "card".into(), was: name.to_string(), now, title: title.clone(), before: title });
			Ok(())
		}
		_ => {
			let bare = histories::is_bare(core, history);
			histories::set_aside(core, history)?;
			if !bare {
				core.sync.problem(core, format!("{history} on this machine was not the one in your deck. This machine's is in the trash"));
			}
			Ok(())
		}
	}
}

/// Two machines of the deck each made a canvas of one name while apart, and each put its tile
/// on the deck's Home. This machine's canvas goes by a new name now: one tile follows it there,
/// and the other stays with the canvas that kept the name. Which of two tiles is whose cannot
/// be told and does not matter: they are alike. With one tile here the other machine's is still
/// on its way, to the same place in the group, so the new tile is placed before this one is
/// taken off, and stands after it.
fn own_tile_follows(core: &Arc<Core>, name: &str, now: &str) -> ApiResult<()> {
	let was = format!("#canvas/{name}");
	let home = core.canvases.pen(core, HOME)?;
	let mut found: Vec<(String, String)> = vec![];
	for group in home.get("children").and_then(Value::as_array).into_iter().flatten() {
		for tile in group.get("children").and_then(Value::as_array).into_iter().flatten() {
			if let (Some(id), Some(url)) = (tile.get("id").and_then(Value::as_str), tile.get("url").and_then(Value::as_str))
				&& url == was
			{
				found.push((id.to_string(), group.get("name").and_then(Value::as_str).unwrap_or("New").to_string()));
			}
		}
	}
	// one that already goes by the new tile's id is the one to replace; else the last
	let Some((id, group)) = found.iter().find(|(id, _)| *id == format!("p-{now}")).or(found.last()).cloned() else { return Ok(()) };
	let take_off = || {
		core.canvases.change(core, HOME, &Caller::core(), "Kept beside the account's", |_| Ok(vec![zimmo_history::Edit::Remove { id: id.clone() }])).map(|_| ())
	};
	if found.len() > 1 {
		take_off()?;
		place_tile(core, &Caller::core(), now, &group)
	} else {
		place_tile(core, &Caller::core(), now, &group)?;
		take_off()
	}
}

/// Notes one thing kept beside. One kept beside before under the name it now leaves (the name it
/// was given turned out to be taken too) is the same thing, and stays one note. A canvas's tile
/// is owed under its new name, in the group it stood in.
fn noted(core: &Core, beside: Beside) {
	if let Some(joining) = core.sync.joining.lock().as_mut() {
		if beside.kind == "canvas" {
			let group = joining.stood.remove(&beside.was).unwrap_or_else(|| "New".to_string());
			joining.stood.insert(beside.now.clone(), group);
		}
		match joining.beside.iter_mut().find(|one| one.kind == beside.kind && one.now == beside.was) {
			Some(one) => {
				one.now = beside.now;
				one.title = beside.title;
			}
			None => joining.beside.push(beside),
		}
	}
	let _ = core.sync.write_kept();
}

/// In the canvases this machine brought, every item that names what was renamed (or something
/// under it) names it as it is now: they go on showing what they showed. A canvas that arrived
/// from the account is never rewritten.
fn follow(core: &Arc<Core>, pairs: &[(String, String)]) {
	for canvas in brought(core) {
		if let Err(e) = core.canvases.follow(core, &canvas, pairs) {
			core.sync.problem(core, format!("{canvas} could not be pointed at what was kept under a new name: {e}"));
		}
	}
}

/// Gives every canvas whose tile stood on this machine's Home, and has none on the Home held
/// now, a tile in a group of the same name.
fn place_stood(core: &Arc<Core>, stood: &BTreeMap<String, String>) {
	let Ok(home) = core.canvases.pen(core, HOME) else { return };
	let there = tiles(&home);
	for (canvas, group) in stood {
		if core.canvases.exists(core, canvas)
			&& !there.contains_key(canvas)
			&& let Err(e) = place_tile(core, &Caller::core(), canvas, group)
		{
			core.sync.problem(core, format!("{canvas} could not be given its tile on Home: {e}"));
		}
	}
}

/// The machine has caught up, or took a change that found two histories made apart: the join is
/// settled. One that merged two decks is told to the person once, in counts and names (spec
/// 3.24); one that changed nothing on either side says nothing.
pub(crate) fn settled(core: &Arc<Core>) {
	let Some(joining) = core.sync.joining.lock().take() else { return };
	let _ = core.sync.write_kept();
	// the tiles owed: every canvas this machine brought that has none on the account's Home. Not
	// before now: Home arrives change by change, and a tile placed for a name while the account's
	// own tile of that name was still on its way would stand twice
	if core.sync.ledger.lock().knows(HOME) {
		place_stood(core, &joining.stood);
	}
	// what this machine brought and the account lacked: what the cloud has confirmed nothing of
	let added = if joining.late {
		0
	} else {
		let ledger = core.sync.ledger.lock();
		core.canvases.names(core).iter().filter(|name| !ledger.knows(&histories::canvas(name))).count()
	};
	if !joining.met || (added == 0 && joining.beside.is_empty()) {
		return;
	}
	let kept_as = |one: &Beside| if one.kind == "card" { format!("the card {}", one.now) } else { one.title.clone() };
	let more = match joining.beside.len().saturating_sub(1) {
		0 => String::new(),
		1 => " 1 more was kept the same way.".to_string(),
		n => format!(" {n} more were kept the same way."),
	};
	// a canvas kept beside is named before a card, whichever the line brought first
	let named = joining.beside.iter().find(|one| one.kind == "canvas").or(joining.beside.first());
	let (key, title, text) = match named {
		// two machines of the deck made the same name while apart
		Some(first) if joining.late => (
			format!("sync/beside/{}/{}", first.kind, first.now),
			format!("{} was made on two machines", first.before),
			format!("Both are kept. The one made on {} is now {}.{more}", machine(core), kept_as(first)),
		),
		first => {
			let mut text = match added {
				0 => String::new(),
				1 => "1 canvas it held was added.".to_string(),
				n => format!("{n} canvases it held were added."),
			};
			if let Some(first) = first {
				let what = if first.kind == "card" { "The card " } else { "" };
				text.push_str(&format!(" {what}{} was already in your deck, so the one it held is kept as {}.{more}", first.before, kept_as(first)));
			}
			(format!("sync/joined/{}", core.sync.machine_id().unwrap_or_default()), format!("{} joined your deck", machine(core)), text.trim().to_string())
		}
	};
	// it opens the first canvas kept under a new name, or Home
	let place = joining.beside.iter().find(|one| one.kind == "canvas").map(|one| format!("#canvas/{}", one.now)).unwrap_or_else(|| format!("#canvas/{HOME}"));
	let post = crate::notifications::Post {
		kind: "info".into(),
		from: json!({ "kind": "core" }),
		key: Some(key),
		title: title.clone(),
		text: Some(text.clone()),
		place,
		..Default::default()
	};
	if crate::notifications::post(core, post).is_err() && !joining.beside.is_empty() {
		core.sync.problem(core, format!("{title}. {text}"));
	}
}

#[cfg(test)]
#[path = "join_tests.rs"]
mod tests;
