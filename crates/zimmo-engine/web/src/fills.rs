//! The pictures image fills name, as the worker keeps them: each at about the size it is drawn at,
//! and no more of them than a set amount of memory.
//!
//! A screenshot is some 16 MB once decoded, and the page holds a copy of its own for what a drag
//! lifts, so a canvas of sixty of them kept whole costs gigabytes to show sixty thumbnails. A
//! picture is asked for at the smallest of a few sizes (`LEVELS`, its longer side in pixels) that
//! covers what is drawn, asked for again larger when the zoom calls for it, and painted as it is
//! until that comes. Past `MOST_BYTES` the ones off the screen go, the longest unseen first, then
//! the ones kept larger than they are drawn are asked for again smaller. One that went is asked for
//! again when a tile that shows it is painted.

use engine_paint::painter::image_urls;
use engine_scene::{Rect, Scene};
use std::collections::{HashMap, HashSet};

/// The sizes a picture is kept at: its longer side, in pixels.
const LEVELS: [u32; 6] = [256, 512, 1024, 2048, 4096, 8192];

/// How much the pictures may take together before some are let go, with their smaller sizes.
const MOST_BYTES: u64 = 96 * 1024 * 1024;

/// The smallest size that covers `pixels` along the longer side.
fn level_for(pixels: f64) -> u32 {
	LEVELS.iter().copied().find(|level| f64::from(*level) >= pixels).unwrap_or(LEVELS[LEVELS.len() - 1])
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Held {
	texture: u32,
	/// The picture's own size, which a fill is laid out by whatever size is kept.
	width: u32,
	height: u32,
	/// The longer side of what is kept.
	longer: u32,
	/// When a tile last showed it, on the count of `drawn` calls.
	seen: u64,
}

impl Held {
	/// Whether what is kept is the whole picture: there is no larger one to ask for.
	fn whole(&self) -> bool {
		self.longer >= self.width.max(self.height)
	}

	/// What it takes: four bytes a pixel, and a third more for its smaller sizes.
	fn bytes(&self) -> u64 {
		let (width, height) = (u64::from(self.width.max(1)), u64::from(self.height.max(1)));
		let longer = u64::from(self.longer);
		longer * (longer * width.min(height) / width.max(height)).max(1) * 16 / 3
	}
}

#[derive(Default)]
pub struct Fills {
	held: HashMap<String, Held>,
	/// The size each picture on its way was asked for at. One that could not be fetched stays here,
	/// so it is not asked for at every paint.
	asked: HashMap<String, u32>,
	wanted: Vec<(String, u32)>,
	/// Pictures let go of, and the textures no longer used.
	gone: Vec<String>,
	freed: Vec<u32>,
	count: u64,
}

impl Fills {
	/// A picture's texture and its own size, for the painter.
	pub fn get(&self, url: &str) -> Option<(u32, u32, u32)> {
		self.held.get(url).map(|held| (held.texture, held.width, held.height))
	}

	/// A tile was painted with this picture `pixels` along its longer side, or without it as it is
	/// not here. True when a better one is on its way, and the tile is to be painted again then.
	pub fn drawn(&mut self, url: &str, pixels: f64) -> bool {
		self.count += 1;
		let level = level_for(pixels);
		if let Some(held) = self.held.get_mut(url) {
			held.seen = self.count;
			if held.whole() || held.longer >= level {
				return false;
			}
		}
		self.ask(url, level);
		true
	}

	fn ask(&mut self, url: &str, level: u32) {
		if self.asked.get(url).is_some_and(|asked| *asked >= level) {
			return;
		}
		self.asked.insert(url.to_owned(), level);
		self.wanted.retain(|(wanted, _)| wanted != url);
		self.wanted.push((url.to_owned(), level));
	}

	/// The page has no copy of these and draws them itself now (a drag lifted them): they are
	/// fetched again at the size kept here, for both.
	pub fn page_asks(&mut self, url: &str, pixels: f64) {
		let level = level_for(pixels).max(self.held.get(url).map_or(0, |held| held.longer));
		self.asked.remove(url);
		self.ask(url, level);
	}

	/// A picture came, already in `texture`: its own size, and the longer side of what is kept of it.
	pub fn put(&mut self, url: &str, texture: u32, (width, height): (u32, u32), longer: u32) {
		let held = Held { texture, width, height, longer, seen: self.count };
		if self.asked.get(url).is_some_and(|asked| longer >= *asked || held.whole()) {
			self.asked.remove(url);
			self.wanted.retain(|(wanted, _)| wanted != url);
		}
		if let Some(before) = self.held.insert(url.to_owned(), held) {
			self.freed.push(before.texture);
		}
	}

	/// The pictures to fetch, each with the longer side to keep of it: asked for since the last call.
	pub fn take_wanted(&mut self) -> Vec<(String, u32)> {
		std::mem::take(&mut self.wanted)
	}

	/// The pictures let go of since the last call, for the page to let go of too.
	pub fn take_gone(&mut self) -> Vec<String> {
		std::mem::take(&mut self.gone)
	}

	/// The textures no longer used since the last call.
	pub fn take_freed(&mut self) -> Vec<u32> {
		std::mem::take(&mut self.freed)
	}

	/// Lets go of the pictures nothing on the canvas names any more.
	pub fn keep_named(&mut self, scene: &Scene) {
		if self.held.is_empty() {
			return;
		}
		let named: HashSet<&str> = scene.roots.iter().flat_map(|root| root.tree.items.iter()).flat_map(image_urls).collect();
		let unnamed: Vec<String> = self.held.keys().filter(|url| !named.contains(url.as_str())).cloned().collect();
		for url in unnamed {
			if let Some(held) = self.held.remove(&url) {
				self.freed.push(held.texture);
				self.gone.push(url);
			}
		}
	}

	/// Lets go of what is past the most that may be kept. `near` is the part of the canvas whose
	/// pictures stay, drawn at `scale` pixels a canvas unit: what is on the screen and round it.
	pub fn trim(&mut self, scene: &Scene, near: &Rect, scale: f64) {
		let mut total: u64 = self.held.values().map(Held::bytes).sum();
		if total <= MOST_BYTES {
			return;
		}
		let mut shown: HashMap<&str, f64> = HashMap::new();
		for (root, index) in scene.query(near) {
			let root = &scene.roots[root as usize];
			let rect = &root.placed[index as usize].rect;
			for url in image_urls(&root.tree.items[index as usize]) {
				let pixels = shown.entry(url).or_default();
				*pixels = pixels.max(rect.w.max(rect.h) * scale);
			}
		}
		let mut away: Vec<(u64, String)> =
			self.held.iter().filter(|(url, _)| !shown.contains_key(url.as_str())).map(|(url, held)| (held.seen, url.clone())).collect();
		away.sort();
		for (_, url) in away {
			if total <= MOST_BYTES {
				return;
			}
			if let Some(held) = self.held.remove(&url) {
				total -= held.bytes();
				self.freed.push(held.texture);
				self.gone.push(url);
			}
		}
		// what is on the screen stays, but no larger than it is drawn
		let large: Vec<(String, u32)> = shown
			.iter()
			.filter_map(|(url, pixels)| self.held.get(*url).map(|held| (*url, held, level_for(*pixels))))
			.filter(|(url, held, level)| held.longer > *level && !self.asked.contains_key(*url))
			.map(|(url, _, level)| (url.to_owned(), level))
			.collect();
		for (url, level) in large {
			self.ask(&url, level);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Document;
	use engine_scene::layout::Estimate;
	use serde_json::json;

	/// Sixty pictures in a row, 1000 by 625 each, 1200 apart.
	fn scene() -> Scene {
		let children: Vec<_> = (0..60)
			.map(|n| json!({ "type": "rectangle", "id": format!("r{n}"), "x": n * 1200, "y": 0, "width": 1000, "height": 625, "fill": { "type": "image", "url": format!("#asset/{n}.png") } }))
			.collect();
		Scene::named("plan", &Document::from_json(json!({ "children": children })).unwrap(), false, &Estimate)
	}

	/// Every picture fetched as it was asked for: each is 2560 by 1600 of its own.
	fn fetch(fills: &mut Fills, texture: &mut u32) -> usize {
		let wanted = fills.take_wanted();
		for (url, level) in &wanted {
			*texture += 1;
			fills.put(url, *texture, (2560, 1600), (*level).min(2560));
		}
		wanted.len()
	}

	fn bytes(fills: &Fills) -> u64 {
		fills.held.values().map(Held::bytes).sum()
	}

	#[test]
	fn a_picture_is_asked_for_at_the_size_it_is_drawn_and_again_when_that_grows() {
		let mut fills = Fills::default();
		assert!(fills.drawn("a", 90.0), "not here: the tile is painted again when it comes");
		assert!(fills.drawn("a", 90.0));
		assert_eq!(fills.take_wanted(), [("a".to_string(), 256)], "asked for once");
		assert!(fills.drawn("a", 120.0) && fills.take_wanted().is_empty(), "on its way already");
		fills.put("a", 7, (2560, 1600), 256);
		assert_eq!(fills.get("a"), Some((7, 2560, 1600)), "laid out by its own size, whatever is kept");
		assert!(!fills.drawn("a", 256.0));
		assert!(fills.drawn("a", 900.0), "shown as it is until the larger one comes");
		assert_eq!(fills.take_wanted(), [("a".to_string(), 1024)]);
		fills.put("a", 8, (2560, 1600), 1024);
		assert_eq!(fills.take_freed(), [7]);
		// nothing larger than the picture itself is asked for
		fills.drawn("a", 9000.0);
		fills.take_wanted();
		fills.put("a", 9, (2560, 1600), 2560);
		assert!(!fills.drawn("a", 20000.0) && fills.take_wanted().is_empty());
	}

	#[test]
	fn one_that_cannot_be_fetched_is_not_asked_for_at_every_paint() {
		let mut fills = Fills::default();
		fills.drawn("broken", 200.0);
		assert_eq!(fills.take_wanted().len(), 1);
		fills.drawn("broken", 200.0);
		assert!(fills.take_wanted().is_empty());
	}

	#[test]
	fn sixty_screenshots_zoomed_out_are_sixty_small_pictures() {
		let mut fills = Fills::default();
		let mut texture = 0;
		for n in 0..60 {
			fills.drawn(&format!("#asset/{n}.png"), 50.0);
		}
		assert_eq!(fetch(&mut fills, &mut texture), 60);
		assert!(bytes(&fills) < 16 * 1024 * 1024, "{} bytes", bytes(&fills));
		fills.trim(&scene(), &Rect { x: 0.0, y: 0.0, w: 72000.0, h: 700.0 }, 0.05);
		assert!(fills.take_gone().is_empty() && fills.take_wanted().is_empty(), "there is room for all of them");
	}

	#[test]
	fn past_the_most_the_ones_off_the_screen_go_the_longest_unseen_first_then_the_rest_shrink() {
		let scene = scene();
		let mut fills = Fills::default();
		let mut texture = 0;
		// looked at close, one after the other
		for n in 0..60 {
			fills.drawn(&format!("#asset/{n}.png"), 2000.0);
			fetch(&mut fills, &mut texture);
		}
		assert!(bytes(&fills) > MOST_BYTES);
		fills.trim(&scene, &Rect { x: 58.0 * 1200.0, y: 0.0, w: 2400.0, h: 700.0 }, 2.0);
		let gone = fills.take_gone();
		assert!(bytes(&fills) <= MOST_BYTES);
		assert_eq!(gone[0], "#asset/0.png");
		assert!(!gone.contains(&"#asset/59.png".to_string()) && !gone.contains(&"#asset/58.png".to_string()));
		assert_eq!(fills.take_freed().len(), gone.len());
		// all of them on the screen and far too large for it: none goes, each is asked for smaller
		for n in 0..60 {
			fills.drawn(&format!("#asset/{n}.png"), 2000.0);
		}
		fetch(&mut fills, &mut texture);
		fills.trim(&scene, &Rect { x: 0.0, y: 0.0, w: 72000.0, h: 700.0 }, 0.05);
		assert!(fills.take_gone().is_empty());
		assert_eq!(fetch(&mut fills, &mut texture), 60);
		assert!(bytes(&fills) < 16 * 1024 * 1024);
	}

	#[test]
	fn a_picture_nothing_names_any_more_goes_however_much_room_there_is() {
		let mut fills = Fills::default();
		let mut texture = 0;
		for url in ["#asset/3.png", "#asset/deleted.png"] {
			fills.drawn(url, 50.0);
		}
		fetch(&mut fills, &mut texture);
		fills.keep_named(&scene());
		assert_eq!(fills.take_gone(), ["#asset/deleted.png"]);
		assert_eq!(fills.take_freed().len(), 1);
		assert!(fills.get("#asset/3.png").is_some());
	}

	#[test]
	fn the_page_is_sent_a_picture_again_when_it_asks() {
		let mut fills = Fills::default();
		fills.drawn("a", 900.0);
		fills.take_wanted();
		fills.put("a", 1, (2560, 1600), 1024);
		fills.page_asks("a", 300.0);
		assert_eq!(fills.take_wanted(), [("a".to_string(), 1024)], "no smaller than the tiles have it");
	}
}
