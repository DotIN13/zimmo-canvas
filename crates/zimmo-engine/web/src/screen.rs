//! What the page holds to draw a frame with: the tiles the worker painted, the pictures of hosts
//! and of image fills, and which textures each is in.
//!
//! Tiles come from the worker one at a time and are laid on the screen in the frame the page
//! draws, so the drawing and the cards over it cannot drift apart. The level shown is the one
//! whose tiles cover the window: tiles of a new level (a zoom's) are held unseen until every place
//! of the window has one, then shown in one frame; until then the level shown before is drawn
//! stretched, never a patchwork of the two. A place the level shown does not cover (a pan's new
//! edge, the far side of a zoom out) shows the nearest other level that covers it whole. Never two
//! scales layered in one place: tiles are clear where nothing is drawn, so a stale one under a
//! fresh one would show through.

use crate::camera::{Camera, view};
use engine_paint::list::Op;
use engine_paint::tiles::{Grid, Key, TILE};
use engine_scene::Rect;
use std::collections::{HashMap, HashSet};

/// The fewest tiles the page keeps, whatever the screen.
const MIN_TILES: usize = 160;

/// A picture in a texture: the texture, and the picture's width and height.
pub type Held = (u32, u32, u32);

#[derive(Default)]
pub struct Screen {
	/// Tile pictures the page holds: the texture, and the frame it was last drawn in.
	tiles: HashMap<Key, (u32, u64)>,
	/// The scales tiles are held at besides the one shown and the one wanted, nearest the scale
	/// wanted first: worked out again only when a tile of a new scale comes or one goes.
	scales: Option<((u32, u32), Vec<u32>)>,
	/// The level shown, as its scale's bits.
	shown: Option<u32>,
	/// The part of the canvas whose tiles are behind: the page paints it itself, and none is laid there.
	pub masked: Option<Rect>,
	frame: u64,
	budget: usize,
	next_texture: u32,
	/// Hosts' pictures by url, and image fills' by address.
	host_pictures: HashMap<String, Held>,
	images: HashMap<String, Held>,
	/// Textures no longer used, for whoever holds the graphics card to let go of.
	pub freed: Vec<u32>,
}

impl Screen {
	pub fn new() -> Screen {
		Screen { budget: MIN_TILES, ..Screen::default() }
	}

	fn new_texture(&mut self) -> u32 {
		self.next_texture += 1;
		self.next_texture
	}

	// ---- pictures

	/// The texture a host's picture goes in, `width` by `height`: the one it has, or a new one.
	pub fn put_host_picture(&mut self, url: &str, width: u32, height: u32) -> u32 {
		let texture = self.host_pictures.get(url).map(|held| held.0).unwrap_or_else(|| self.new_texture());
		self.host_pictures.insert(url.to_owned(), (texture, width, height));
		texture
	}

	/// A host's picture is taken away.
	pub fn drop_host_picture(&mut self, url: &str) -> bool {
		let Some((texture, _, _)) = self.host_pictures.remove(url) else { return false };
		self.freed.push(texture);
		true
	}

	pub fn host_picture(&self, url: &str) -> Option<Held> {
		self.host_pictures.get(url).copied()
	}

	/// The texture an image fill's picture goes in.
	pub fn put_image(&mut self, url: &str, width: u32, height: u32) -> u32 {
		let texture = self.images.get(url).map(|held| held.0).unwrap_or_else(|| self.new_texture());
		self.images.insert(url.to_owned(), (texture, width, height));
		texture
	}

	/// An image fill's picture is let go of.
	pub fn drop_image(&mut self, url: &str) {
		if let Some((texture, _, _)) = self.images.remove(url) {
			self.freed.push(texture);
		}
	}

	pub fn image(&self, url: &str) -> Option<Held> {
		self.images.get(url).copied()
	}

	// ---- tiles

	/// A tile's picture arrived: the texture to put it in.
	pub fn tile_texture(&mut self, key: Key) -> u32 {
		if let Some((texture, _)) = self.tiles.get(&key) {
			return *texture;
		}
		let texture = self.new_texture();
		self.tiles.insert(key, (texture, self.frame));
		self.scales = None;
		texture
	}

	pub fn tile_count(&self) -> usize {
		self.tiles.len()
	}

	/// The worker let go of these tiles (they were stale at a scale no longer in use).
	pub fn forget_tiles(&mut self, keys: &[Key]) {
		for key in keys {
			if let Some((texture, _)) = self.tiles.remove(key) {
				self.freed.push(texture);
			}
		}
		self.scales = None;
	}

	/// Every tile is of a drawing that is no more (another theme, the document read again).
	pub fn forget_all_tiles(&mut self) {
		self.freed.extend(self.tiles.drain().map(|(_, (texture, _))| texture));
		self.scales = None;
		self.shown = None;
	}

	/// Lets go of the tiles past the budget that were drawn longest ago and not in the last frame.
	/// Answers the ones let go, for the worker to paint again when they are wanted.
	pub fn evict(&mut self) -> Vec<Key> {
		if self.tiles.len() <= self.budget {
			return Vec::new();
		}
		let mut old: Vec<(u64, Key)> = self.tiles.iter().filter(|(_, (_, used))| *used < self.frame).map(|(key, (_, used))| (*used, *key)).collect();
		old.sort();
		let excess = self.tiles.len() - self.budget;
		let gone: Vec<Key> = old.into_iter().take(excess).map(|(_, key)| key).collect();
		self.forget_tiles(&gone);
		gone
	}

	/// Lets go of the tiles kept for a gesture, once there has been none for a while: the levels
	/// between, and what lies beyond the window's ring. The window's own stay, with the coarsest
	/// level, which a zoom out shows first. Answers the ones let go.
	pub fn rest(&mut self, camera: Camera, width: f64, height: f64) -> Vec<Key> {
		let Some(shown) = self.shown else { return Vec::new() };
		let coarsest = self.tiles.keys().map(|key| f32::from_bits(key.scale)).fold(f32::INFINITY, f32::min).to_bits();
		let ring = TILE as f64 / f32::from_bits(shown) as f64;
		let window = view(camera, width, height);
		let near = Rect { x: window.x - ring, y: window.y - ring, w: window.w + ring * 2.0, h: window.h + ring * 2.0 };
		let gone: Vec<Key> = self.tiles.keys().filter(|key| key.scale != coarsest && !(key.scale == shown && key.area().meets(&near))).copied().collect();
		self.forget_tiles(&gone);
		gone
	}

	/// Whether every tile the window needs at `scale` is held.
	pub fn covers(&self, camera: Camera, width: f64, height: f64, scale: f32) -> bool {
		Grid::covering(&view(camera, width, height), scale, 0).iter().all(|key| self.tiles.contains_key(key))
	}

	/// The tiles for a window `width` by `height` CSS pixels on a screen of `dpr` device pixels each,
	/// wanted at `want` target pixels a canvas unit, onto whole device pixels. `show_now` shows the
	/// level wanted whether or not it covers the window yet.
	#[allow(clippy::too_many_arguments)]
	pub fn tiles(&mut self, camera: Camera, dpr: f64, width: f64, height: f64, want: f32, show_now: bool, ops: &mut Vec<Op>) {
		self.frame += 1;
		// Room for three windows of tiles at this screen's size, with the ring round them.
		let across = (width * dpr / TILE as f64).ceil() as usize + 2;
		let down = (height * dpr / TILE as f64).ceil() as usize + 2;
		self.budget = (3 * across * down).max(MIN_TILES);
		let window = view(camera, width, height);
		let scale = camera.zoom * dpr;
		let snap = |r: &Rect| {
			let x0 = ((r.x - camera.x) * scale).round();
			let y0 = ((r.y - camera.y) * scale).round();
			let x1 = ((r.right() - camera.x) * scale).round();
			let y1 = ((r.bottom() - camera.y) * scale).round();
			(x0 as f32, y0 as f32, (x1 - x0) as f32, (y1 - y0) as f32)
		};
		let wanted = want.to_bits();
		let places = Grid::covering(&window, want, 0);
		if self.shown != Some(wanted) && (self.shown.is_none() || show_now || places.iter().all(|key| self.tiles.contains_key(key))) {
			self.shown = Some(wanted);
		}
		let shown = self.shown.unwrap_or(wanted);
		let scales = match self.scales.take() {
			Some((for_levels, scales)) if for_levels == (wanted, shown) => scales,
			_ => {
				// The other levels held: nearest the scale wanted first, sharper before blurrier at the same distance.
				let mut scales: Vec<u32> =
					self.tiles.keys().map(|key| key.scale).filter(|&held| held != shown && held != wanted).collect::<HashSet<_>>().into_iter().collect();
				scales.sort_by(|a, b| {
					let distance = |bits: u32| ((f32::from_bits(bits) as f64).ln() - (want as f64).ln()).abs();
					distance(*a).total_cmp(&distance(*b)).then(f32::from_bits(*b).total_cmp(&f32::from_bits(*a)))
				});
				scales
			}
		};
		for key in places {
			let place = key.area();
			if self.masked.is_some_and(|masked| place.meets(&masked)) {
				continue;
			}
			if self.draw_at(&place, shown, true, &snap, ops) || scales.iter().any(|&level| self.draw_at(&place, level, true, &snap, ops)) {
				continue;
			}
			// Nothing covers it whole: what there is of the level shown, or of the nearest level with any of it.
			let _ = self.draw_at(&place, shown, false, &snap, ops) || scales.iter().any(|&level| self.draw_at(&place, level, false, &snap, ops));
		}
		self.scales = Some(((wanted, shown), scales));
	}

	/// Draws `place` from the tiles of one level, cut to it, if they cover it whole: one coarser
	/// tile, two or four where it straddles them, or the sharper ones that lie in it. False, and
	/// nothing drawn, if any is missing; unless not `whole`, when those held are drawn, and false
	/// only if none is.
	fn draw_at(&mut self, place: &Rect, level: u32, whole: bool, snap: &dyn Fn(&Rect) -> (f32, f32, f32, f32), ops: &mut Vec<Op>) -> bool {
		let side = TILE as f64 / f32::from_bits(level) as f64;
		// The place's edges lie on another grid: a hair of overlap is not a tile it needs.
		let hair = side * 1e-6;
		let (x0, y0) = (((place.x + hair) / side).floor(), ((place.y + hair) / side).floor());
		let (x1, y1) = (((place.right() - hair) / side).ceil(), ((place.bottom() - hair) / side).ceil());
		let count = (x1 - x0) * (y1 - y0);
		if count.is_nan() || count > 256.0 {
			return false;
		}
		let keys = || (y0 as i32..y1 as i32).flat_map(move |y| (x0 as i32..x1 as i32).map(move |x| Key { scale: level, x, y }));
		let held = if whole { keys().all(|key| self.tiles.contains_key(&key)) } else { keys().any(|key| self.tiles.contains_key(&key)) };
		if !held {
			return false;
		}
		for key in keys() {
			let Some((texture, used)) = self.tiles.get_mut(&key) else { continue };
			*used = self.frame;
			let area = key.area();
			let (left, top) = (area.x.max(place.x), area.y.max(place.y));
			let cut = Rect { x: left, y: top, w: area.right().min(place.right()) - left, h: area.bottom().min(place.bottom()) - top };
			if cut.w <= 0.0 || cut.h <= 0.0 {
				continue;
			}
			let uv = [
				((cut.x - area.x) / area.w) as f32,
				((cut.y - area.y) / area.h) as f32,
				((cut.right() - area.x) / area.w) as f32,
				((cut.bottom() - area.y) / area.h) as f32,
			];
			let (x, y, w, h) = snap(&cut);
			ops.push(Op::Picture { texture: *texture, x, y, w, h, uv, opacity: 1.0 });
		}
		true
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	const HOME: Camera = Camera { x: 0.0, y: 0.0, zoom: 1.0 };

	fn pictures(ops: &[Op]) -> Vec<(u32, f32, f32, f32, f32)> {
		ops.iter().filter_map(|op| if let Op::Picture { texture, x, y, w, h, .. } = op { Some((*texture, *x, *y, *w, *h)) } else { None }).collect()
	}

	fn key(scale: f32, x: i32, y: i32) -> Key {
		Key { scale: scale.to_bits(), x, y }
	}

	#[test]
	fn tiles_are_laid_edge_to_edge_on_whole_pixels() {
		let mut screen = Screen::new();
		let (a, b) = (screen.tile_texture(key(1.0, 0, 0)), screen.tile_texture(key(1.0, 1, 0)));
		assert_eq!(screen.tile_texture(key(1.0, 0, 0)), a, "a tile keeps its texture");
		let mut ops = Vec::new();
		screen.tiles(Camera { x: 10.4, y: 0.0, zoom: 1.0 }, 1.0, 800.0, 400.0, 1.0, false, &mut ops);
		assert_eq!(pictures(&ops), vec![(a, -10.0, 0.0, 512.0, 512.0), (b, 502.0, 0.0, 512.0, 512.0)]);
		assert!(screen.covers(HOME, 800.0, 400.0, 1.0));
		assert!(!screen.covers(HOME, 1200.0, 400.0, 1.0));
	}

	#[test]
	fn a_new_level_is_shown_only_once_it_covers_the_window_and_then_alone() {
		let mut screen = Screen::new();
		let old = screen.tile_texture(key(1.0, 0, 0));
		let mut ops = Vec::new();
		screen.tiles(HOME, 1.0, 400.0, 400.0, 1.0, false, &mut ops);
		assert_eq!(pictures(&ops).len(), 1);
		// zoomed to 2: the window needs four tiles at scale 2; with one, the old level is stretched
		let zoomed = Camera { x: 0.0, y: 0.0, zoom: 2.0 };
		let first = screen.tile_texture(key(2.0, 0, 0));
		ops.clear();
		screen.tiles(zoomed, 1.0, 800.0, 800.0, 2.0, false, &mut ops);
		assert!(pictures(&ops).iter().all(|picture| picture.0 == old), "{:?}", pictures(&ops));
		assert_eq!(pictures(&ops).len(), 4, "each place of the new grid cut from the old tile");
		// all four in: the new level, alone
		let rest: Vec<u32> = [(1, 0), (0, 1), (1, 1)].into_iter().map(|(x, y)| screen.tile_texture(key(2.0, x, y))).collect();
		ops.clear();
		screen.tiles(zoomed, 1.0, 800.0, 800.0, 2.0, false, &mut ops);
		let drawn: Vec<u32> = pictures(&ops).iter().map(|picture| picture.0).collect();
		assert!(drawn.contains(&first) && rest.iter().all(|texture| drawn.contains(texture)) && !drawn.contains(&old));
	}

	#[test]
	fn at_rest_the_levels_between_and_what_is_far_off_go() {
		let mut screen = Screen::new();
		for key in [key(0.1, 0, 0), key(0.5, 0, 0), key(1.0, 0, 0), key(1.0, 1, 0), key(1.0, 9, 0)] {
			screen.tile_texture(key);
		}
		screen.tiles(HOME, 1.0, 400.0, 400.0, 1.0, false, &mut Vec::new());
		let mut gone = screen.rest(HOME, 400.0, 400.0);
		gone.sort();
		assert_eq!(gone, [key(0.5, 0, 0), key(1.0, 9, 0)]);
		assert_eq!((screen.tile_count(), screen.freed.len()), (3, 2));
		assert!(screen.rest(HOME, 400.0, 400.0).is_empty());
	}

	#[test]
	fn the_level_wanted_can_be_shown_before_it_is_whole() {
		let mut screen = Screen::new();
		let old = screen.tile_texture(key(1.0, 0, 0));
		let mut ops = Vec::new();
		screen.tiles(HOME, 1.0, 400.0, 400.0, 1.0, false, &mut ops);
		let new = screen.tile_texture(key(2.0, 0, 0));
		ops.clear();
		screen.tiles(Camera { x: 0.0, y: 0.0, zoom: 2.0 }, 1.0, 800.0, 800.0, 2.0, true, &mut ops);
		let drawn: Vec<u32> = pictures(&ops).iter().map(|picture| picture.0).collect();
		assert_eq!(drawn.iter().filter(|texture| **texture == new).count(), 1);
		assert_eq!(drawn.iter().filter(|texture| **texture == old).count(), 3, "the places it lacks come from the level before");
	}

	#[test]
	fn tiles_past_the_budget_go_but_never_one_on_screen() {
		let mut screen = Screen::new();
		for y in 0..20 {
			for x in 0..10 {
				screen.tile_texture(key(1.0, x, y));
			}
		}
		let mut ops = Vec::new();
		screen.tiles(HOME, 1.0, 1024.0, 1024.0, 1.0, false, &mut ops);
		let on_screen = pictures(&ops).len();
		let gone = screen.evict();
		assert_eq!(screen.tile_count(), MIN_TILES);
		assert_eq!(gone.len(), 200 - MIN_TILES);
		assert_eq!(screen.freed.len(), gone.len());
		ops.clear();
		screen.tiles(HOME, 1.0, 1024.0, 1024.0, 1.0, false, &mut ops);
		assert_eq!(pictures(&ops).len(), on_screen, "what the window shows is all still there");
	}

	#[test]
	fn a_hosts_picture_keeps_its_texture_until_it_is_taken_away() {
		let mut screen = Screen::new();
		let texture = screen.put_host_picture("#card/pricing", 640, 400);
		assert_eq!(screen.host_picture("#card/pricing"), Some((texture, 640, 400)));
		assert_eq!(screen.put_host_picture("#card/pricing", 320, 200), texture, "a newer picture goes in the same texture");
		assert_eq!(screen.host_picture("#card/pricing"), Some((texture, 320, 200)));
		assert!(screen.drop_host_picture("#card/pricing"));
		assert_eq!((screen.host_picture("#card/pricing"), screen.freed.as_slice()), (None, &[texture][..]));
		assert!(!screen.drop_host_picture("#card/pricing"));
	}
}
