//! What a canvas draws each frame: the drawing canvas's list under the cards, and the overlays'
//! over them. `canvas.rs` says when; this says what. Nothing of the canvas changes here but the
//! glyph textures, which take the glyphs a list needs.

use super::Canvas;
use crate::camera::view;
use crate::painter::built;
use engine_edit::View;
use engine_paint::hosts as host_paint;
use engine_paint::links::{self as link_paint, LinkLayer};
use engine_paint::list::{Affine, Align, Clip, Color, DrawList, Op, Paint, Shape};
use engine_paint::look::Look;
use engine_paint::outline;
use engine_paint::overlay::{paint_labels, paint_overlay};
use engine_paint::painter::{Context, draw_laid, paint_area};
use engine_paint::tiles::Grid;
use engine_scene::Rect;
use engine_scene::geometry::Mat;
use engine_scene::hosts::{HostKind, host_of};
use engine_scene::layout::TextStyle;
use engine_scene::values::parse_color;
use engine_text::Span;
use serde_json::json;
use std::collections::HashSet;

impl Canvas {
	/// Canvas units to the drawing canvas's device pixels.
	fn target(&self) -> Mat {
		let scale = self.camera.zoom * self.dpr;
		Mat([scale, 0.0, 0.0, scale, -self.camera.x * scale, -self.camera.y * scale])
	}

	/// The drawing canvas: the tiles, each host's picture or each portal's boxes, and what a drag
	/// has lifted. Its ground is clear: the page's own background shows under it, so light and dark
	/// fade there while what is drawn changes at once (spec 3.13).
	pub(super) fn drawing(&mut self, want: f32, show_now: bool) -> DrawList {
		let mut list = DrawList::new(Color::TRANSPARENT);
		let behind = self.behind(want);
		// a hair smaller, so the tiles beside it are laid
		self.screen.masked =
			behind.map(|area| Rect { x: area.x + area.w * 1e-6, y: area.y + area.h * 1e-6, w: area.w * (1.0 - 2e-6), h: area.h * (1.0 - 2e-6) });
		self.screen.tiles(self.camera, self.dpr, self.size.0, self.size.1, want, show_now, &mut list.ops);
		let live: HashSet<String> = self.lifted.union(&self.landing).cloned().collect();
		let window = view(self.camera, self.size.0, self.size.1);
		let target = self.target();
		let screen = &self.screen;
		let (image, picture) = (|url: &str| screen.image(url), |url: &str| screen.host_picture(url));
		let none = HashSet::new();
		let muted: HashSet<String> = self.muted.iter().cloned().collect();
		// what is lifted, in its place, then what is drawn away from its place
		let in_place: HashSet<String> = live.iter().filter(|id| !self.shifts.iter().any(|(shifted, _)| shifted == *id)).cloned().collect();
		let mut groups = vec![(in_place, window)];
		groups.extend(shifted_areas(&self.shifts, window).into_iter().filter(|(ids, _)| !self.over_cards(ids)));
		groups.retain(|(ids, _)| !ids.is_empty());
		let mut ctx = Context::new(&self.scene, &none, &image).with_text(&self.text, &self.atlas);
		ctx.mute = Some(&muted);
		ctx.broken = Some(&self.broken);
		ctx.icons = Some(&self.icons);
		ctx.captions = Some(&self.captions);
		ctx.outlines = Some(&self.outlines);
		ctx.pixel = self.dpr as f32;
		// what must show above the cards is drawn on the overlays canvas
		ctx.links = LinkLayer::Under;
		if let Some(behind) = &behind {
			// what the worker has not painted yet, painted here as it will be: on the same whole pixels
			let scale = self.camera.zoom * self.dpr;
			let whole = |at: f64| (at * scale).round() / scale;
			let corner = (whole(self.camera.x), whole(self.camera.y));
			let (w, h) = ((behind.w * scale) as f32, (behind.h * scale) as f32);
			let (x, y) = (((behind.x - corner.0) * scale) as f32, ((behind.y - corner.1) * scale) as f32);
			let mut still = Context::new(&self.scene, &live, &image).with_text(&self.text, &self.atlas);
			still.mute = ctx.mute;
			still.broken = ctx.broken;
			still.icons = ctx.icons;
			still.captions = ctx.captions;
			still.links = LinkLayer::Under;
			list.ops.push(Op::PushClip(Clip { shape: Shape { w, h, radii: [0.0; 4], ellipse: false }, transform: Affine::translate(x, y) }));
			list.ops.extend(built(&self.atlas, || paint_area(&still, Rect { x: corner.0, y: corner.1, ..window }, scale, Color::TRANSPARENT)).ops);
			list.ops.push(Op::PopClip);
			ctx.drawn.borrow_mut().extend(still.drawn.take());
		}
		// Each host's picture in its box, over the tile that holds its frame and under its page. A
		// portal's boxes are drawn the same way, now and at the camera's own scale, so they stay
		// sharp through a zoom into the tile, whatever tiles the worker has painted of Home.
		let pixels = self.pixels();
		let seen = [0.0, 0.0, pixels.0 as f32, pixels.1 as f32];
		let mut covers: Vec<(Clip, HashSet<String>)> = Vec::new();
		for (root_index, index) in self.scene.hosts() {
			let root = &self.scene.roots[root_index as usize];
			let (item, placed) = (&root.tree.items[index as usize], &root.placed[index as usize]);
			if !placed.visible || !root.bounds[index as usize].meets(&window) || lifted_with(root, index, &live) {
				continue;
			}
			let Some(host) = host_of(item) else { continue };
			let whole = host_paint::shape_of(&ctx, item, &placed.theme, placed.rect.w, placed.rect.h);
			let place = target.then(&root.world[index as usize]);
			if host.kind == HostKind::Portal {
				// a portal's boxes stop above its foot, where its title is; its ground is in the tile
				let Some(outline) = self.outlines.get(&host.url) else { continue };
				let area = host_paint::picture_shape(whole, host_paint::foot_of(Some(host.kind), placed.rect.h));
				outline::paint(outline, self.dark, area, Affine(place.0.map(|v| v as f32)), self.dpr as f32, Some(seen), &mut list.ops);
			} else {
				let Some(held) = picture(&host.url) else { continue };
				host_paint::picture(whole, Affine(place.0.map(|v| v as f32)), held.0, (held.1, held.2), 1.0, &mut list.ops);
			}
			// what is drawn after it and lies over it is in the tiles beneath the picture: painted again over it
			let over = crate::hosts::covering(&self.scene, (root_index, index), &root.bounds[index as usize]);
			if !over.is_empty() {
				covers.push((Clip { shape: whole, transform: Affine(place.0.map(|v| v as f32)) }, over.into_iter().collect()));
			}
		}
		if !covers.is_empty() {
			let scale = self.camera.zoom * self.dpr;
			for (clip, over) in &covers {
				ctx.only = Some(over);
				list.ops.push(Op::PushClip(*clip));
				list.ops.extend(built(&self.atlas, || paint_area(&ctx, window, scale, Color::TRANSPARENT)).ops);
				list.ops.push(Op::PopClip);
			}
			ctx.only = None;
		}
		// what a drag carries, and what it put down until its tiles come: drawn now, where it is
		ctx.host_picture = Some(&picture);
		for (ids, area) in &groups {
			ctx.only = Some(ids);
			list.ops.extend(built(&self.atlas, || paint_area(&ctx, *area, self.camera.zoom * self.dpr, Color::TRANSPARENT)).ops);
		}
		// pictures it draws here and has no copy of (the worker let go of them): asked for once
		let drawn = ctx.drawn.take();
		drop(ctx);
		self.ask_lacking(drawn);
		list
	}

	/// The tiles' places in the window that are behind what the person just did, as one box.
	fn behind(&self, want: f32) -> Option<Rect> {
		if self.stale.is_empty() {
			return None;
		}
		let window = view(self.camera, self.size.0, self.size.1);
		let places = Grid::covering(&window, want, 0).into_iter().map(|key| key.area());
		places.filter(|place| self.stale.iter().any(|(_, area)| area.meets(place))).reduce(|all, place| all.union(&place))
	}

	/// Asks the worker for the pictures that were to be drawn and are not held here, each once.
	fn ask_lacking(&mut self, drawn: Vec<(String, f64)>) {
		let mut lacking = Vec::new();
		for (url, longer) in drawn {
			if self.screen.image(&url).is_none() && self.images_asked.insert(url.clone()) {
				lacking.push(json!({ "url": url, "longer": longer }));
			}
		}
		if !lacking.is_empty() {
			self.notes.push(json!({ "type": "images", "images": lacking }));
		}
	}

	/// Whether these items, drawn away from their places, are drawn on the overlays canvas, over the
	/// live cards they pass: when it shares the drawing canvas's device, and so its pictures, and
	/// none of them holds a card, whose page would lie under its own frame there.
	fn over_cards(&self, ids: &HashSet<String>) -> bool {
		self.overlay_atlas.is_none() && !self.scene.hosts().any(|(root, index)| lifted_with(&self.scene.roots[root as usize], index, ids))
	}

	/// The overlays canvas: the editor's outlines, handles and guides, agents at work, and what a
	/// search found. Asked for after the drawing canvas's list has been drawn, since both may cut
	/// their glyphs into the same texture.
	pub fn overlays(&mut self) -> DrawList {
		let look = Look::of(self.dark);
		let atlas = self.overlay_atlas.as_ref().unwrap_or(&self.atlas);
		let scale = self.camera.zoom * self.dpr;
		let target = self.target();
		let none = HashSet::new();
		let no_image = |_: &str| None;
		let mut ctx = Context::new(&self.scene, &none, &no_image).with_text(&self.text, atlas);
		ctx.broken = Some(&self.broken);
		ctx.links = LinkLayer::Over;
		let window = view(self.camera, self.size.0, self.size.1);
		let view =
			View { document: &self.mirror.document, scene: &self.scene, measure: &self.text, camera: self.camera, width: self.size.0, height: self.size.1 };
		// what is drawn after a live card and lies over it: painted above the card, cut to its box
		let mut covers: Vec<(Clip, HashSet<String>)> = Vec::new();
		for (root_index, index) in self.scene.hosts() {
			let root = &self.scene.roots[root_index as usize];
			let (item, placed) = (&root.tree.items[index as usize], &root.placed[index as usize]);
			if !placed.visible || !root.bounds[index as usize].meets(&window) || self.hosts.state_of(&item.id).is_none_or(|state| state < crate::hosts::SHOWN) {
				continue;
			}
			let mut over = crate::hosts::covering(&self.scene, (root_index, index), &root.bounds[index as usize]);
			// what is drawn away from its place is not over anything there
			over.retain(|id| self.scene.find(id).is_none_or(|(root, index)| crate::hosts::shift_of(&self.shifts, &self.scene.roots[root], index).is_none()));
			if over.is_empty() || crate::hosts::shift_of(&self.shifts, root, index).is_some() {
				continue;
			}
			let whole = host_paint::shape_of(&ctx, item, &placed.theme, placed.rect.w, placed.rect.h);
			covers.push((Clip { shape: whole, transform: Affine(target.then(&root.world[index as usize]).0.map(|v| v as f32)) }, over.into_iter().collect()));
		}
		let carried: Vec<_> = shifted_areas(&self.shifts, window).into_iter().filter(|(ids, _)| self.over_cards(ids)).collect();
		let image = |url: &str| self.screen.image(url);
		self.editor.set_gliding(if self.settle.is_some() { self.shifts.clone() } else { Vec::new() });
		let mut overlay = self.editor.overlay(&view);
		let rgb = |colour: [f32; 4]| [colour[0], colour[1], colour[2]];
		(overlay.accent, overlay.guide, overlay.panel) = (rgb(look.accent), rgb(look.red), rgb(look.paper));
		let drawn = std::cell::RefCell::new(Vec::new());
		let list = built(atlas, || {
			let mut list = DrawList::new(Color::TRANSPARENT);
			for (clip, over) in &covers {
				let mut only = Context::new(&self.scene, &none, &no_image).with_text(&self.text, atlas);
				only.broken = Some(&self.broken);
				only.outlines = Some(&self.outlines);
				only.pixel = self.dpr as f32;
				only.links = LinkLayer::Under;
				only.only = Some(over);
				list.ops.push(Op::PushClip(*clip));
				list.ops.extend(paint_area(&only, window, scale, Color::TRANSPARENT).ops);
				list.ops.push(Op::PopClip);
			}
			for (ids, area) in &carried {
				let mut only = Context::new(&self.scene, &none, &image).with_text(&self.text, atlas);
				only.broken = Some(&self.broken);
				only.icons = Some(&self.icons);
				only.pixel = self.dpr as f32;
				only.links = LinkLayer::Under;
				only.only = Some(ids);
				list.ops.extend(paint_area(&only, *area, scale, Color::TRANSPARENT).ops);
				drawn.borrow_mut().extend(only.drawn.take());
			}
			// the chips on cards and the heads of arrows that end on one, which the cards would hide
			link_paint::paint(&ctx, &window, &target, &mut list.ops);
			if self.names() {
				self.paint_frame_names(&ctx, &window, &target, &mut list.ops);
			}
			self.paint_found(&look, &target, &mut list.ops);
			paint_overlay(&overlay, self.camera.x, self.camera.y, scale, self.dpr, &mut list.ops);
			paint_labels(&overlay, &ctx, self.camera.x, self.camera.y, scale, self.dpr, &mut list.ops);
			self.paint_presence(&ctx, &target, &mut list.ops);
			list
		});
		drop(ctx);
		self.ask_lacking(drawn.into_inner());
		list
	}

	/// The places a search found: a wash over each, stronger and outlined for the current one.
	fn paint_found(&self, look: &Look, target: &Mat, ops: &mut Vec<Op>) {
		let window = view(self.camera, self.size.0, self.size.1);
		let amber = parse_color("#e59a0c").unwrap_or([0.9, 0.6, 0.05, 1.0]);
		for (index, found) in self.found.iter().enumerate().filter(|(_, found)| found.rect.meets(&window)) {
			let current = self.current == Some(index);
			for (world, mark) in &found.marks {
				let place = target.then(world).then(&Mat::translate(mark.x, mark.y));
				let (transform, shape) = (Affine(place.0.map(|v| v as f32)), Shape { w: mark.w as f32, h: mark.h as f32, radii: [0.0; 4], ellipse: false });
				ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(amber, if current { 0.5 } else { 0.28 })), stroke: None });
				if current {
					let width = 1.5 * self.dpr as f32 / transform.scale_factor().max(1e-3);
					ops.push(Op::Shape { shape, transform, paint: Paint::Solid(Color::straight(look.accent, 1.0)), stroke: Some((width, Align::Outside)) });
				}
			}
		}
	}

	/// Each top-level frame's name, small and quiet above its top-left corner, as pen shows it: the
	/// same size on the screen at any zoom, and cut at the frame's width. On Home these name the groups.
	fn paint_frame_names(&self, ctx: &Context, window: &Rect, target: &Mat, ops: &mut Vec<Op>) {
		let Some(text) = ctx.text else { return };
		let pixel = self.dpr as f32;
		// 14 px type in a row 20 px tall, 4 px above the frame's top left corner (C.8): where a press takes it
		let style = TextStyle { family: "Inter".into(), size: 14.0 * self.dpr, weight: 500.0, italic: false, letter_spacing: 0.0, line_height: None };
		let (row, gap) = (20.0 * pixel, 4.0 * pixel);
		for root in self.scene.roots.iter().filter(|root| root.extent.meets(window)) {
			let (Some(item), true) = (root.tree.items.first(), root.placed.first().is_some_and(|placed| placed.visible)) else { continue };
			let Some(name) = engine_scene::frame_name(item) else { continue };
			let bounds = root.bounds[0];
			let (left, top) = target.apply(bounds.x, bounds.y);
			let wide = (bounds.w * self.camera.zoom * self.dpr) as f32;
			// a frame too small on the screen to carry words has none
			if wide < 24.0 * pixel {
				continue;
			}
			let laid = text.lay(&[Span::plain(name, &style)], None, engine_text::Align::Left);
			let (x, y) = (left.round() as f32, (top as f32 - gap - row).round());
			ops.push(Op::PushClip(Clip { shape: Shape { w: wide, h: row, radii: [0.0; 4], ellipse: false }, transform: Affine::translate(x, y) }));
			// on a patch of the ground, so an arrow passing over the name does not run through its words
			ops.push(Op::Shape {
				shape: Shape { w: (laid.width + 4.0 * pixel).min(wide), h: row, radii: [3.0 * pixel; 4], ellipse: false },
				transform: Affine::translate(x - 2.0 * pixel, y),
				paint: Paint::Solid(Color::straight(ctx.look.desk, 1.0)),
				stroke: None,
			});
			draw_laid(ctx, &laid, (x as f64, (y + (row - laid.height) / 2.0) as f64), &[Color::straight(ctx.look.muted, 1.0)], &Mat::IDENTITY, ops);
			ops.push(Op::PopClip);
		}
	}

	/// Agents at work: a thin square outline in the agent's colour round each item it is changing,
	/// and its cursor with its name beside it.
	fn paint_presence(&self, ctx: &Context, target: &Mat, ops: &mut Vec<Op>) {
		let pixel = self.dpr as f32;
		for agent in &self.presence {
			let colour = Color::straight(parse_color(&agent.color).unwrap_or(ctx.look.accent), 1.0);
			for id in &agent.items {
				let Some((root, index)) = self.scene.find(id) else { continue };
				let bounds = self.scene.roots[root].bounds[index as usize];
				let on_screen = target.then(&Mat::translate(bounds.x, bounds.y)).bounds(bounds.w, bounds.h);
				let shape = Shape { w: on_screen.w as f32, h: on_screen.h as f32, radii: [0.0; 4], ellipse: false };
				ops.push(Op::Shape {
					shape,
					transform: Affine::translate(on_screen.x as f32, on_screen.y as f32),
					paint: Paint::Solid(colour),
					stroke: Some((1.5 * pixel, Align::Outside)),
				});
			}
			let Some((x, y)) = agent.position else { continue };
			let (x, y) = target.apply(x, y);
			let (x, y) = (x.round() as f32, y.round() as f32);
			let dot = 8.0 * pixel;
			ops.push(Op::Shape {
				shape: Shape { w: dot, h: dot, radii: [0.0; 4], ellipse: false },
				transform: Affine::translate(x - dot / 2.0, y - dot / 2.0),
				paint: Paint::Solid(colour),
				stroke: None,
			});
			let (Some(text), false) = (ctx.text, agent.name.trim().is_empty()) else { continue };
			let style = TextStyle { family: "Inter".into(), size: 11.0 * self.dpr, weight: 600.0, italic: false, letter_spacing: 0.0, line_height: None };
			let laid = text.lay(&[Span::plain(agent.name.trim(), &style)], None, engine_text::Align::Left);
			let (pad_x, pad_y) = (5.0 * pixel, 2.0 * pixel);
			let tag = Shape { w: laid.width + pad_x * 2.0, h: laid.height + pad_y * 2.0, radii: [0.0; 4], ellipse: false };
			let (left, top) = (x + dot, y + dot / 2.0);
			ops.push(Op::Shape { shape: tag, transform: Affine::translate(left, top), paint: Paint::Solid(colour), stroke: None });
			draw_laid(ctx, &laid, ((left + pad_x) as f64, (top + pad_y) as f64), &[Color([1.0, 1.0, 1.0, 1.0])], &Mat::IDENTITY, ops);
		}
	}
}

/// What is drawn away from its place, those as far off together: their ids, and the part of the
/// canvas to paint for them, which is the window moved back by as much as they are moved on.
fn shifted_areas(shifts: &[(String, (f64, f64))], window: Rect) -> Vec<(HashSet<String>, Rect)> {
	let mut groups: Vec<((f64, f64), HashSet<String>)> = Vec::new();
	for (id, step) in shifts {
		match groups.iter_mut().find(|(at, _)| at == step) {
			Some((_, ids)) => {
				ids.insert(id.clone());
			}
			None => groups.push((*step, HashSet::from([id.clone()]))),
		}
	}
	groups.into_iter().map(|(step, ids)| (ids, Rect { x: window.x - step.0, y: window.y - step.1, ..window })).collect()
}

/// Whether an item of a root, or anything it is inside, is one of `live`.
fn lifted_with(root: &engine_scene::Root, index: u32, live: &HashSet<String>) -> bool {
	if live.is_empty() {
		return false;
	}
	let mut next = Some(index);
	while let Some(at) = next {
		let item = &root.tree.items[at as usize];
		if live.contains(&item.id) {
			return true;
		}
		next = item.parent;
	}
	false
}
