//! The calls JavaScript makes: `Engine` on the page, one per open canvas, and `TilePainter` in its
//! render worker. Each is a thin layer over the plain struct of the same job (`canvas.rs`,
//! `painter.rs`): it turns JavaScript's values into Rust's and back, and runs the draw lists on the
//! graphics card. `src/stage/engine.ts` joins the two into the engine the shell sees.
//!
//! Structured values cross as JSON (parsed on the way in, made into objects on the way out); the
//! host table crosses as a view on wasm memory; tiles cross as `ImageBitmap`s.

use crate::canvas::{Canvas, Presence};
use crate::events::{input_of, mode_named, tool_named};
use crate::painter;
use crate::select::{self, Api};
use crate::words::{Match, ReadingNode, TextLines};
use engine_gpu::Gpu;
use engine_gpu::targets::Canvas as Surface;
use engine_paint::tiles::{Key, TILE};
use engine_paint::{Backend, Target, TextureKind, flush_glyphs};
use engine_scene::Rect;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
	console_error_panic_hook::set_once();
}

fn err(e: impl std::fmt::Display) -> JsError {
	JsError::new(&e.to_string())
}

/// A word of this engine's own for the ids of the items it makes: a letter and six more at random.
fn session_word() -> String {
	const LETTERS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
	let mut word = String::from("i");
	for _ in 0..6 {
		word.push(LETTERS[(js_sys::Math::random() * LETTERS.len() as f64) as usize % LETTERS.len()] as char);
	}
	word
}

/// A JSON value as the JavaScript value it describes.
fn to_js(value: &Value) -> JsValue {
	js_sys::JSON::parse(&value.to_string()).unwrap_or(JsValue::NULL)
}

/// A JavaScript value as JSON; null for one that cannot be written as JSON.
fn from_js(value: &JsValue) -> Value {
	js_sys::JSON::stringify(value).ok().and_then(|text| text.as_string()).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(Value::Null)
}

fn box_json(rect: &Rect) -> Value {
	json!({ "x": rect.x, "y": rect.y, "width": rect.w, "height": rect.h })
}

fn warn(message: &str) {
	web_sys::console::warn_1(&format!("engine: {message}").into());
}

/// Copies a picture into texture `id`, made `width` by `height`. `levels` keeps its smaller sizes
/// too, for a picture drawn far smaller than it is.
fn copy_in(gpu: &mut Gpu, id: u32, bitmap: &web_sys::ImageBitmap, width: u32, height: u32, from_canvas: bool, levels: bool) {
	if levels {
		gpu.picture_texture(id, width, height);
	} else if gpu.texture_handle(id).is_none_or(|texture| texture.width() != width || texture.height() != height) {
		gpu.texture_from_spare(id, TextureKind::Color, width, height);
	}
	let Some(texture) = gpu.texture_handle(id).cloned() else { return };
	gpu.copy_bitmap(bitmap, &texture, width.min(bitmap.width()), height.min(bitmap.height()), from_canvas);
	if levels {
		gpu.fill_levels(id);
	}
}

/// A picture's size as it is kept: its own, or the most the device keeps, whichever is less. None
/// for a picture with nothing in it (closed, or sent elsewhere), which the browser refuses to copy.
fn kept_size(gpu: &Gpu, bitmap: &web_sys::ImageBitmap) -> Option<(u32, u32)> {
	let most = gpu.limits().max_picture();
	let (width, height) = (bitmap.width().min(most), bitmap.height().min(most));
	(width > 0 && height > 0).then_some((width, height))
}

// ---- the page

/// The devices the page draws with, opened on its two canvases.
#[wasm_bindgen]
pub struct PageDevices {
	drawing: Gpu,
	/// The overlays' own device, where one device cannot draw on both canvases (WebGL 2).
	overlays: Option<Gpu>,
}

#[wasm_bindgen]
impl PageDevices {
	/// The graphics API they draw with: `"webgpu"` or `"webgl2"`. The worker opens with the same.
	pub fn backend(&self) -> String {
		self.drawing.api().name().into()
	}
}

/// Opens the page's two canvases, each `width` by `height` device pixels. `backend` (`"webgpu"` or
/// `"webgl2"`) is tried first, then the other; `low_memory` says the device is short of memory
/// (drawn with one sample a pixel), guessed from `navigator.deviceMemory` when not given.
#[wasm_bindgen(js_name = openPage)]
pub async fn open_page(
	drawing: web_sys::HtmlCanvasElement,
	overlays: web_sys::HtmlCanvasElement,
	width: u32,
	height: u32,
	backend: Option<String>,
	low_memory: Option<bool>,
) -> Result<PageDevices, JsError> {
	let prefer = backend.as_deref().map(Api::parse).transpose().map_err(err)?;
	let (drawing, overlays) = select::open_page(Surface::Element(drawing), Surface::Element(overlays), width, height, prefer, low_memory).await.map_err(err)?;
	Ok(PageDevices { drawing, overlays })
}

/// The engine for one open canvas (spec C.1).
#[wasm_bindgen]
pub struct Engine {
	canvas: Canvas,
	devices: Option<PageDevices>,
	/// The canvases' size in device pixels, as last set on the devices.
	pixels: (u32, u32),
	told_lost: bool,
}

#[wasm_bindgen]
impl Engine {
	/// The canvas's name, the fonts as bytes (`Uint8Array[]`), the theme, and the canvas as the core
	/// sent it (a Loro update holding everything).
	#[wasm_bindgen(constructor)]
	pub fn new(canvas: &str, fonts: js_sys::Array, theme: &str, snapshot: &[u8]) -> Result<Engine, JsError> {
		let fonts: Vec<Vec<u8>> = fonts.iter().map(|font| js_sys::Uint8Array::new(&font).to_vec()).collect();
		let clock = Box::new(|| js_sys::Date::now() as u64);
		let mut canvas = Canvas::new(canvas, fonts, theme == "dark", snapshot, clock).map_err(err)?;
		canvas.set_session(&session_word());
		Ok(Engine { canvas, devices: None, pixels: (0, 0), told_lost: false })
	}

	/// The devices to draw with, from `openPage`.
	#[wasm_bindgen(js_name = setDevices)]
	pub fn set_devices(&mut self, devices: PageDevices) {
		// overlays on a device of their own cut their glyphs into a texture of their own
		self.canvas.overlay_atlas = devices.overlays.is_some().then(|| std::cell::RefCell::new(engine_text::atlas::Atlas::new()));
		self.devices = Some(devices);
		self.pixels = (0, 0);
	}

	/// Makes now, in idle time, what the first gesture would otherwise make when it needs it: every
	/// pipeline the page draws with, and a window's worth of spare tile textures.
	pub fn warm(&mut self) {
		let Some(devices) = &mut self.devices else { return };
		devices.drawing.warm(false);
		flush_glyphs(&mut self.canvas.atlas.borrow_mut(), &mut devices.drawing);
		let (width, height) = self.canvas.pixels();
		devices.drawing.make_spares(TextureKind::Color, TILE, TILE, (width.div_ceil(TILE) as usize + 1) * (height.div_ceil(TILE) as usize + 1));
	}

	/// The canvas is out of sight: what is kept for the next frame is let go of. The page lets go of
	/// the two canvas elements' own pictures after this. `wake` and the next `frame` bring it all back.
	pub fn sleep(&mut self) {
		self.canvas.sleep();
		self.let_go();
		if let Some(devices) = &mut self.devices {
			devices.drawing.resize(1, 1);
			if let Some(overlays) = &mut devices.overlays {
				overlays.resize(1, 1);
			}
		}
		self.pixels = (0, 0);
	}

	pub fn wake(&mut self) {
		self.canvas.wake();
	}

	/// Lets go of the textures no longer used, and of those kept only for a next draw.
	fn let_go(&mut self) {
		let Some(devices) = &mut self.devices else { return };
		for texture in self.canvas.screen.freed.drain(..) {
			devices.drawing.forget(texture);
		}
		devices.drawing.rest();
		if let Some(overlays) = &mut devices.overlays {
			overlays.rest();
		}
	}

	// ---- spec C.1

	pub fn apply(&mut self, update: &[u8]) {
		self.canvas.apply(update);
	}

	#[wasm_bindgen(js_name = takeChanges)]
	pub fn take_changes(&mut self) -> Option<Vec<u8>> {
		self.canvas.take_changes()
	}

	pub fn input(&mut self, event: JsValue) -> bool {
		input_of(&from_js(&event)).is_some_and(|input| self.canvas.input(&input))
	}

	/// Once per animation frame: draws both canvases when anything changed. `{ drew, moving, hosts,
	/// whole }`.
	pub fn frame(&mut self, now: f64) -> JsValue {
		let frame = self.canvas.frame(now);
		if let (Some(list), Some(devices)) = (&frame.drawing, &mut self.devices) {
			let pixels = self.canvas.pixels();
			if pixels != self.pixels {
				devices.drawing.resize(pixels.0, pixels.1);
				if let Some(overlays) = &mut devices.overlays {
					overlays.resize(pixels.0, pixels.1);
				}
				self.pixels = pixels;
			}
			for texture in self.canvas.screen.freed.drain(..) {
				devices.drawing.forget_to_spare(texture);
			}
			flush_glyphs(&mut self.canvas.atlas.borrow_mut(), &mut devices.drawing);
			devices.drawing.draw(Target::Screen, list);
			// the overlays are built after the drawing is drawn: both may use the same glyph texture
			let overlays = self.canvas.overlays();
			match (&mut devices.overlays, &self.canvas.overlay_atlas) {
				(Some(own), Some(atlas)) => {
					flush_glyphs(&mut atlas.borrow_mut(), own);
					own.draw(Target::Screen, &overlays);
				}
				_ => {
					flush_glyphs(&mut self.canvas.atlas.borrow_mut(), &mut devices.drawing);
					devices.drawing.draw(Target::Surface(1), &overlays);
				}
			}
		}
		if frame.rests {
			self.let_go();
		}
		for warning in self.canvas.warnings.drain(..) {
			warn(&warning);
		}
		to_js(&json!({ "drew": frame.out.drew, "moving": frame.out.moving, "hosts": frame.out.hosts, "whole": frame.out.whole }))
	}

	/// What happened since the last call. A device that went away is said once, as `lost`.
	pub fn events(&mut self) -> JsValue {
		let mut events = self.canvas.take_events();
		if !self.told_lost && self.lost() {
			self.told_lost = true;
			events.push(json!({ "lost": "The graphics device went away" }));
		}
		to_js(&Value::Array(events))
	}

	/// A view on wasm memory, 12 numbers per host. Read it at once: it is not valid after the next
	/// call into the engine.
	pub fn hosts(&self) -> js_sys::Float32Array {
		// SAFETY: the view is over memory the engine owns and does not move or free until its next
		// call; the caller reads it before making one, as the face says.
		unsafe { js_sys::Float32Array::view(self.canvas.hosts()) }
	}

	#[wasm_bindgen(js_name = setCamera)]
	pub fn set_camera(&mut self, camera: JsValue) {
		let camera = from_js(&camera);
		let number = |key: &str| camera.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN);
		self.canvas.set_camera(engine_edit::Camera { x: number("x"), y: number("y"), zoom: number("zoom") });
	}

	/// The least and the greatest zoom of this engine, in place of the rules'; undefined or null
	/// is the rule again.
	#[wasm_bindgen(js_name = setZoomRange)]
	pub fn set_zoom_range(&mut self, least: Option<f64>, greatest: Option<f64>) {
		self.canvas.set_zoom_range(least, greatest);
	}

	pub fn camera(&self) -> JsValue {
		let camera = self.canvas.camera();
		to_js(&json!({ "x": camera.x, "y": camera.y, "zoom": camera.zoom }))
	}

	#[wasm_bindgen(js_name = setMode)]
	pub fn set_mode(&mut self, mode: &str) {
		if let Some(mode) = mode_named(mode) {
			self.canvas.set_mode(mode);
		}
	}

	#[wasm_bindgen(js_name = setText)]
	pub fn set_text(&mut self, id: &str, text: &str) {
		self.canvas.set_text(id, text);
	}

	#[wasm_bindgen(js_name = textAt)]
	pub fn text_at(&self, x: f64, y: f64) -> Option<String> {
		self.canvas.text_at(x, y)
	}

	/// `{ matrix, font, lines }`; an item with no words has no lines.
	#[wasm_bindgen(js_name = textLines)]
	pub fn text_lines(&self, item: &str) -> JsValue {
		let lines = self.canvas.text_lines(item).unwrap_or(TextLines { matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], font: String::new(), lines: Vec::new() });
		let list: Vec<Value> = lines
			.lines
			.iter()
			.map(|line| json!({ "text": line.text, "offset": line.offset, "x": line.x, "y": line.y, "width": line.width, "height": line.height }))
			.collect();
		to_js(&json!({ "matrix": lines.matrix, "font": lines.font, "lines": list }))
	}

	#[wasm_bindgen(js_name = textBetween)]
	pub fn text_between(&self, start: JsValue, end: JsValue) -> Vec<String> {
		let point = |value: &JsValue| {
			let value = from_js(value);
			(value.get("x").and_then(Value::as_f64).unwrap_or(0.0), value.get("y").and_then(Value::as_f64).unwrap_or(0.0))
		};
		self.canvas.text_between(point(&start), point(&end))
	}

	#[wasm_bindgen(js_name = textRange)]
	pub fn text_range(&self, item: &str, offset: u32, length: u32) -> String {
		self.canvas.text_range(item, offset as usize, length as usize)
	}

	/// `[{ item, offset, length, box }]`.
	pub fn find(&mut self, query: &str) -> JsValue {
		let list: Vec<Value> = self
			.canvas
			.find(query)
			.iter()
			.map(|found: &Match| json!({ "item": found.item, "offset": found.offset, "length": found.length, "box": box_json(&found.rect) }))
			.collect();
		to_js(&Value::Array(list))
	}

	/// `[{ role, text, href?, box }]`.
	#[wasm_bindgen(js_name = readingCopy)]
	pub fn reading_copy(&self) -> JsValue {
		let list: Vec<Value> = self
			.canvas
			.reading_copy()
			.iter()
			.map(|node: &ReadingNode| {
				let mut out = json!({ "role": node.role, "text": node.text, "box": box_json(&node.rect) });
				if let Some(href) = &node.href {
					out["href"] = json!(href);
				}
				out
			})
			.collect();
		to_js(&Value::Array(list))
	}

	// ---- additions

	/// The canvases' size in CSS pixels and the screen's pixel ratio. The page sets the canvas
	/// elements' own width and height to the same in device pixels.
	pub fn resize(&mut self, width: f64, height: f64, pixel_ratio: f64) {
		self.canvas.resize(width, height, pixel_ratio);
	}

	#[wasm_bindgen(js_name = setTheme)]
	pub fn set_theme(&mut self, theme: &str) {
		self.canvas.set_theme(theme == "dark");
	}

	#[wasm_bindgen(js_name = setTool)]
	pub fn set_tool(&mut self, tool: &str) {
		if let Some(tool) = tool_named(tool) {
			self.canvas.set_tool(tool);
		}
	}

	/// An editor command by name with its arguments as JSON text; answers its answer as JSON text,
	/// and throws when there is no such command or it could not be done.
	pub fn command(&mut self, name: &str, args: &str) -> Result<String, JsError> {
		let args: Value = if args.trim().is_empty() {
			Value::Null
		} else {
			serde_json::from_str(args).map_err(|e| err(format!("The arguments of {name} are not JSON: {e}")))?
		};
		self.canvas.command(name, &args).map(|answer| answer.to_string()).map_err(err)
	}

	#[wasm_bindgen(js_name = hostInfo)]
	pub fn host_info(&self) -> JsValue {
		to_js(&self.canvas.host_info())
	}

	/// A picture to draw in a host's box; nothing takes it away. The picture is copied, and is the
	/// caller's to keep or close. A portal shows no picture: one given for its url is not kept.
	#[wasm_bindgen(js_name = setPicture)]
	pub fn set_picture(&mut self, url: &str, picture: Option<web_sys::ImageBitmap>) {
		let Some(devices) = &mut self.devices else { return };
		let Some((picture, (width, height))) = picture.and_then(|picture| kept_size(&devices.drawing, &picture).map(|size| (picture, size))) else {
			self.canvas.drop_picture(url);
			return;
		};
		let Some(texture) = self.canvas.put_picture(url, width, height) else { return };
		copy_in(&mut devices.drawing, texture, &picture, width, height, false, true);
	}

	/// A card or an app is on the canvas no more: its picture is let go of.
	#[wasm_bindgen(js_name = releasePicture)]
	pub fn release_picture(&mut self, url: &str) {
		self.canvas.release_picture(url);
	}

	/// The outline of the canvas a portal points at, by the portal's url (`{ window: { x, y, width,
	/// height }, boxes: [[x, y, width, height, kind, hue]] }`, spec C.7): the portal is drawn as
	/// its boxes. Null takes it away.
	#[wasm_bindgen(js_name = setOutline)]
	pub fn set_outline(&mut self, url: &str, outline: JsValue) {
		self.canvas.set_outline(url, engine_paint::outline::Outline::from_json(&from_js(&outline)));
	}

	/// The outline of a canvas from its pen document (spec C.7), by the rule a machine's core makes
	/// one with, measured with this engine's own fonts: what a page hands `setOutline` where there
	/// is no core to ask (the cloud's viewer). A card and an app are their kinds, with no hue.
	#[wasm_bindgen(js_name = outlineOf)]
	pub fn outline_of(&self, canvas: &str, pen: JsValue) -> JsValue {
		to_js(&self.canvas.outline_of(canvas, &from_js(&pen)))
	}

	/// Where the window of a portal's canvas lies on this canvas, by the portal's url: `{ x, y,
	/// scale }`, or null with no such portal or no outline for it.
	#[wasm_bindgen(js_name = portalPlace)]
	pub fn portal_place(&self, url: &str) -> JsValue {
		match self.canvas.portal_place(url) {
			Some(place) => to_js(&json!({ "x": place.x, "y": place.y, "scale": place.scale })),
			None => JsValue::NULL,
		}
	}

	/// Words to draw with a host, by its url (`{ title?, detail? }`): a portal's title and when its
	/// canvas changed. Null takes them away.
	#[wasm_bindgen(js_name = setCaption)]
	pub fn set_caption(&mut self, url: &str, caption: JsValue) {
		let caption = from_js(&caption);
		let words = |key: &str| caption.get(key).and_then(Value::as_str).map(str::to_owned);
		self.canvas.set_caption(url, caption.is_object().then(|| engine_paint::hosts::Caption { title: words("title"), detail: words("detail") }));
	}

	/// `[{ agent, name, color, items, position? }]`.
	#[wasm_bindgen(js_name = setPresence)]
	pub fn set_presence(&mut self, presence: JsValue) {
		let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
		let list = from_js(&presence);
		let presence = list
			.as_array()
			.into_iter()
			.flatten()
			.map(|agent| Presence {
				agent: text(agent, "agent"),
				name: text(agent, "name"),
				color: text(agent, "color"),
				items: agent.get("items").and_then(Value::as_array).into_iter().flatten().filter_map(|id| id.as_str().map(str::to_owned)).collect(),
				position: agent.get("position").and_then(|point| Some((point.get("x")?.as_f64()?, point.get("y")?.as_f64()?))),
			})
			.collect();
		self.canvas.set_presence(presence);
	}

	#[wasm_bindgen(js_name = setBroken)]
	pub fn set_broken(&mut self, hrefs: Vec<String>) {
		self.canvas.set_broken(hrefs);
	}

	#[wasm_bindgen(js_name = showMatch)]
	pub fn show_match(&mut self, index: u32) {
		self.canvas.show_match(index as usize);
	}

	#[wasm_bindgen(js_name = setCaller)]
	pub fn set_caller(&mut self, caller: &str) {
		self.canvas.set_caller(caller);
	}

	// ---- between the page and its render worker (`engine.ts` carries these)

	/// The notes for the worker since the last call, as the text of a JSON list; empty for none.
	#[wasm_bindgen(js_name = takeNotes)]
	pub fn take_notes(&mut self) -> String {
		let notes = self.canvas.take_notes();
		if notes.is_empty() { String::new() } else { Value::Array(notes).to_string() }
	}

	/// What the worker says back, as the text of a JSON list of its notes.
	#[wasm_bindgen(js_name = painterSaid)]
	pub fn painter_said(&mut self, notes: &str) {
		let Ok(Value::Array(notes)) = serde_json::from_str(notes) else { return };
		for note in &notes {
			self.canvas.painter_said(note);
		}
	}

	/// A tile's picture from the worker, copied into the page's own texture for it and closed.
	#[wasm_bindgen(js_name = putTile)]
	pub fn put_tile(&mut self, scale: u32, x: i32, y: i32, bitmap: web_sys::ImageBitmap) {
		let Some(devices) = &mut self.devices else { return };
		if bitmap.width() > 0 && bitmap.height() > 0 {
			let texture = self.canvas.tile_texture(Key { scale, x, y });
			copy_in(&mut devices.drawing, texture, &bitmap, TILE, TILE, true, false);
		}
		bitmap.close();
	}

	/// An image fill's picture, which the worker fetched: the page draws it in what a drag lifts.
	/// `width` and `height` are the picture's own size, whatever size the bitmap was made at.
	#[wasm_bindgen(js_name = putImage)]
	pub fn put_image(&mut self, url: &str, bitmap: web_sys::ImageBitmap, width: u32, height: u32) {
		let Some(devices) = &mut self.devices else { return };
		if let Some((wide, high)) = kept_size(&devices.drawing, &bitmap) {
			let texture = self.canvas.put_image(url, width, height);
			copy_in(&mut devices.drawing, texture, &bitmap, wide, high, false, true);
		}
		bitmap.close();
	}

	/// The worker let go of an image fill's picture.
	#[wasm_bindgen(js_name = dropImage)]
	pub fn drop_image(&mut self, url: &str) {
		self.canvas.drop_image(url);
	}

	/// An icon's paths, which the worker found, by its key.
	#[wasm_bindgen(js_name = putIcon)]
	pub fn put_icon(&mut self, key: &str, paths: Vec<String>) {
		self.canvas.put_icon(key, &paths);
	}

	/// The scripts the canvas's words call for that no font file has been handed over for yet
	/// ("chinese", "emoji"): the page fetches each one's file and hands it to `addFont`.
	#[wasm_bindgen(js_name = wantedFonts)]
	pub fn wanted_fonts(&mut self) -> Vec<String> {
		self.canvas.wanted_fonts().to_vec()
	}

	/// A font file for a script the canvas's words called for.
	#[wasm_bindgen(js_name = addFont)]
	pub fn add_font(&mut self, script: &str, bytes: Vec<u8>) {
		self.canvas.add_font(script, bytes);
	}

	/// The graphics API the page draws with, for the worker to open the same.
	pub fn backend(&self) -> String {
		self.devices.as_ref().map(|devices| devices.backend()).unwrap_or_default()
	}

	/// The device went away (WebGPU's device lost, WebGL's context lost).
	pub fn lost(&self) -> bool {
		self.devices.as_ref().is_some_and(|devices| devices.drawing.lost() || devices.overlays.as_ref().is_some_and(|overlays| overlays.lost()))
	}
}

// ---- the render worker

/// The worker's device, opened on its own offscreen canvas.
#[wasm_bindgen]
pub struct WorkerDevice {
	gpu: Gpu,
	canvas: web_sys::OffscreenCanvas,
}

/// Opens the worker's tile canvas (one tile square). `backend` is the page's, so both draw alike.
#[wasm_bindgen(js_name = openWorker)]
pub async fn open_worker(canvas: web_sys::OffscreenCanvas, backend: Option<String>, low_memory: Option<bool>) -> Result<WorkerDevice, JsError> {
	let prefer = backend.as_deref().map(Api::parse).transpose().map_err(err)?;
	canvas.set_width(TILE);
	canvas.set_height(TILE);
	let gpu = select::open(Surface::Offscreen(canvas.clone()), TILE, TILE, prefer, low_memory).await.map_err(err)?;
	Ok(WorkerDevice { gpu, canvas })
}

/// The worker's half of one canvas's engine: it paints the tiles.
#[wasm_bindgen]
pub struct TilePainter {
	painter: painter::TilePainter,
	device: Option<WorkerDevice>,
}

#[wasm_bindgen]
impl TilePainter {
	/// An empty canvas of this name; the page's first note brings the document.
	#[wasm_bindgen(constructor)]
	pub fn new(canvas: &str, dark: bool) -> Result<TilePainter, JsError> {
		Ok(TilePainter { painter: painter::TilePainter::new(canvas, &json!({ "children": [] }), dark).map_err(err)?, device: None })
	}

	#[wasm_bindgen(js_name = setDevice)]
	pub fn set_device(&mut self, device: WorkerDevice) {
		self.device = Some(device);
	}

	/// Makes now what painting would otherwise make the first time it needs it.
	pub fn warm(&mut self) {
		let Some(device) = &mut self.device else { return };
		device.gpu.warm(true);
		flush_glyphs(&mut self.painter.atlas.borrow_mut(), &mut device.gpu);
	}

	#[wasm_bindgen(js_name = addFont)]
	pub fn add_font(&mut self, bytes: Vec<u8>) {
		self.painter.add_font(bytes);
	}

	/// A font file for a script the canvas's words called for ("chinese", "emoji").
	#[wasm_bindgen(js_name = addScriptFont)]
	pub fn add_script_font(&mut self, script: &str, bytes: Vec<u8>) {
		self.painter.add_script_font(script, bytes);
	}

	/// The page's notes, as the text of a JSON list. False when the worker lost its place: the page
	/// is asked for the whole document.
	pub fn take(&mut self, notes: &str) -> bool {
		let Ok(Value::Array(notes)) = serde_json::from_str(notes) else { return true };
		let mut in_step = true;
		for note in &notes {
			if let Err(why) = self.painter.take(note) {
				// once out of step, later changes cannot be applied either; the document comes whole
				if in_step {
					warn(&why);
				}
				in_step = false;
			}
		}
		in_step
	}

	/// Paints up to `limit` tiles the window needs: `[{ scale, x, y, bitmap }]`, bitmaps to transfer.
	pub fn paint(&mut self, limit: u32) -> js_sys::Array {
		let out = js_sys::Array::new();
		let Some(WorkerDevice { gpu, canvas }) = &mut self.device else { return out };
		let mut sent = Vec::new();
		// Each tile is drawn as soon as its list is built, before the next can replace one of its glyphs.
		self.painter.paint(limit as usize, &mut |key, list, atlas| {
			flush_glyphs(atlas, gpu);
			gpu.draw(Target::Screen, &list);
			let Ok(bitmap) = canvas.transfer_to_image_bitmap() else { return };
			let tile = js_sys::Object::new();
			let set = |name: &str, value: JsValue| js_sys::Reflect::set(&tile, &JsValue::from_str(name), &value).ok();
			set("scale", JsValue::from(key.scale));
			set("x", JsValue::from(key.x));
			set("y", JsValue::from(key.y));
			set("bitmap", bitmap.into());
			out.push(&tile);
			sent.push(key);
		});
		for key in sent {
			self.painter.sent(key);
		}
		out
	}

	/// How many tiles the window itself still needs.
	#[wasm_bindgen(js_name = windowLeft)]
	pub fn window_left(&self) -> u32 {
		self.painter.window_left() as u32
	}

	/// What the worker has to tell the page, as the text of a JSON list of notes; empty for nothing.
	pub fn said(&mut self) -> String {
		let mut notes = Vec::new();
		let landed = self.painter.take_landed();
		if !landed.is_empty() {
			notes.push(json!({ "type": "landed", "ids": landed }));
		}
		if let Some(mark) = self.painter.take_caught_up() {
			notes.push(json!({ "type": "caughtUp", "mark": mark }));
		}
		let discarded = self.painter.take_discarded();
		if !discarded.is_empty() {
			notes.push(json!({ "type": "discarded", "tiles": discarded.iter().map(painter::key_json).collect::<Vec<_>>() }));
		}
		if notes.is_empty() { String::new() } else { Value::Array(notes).to_string() }
	}

	/// The image fills' pictures asked for that have not come, each as the longer side to keep of it
	/// in pixels, a space, and its address: the worker fetches and decodes them.
	pub fn wanted(&mut self) -> Vec<String> {
		self.painter.take_wanted().into_iter().map(|(url, longer)| format!("{longer} {url}")).collect()
	}

	/// The addresses of the pictures let go of since the last call, for the page to let go of too.
	/// Their textures are let go of here, with those that larger or smaller ones took the place of.
	#[wasm_bindgen(js_name = letGo)]
	pub fn let_go(&mut self) -> Vec<String> {
		if let Some(device) = &mut self.device {
			for texture in self.painter.take_freed() {
				device.gpu.forget(texture);
			}
		}
		self.painter.take_gone()
	}

	/// The icons asked for that have not come, by key (`library|name|weight`): the worker looks
	/// each up in the icon file and hands its paths to `putIcon`.
	#[wasm_bindgen(js_name = wantedIcons)]
	pub fn wanted_icons(&mut self) -> Vec<String> {
		self.painter.take_wanted_icons()
	}

	/// An icon's paths (SVG path data in a 24 by 24 box); none for a name the file does not have.
	#[wasm_bindgen(js_name = putIcon)]
	pub fn put_icon(&mut self, key: &str, paths: Vec<String>) {
		self.painter.put_icon(key, &paths);
	}

	/// A picture for an image fill, decoded, at its own size (`width` by `height`) or made smaller.
	/// It is copied, and is the caller's to hand on or close.
	#[wasm_bindgen(js_name = putImage)]
	pub fn put_image(&mut self, url: &str, bitmap: &web_sys::ImageBitmap, width: u32, height: u32) {
		let Some(device) = &mut self.device else { return };
		let Some((wide, high)) = kept_size(&device.gpu, bitmap) else { return };
		let texture = self.painter.new_texture();
		copy_in(&mut device.gpu, texture, bitmap, wide, high, false, true);
		self.painter.put_image(url, texture, (width, height), wide.max(high));
	}

	/// A picture of what a URL names (`#canvas/<this canvas>`, `#item/<this canvas>/<id>`), to fit
	/// `width` by `height` pixels: `{ width, height, tile, tiles: [{ column, row, bitmap }] }` for the
	/// caller to lay side by side, `tile` pixels apart; null for a URL that names nothing here.
	pub fn picture(&mut self, url: &str, width: u32, height: u32) -> JsValue {
		let Some(WorkerDevice { gpu, canvas }) = &mut self.device else { return JsValue::NULL };
		let Some(plan) = self.painter.picture_plan(url, width, height) else { return JsValue::NULL };
		let tiles = js_sys::Array::new();
		self.painter.paint_picture(&plan, &mut |column, row, list, atlas| {
			flush_glyphs(atlas, gpu);
			gpu.draw(Target::Screen, &list);
			let Ok(bitmap) = canvas.transfer_to_image_bitmap() else { return };
			let tile = js_sys::Object::new();
			let set = |name: &str, value: JsValue| js_sys::Reflect::set(&tile, &JsValue::from_str(name), &value).ok();
			set("column", JsValue::from(column));
			set("row", JsValue::from(row));
			set("bitmap", bitmap.into());
			tiles.push(&tile);
		});
		let out = js_sys::Object::new();
		let set = |name: &str, value: JsValue| js_sys::Reflect::set(&out, &JsValue::from_str(name), &value).ok();
		set("width", JsValue::from(plan.width));
		set("height", JsValue::from(plan.height));
		set("tile", JsValue::from(TILE));
		set("tiles", tiles.into());
		out.into()
	}

	/// The device went away: the page starts the worker again.
	pub fn lost(&self) -> bool {
		self.device.as_ref().is_some_and(|device| device.gpu.lost())
	}
}

/// The wasm module itself, for the page to hand its worker: compiled once, started twice.
#[wasm_bindgen(js_name = engineModule)]
pub fn engine_module() -> JsValue {
	wasm_bindgen::module()
}
