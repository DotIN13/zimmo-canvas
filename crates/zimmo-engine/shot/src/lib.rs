//! Pictures drawn natively: the engine's face inside the core (spec C.3).
//!
//! When no page shows a canvas, the core still needs its picture: for Home's tiles, for the
//! launcher, for links. This crate draws one from the canvas's pen JSON and the font files, with
//! the same crates that draw it in the page (scene, text, paint) on this machine's own graphics
//! card (`engine-gpu`), and answers it as PNG or WebP bytes: the whole canvas, or one item of it
//! with everything in it, at a width and in a theme.
//!
//! Nothing here reads a file or fetches anything. An image fill's picture is asked of the caller
//! (`Ask::image`), who knows the deck. A card or an app is drawn as its frame with its title: its
//! own picture is the core's headless browser's to make.

use engine_doc::Document;
use engine_gpu::Gpu;
use engine_paint::list::{Color, DrawList, Op};
use engine_paint::look::Look;
use engine_paint::painter::{Context, IconShape, paint_area};
use engine_paint::{Backend, Target, TextureKind, flush_glyphs};
use engine_scene::{Rect, Scene};
use engine_text::Text;
use engine_text::atlas::Atlas;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

/// The texture the picture is drawn into, and the first of the textures its tiles and its image
/// fills are kept in.
const OUT: u32 = 1;
const FIRST_TEXTURE: u32 = 16;
/// The side of a tile of the drawing, in picture pixels.
const TILE: u32 = 1024;
/// No picture is taller than this many pixels: a very tall canvas is pictured narrower than asked.
pub const MAX_HEIGHT: u32 = 8192;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
	Png,
	/// Lossless WebP.
	Webp,
}

/// One picture to take.
pub struct Ask<'a> {
	/// The canvas's name, which `#item/<canvas>/<id>` in its links is read against.
	pub canvas: &'a str,
	/// The canvas as pen JSON.
	pub pen: &'a Value,
	/// One item's id, to picture it and what is in it alone on nothing; None for the whole canvas
	/// on its ground.
	pub item: Option<&'a str>,
	/// The picture's width in pixels.
	pub width: u32,
	pub dark: bool,
	pub format: Format,
	/// An image fill's file, by the address the canvas names it by: its bytes as they are on disk
	/// (PNG, JPEG, WebP or GIF). None for one the caller does not have, which is left undrawn.
	pub image: Option<&'a dyn Fn(&str) -> Option<Vec<u8>>>,
	/// An icon's paths, by its key (`library|name|weight`): SVG path data in a 24 by 24 box, as
	/// the page's icon file holds them. None for one the caller does not have, which is left undrawn.
	pub icon: Option<&'a dyn Fn(&str) -> Option<Vec<String>>>,
}

/// A picture taken.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
	pub width: u32,
	pub height: u32,
	/// The file's bytes, in the format asked for.
	pub bytes: Vec<u8>,
}

/// A device and the fonts, kept between pictures: opening a device and reading the fonts is most
/// of what one picture costs.
pub struct Shooter {
	gpu: Gpu,
	text: Text,
	atlas: RefCell<Atlas>,
}

impl Shooter {
	/// Opens this machine's graphics card with the font files' bytes. None when there is no card to
	/// draw on.
	pub fn open(fonts: &[Vec<u8>]) -> Option<Shooter> {
		let gpu = pollster::block_on(engine_gpu::headless())?;
		let mut text = Text::new();
		for bytes in fonts {
			text.add_font_file(bytes.clone());
		}
		Some(Shooter { gpu, text, atlas: RefCell::new(Atlas::new()) })
	}

	/// Takes one picture. An error says why there is none: the pen JSON is no document, the item is
	/// not on the canvas, or there is nothing drawn to picture.
	pub fn picture(&mut self, ask: &Ask) -> Result<Picture, String> {
		let document = Document::from_json(ask.pen.clone()).map_err(|e| format!("That is not a canvas: {e}"))?;
		let scene = Scene::named(ask.canvas, &document, ask.dark, &self.text);
		let look = Look::of(ask.dark);
		let (area, ground) = match ask.item {
			Some(id) => (scene.extent_of(id).ok_or_else(|| format!("There is no item {id} on this canvas"))?, Color::TRANSPARENT),
			None => (scene.extent().ok_or("There is nothing drawn on this canvas")?, Color::straight(look.desk, 1.0)),
		};
		if area.w <= 0.0 || area.h <= 0.0 || ask.width == 0 {
			return Err("There is nothing with any size to picture".into());
		}
		let scale = (ask.width as f64 / area.w).min(MAX_HEIGHT as f64 / area.h);
		let (width, height) = (((area.w * scale).round() as u32).clamp(1, ask.width), ((area.h * scale).round() as u32).clamp(1, MAX_HEIGHT));
		let (images, icons) = self.wanted(ask, &scene, area, scale);
		let rgba = self.draw(&scene, &images, &icons, area, scale, (width, height), ground)?;
		for (texture, _, _) in images.values() {
			self.gpu.forget(*texture);
		}
		Ok(Picture { width, height, bytes: encode(rgba, width, height, ask.format)? })
	}

	/// The image fills and the icons the picture needs: found by painting once without them and
	/// seeing which were asked for. Each image is decoded into a texture; each icon is its paths.
	fn wanted(&mut self, ask: &Ask, scene: &Scene, area: Rect, scale: f64) -> (HashMap<String, (u32, u32, u32)>, HashMap<String, IconShape>) {
		let (mut held, mut icons) = (HashMap::new(), HashMap::new());
		if ask.image.is_none() && ask.icon.is_none() {
			return (held, icons);
		}
		let none = HashSet::new();
		let no_image = |_: &str| None;
		let ctx = Context::new(scene, &none, &no_image);
		paint_area(&ctx, area, scale, Color::TRANSPARENT);
		let mut wanted: Vec<String> = ctx.wanted.borrow().clone();
		wanted.sort();
		wanted.dedup();
		let (keys, wanted): (Vec<String>, Vec<String>) = wanted.into_iter().partition(|url| url.starts_with("icon:"));
		if let Some(find) = ask.icon {
			for key in keys.iter().map(|key| key.trim_start_matches("icon:")) {
				if let Some(paths) = find(key) {
					icons.insert(key.to_owned(), IconShape::strokes(&paths, 2.0));
				}
			}
		}
		let Some(load) = ask.image else { return (held, icons) };
		let most = self.gpu.limits().max_picture();
		for (index, url) in wanted.into_iter().enumerate() {
			let Some((pixels, width, height)) = load(&url).and_then(|bytes| decode(&bytes, most)) else { continue };
			let texture = FIRST_TEXTURE + index as u32;
			self.gpu.texture(texture, TextureKind::Color, width, height, Some(&pixels));
			held.insert(url, (texture, width, height));
		}
		(held, icons)
	}

	/// Paints the area in tiles, lays them edge to edge into one texture and reads it back: straight
	/// RGBA, rows tight.
	fn draw(
		&mut self,
		scene: &Scene,
		images: &HashMap<String, (u32, u32, u32)>,
		icons: &HashMap<String, IconShape>,
		area: Rect,
		scale: f64,
		(width, height): (u32, u32),
		ground: Color,
	) -> Result<Vec<u8>, String> {
		let none = HashSet::new();
		let image = |url: &str| images.get(url).copied();
		let mut ctx = Context::new(scene, &none, &image).with_text(&self.text, &self.atlas);
		ctx.icons = Some(icons);
		let side = TILE as f64 / scale;
		let mut laid = DrawList::new(ground);
		let mut tiles = Vec::new();
		let first = FIRST_TEXTURE + images.len() as u32;
		for row in 0..height.div_ceil(TILE) {
			for column in 0..width.div_ceil(TILE) {
				let part = Rect { x: area.x + column as f64 * side, y: area.y + row as f64 * side, w: side, h: side };
				// built again if the glyph texture had to push out glyphs this tile itself uses
				let mut list = DrawList::default();
				for _ in 0..3 {
					self.atlas.borrow_mut().begin();
					list = paint_area(&ctx, part, scale, Color::TRANSPARENT);
					if !self.atlas.borrow_mut().take_overflow() {
						break;
					}
				}
				let texture = first + tiles.len() as u32;
				self.gpu.texture(texture, TextureKind::Color, TILE, TILE, None);
				flush_glyphs(&mut self.atlas.borrow_mut(), &mut self.gpu);
				self.gpu.draw(Target::Texture(texture), &list);
				laid.push(Op::Picture {
					texture,
					x: (column * TILE) as f32,
					y: (row * TILE) as f32,
					w: TILE as f32,
					h: TILE as f32,
					uv: [0.0, 0.0, 1.0, 1.0],
					opacity: 1.0,
				});
				tiles.push(texture);
			}
		}
		self.gpu.texture(OUT, TextureKind::Color, width, height, None);
		self.gpu.draw(Target::Texture(OUT), &laid);
		let mut pixels = self.gpu.read(OUT).ok_or("The picture could not be read back from the graphics card")?;
		for texture in tiles {
			self.gpu.forget(texture);
		}
		self.gpu.forget(OUT);
		// read back with the alpha multiplied in; a file holds it straight
		for pixel in pixels.as_chunks_mut::<4>().0 {
			let alpha = pixel[3] as u32;
			if alpha > 0 && alpha < 255 {
				for channel in &mut pixel[..3] {
					*channel = ((*channel as u32 * 255 + alpha / 2) / alpha).min(255) as u8;
				}
			}
		}
		Ok(pixels)
	}
}

/// One picture, from nothing kept: opens the graphics card, reads the fonts, draws, and lets go.
/// The core, which takes many, keeps a [`Shooter`] instead.
pub fn picture(fonts: &[Vec<u8>], ask: &Ask) -> Result<Picture, String> {
	Shooter::open(fonts).ok_or("There is no graphics card to draw on")?.picture(ask)
}

fn encode(rgba: Vec<u8>, width: u32, height: u32, format: Format) -> Result<Vec<u8>, String> {
	use image::ImageEncoder;
	let mut bytes = Vec::new();
	let written = match format {
		Format::Png => image::codecs::png::PngEncoder::new(&mut bytes).write_image(&rgba, width, height, image::ExtendedColorType::Rgba8),
		Format::Webp => image::codecs::webp::WebPEncoder::new_lossless(&mut bytes).write_image(&rgba, width, height, image::ExtendedColorType::Rgba8),
	};
	written.map_err(|e| format!("The picture could not be written: {e}"))?;
	Ok(bytes)
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	fn fonts() -> Vec<Vec<u8>> {
		engine_paint::fixtures::FONTS
			.iter()
			.map(|file| std::fs::read(format!("{}/../../../public/fonts/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the fonts in public/fonts"))
			.collect()
	}

	fn pen() -> Value {
		json!({ "version": "2.26", "children": [
			{ "type": "frame", "id": "frame", "x": 0, "y": 0, "width": 400, "height": 200, "layout": "none", "fill": "#ffffff", "children": [
				{ "type": "text", "id": "title", "x": 20, "y": 20, "fontSize": 24, "fill": "#000000", "content": "Launch plan" },
				{ "type": "rectangle", "id": "red", "x": 300, "y": 100, "width": 80, "height": 80, "fill": "#ff0000" }
			] },
			{ "type": "card", "id": "card", "url": "#card/pricing", "x": 0, "y": 300, "width": 400, "height": 100 }
		] })
	}

	fn ask<'a>(pen: &'a Value, item: Option<&'a str>, width: u32) -> Ask<'a> {
		Ask { canvas: "plan", pen, item, width, dark: false, format: Format::Png, image: None, icon: None }
	}

	fn decoded(picture: &Picture) -> image::RgbaImage {
		image::load_from_memory(&picture.bytes).unwrap().to_rgba8()
	}

	#[test]
	fn a_whole_canvas_is_pictured_at_the_width_asked_on_its_ground() {
		let Some(mut shooter) = Shooter::open(&fonts()) else { return };
		let pen = pen();
		// everything drawn is 402 by 401 with the card's line: at 804 wide, two pixels a unit
		let picture = shooter.picture(&ask(&pen, None, 804)).unwrap();
		assert_eq!((picture.width, picture.height), (804, 802));
		assert_eq!(&picture.bytes[1..4], b"PNG");
		let pixels = decoded(&picture);
		assert_eq!((pixels.width(), pixels.height()), (804, 802));
		assert_eq!(pixels.get_pixel(2 * 341, 2 * 140).0, [255, 0, 0, 255], "the red box, where it is on the canvas");
		assert_eq!(pixels.get_pixel(2 * 200, 2 * 250).0, [243, 244, 246, 255], "the canvas's ground between the frame and the card");
		let ink = (40..400).flat_map(|x| (40..100).map(move |y| (x, y))).filter(|(x, y)| pixels.get_pixel(*x, *y).0[0] < 60).count();
		assert!(ink > 500, "the title's words are drawn: {ink} dark pixels");
		// in the other theme the ground and the card's paper are dark
		let dark = shooter.picture(&Ask { dark: true, ..ask(&pen, None, 804) }).unwrap();
		assert_eq!(decoded(&dark).get_pixel(2 * 200, 2 * 250).0, [21, 22, 26, 255]);
		assert!(decoded(&dark).get_pixel(2 * 200, 2 * 320).0[0] < 60);
	}

	#[test]
	fn one_item_is_pictured_alone_on_nothing() {
		let Some(mut shooter) = Shooter::open(&fonts()) else { return };
		let pen = pen();
		let picture = shooter.picture(&ask(&pen, Some("red"), 160)).unwrap();
		assert_eq!((picture.width, picture.height), (160, 160));
		assert!(decoded(&picture).pixels().all(|pixel| pixel.0 == [255, 0, 0, 255]));
		// the card: its paper in its round corners, and nothing outside them
		let card = decoded(&shooter.picture(&ask(&pen, Some("card"), 402)).unwrap());
		assert_eq!(card.get_pixel(0, 0).0[3], 0, "clear outside the corner");
		assert_eq!(card.get_pixel(200, 50).0[3], 255);
		assert!(shooter.picture(&ask(&pen, Some("nobody"), 100)).unwrap_err().contains("nobody"));
	}

	#[test]
	fn a_picture_is_a_webp_when_asked_for_one_and_larger_than_a_tile_when_wide() {
		let Some(mut shooter) = Shooter::open(&fonts()) else { return };
		let pen = pen();
		let picture = shooter.picture(&Ask { format: Format::Webp, ..ask(&pen, None, 2412) }).unwrap();
		assert_eq!((&picture.bytes[..4], &picture.bytes[8..12]), (&b"RIFF"[..], &b"WEBP"[..]));
		let pixels = decoded(&picture);
		assert_eq!((pixels.width(), pixels.height()), (2412, 2406));
		// across the seam between two tiles (1024 pixels a side) the red box is whole
		assert_eq!(pixels.get_pixel(6 * 340, 6 * 140).0, [255, 0, 0, 255]);
		assert_eq!(pixels.get_pixel(1023, 300).0, pixels.get_pixel(1025, 300).0);
	}

	#[test]
	fn an_image_fill_is_drawn_from_the_file_the_caller_hands_over() {
		let Some(mut shooter) = Shooter::open(&fonts()) else { return };
		let pen = json!({ "children": [{ "type": "rectangle", "id": "r", "x": 0, "y": 0, "width": 64, "height": 64, "fill": { "type": "image", "url": "#asset/launch/blue.png", "mode": "stretch" } }] });
		// a 2 by 2 blue PNG, made here
		let mut file = Vec::new();
		{
			use image::ImageEncoder;
			image::codecs::png::PngEncoder::new(&mut file).write_image(&[0, 0, 255, 255].repeat(4), 2, 2, image::ExtendedColorType::Rgba8).unwrap();
		}
		let asked = RefCell::new(Vec::new());
		let load = |url: &str| {
			asked.borrow_mut().push(url.to_owned());
			Some(file.clone())
		};
		let picture = shooter.picture(&Ask { image: Some(&load), ..ask(&pen, Some("r"), 64) }).unwrap();
		assert_eq!(asked.borrow().as_slice(), ["#asset/launch/blue.png"]);
		assert_eq!(decoded(&picture).get_pixel(32, 32).0, [0, 0, 255, 255]);
		// without the file the fill is left undrawn, and the picture is still made
		let bare = shooter.picture(&ask(&pen, Some("r"), 64)).unwrap();
		assert_eq!(decoded(&bare).get_pixel(32, 32).0[3], 0);
	}

	#[test]
	fn an_icon_is_drawn_from_the_paths_the_caller_hands_over() {
		let Some(mut shooter) = Shooter::open(&fonts()) else { return };
		let pen = json!({ "children": [{ "type": "icon", "id": "i", "x": 0, "y": 0, "width": 48, "height": 48, "library": "lucide", "icon": "minus", "fill": "#0000ff" }] });
		let asked = RefCell::new(Vec::new());
		let find = |key: &str| {
			asked.borrow_mut().push(key.to_owned());
			Some(vec!["M5 12h14".to_string()])
		};
		let picture = shooter.picture(&Ask { icon: Some(&find), ..ask(&pen, Some("i"), 48) }).unwrap();
		assert_eq!(asked.borrow().as_slice(), ["lucide|minus|400"]);
		let pixels = decoded(&picture);
		// a line across its middle, in the item's blue, and nothing above it
		assert_eq!(pixels.get_pixel(24, 24).0, [0, 0, 255, 255]);
		assert_eq!(pixels.get_pixel(24, 8).0[3], 0);
		// without the paths the icon is left undrawn
		assert_eq!(decoded(&shooter.picture(&ask(&pen, Some("i"), 48)).unwrap()).get_pixel(24, 24).0[3], 0);
	}

	#[test]
	fn what_cannot_be_pictured_says_why() {
		let Some(mut shooter) = Shooter::open(&[]) else { return };
		assert!(shooter.picture(&ask(&json!({ "children": [] }), None, 100)).unwrap_err().contains("nothing drawn"));
		assert!(shooter.picture(&ask(&json!([1, 2]), None, 100)).unwrap_err().contains("not a canvas"));
		assert!(picture(&[], &ask(&pen(), Some("red"), 0)).is_err());
	}
}

/// A picture's bytes as RGBA with its alpha multiplied in, as every colour texture holds it, no
/// larger than `most` along either side. PNG, JPEG, WebP and GIF are decoded; an SVG is drawn, at
/// 1024 px along its longer side (or its own size when larger), so it stays sharp when zoomed.
fn decode(bytes: &[u8], most: u32) -> Option<(Vec<u8>, u32, u32)> {
	if is_svg(bytes) {
		return draw_svg(bytes, most);
	}
	let decoded = image::load_from_memory(bytes).ok()?;
	let decoded = if decoded.width() > most || decoded.height() > most { decoded.thumbnail(most, most) } else { decoded };
	let mut pixels = decoded.to_rgba8();
	for pixel in pixels.pixels_mut() {
		let alpha = pixel[3] as u32;
		for channel in 0..3 {
			pixel[channel] = ((pixel[channel] as u32 * alpha + 127) / 255) as u8;
		}
	}
	let (width, height) = (pixels.width(), pixels.height());
	Some((pixels.into_raw(), width, height))
}

/// True when the bytes are an SVG document rather than a bitmap.
fn is_svg(bytes: &[u8]) -> bool {
	let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
	let head = head.trim_start_matches('\u{feff}').trim_start();
	head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) || (head.starts_with("<!--") && head.contains("<svg"))
}

/// An SVG drawn into pixels by resvg, whose pixels already hold their alpha multiplied in.
fn draw_svg(bytes: &[u8], most: u32) -> Option<(Vec<u8>, u32, u32)> {
	let mut options = resvg::usvg::Options::default();
	// fonts are looked for only when the drawing has words, since loading them is most of the cost
	if bytes.windows(5).any(|window| window == b"<text") {
		options.fontdb_mut().load_system_fonts();
	}
	let tree = resvg::usvg::Tree::from_data(bytes, &options).ok()?;
	let size = tree.size();
	let longer = size.width().max(size.height()).max(1.0);
	let scale = (longer.max(1024.0).min(most as f32)) / longer;
	let (width, height) = (((size.width() * scale).round() as u32).max(1), ((size.height() * scale).round() as u32).max(1));
	let mut pixmap = resvg::tiny_skia::Pixmap::new(width, height)?;
	resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(scale, scale), &mut pixmap.as_mut());
	Some((pixmap.take(), width, height))
}

#[cfg(test)]
mod svg_tests {
	use super::{decode, is_svg};

	#[test]
	fn an_svg_is_drawn_into_premultiplied_pixels() {
		let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ff0000"/></svg>"##;
		assert!(is_svg(svg) && !is_svg(b"\x89PNG\r\n"));
		let (pixels, width, height) = decode(svg, 4096).expect("drawn");
		assert_eq!((width, height), (1024, 512), "1024 along its longer side");
		assert_eq!(&pixels[0..4], &[255, 0, 0, 255], "red, opaque");
		assert_eq!(decode(svg, 600).map(|(_, width, height)| (width, height)), Some((600, 300)), "never past the most a texture holds");
	}
}
