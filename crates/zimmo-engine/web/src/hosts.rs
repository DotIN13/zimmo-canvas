//! The host table (spec C.2): where the page puts each card's and each app's element this frame,
//! and what state each is in.
//!
//! `hosts()` hands the page 12 numbers a host: `[id, state, a, b, c, d, tx, ty, width, height,
//! zIndex, _]`. The matrix places an element `width` by `height` CSS pixels (the item's size in
//! canvas units) on the screen, with the zoom and the item's turn in it. The engine decides the
//! state:
//!
//! - 0 far: no element; the engine draws the host's picture.
//! - 1 near: mounted and asleep, off the screen but within reach.
//! - 2 shown: mounted and on the screen.
//! - 3 active: selected, or entered.
//!
//! A host is mounted when it comes within half a screen of the view and unmounted when it is more than
//! one away. At most 40 cards and 6 apps are mounted; when there are more within reach, the ones
//! seen on screen longest ago go first. A card drawn too small to read is not mounted either: its
//! picture says as much, and costs a small part of what the card does. It is mounted from
//! `live_scale` up and goes under `still_scale`, so a zoom that rests between the two changes
//! nothing. While the camera moves no card is mounted or unmounted: starting a dozen cards in the
//! middle of a zoom is what makes it stutter, so the ones not running show their pictures until it
//! rests. One with no picture stays live. An app is not started while it is drawn too small to use,
//! unless it has no still picture to show or is selected; one that runs is never stopped for being
//! small, as what is going on in it would be lost. These figures are
//! the rules' (`rules/devices.json`, under "hosts"). A portal is never mounted: the engine draws it,
//! as its canvas's boxes.

use crate::camera::{Camera, view};
use engine_scene::Scene;
use engine_scene::hosts::{HOST_RADIUS, HostKind, host_of};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// How many numbers a host takes in the table.
pub const HOST_NUMBERS: usize = 12;

pub const FAR: f32 = 0.0;
pub const NEAR: f32 = 1.0;
pub const SHOWN: f32 = 2.0;
pub const ACTIVE: f32 = 3.0;

/// How far up the pile a carried host goes: over every other.
const CARRIED_OVER: usize = 100_000;

/// How far from its place an item of a root is drawn, when it or something it is in is one of `shifts`.
pub(crate) fn shift_of(shifts: &[(String, (f64, f64))], root: &engine_scene::Root, index: u32) -> Option<(f64, f64)> {
	let mut next = (!shifts.is_empty()).then_some(index);
	while let Some(at) = next {
		let item = &root.tree.items[at as usize];
		if let Some((_, shift)) = shifts.iter().find(|(id, _)| *id == item.id) {
			return Some(*shift);
		}
		next = item.parent;
	}
	None
}

/// When hosts are mounted and how many may be: the rules' figures (`rules/devices.json`, under
/// "hosts"), which are the spec's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Limits {
	/// Mount within this many screens of the view; unmount beyond this many.
	pub mount_within: f64,
	pub unmount_beyond: f64,
	pub cards: usize,
	pub apps: usize,
	/// A card is mounted when it is drawn at this much of its own size or more, and unmounted when
	/// at less than this much.
	pub live_scale: f64,
	pub still_scale: f64,
}

impl Limits {
	/// The limits the rules give, read once.
	pub fn rules() -> Limits {
		static RULES: OnceLock<Limits> = OnceLock::new();
		*RULES.get_or_init(|| {
			let rules: Value = serde_json::from_str(include_str!("../../../../rules/devices.json")).unwrap_or(Value::Null);
			let number = |key: &str, fallback: f64| rules.get("hosts").and_then(|hosts| hosts.get(key)).and_then(Value::as_f64).unwrap_or(fallback);
			Limits {
				mount_within: number("mountWithinScreens", 0.5),
				unmount_beyond: number("unmountBeyondScreens", 1.0),
				cards: number("mostCards", 40.0) as usize,
				apps: number("mostApps", 6.0) as usize,
				live_scale: number("liveScale", 0.4),
				still_scale: number("stillScale", 0.3),
			}
		})
	}
}

impl Default for Limits {
	fn default() -> Limits {
		Limits::rules()
	}
}

/// What a number in the table's first place stands for.
#[derive(Clone, Debug, PartialEq)]
pub struct HostInfo {
	pub host: u32,
	/// The item's id in the document.
	pub id: String,
	pub kind: HostKind,
	pub url: String,
	/// Its corners in canvas units, as its frame is drawn: its own `cornerRadius`, else 12. The page
	/// rounds the card or app it shows by the same, so the live page and its frame agree.
	pub radii: [f64; 4],
}

struct Known {
	number: u32,
	url: String,
	mounted: bool,
	/// The frame it was last on the screen; 0 for never.
	seen: u64,
}

#[derive(Default)]
pub struct Hosts {
	pub limits: Limits,
	/// The hosts with no picture to show in their place, by url.
	pub unpictured: HashSet<String>,
	/// The camera is moving: the cards that are mounted stay so, and no other is, until it rests.
	pub moving: bool,
	/// Items drawn away from their places, and how far: the hosts that are one of them, or in one, go along.
	pub shifts: Vec<(String, (f64, f64))>,
	table: Vec<f32>,
	info: Vec<HostInfo>,
	known: HashMap<String, Known>,
	next_number: u32,
	frame: u64,
}

impl Hosts {
	pub fn new() -> Hosts {
		Hosts::default()
	}

	/// The table as of the last `place`.
	pub fn table(&self) -> &[f32] {
		&self.table
	}

	/// How many hosts the table holds.
	pub fn count(&self) -> usize {
		self.table.len() / HOST_NUMBERS
	}

	/// What each number stands for, in paint order.
	pub fn info(&self) -> &[HostInfo] {
		&self.info
	}

	/// The state a host was given at the last `place`, by its item's id.
	pub fn state_of(&self, id: &str) -> Option<f32> {
		let number = self.known.get(id)?.number as f32;
		self.table.chunks(HOST_NUMBERS).find(|row| row[0] == number).map(|row| row[1])
	}

	/// Reads the canvas's hosts again after the document changed. True when the set of hosts, or
	/// what one of them holds, is not what it was: the page reads `info` again.
	pub fn read(&mut self, scene: &Scene) -> bool {
		let mut info = Vec::new();
		for (root, item_index) in scene.hosts() {
			let item = &scene.roots[root as usize].tree.items[item_index as usize];
			let Some(host) = host_of(item) else { continue };
			let known = self.known.entry(item.id.clone()).or_insert_with(|| {
				self.next_number += 1;
				Known { number: self.next_number, url: String::new(), mounted: false, seen: 0 }
			});
			known.url = host.url.clone();
			let theme = &scene.roots[root as usize].placed[item_index as usize].theme;
			let radii = if item.get("cornerRadius").is_some_and(|radius| !radius.is_null()) { scene.vars.radii(&item.props, theme) } else { [HOST_RADIUS; 4] };
			info.push(HostInfo { host: known.number, id: item.id.clone(), kind: host.kind, url: host.url, radii });
		}
		// a host that is gone gives up its place; its number is not given to another
		let here: HashSet<&str> = info.iter().map(|host| host.id.as_str()).collect();
		self.known.retain(|id, _| here.contains(id.as_str()));
		let changed = info != self.info;
		self.info = info;
		changed
	}

	/// Places every host for a frame: its matrix on a screen `width` by `height` CSS pixels, and its
	/// state. `active` are the items selected or entered, and `entered` the one let in, which is live
	/// however small it is drawn.
	pub fn place(&mut self, scene: &Scene, camera: Camera, width: f64, height: f64, active: &HashSet<String>, entered: Option<&str>) {
		self.frame += 1;
		let seen_now = self.frame;
		let screen = view(camera, width, height);
		let grown = |screens: f64| engine_scene::Rect {
			x: screen.x - screen.w * screens,
			y: screen.y - screen.h * screens,
			w: screen.w * (1.0 + 2.0 * screens),
			h: screen.h * (1.0 + 2.0 * screens),
		};
		let (reach, hold) = (grown(self.limits.mount_within), grown(self.limits.unmount_beyond));
		self.table.clear();
		// first, who is on the screen and who is within reach
		let mut rows: Vec<(String, HostKind, bool)> = Vec::with_capacity(self.info.len());
		for (order, (root_index, index)) in scene.hosts().enumerate() {
			let root = &scene.roots[root_index as usize];
			let item = &root.tree.items[index as usize];
			let Some(known) = self.known.get_mut(&item.id) else { continue };
			let Some(kind) = self.info.iter().find(|host| host.host == known.number).map(|host| host.kind) else { continue };
			let shift = shift_of(&self.shifts, root, index);
			let (dx, dy) = shift.unwrap_or((0.0, 0.0));
			let (mut bounds, placed) = (root.bounds[index as usize], &root.placed[index as usize]);
			(bounds.x, bounds.y) = (bounds.x + dx, bounds.y + dy);
			let on_screen = placed.visible && bounds.meets(&screen);
			if on_screen {
				known.seen = seen_now;
			}
			let is_active = active.contains(&item.id);
			let m = root.world[index as usize].0;
			let zoom = camera.zoom;
			let least = match (known.mounted, kind) {
				(true, HostKind::Card) => self.limits.still_scale,
				(true, _) => 0.0,
				(false, _) => self.limits.live_scale,
			};
			let readable = m[0].hypot(m[1]) * zoom >= least
				|| (kind != HostKind::Card && is_active)
				|| entered == Some(item.id.as_str())
				|| self.unpictured.contains(&known.url);
			// mounted when it comes near the screen; kept until it is further away
			let wanted =
				kind != HostKind::Portal && placed.visible && readable && (is_active || bounds.meets(&reach) || (known.mounted && bounds.meets(&hold)));
			// a card with a picture waits for the camera to rest; one selected or entered does not
			let waits = self.moving && kind == HostKind::Card && placed.visible && !is_active && !self.unpictured.contains(&known.url);
			known.mounted = if waits { known.mounted } else { wanted };
			self.table.extend_from_slice(&[
				known.number as f32,
				FAR,
				(m[0] * zoom) as f32,
				(m[1] * zoom) as f32,
				(m[2] * zoom) as f32,
				(m[3] * zoom) as f32,
				((m[4] + dx - camera.x) * zoom) as f32,
				((m[5] + dy - camera.y) * zoom) as f32,
				placed.rect.w as f32,
				placed.rect.h as f32,
				// what is carried goes over the others
				if shift.is_some() { (order + CARRIED_OVER) as f32 } else { order as f32 },
				0.0,
			]);
			rows.push((item.id.clone(), kind, on_screen));
		}
		// then, no more mounted than may be: the ones seen longest ago go first, an active one never
		for (kind, most) in [(HostKind::Card, self.limits.cards), (HostKind::App, self.limits.apps)] {
			let mut mounted: Vec<(bool, u64, &str)> = rows
				.iter()
				.filter(|(id, k, _)| *k == kind && self.known[id].mounted)
				.map(|(id, _, _)| (active.contains(id), self.known[id].seen, id.as_str()))
				.collect();
			if mounted.len() <= most {
				continue;
			}
			mounted.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
			let out: Vec<String> = mounted[most..].iter().filter(|(is_active, _, _)| !is_active).map(|(_, _, id)| id.to_string()).collect();
			for id in out {
				if let Some(known) = self.known.get_mut(&id) {
					known.mounted = false;
				}
			}
		}
		for (row, (id, _, on_screen)) in self.table.chunks_mut(HOST_NUMBERS).zip(&rows) {
			row[1] = match (self.known[id].mounted, active.contains(id), *on_screen) {
				(false, _, _) => FAR,
				(true, true, _) => ACTIVE,
				(true, false, true) => SHOWN,
				(true, false, false) => NEAR,
			};
		}
	}
}

/// The ids of the items drawn after a host (later in paint order) that lie over part of it and draw
/// something there. Cards and apps sit in one layer over the engine's drawing, so their pages would
/// hide these: the overlays canvas, above the cards, paints them again over each live card, and the
/// drawing canvas over each card's picture, cut to the card's box. The card stays live under them.
/// Other cards and apps do not count, being ordered among themselves in their own layer; nor do
/// groups, or frames with no fill or outline, which draw nothing of their own.
pub(crate) fn covering(scene: &Scene, host: (u32, u32), bounds: &engine_scene::Rect) -> Vec<String> {
	let mut ids: Vec<String> = Vec::new();
	for (root, index) in scene.query(bounds) {
		if (root, index) <= host {
			continue;
		}
		let tree = &scene.roots[root as usize];
		let item = &tree.tree.items[index as usize];
		if host_of(item).is_some() || !draws_itself(item) {
			continue;
		}
		// what lies over it must really overlap it, not only touch its edge
		let other = tree.bounds[index as usize];
		let across = (bounds.x + bounds.w).min(other.x + other.w) - bounds.x.max(other.x);
		let down = (bounds.y + bounds.h).min(other.y + other.h) - bounds.y.max(other.y);
		if across > 0.5 && down > 0.5 && !ids.contains(&item.id) {
			ids.push(item.id.clone());
		}
	}
	ids
}

/// Whether an item paints anything of its own (a group or an empty frame is only what it holds).
fn draws_itself(item: &engine_scene::tree::Item) -> bool {
	match item.kind() {
		"group" => false,
		"frame" => ["fill", "stroke", "effect"].iter().any(|key| item.get(key).is_some_and(|value| !value.is_null())),
		_ => true,
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use engine_scene::layout::Estimate;
	use serde_json::{Value, json};

	const SCREEN: (f64, f64) = (1000.0, 800.0);
	const HOME: Camera = Camera { x: 0.0, y: 0.0, zoom: 1.0 };

	fn scene(children: Value) -> Scene {
		let document = Document::from_json(json!({ "children": children })).unwrap();
		Scene::named("plan", &document, false, &Estimate)
	}

	fn card(id: &str, x: f64, y: f64) -> Value {
		json!({ "type": "card", "id": id, "url": format!("#card/{id}"), "x": x, "y": y, "width": 200, "height": 100 })
	}

	fn placed(scene: &Scene, camera: Camera, active: &[&str]) -> Hosts {
		let mut hosts = Hosts::new();
		hosts.read(scene);
		hosts.place(scene, camera, SCREEN.0, SCREEN.1, &active.iter().map(|id| id.to_string()).collect(), None);
		hosts
	}

	#[test]
	fn what_is_drawn_over_a_host_is_found_and_the_host_stays_live() {
		let note = json!({ "type": "note", "id": "over", "x": 150, "y": 50, "width": 120, "content": "on top" });
		let behind = json!({ "type": "note", "id": "under", "x": 150, "y": 50, "width": 120, "content": "beneath" });
		let s = scene(
			json!([behind, card("a", 100.0, 50.0), note, card("b", 500.0, 50.0), card("c", 520.0, 60.0), { "type": "frame", "id": "empty", "x": 0, "y": 0, "width": 900, "height": 400 }]),
		);
		let over = |id: &str| {
			let (root, index) = s.hosts().find(|&(root, index)| s.roots[root as usize].tree.items[index as usize].id == id).unwrap();
			covering(&s, (root, index), &s.roots[root as usize].bounds[index as usize])
		};
		assert_eq!(over("a"), vec!["over".to_string()], "the note drawn after it; not the one beneath it");
		assert!(over("b").is_empty() && over("c").is_empty(), "cards over cards are ordered in their own layer; an empty frame draws nothing");
		assert_eq!(placed(&s, HOME, &[]).state_of("a"), Some(SHOWN), "it stays live: what lies over it is drawn above it");
	}

	#[test]
	fn a_host_is_twelve_numbers_with_a_matrix_that_puts_it_on_the_screen() {
		let s = scene(
			json!([card("a", 100.0, 50.0), { "type": "frame", "id": "f", "x": 400, "y": 300, "width": 500, "height": 400, "layout": "none", "children": [
			{ "type": "browser", "id": "app", "url": "apps/notes/", "x": 20, "y": 10, "width": 300, "height": 200, "rotation": 90 }
		] }]),
		);
		let hosts = placed(&s, Camera { x: 50.0, y: 25.0, zoom: 2.0 }, &[]);
		assert_eq!(hosts.count(), 2);
		assert_eq!(hosts.table().len(), 2 * HOST_NUMBERS);
		let info = hosts.info();
		assert_eq!((info[0].id.as_str(), info[0].kind, info[0].url.as_str()), ("a", HostKind::Card, "#card/a"));
		assert_eq!((info[1].id.as_str(), info[1].kind, info[1].url.as_str()), ("app", HostKind::App, "#app/notes"));
		// the card: no turn, so the matrix is the zoom and where its corner is on the screen
		let row = &hosts.table()[..HOST_NUMBERS];
		assert_eq!(row[0], info[0].host as f32);
		assert_eq!(&row[2..8], &[2.0, 0.0, 0.0, 2.0, 100.0, 50.0]);
		assert_eq!(&row[8..11], &[200.0, 100.0, 0.0], "its size is the item's, in canvas units; the zoom is in the matrix");
		// the app: its corner is at the frame's plus its own, and its turn is in the matrix
		let row = &hosts.table()[HOST_NUMBERS..];
		let corner = |x: f32, y: f32| (row[2] * x + row[4] * y + row[6], row[3] * x + row[5] * y + row[7]);
		let (x, y) = corner(0.0, 0.0);
		assert!((x - (420.0 - 50.0) * 2.0).abs() < 1e-3 && (y - (310.0 - 25.0) * 2.0).abs() < 1e-3, "{x} {y}");
		// a quarter turn at zoom 2: its width now runs down the screen (or up it), not across
		let (wx, wy) = corner(300.0, 0.0);
		assert!((wx - x).abs() < 1e-3 && ((wy - y).abs() - 600.0).abs() < 1e-3, "{wx} {wy}");
		assert_eq!(row[10], 1.0, "later in the drawing, higher in the pile");
	}

	#[test]
	fn the_engine_decides_each_hosts_state() {
		// on the screen; just off it; two screens away; and a portal
		let s = scene(
			json!([card("on", 100.0, 100.0), card("off", 1400.0, 100.0), card("away", 3500.0, 100.0), card("selected", 3500.0, 400.0), { "type": "card", "id": "portal", "url": "#canvas/launch", "x": 300, "y": 300, "width": 200, "height": 100 }]),
		);
		let hosts = placed(&s, HOME, &["selected"]);
		assert_eq!(hosts.state_of("on"), Some(SHOWN));
		assert_eq!(hosts.state_of("off"), Some(NEAR), "within half a screen of the view: mounted, asleep");
		assert_eq!(hosts.state_of("away"), Some(FAR), "further away: not mounted");
		assert_eq!(hosts.state_of("selected"), Some(ACTIVE), "a selected one is active wherever it is");
		assert_eq!(hosts.state_of("portal"), Some(FAR), "a portal is never mounted");
	}

	#[test]
	fn mounted_within_half_a_screen_and_kept_until_one_away() {
		let s = scene(json!([card("c", 100.0, 100.0)]));
		let mut hosts = Hosts::new();
		hosts.read(&s);
		let none = HashSet::new();
		let mut state_at = |x: f64| {
			hosts.place(&s, Camera { x, ..HOME }, SCREEN.0, SCREEN.1, &none, None);
			hosts.state_of("c").unwrap()
		};
		assert_eq!(state_at(-5000.0), FAR);
		assert_eq!(state_at(-1300.0), NEAR, "its left edge is within half a screen of the view's right");
		assert_eq!(state_at(0.0), SHOWN);
		// leaving: still mounted most of a screen away, gone past one
		assert_eq!(state_at(1100.0), NEAR);
		assert_eq!(state_at(1400.0), FAR);
		// and coming back from far, it is not mounted until it is within half of one
		assert_eq!(state_at(1100.0), FAR);
		assert_eq!(state_at(700.0), NEAR);
	}

	#[test]
	fn a_card_too_small_to_read_is_its_picture() {
		let s = scene(
			json!([card("c", 100.0, 100.0), card("bare", 400.0, 100.0), { "type": "browser", "id": "app", "url": "apps/notes/", "x": 100, "y": 300, "width": 300, "height": 200 }]),
		);
		let mut hosts = Hosts::new();
		hosts.read(&s);
		hosts.unpictured.insert("#card/bare".into());
		let mut at = |zoom: f64, active: &[&str], entered: Option<&str>| {
			hosts.place(&s, Camera { zoom, ..HOME }, SCREEN.0, SCREEN.1, &active.iter().map(|id| id.to_string()).collect(), entered);
			[hosts.state_of("c").unwrap(), hosts.state_of("bare").unwrap(), hosts.state_of("app").unwrap()]
		};
		assert_eq!(at(0.1, &[], None), [FAR, SHOWN, FAR], "one with no picture stays live, and an app that was not running waits");
		assert_eq!(at(0.35, &[], None)[0], FAR, "zooming in, it is not live yet");
		assert_eq!(at(0.4, &[], None)[0], SHOWN);
		assert_eq!(at(0.35, &[], None)[0], SHOWN, "zooming out, it still is");
		assert_eq!(at(0.29, &[], None)[0], FAR);
		assert_eq!(at(0.1, &["c"], None)[0], FAR, "selecting everything on a canvas does not start it all");
		assert_eq!(at(0.1, &["c"], Some("c"))[0], ACTIVE, "one let in is live at any size");
	}

	#[test]
	fn while_the_camera_moves_no_card_is_mounted_or_unmounted() {
		let s = scene(json!([card("c", 100.0, 100.0), card("bare", 400.0, 100.0), card("away", 3500.0, 100.0)]));
		let mut hosts = Hosts::new();
		hosts.read(&s);
		hosts.unpictured.insert("#card/bare".into());
		let mut at = |moving: bool, x: f64, zoom: f64, active: &[&str]| {
			hosts.moving = moving;
			hosts.place(&s, Camera { x, zoom, ..HOME }, SCREEN.0, SCREEN.1, &active.iter().map(|id| id.to_string()).collect(), None);
			["c", "bare", "away"].map(|id| hosts.state_of(id).unwrap())
		};
		assert_eq!(at(true, 0.0, 1.0, &[]), [FAR, SHOWN, FAR], "not started mid-way; one with no picture is");
		assert_eq!(at(false, 0.0, 1.0, &[]), [SHOWN, SHOWN, FAR], "started once it rests");
		assert_eq!(at(true, 0.0, 0.2, &[])[0], SHOWN, "too small to read, it is kept while the zoom goes on");
		assert_eq!(at(true, 0.0, 1.0, &[])[0], SHOWN, "and has not been started again on the way back");
		assert_eq!(at(true, 3300.0, 1.0, &[]), [NEAR, FAR, FAR], "far off the screen it sleeps, and what comes on is its picture");
		assert_eq!(at(true, 3300.0, 1.0, &["away"])[2], ACTIVE, "a selected one does not wait");
		assert_eq!(at(false, 0.0, 0.2, &[])[0], FAR, "at rest and too small, it goes");
	}

	#[test]
	fn an_app_drawn_small_is_not_started_but_one_that_runs_is_not_stopped() {
		let s = scene(json!([
			{ "type": "browser", "id": "game", "url": "#app/game", "x": 0, "y": 0, "width": 100, "height": 100 },
			{ "type": "browser", "id": "bare", "url": "#app/bare", "x": 200, "y": 0, "width": 100, "height": 100 },
		]));
		let mut hosts = Hosts::new();
		hosts.read(&s);
		hosts.unpictured.insert("#app/bare".into());
		let mut at = |zoom: f64, active: &[&str]| {
			hosts.place(&s, Camera { zoom, ..HOME }, SCREEN.0, SCREEN.1, &active.iter().map(|id| id.to_string()).collect(), None);
			["game", "bare"].map(|id| hosts.state_of(id).unwrap())
		};
		assert_eq!(at(0.1, &[]), [FAR, SHOWN], "its picture shows; one with none runs however small");
		assert_eq!(at(0.1, &["game"])[0], ACTIVE, "selected, it starts");
		assert_eq!(at(0.1, &[])[0], SHOWN, "and goes on");
		assert_eq!(at(1.0, &[])[0], SHOWN);
		assert_eq!(at(0.05, &[])[0], SHOWN, "zoomed out, it is not stopped");
	}

	#[test]
	fn at_most_forty_cards_and_six_apps_the_least_recently_seen_first_out() {
		// 50 cards and 9 apps in a row down the canvas, 20 units apart: all of them fit on one screen
		let mut children: Vec<Value> = (0..50)
			.map(|n| json!({ "type": "card", "id": format!("c{n}"), "url": format!("#card/c{n}"), "x": 0, "y": n * 20, "width": 100, "height": 10 }))
			.collect();
		children.extend(
			(0..9)
				.map(|n| json!({ "type": "browser", "id": format!("a{n}"), "url": format!("apps/a{n}/"), "x": 200, "y": n * 20, "width": 100, "height": 10 })),
		);
		let s = scene(Value::Array(children));
		let mut hosts = Hosts::new();
		// far enough a reach that more than may be mounted are within it
		(hosts.limits.mount_within, hosts.limits.unmount_beyond) = (1.0, 3.0);
		hosts.read(&s);
		let none = HashSet::new();
		// looked at from the top, a screen 400 tall shows the first 20 cards
		hosts.place(&s, HOME, 1000.0, 400.0, &none, None);
		let mounted = |hosts: &Hosts, prefix: &str| -> Vec<String> {
			hosts.info().iter().filter(|h| h.id.starts_with(prefix) && hosts.state_of(&h.id) != Some(FAR)).map(|h| h.id.clone()).collect()
		};
		assert_eq!(mounted(&hosts, "c").len(), 40);
		assert_eq!(mounted(&hosts, "a").len(), 6);
		assert!((0..20).all(|n| hosts.state_of(&format!("c{n}")) == Some(SHOWN)), "what is on the screen is among them");
		// look at the last ones: they are mounted, and the ones seen longest ago (never) go first
		hosts.place(&s, Camera { y: 700.0, ..HOME }, 1000.0, 400.0, &none, None);
		assert!((35..50).all(|n| hosts.state_of(&format!("c{n}")) == Some(SHOWN)));
		assert_eq!(mounted(&hosts, "c").len(), 40);
		let kept: Vec<String> = mounted(&hosts, "c").into_iter().filter(|id| id[1..].parse::<u32>().unwrap() < 20).collect();
		assert!(!kept.is_empty(), "the ones seen a moment ago are kept before the ones never seen: {kept:?}");
		assert!((20..35).filter(|n| hosts.state_of(&format!("c{n}")) != Some(FAR)).count() < 15, "some never seen are out");
		// an active host is never the one put out
		let active: HashSet<String> = ["c20".to_string()].into();
		hosts.place(&s, Camera { y: 700.0, ..HOME }, 1000.0, 400.0, &active, None);
		assert_eq!(hosts.state_of("c20"), Some(ACTIVE));
		assert_eq!(mounted(&hosts, "c").len(), 40);
	}

	#[test]
	fn the_page_is_told_when_the_hosts_are_not_what_they_were() {
		let mut document = Document::from_json(json!({ "children": [card("a", 0.0, 0.0)] })).unwrap();
		let mut s = Scene::named("plan", &document, false, &Estimate);
		let mut hosts = Hosts::new();
		assert!(hosts.read(&s), "the first reading");
		assert!(!hosts.read(&s), "nothing changed");
		let number = hosts.info()[0].host;
		// a move changes no host; a new url, a new host and a host gone each do
		for (change, changes) in [
			(engine_doc::Change::Set { id: "a".into(), key: "x".into(), value: Some(json!(40)) }, false),
			(engine_doc::Change::Set { id: "a".into(), key: "url".into(), value: Some(json!("#card/other")) }, true),
			(
				engine_doc::Change::Insert {
					id: "b".into(),
					parent: None,
					pos: document.place_key(None, 9, None).unwrap(),
					props: card("b", 300.0, 0.0).as_object().unwrap().clone(),
					list: false,
				},
				true,
			),
			(engine_doc::Change::Remove { id: "b".into() }, true),
		] {
			let applied = document.apply(std::slice::from_ref(&change)).unwrap();
			s.update(&document, Some(&applied), &Estimate);
			assert_eq!(hosts.read(&s), changes, "{change:?}");
		}
		assert_eq!(hosts.info()[0].host, number, "a host keeps its number while it lives");
		assert_eq!(hosts.info()[0].url, "#card/other");
	}
}
