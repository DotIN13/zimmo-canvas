//! The worker's half of the engine: the same canvas, kept in step by the page's notes, painted as
//! tiles off the page's thread (spec 6).
//!
//! The page owns the document. After every change it sends the worker a note (`notes.rs`): the
//! changes themselves, the camera, what a drag has lifted, the theme. The worker lays the same
//! document out with the same fonts and paints the tiles the camera needs, the middle of the
//! window first; a tile whose items changed is painted again. Each tile goes back to the page as a
//! picture, and the page lays them on the screen in its own frame.
//!
//! What a drag carries is left out of the tiles (the page draws it live). When it is put down its
//! tiles are painted with it again, and only then is the page told it has landed, so it never
//! blinks out between the two.

use crate::camera::{Camera, view};
use crate::fills::Fills;
use crate::wire;
use engine_doc::Document;
use engine_paint::hosts::Caption;
use engine_paint::links::LinkLayer;
use engine_paint::list::{Color, DrawList};
use engine_paint::look::Look;
use engine_paint::painter::{Context, IconShape, Pictures, paint_area};
use engine_paint::tiles::{Grid, Key, TILE, overview_scale, scale_for};
use engine_scene::hosts::host_of;
use engine_scene::{Rect, Scene, Updated};
use engine_text::Text;
use engine_text::atlas::Atlas;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

/// What the page last said it is looking at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Looking {
	pub camera: Camera,
	/// Device pixels a CSS pixel.
	pub dpr: f64,
	pub width: f64,
	pub height: f64,
	/// The zoom is changing: tiles are painted at the power of two under it, to be stretched.
	pub zooming: bool,
}

impl Looking {
	fn scale(&self) -> f32 {
		scale_for(self.camera.zoom * self.dpr, self.zooming)
	}

	fn window(&self) -> Rect {
		view(self.camera, self.width, self.height)
	}
}

/// A picture of part of the canvas to paint: the area, the scale, and the picture's size in pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PicturePlan {
	pub area: Rect,
	pub scale: f64,
	pub width: u32,
	pub height: u32,
	/// What lies behind the drawing: the canvas's ground for a whole canvas, nothing for one item.
	pub ground: Color,
}

pub struct TilePainter {
	canvas: String,
	document: Document,
	scene: Scene,
	text: Text,
	pub atlas: RefCell<Atlas>,
	grid: Grid,
	dark: bool,
	looking: Option<Looking>,
	/// The pictures image fills name.
	fills: Fills,
	/// Icons by key, and the keys asked for that have not come.
	icons: HashMap<String, IconShape>,
	wanted_icons: Vec<String>,
	/// What the page has said of hosts, by url: a portal's title and when it changed.
	captions: HashMap<String, Caption>,
	/// The tiles painted without a picture, by its address, while it was not yet here.
	missing: HashMap<String, Vec<Key>>,
	next_texture: u32,
	/// Items the page is moving: left out of the tiles until they land.
	lifted: HashSet<String>,
	/// Items put down, with the areas they are painted on: the page hears when those are painted.
	landing: Vec<(Vec<String>, Vec<Rect>)>,
	/// The page's last mark, and whether it was answered: once the window is painted with all that came before it.
	marked: Option<u64>,
	/// Items whose words are not drawn (a text field is open over them), and hrefs drawn as broken.
	mute: HashSet<String>,
	broken: HashSet<String>,
	/// The scale tiles were last asked for at.
	scale: f32,
	/// Stale tiles at other scales, let go of: the page drops them too.
	discarded: Vec<Key>,
	version: u64,
	/// A font arrived since the last paint: everything is laid out and painted again, once for
	/// however many came.
	relayout: bool,
	/// The document changed since the last paint at rest: a picture may have lost the last item that named it.
	edited: bool,
}

impl TilePainter {
	pub fn new(canvas: &str, pen: &Value, dark: bool) -> Result<TilePainter, String> {
		let document = Document::from_json(pen.clone()).map_err(|e| e.0)?;
		let text = Text::new();
		let scene = Scene::named(canvas, &document, dark, &text);
		Ok(TilePainter {
			canvas: canvas.to_owned(),
			document,
			scene,
			text,
			atlas: RefCell::new(Atlas::new()),
			grid: Grid::new(4096, 1),
			dark,
			looking: None,
			fills: Fills::default(),
			icons: HashMap::new(),
			wanted_icons: Vec::new(),
			captions: HashMap::new(),
			missing: HashMap::new(),
			next_texture: 0x4000_0000,
			lifted: HashSet::new(),
			landing: Vec::new(),
			marked: None,
			mute: HashSet::new(),
			broken: HashSet::new(),
			scale: 1.0,
			discarded: Vec::new(),
			version: 0,
			relayout: false,
			edited: false,
		})
	}

	// ---- what the page says

	/// A font file: everything is laid out and painted again at the next paint.
	pub fn add_font(&mut self, bytes: Vec<u8>) {
		self.text.add_font_file(bytes);
		self.relayout = true;
	}

	/// A font file for a script the canvas's words called for ("chinese", "emoji").
	pub fn add_script_font(&mut self, script: &str, bytes: Vec<u8>) {
		self.relayout |= crate::scripts::add_font(&mut self.text, script, bytes);
	}

	/// One note from the page. An error means the worker has lost its place (a note was missed):
	/// the page is asked for the whole document.
	pub fn take(&mut self, note: &Value) -> Result<(), String> {
		let ids = |key: &str| -> HashSet<String> {
			note.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect()).unwrap_or_default()
		};
		match note.get("type").and_then(Value::as_str).unwrap_or("") {
			"document" => {
				let dark = note.get("dark").and_then(Value::as_bool).unwrap_or(self.dark);
				self.reload(note.get("pen").unwrap_or(&Value::Null), dark, note.get("generation").and_then(Value::as_u64).unwrap_or(0))
			}
			"changes" => {
				let generation = note.get("generation").and_then(Value::as_u64).unwrap_or(0);
				if generation != self.document.generation + 1 {
					return Err(format!("change {generation} came after {}", self.document.generation));
				}
				let changes = wire::read(note.get("changes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]))?;
				self.settle();
				let applied = self.document.apply(&changes).map_err(|e| e.0)?;
				let updated = self.scene.update(&self.document, Some(&applied), &self.text);
				self.invalidate(&updated);
				self.edited = true;
				Ok(())
			}
			"camera" => {
				let number = |key: &str| note.get(key).and_then(Value::as_f64).filter(|n| n.is_finite());
				let (Some(x), Some(y), Some(zoom), Some(width), Some(height)) =
					(number("x"), number("y"), number("zoom").filter(|zoom| *zoom > 0.0), number("width"), number("height"))
				else {
					return Ok(());
				};
				self.looking = Some(Looking {
					camera: Camera { x, y, zoom },
					dpr: number("dpr").unwrap_or(1.0),
					width,
					height,
					zooming: note.get("zooming").and_then(Value::as_bool).unwrap_or(false),
				});
				Ok(())
			}
			"lifted" => {
				self.lift(ids("ids"));
				Ok(())
			}
			"mark" => {
				self.marked = note.get("mark").and_then(Value::as_u64);
				Ok(())
			}
			"marks" => {
				let (mute, broken) = (ids("mute"), ids("broken"));
				if broken != self.broken {
					// a broken link may be a chip, an arrow, a link item or words anywhere: all of it again
					self.broken = broken;
					self.version += 1;
					self.grid.invalidate_all();
				}
				for id in mute.symmetric_difference(&self.mute) {
					if let Some(area) = self.scene.extent_of(id) {
						self.grid.invalidate(&area);
					}
				}
				self.mute = mute;
				let captions = captions_of(note.get("captions"));
				if captions != self.captions {
					// the hosts whose words changed are painted again
					let changed: HashSet<&String> = captions
						.iter()
						.filter(|(url, caption)| self.captions.get(*url) != Some(caption))
						.map(|(url, _)| url)
						.chain(self.captions.keys().filter(|url| !captions.contains_key(*url)))
						.collect();
					for (root, index) in self.scene.hosts() {
						let root = &self.scene.roots[root as usize];
						if host_of(&root.tree.items[index as usize]).is_some_and(|host| changed.contains(&host.url)) {
							self.grid.invalidate(&root.ink[index as usize]);
						}
					}
					self.version += 1;
					self.captions = captions;
				}
				Ok(())
			}
			"images" => {
				// what a drag lifted is drawn by the page, which has no copy of these pictures
				for image in note.get("images").and_then(Value::as_array).into_iter().flatten() {
					if let (Some(url), Some(longer)) = (image.get("url").and_then(Value::as_str), image.get("longer").and_then(Value::as_f64)) {
						self.fills.page_asks(url, longer);
					}
				}
				Ok(())
			}
			"dropped" => {
				for key in note.get("tiles").and_then(Value::as_array).into_iter().flatten().filter_map(key_of) {
					self.grid.forget(&key);
				}
				Ok(())
			}
			other => Err(format!("no note is called \"{other}\"")),
		}
	}

	/// Starts again from the whole document: the first note, a missed one, or another theme.
	fn reload(&mut self, pen: &Value, dark: bool, generation: u64) -> Result<(), String> {
		self.document = Document::from_json(pen.clone()).map_err(|e| e.0)?;
		self.document.generation = generation;
		self.dark = dark;
		self.scene = Scene::named(&self.canvas, &self.document, dark, &self.text);
		self.version += 1;
		self.grid.invalidate_all();
		self.missing.clear();
		self.relayout = false;
		self.edited = true;
		Ok(())
	}

	/// What fonts that arrived since the last paint call for, done once.
	fn settle(&mut self) {
		if self.relayout {
			self.scene.update(&self.document, None, &self.text);
			self.version += 1;
			self.grid.invalidate_all();
			self.relayout = false;
		}
	}

	/// A picture for an image fill arrived, already in `texture`: its own size, and the longer side
	/// of what is kept of it.
	pub fn put_image(&mut self, url: &str, texture: u32, size: (u32, u32), longer: u32) {
		self.fills.put(url, texture, size, longer);
		// only the tiles painted without it, or with a smaller one, are painted again
		for key in self.missing.remove(url).unwrap_or_default() {
			if let Some(tile) = self.grid.tiles.get_mut(&key) {
				tile.dirty = true;
			}
		}
	}

	/// A texture for a picture about to be put.
	pub fn new_texture(&mut self) -> u32 {
		self.next_texture += 1;
		self.next_texture
	}

	/// The pictures to fetch, each with the longer side to keep of it: asked for since the last call.
	pub fn take_wanted(&mut self) -> Vec<(String, u32)> {
		self.fills.take_wanted()
	}

	/// The pictures let go of since the last call, for the page to let go of too.
	pub fn take_gone(&mut self) -> Vec<String> {
		self.fills.take_gone()
	}

	/// The textures pictures no longer use since the last call.
	pub fn take_freed(&mut self) -> Vec<u32> {
		self.fills.take_freed()
	}

	/// The icons asked for since the last call that have not come, by key (`library|name|weight`).
	pub fn take_wanted_icons(&mut self) -> Vec<String> {
		let mut seen = HashSet::new();
		let wanted: Vec<String> = self.wanted_icons.drain(..).filter(|key| !self.icons.contains_key(key) && seen.insert(key.clone())).collect();
		wanted
	}

	/// An icon's paths arrived (none: there is no such icon, and it is not asked for again). The
	/// tiles painted without it are painted again.
	pub fn put_icon(&mut self, key: &str, paths: &[String]) {
		self.icons.insert(key.to_owned(), IconShape::strokes(paths, ICON_STROKE));
		for tile in self.missing.remove(&format!("icon:{key}")).unwrap_or_default() {
			if let Some(tile) = self.grid.tiles.get_mut(&tile) {
				tile.dirty = true;
			}
		}
	}

	// ---- what is painted again

	/// The tiles a change reaches are painted again: in a root laid out again, what each changed
	/// item painted before and paints now, so a word changed in a big frame repaints that word's
	/// tiles, not the frame's. What is lifted changes nothing: it is not in the tiles.
	fn invalidate(&mut self, updated: &Updated) {
		self.version += 1;
		for area in reached(&self.scene, updated, &self.lifted) {
			self.grid.invalidate(&area);
		}
		self.discard_stale();
	}

	/// Stale tiles at scales other than the one in use are let go of rather than kept: shown as a
	/// stand-in they would show what was there before.
	fn discard_stale(&mut self) {
		let current = self.scale.to_bits();
		let overview = self.scene.extent().map(|extent| overview_scale(&extent).to_bits());
		let stale: Vec<Key> =
			self.grid.tiles.iter().filter(|(key, tile)| tile.dirty && key.scale != current && Some(key.scale) != overview).map(|(key, _)| *key).collect();
		for key in stale {
			self.grid.forget(&key);
			self.discarded.push(key);
		}
	}

	/// The tiles let go of since the last call, for the page to drop too.
	pub fn take_discarded(&mut self) -> Vec<Key> {
		std::mem::take(&mut self.discarded)
	}

	/// The page lifted these items and no others. The newly lifted leave the tiles; the ones put
	/// down come back into them, and are named by `take_landed` once they have.
	fn lift(&mut self, ids: HashSet<String>) {
		let taken: Vec<String> = ids.difference(&self.lifted).cloned().collect();
		let put_down: Vec<String> = self.lifted.difference(&ids).cloned().collect();
		self.lifted = ids;
		for id in &taken {
			for area in ink_of(&self.scene, id) {
				self.grid.invalidate(&area);
			}
		}
		if !put_down.is_empty() {
			let areas: Vec<Rect> = put_down.iter().flat_map(|id| ink_of(&self.scene, id)).collect();
			for area in &areas {
				self.grid.invalidate(area);
			}
			self.landing.push((put_down, areas));
		}
		if !taken.is_empty() || !self.landing.is_empty() {
			self.version += 1;
		}
	}

	/// The items put down whose tiles in the window have all been painted with them again.
	pub fn take_landed(&mut self) -> Vec<String> {
		let Some(looking) = self.looking else { return self.landing.drain(..).flat_map(|(ids, _)| ids).collect() };
		let window = Grid::covering(&looking.window(), looking.scale(), 0);
		let grid = &self.grid;
		let waiting = |areas: &[Rect]| {
			window
				.iter()
				.any(|key| areas.iter().any(|area| area.meets(&key.area())) && grid.tiles.get(key).is_none_or(|tile| tile.dirty || tile.texture.is_none()))
		};
		let mut landed = Vec::new();
		self.landing.retain(|(ids, areas)| {
			if waiting(areas) {
				return true;
			}
			landed.extend(ids.iter().cloned());
			false
		});
		landed
	}

	/// The page's last mark, once every tile in the window has been painted with what came before it.
	pub fn take_caught_up(&mut self) -> Option<u64> {
		if self.marked.is_some() && self.window_left() == 0 { self.marked.take() } else { None }
	}

	// ---- painting

	fn context<'a>(&'a self, skip: &'a HashSet<String>, image: Pictures<'a>, links: LinkLayer) -> Context<'a> {
		let mut ctx = Context::new(&self.scene, skip, image).with_text(&self.text, &self.atlas);
		ctx.links = links;
		ctx.mute = Some(&self.mute);
		ctx.broken = Some(&self.broken);
		ctx.icons = Some(&self.icons);
		ctx.captions = Some(&self.captions);
		ctx
	}

	/// Paints the next tiles the window needs, missing ones first and the middle first, each handed
	/// to `draw` with the glyph texture as soon as its list is built, so it is drawn before the next
	/// one can replace a glyph it uses. Answers how many were painted.
	pub fn paint(&mut self, limit: usize, draw: &mut dyn FnMut(Key, DrawList, &mut Atlas)) -> usize {
		let Some(looking) = self.looking else { return 0 };
		self.settle();
		let scale = looking.scale();
		// A new scale: the stale tiles of the others are let go of now, as an edit lets them go.
		if scale.to_bits() != self.scale.to_bits() {
			self.scale = scale;
			self.discard_stale();
		}
		let window = looking.window();
		// While the page holds items lifted, only what is on screen is painted: the border and the
		// overview are not seen until a pan or a zoom out, and wait for the drop.
		let holding = !self.lifted.is_empty();
		let wanted = if holding { Grid::covering(&window, scale, 0) } else { Grid::wanted(&window, scale) };
		let mut keys = self.grid.to_paint(&wanted, limit);
		// Once the window has all it needs, the overview: the whole canvas at one small scale, so a
		// zoom out always has something to show.
		if keys.len() < limit
			&& !holding
			&& let Some(extent) = self.scene.extent()
		{
			// a small canvas's overview is at the window's own scale: no tile is painted twice for that
			let overview: Vec<Key> = Grid::covering(&extent, overview_scale(&extent), 0).into_iter().filter(|key| !keys.contains(key)).collect();
			keys.extend(self.grid.to_paint(&overview, limit - keys.len()));
		}
		let fills = &self.fills;
		let image = |url: &str| fills.get(url);
		// the tiles lie under the cards: what must show above one is the overlays canvas's to draw
		let ctx = self.context(&self.lifted, &image, LinkLayer::Under);
		let mut missing: Vec<(String, Key)> = Vec::new();
		let mut shown: Vec<(String, f64, Key)> = Vec::new();
		let count = keys.len();
		for key in keys {
			let list = built(&self.atlas, || paint_area(&ctx, key.area(), key.scale(), Color::TRANSPARENT));
			// The icons this tile was painted without: it is painted again when they come.
			missing.extend(ctx.wanted.borrow_mut().drain(..).filter(|wanted| wanted.starts_with("icon:")).map(|icon| (icon, key)));
			shown.extend(ctx.drawn.borrow_mut().drain(..).map(|(url, pixels)| (url, pixels, key)));
			draw(key, list, &mut self.atlas.borrow_mut());
		}
		drop(ctx);
		self.wanted_icons.extend(missing.iter().filter_map(|(icon, _)| icon.strip_prefix("icon:")).map(str::to_owned));
		// The pictures it was painted without, or with one too small for it: again when they come.
		missing.extend(shown.into_iter().filter(|(url, pixels, _)| self.fills.drawn(url, *pixels)).map(|(url, _, key)| (url, key)));
		// With the tiles painted, what is kept is gone through; while a drag holds items the page draws
		// them from its own copies, and none goes.
		if count < limit && !holding {
			let near = Rect { x: window.x - window.w, y: window.y - window.h, w: window.w * 3.0, h: window.h * 3.0 };
			if std::mem::take(&mut self.edited) {
				self.fills.keep_named(&self.scene);
			}
			self.fills.trim(&self.scene, &near, f64::from(scale));
		}
		for (url, key) in missing {
			let keys = self.missing.entry(url).or_default();
			if !keys.contains(&key) {
				keys.push(key);
			}
		}
		count
	}

	/// The tile was painted and handed over.
	pub fn sent(&mut self, key: Key) {
		self.grid.painted(key, self.version);
	}

	/// How many tiles the window itself still needs at the scale it wants: missing, or stale.
	pub fn window_left(&self) -> usize {
		let Some(looking) = self.looking else { return 0 };
		Grid::covering(&looking.window(), looking.scale(), 0)
			.iter()
			.filter(|key| self.grid.tiles.get(key).is_none_or(|tile| tile.dirty || tile.texture.is_none()))
			.count()
	}

	// ---- pictures (spec C.3)

	/// How to picture what a URL names, to fit `width` by `height` pixels: `#canvas/<this canvas>`
	/// is everything drawn, `#item/<this canvas>/<id>` one item and what is in it. None for a URL
	/// that names nothing here, or nothing with any size.
	pub fn picture_plan(&self, url: &str, width: u32, height: u32) -> Option<PicturePlan> {
		let look = Look::of(self.dark);
		let (area, ground) = match url.strip_prefix("#canvas/") {
			Some(name) if name == self.canvas => (self.scene.extent()?, Color::straight(look.desk, 1.0)),
			Some(_) => return None,
			None => (self.scene.extent_of(engine_scene::links::item_named(url, &self.canvas)?)?, Color::TRANSPARENT),
		};
		if area.w <= 0.0 || area.h <= 0.0 || width == 0 || height == 0 {
			return None;
		}
		let scale = (width as f64 / area.w).min(height as f64 / area.h);
		Some(PicturePlan {
			area,
			scale,
			width: ((area.w * scale).round() as u32).clamp(1, width),
			height: ((area.h * scale).round() as u32).clamp(1, height),
			ground,
		})
	}

	/// Paints a picture as tiles, each handed to `draw` with its column and row; the caller lays
	/// them side by side. Everything is in it, lifted or not.
	pub fn paint_picture(&mut self, plan: &PicturePlan, draw: &mut dyn FnMut(u32, u32, DrawList, &mut Atlas)) {
		self.settle();
		let fills = &self.fills;
		let image = |url: &str| fills.get(url);
		let none = HashSet::new();
		let ctx = self.context(&none, &image, LinkLayer::All);
		let side = TILE as f64 / plan.scale;
		for row in 0..plan.height.div_ceil(TILE) {
			for column in 0..plan.width.div_ceil(TILE) {
				let area = Rect { x: plan.area.x + column as f64 * side, y: plan.area.y + row as f64 * side, w: side, h: side };
				let list = built(&self.atlas, || paint_area(&ctx, area, plan.scale, plan.ground));
				draw(column, row, list, &mut self.atlas.borrow_mut());
			}
		}
	}
}

/// What a change to the scene paints on, before and after it, but for what is lifted.
pub fn reached(scene: &Scene, updated: &Updated, lifted: &HashSet<String>) -> Vec<Rect> {
	let mut areas = Vec::new();
	for (handle, before) in &updated.roots {
		let root = scene.root(*handle);
		let was = updated.old.iter().find(|old| old.handle == *handle);
		if let (Some(root), Some(was)) = (root, was)
			&& let Some(changed) = root.changed_ink_but(was, &|id| lifted.contains(id))
		{
			areas.extend(changed);
			continue;
		}
		areas.extend(*before);
		areas.extend(root.map(|root| root.extent));
	}
	areas.extend(updated.removed.iter().map(|(_, extent)| *extent));
	areas.extend(updated.links.iter().filter(|ink| !lifted.contains(&ink.from) && !ink.to.as_ref().is_some_and(|to| lifted.contains(to))).map(|ink| ink.area));
	areas
}

/// What an item and the links joined to it paint on.
pub fn ink_of(scene: &Scene, id: &str) -> Vec<Rect> {
	let mut areas: Vec<Rect> = scene.extent_of(id).into_iter().collect();
	areas.extend(scene.links.arrows.iter().filter(|arrow| arrow.from == id || arrow.to == id).map(|arrow| arrow.ink));
	areas.extend(scene.links.chips.iter().filter(|chip| chip.item == id).map(|chip| chip.rect));
	areas
}

/// A draw list built with the glyph texture, built again if the texture had to push out glyphs the
/// list itself uses (it was full of them alone).
pub fn built(atlas: &RefCell<Atlas>, build: impl Fn() -> DrawList) -> DrawList {
	let mut list = DrawList::default();
	for _ in 0..3 {
		atlas.borrow_mut().begin();
		list = build();
		if !atlas.borrow_mut().take_overflow() {
			break;
		}
	}
	list
}

/// The width of an icon's lines in its own 24 by 24 box: lucide's.
pub const ICON_STROKE: f32 = 2.0;

/// The words the page gave for hosts, as a note carries them: `{ "<url>": { "title", "detail" } }`.
pub fn captions_of(value: Option<&Value>) -> HashMap<String, Caption> {
	let words = |caption: &Value, key: &str| caption.get(key).and_then(Value::as_str).map(str::to_owned);
	value
		.and_then(Value::as_object)
		.map(|captions| {
			captions.iter().map(|(url, caption)| (url.clone(), Caption { title: words(caption, "title"), detail: words(caption, "detail") })).collect()
		})
		.unwrap_or_default()
}

pub fn captions_json(captions: &HashMap<String, Caption>) -> Value {
	let mut urls: Vec<&String> = captions.keys().collect();
	urls.sort();
	Value::Object(urls.into_iter().map(|url| (url.clone(), serde_json::json!({ "title": captions[url].title, "detail": captions[url].detail }))).collect())
}

/// A tile's key from `[scale bits, x, y]`.
pub fn key_of(value: &Value) -> Option<Key> {
	let list = value.as_array()?;
	Some(Key { scale: list.first()?.as_u64()? as u32, x: list.get(1)?.as_i64()? as i32, y: list.get(2)?.as_i64()? as i32 })
}

pub fn key_json(key: &Key) -> Value {
	serde_json::json!([key.scale, key.x, key.y])
}

#[cfg(test)]
mod tests {
	use super::*;
	use engine_doc::Change;
	use engine_paint::list::Op;
	use serde_json::json;

	fn painter() -> TilePainter {
		let mut painter = TilePainter::new(
			"plan",
			&json!({ "children": [
				{ "type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
				{ "type": "rectangle", "id": "b", "x": 700, "y": 0, "width": 100, "height": 60, "fill": "#eee" },
				{ "type": "path", "id": "ab", "stroke": "#64748b", "metadata": { "type": "arrow", "start": { "item": "a" }, "end": { "item": "b" } } },
				{ "type": "rectangle", "id": "far", "x": 3000, "y": 3000, "width": 100, "height": 60, "fill": "#eee" }
			] }),
			false,
		)
		.unwrap();
		painter.take(&json!({ "type": "camera", "x": 0, "y": 0, "zoom": 1, "dpr": 1, "width": 1000, "height": 500, "zooming": false })).unwrap();
		painter
	}

	/// Paints everything wanted, as the worker does: each tile handed over, then counted as sent.
	fn paint_all(painter: &mut TilePainter) -> Vec<(Key, DrawList)> {
		let mut all = Vec::new();
		loop {
			let mut batch = Vec::new();
			painter.paint(12, &mut |key, list, _| batch.push((key, list)));
			if batch.is_empty() {
				return all;
			}
			for (key, _) in &batch {
				painter.sent(*key);
			}
			all.extend(batch);
		}
	}

	fn window_tiles(tiles: &[(Key, DrawList)]) -> Vec<(i32, i32)> {
		let mut keys: Vec<(i32, i32)> = tiles.iter().filter(|(key, _)| key.scale == 1f32.to_bits()).map(|(key, _)| (key.x, key.y)).collect();
		keys.sort();
		keys
	}

	#[test]
	fn the_window_is_painted_first_then_its_border_then_the_overview() {
		let mut painter = painter();
		assert_eq!(painter.window_left(), 2, "1000 by 500 at scale 1 is two tiles");
		let mut first = Vec::new();
		painter.paint(2, &mut |key, list, _| first.push((key, list)));
		assert_eq!(window_tiles(&first), [(0, 0), (1, 0)], "the window's own, before anything round it");
		for (key, _) in &first {
			painter.sent(*key);
		}
		assert_eq!(painter.window_left(), 0);
		let rest = paint_all(&mut painter);
		assert!(rest.iter().any(|(key, _)| key.scale == 1f32.to_bits()), "half a tile round the window");
		assert!(rest.iter().any(|(key, _)| key.scale != 1f32.to_bits()), "and the whole canvas small, for a zoom out");
		assert!(paint_all(&mut painter).is_empty(), "nothing is painted twice");
	}

	#[test]
	fn a_change_paints_again_only_the_tiles_it_reaches() {
		let mut painter = painter();
		paint_all(&mut painter);
		let moved = [Change::Set { id: "b".into(), key: "fill".into(), value: Some(json!("#f00")) }];
		painter.take(&json!({ "type": "changes", "generation": 1, "changes": wire::write(&moved) })).unwrap();
		let again = paint_all(&mut painter);
		// b is in the second tile, and its soft top edge touches the one above
		assert_eq!(window_tiles(&again), [(1, -1), (1, 0)]);
		// a note out of turn is refused, and the whole document puts the worker right
		assert!(painter.take(&json!({ "type": "changes", "generation": 5, "changes": [] })).is_err());
		painter
			.take(
				&json!({ "type": "document", "generation": 5, "dark": true, "pen": { "children": [{ "type": "rectangle", "id": "only", "width": 10, "height": 10 }] } }),
			)
			.unwrap();
		painter.take(&json!({ "type": "changes", "generation": 6, "changes": [] })).unwrap();
		assert!(!paint_all(&mut painter).is_empty(), "everything is painted again for the document read whole");
	}

	#[test]
	fn what_a_drag_lifts_leaves_the_tiles_and_lands_when_they_are_painted_with_it_again() {
		let mut painter = painter();
		let shapes = |tiles: &[(Key, DrawList)], x: i32| {
			tiles
				.iter()
				.find(|(key, _)| key.scale == 1f32.to_bits() && (key.x, key.y) == (x, 0))
				.map(|(_, list)| list.ops.iter().filter(|op| matches!(op, Op::Shape { .. })).count())
		};
		let first = paint_all(&mut painter);
		assert_eq!((shapes(&first, 0), shapes(&first, 1)), (Some(1), Some(1)));
		// lifted: b's tile is painted again without it, and without the arrow that ends on it (the editor lifts both)
		painter.take(&json!({ "type": "lifted", "ids": ["b", "ab"] })).unwrap();
		let without = paint_all(&mut painter);
		assert_eq!(shapes(&without, 1), Some(0));
		assert!(without.iter().all(|(_, list)| !list.ops.iter().any(|op| matches!(op, Op::Mesh { .. }))), "the arrow is the page's to draw");
		// dragged: its own moves change nothing in the tiles
		let dragged = [Change::Set { id: "b".into(), key: "y".into(), value: Some(json!(200)) }];
		painter.take(&json!({ "type": "changes", "generation": 1, "changes": wire::write(&dragged) })).unwrap();
		assert!(paint_all(&mut painter).is_empty());
		assert!(painter.take_landed().is_empty());
		// put down: not landed until its tiles are painted with it
		painter.take(&json!({ "type": "lifted", "ids": [] })).unwrap();
		assert!(painter.take_landed().is_empty(), "its tile is still to paint");
		let with = paint_all(&mut painter);
		assert_eq!(shapes(&with, 1), Some(1));
		assert!(with.iter().any(|(_, list)| list.ops.iter().any(|op| matches!(op, Op::Mesh { .. }))), "and the arrow is back in the tiles");
		let mut landed = painter.take_landed();
		landed.sort();
		assert_eq!(landed, ["ab", "b"]);
		assert!(painter.take_landed().is_empty(), "told once");
	}

	#[test]
	fn a_zoom_paints_at_the_power_of_two_under_it_and_lets_stale_levels_go() {
		let mut painter = painter();
		paint_all(&mut painter);
		painter.take(&json!({ "type": "camera", "x": 0, "y": 0, "zoom": 1.7, "dpr": 1, "width": 1000, "height": 500, "zooming": true })).unwrap();
		assert_eq!(painter.window_left(), 0, "while the zoom moves, the tiles of scale 1 serve, stretched");
		painter.take(&json!({ "type": "camera", "x": 0, "y": 0, "zoom": 1.7, "dpr": 1, "width": 1000, "height": 500, "zooming": false })).unwrap();
		assert!(painter.window_left() > 0, "at rest, tiles at the exact scale");
		let exact = paint_all(&mut painter);
		assert!(exact.iter().any(|(key, _)| key.scale == 1.7f32.to_bits()));
		// a change now: the tiles of scale 1 it reaches are stale at a scale no longer in use, and go
		let moved = [Change::Set { id: "a".into(), key: "fill".into(), value: Some(json!("#00f")) }];
		painter.take(&json!({ "type": "changes", "generation": 1, "changes": wire::write(&moved) })).unwrap();
		let gone = painter.take_discarded();
		assert!(gone.iter().any(|key| key.scale == 1f32.to_bits() && (key.x, key.y) == (0, 0)), "{gone:?}");
		assert_eq!(key_of(&key_json(&gone[0])), Some(gone[0]));
	}

	#[test]
	fn a_tile_painted_without_a_picture_is_painted_again_when_it_comes() {
		let mut painter = TilePainter::new("plan", &json!({ "children": [{ "type": "rectangle", "id": "r", "x": 100, "y": 100, "width": 100, "height": 100, "fill": { "type": "image", "url": "#asset/launch/logo.png" } }] }), false).unwrap();
		painter.take(&json!({ "type": "camera", "x": 0, "y": 0, "zoom": 1, "dpr": 1, "width": 400, "height": 400 })).unwrap();
		paint_all(&mut painter);
		assert_eq!(painter.take_wanted(), [("#asset/launch/logo.png".to_string(), 256)]);
		assert!(painter.take_wanted().is_empty(), "asked for once");
		let texture = painter.new_texture();
		painter.put_image("#asset/launch/logo.png", texture, (64, 64), 64);
		let again = paint_all(&mut painter);
		assert_eq!(window_tiles(&again), [(0, 0)]);
		assert!(again[0].1.ops.iter().any(|op| matches!(op, Op::Shape { paint: engine_paint::Paint::Image { texture: drawn, .. }, .. } if *drawn == texture)));
	}

	#[test]
	fn a_picture_of_the_canvas_or_of_one_item_is_planned_to_fit() {
		let mut painter = painter();
		// everything drawn spans 3100 by 3060: fitted to 1024 across
		let whole = painter.picture_plan("#canvas/plan", 1024, 1024).unwrap();
		assert_eq!((whole.width, whole.height), (1024, 1011));
		assert!((whole.scale - 1024.0 / 3100.0).abs() < 1e-9);
		assert_eq!(whole.ground, Color::straight(Look::of(false).desk, 1.0));
		let mut tiles = Vec::new();
		painter.paint_picture(&whole, &mut |column, row, list, _| tiles.push((column, row, list.ops.len())));
		assert_eq!(tiles.iter().map(|(column, row, _)| (*column, *row)).collect::<Vec<_>>(), [(0, 0), (1, 0), (0, 1), (1, 1)]);
		assert!(tiles[0].2 > 0 && tiles[3].2 > 0, "a and b in the first tile, the far one in the last");
		// one item: its own box, on nothing
		let item = painter.picture_plan("#item/plan/b", 200, 200).unwrap();
		assert_eq!((item.area, item.width, item.height, item.ground), (Rect { x: 700.0, y: 0.0, w: 100.0, h: 60.0 }, 200, 120, Color::TRANSPARENT));
		assert!(painter.picture_plan("#canvas/other", 100, 100).is_none());
		assert!(painter.picture_plan("#item/plan/nobody", 100, 100).is_none());
		assert!(painter.picture_plan("#card/pricing", 100, 100).is_none());
	}
}
