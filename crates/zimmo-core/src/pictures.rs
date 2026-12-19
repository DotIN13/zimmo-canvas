//! Pictures (spec C.3): a picture of a canvas, a card or a frame at a size, kept current as
//! things change, for Home's tiles, sleeping cards, the launcher and links.
//!
//! ```text
//! key    hash(URL, contentVersion, sizeBucket, theme)
//! cache  .zc/pictures/<hash>.webp, size buckets 128, 256, 512, 1024, 2048 px
//! ```
//!
//! Canvases and items are drawn by the engine itself, natively (`engine-shot`). HTML cards are
//! drawn by a headless browser: the server's own Chrome, opened on a page that shows the card
//! alone. One worker draws them one at a time, so pictures never crowd out the person's own work.
//! A card is pictured at its own size, or in the box it is placed in when that is another (`size`):
//! a picture of another shape than its box would be cut short or leave the box's foot bare.
//! Until a new picture is ready the last one is served with `stale: true`, and a picture is
//! remade at most every two seconds.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::canvas::{cards, fit};
use crate::urls::Url;
use crate::{Core, deck, now};
use engine_shot::{Ask, Format, Shooter};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, mpsc};
use std::time::Duration;
use tokio::sync::Notify;

const BUCKETS: &[u32] = &[128, 256, 512, 1024, 2048];

/// A picture is drawn again at most this often.
const REMADE_EVERY: u64 = 2000;

/// Past this much, the least used pictures go.
const MOST_KEPT: u64 = 2 * 1024 * 1024 * 1024;

/// The longest a card is waited for before its picture is taken as it is, in milliseconds.
const CARD_SETTLES_IN: u32 = 6000;

/// One picture to draw.
struct Job {
	core: Arc<Core>,
	url: String,
	/// What it is kept under; none to measure a card without keeping its picture.
	key: Option<String>,
	width: u32,
	dark: bool,
	/// For a card: the box it is laid out in, when that is not its own size.
	laid: Option<(f64, f64)>,
}

/// The sides a card may be laid out at for a picture.
const SIDES: std::ops::RangeInclusive<f64> = 40.0..=16_000.0;

/// The box a card's picture was asked in (`size`), when it is another than the card's own: its own
/// picture serves every box of its own size, however many ask.
fn laid_in(core: &Core, url: &Url, args: &Value) -> Option<(f64, f64)> {
	let Url::Card { name, .. } = url else { return None };
	let side = |key: &str| args["size"][key].as_f64().filter(|side| SIDES.contains(side)).map(f64::round);
	let (width, height) = (side("width")?, side("height")?);
	let own = fit::own_size(core, name);
	((width - own.0).abs() >= 1.0 || (height - own.1).abs() >= 1.0).then_some((width, height))
}

/// What a picture is kept under beside its version, width and theme: its URL, with the box it was laid out in.
fn named(url: &str, laid: Option<(f64, f64)>) -> String {
	match laid {
		Some((width, height)) => format!("{url}@{width}x{height}"),
		None => url.to_string(),
	}
}

#[derive(Default)]
pub struct Pictures {
	/// When each picture was last asked for, by its key.
	asked: Mutex<HashMap<String, u64>>,
	/// The worker that draws, started with the first picture.
	worker: Mutex<Option<mpsc::Sender<Job>>>,
	/// The pages open to take a card's picture, each by a word of its own, until they are ready for it.
	open: Mutex<HashMap<String, Arc<Notify>>>,
}

pub fn folder(core: &Core) -> PathBuf {
	core.deck.own().join("pictures")
}

fn bucket(width: usize) -> u32 {
	BUCKETS.iter().copied().find(|bucket| *bucket as usize >= width).unwrap_or(2048)
}

/// What a picture of a URL shows, as a version that changes when its content does.
fn content_version(core: &Core, url: &Url) -> ApiResult<String> {
	match url {
		Url::Canvas(name) | Url::Item { canvas: name, .. } => {
			Ok(core.canvases.revisions(core, name, 1)?.first().map(|r| r.version.clone()).unwrap_or_default())
		}
		Url::Card { .. } => core.cards.with(core, &url.whole(), |open| Ok(open.history.version())),
		_ => Err(ApiError::bad_args(format!("{url} has no picture: a canvas, an item of one, or a card has"))),
	}
}

fn key(url: &str, version: &str, bucket: u32, theme: &str) -> String {
	deck::hash(format!("{url}\n{version}\n{bucket}\n{theme}").as_bytes())
}

/// Where the newest picture made for a URL at a size and theme is remembered.
fn newest(url: &str, bucket: u32, theme: &str) -> String {
	format!("picture:{url}:{bucket}:{theme}")
}

/// The picture kept for a URL, the smallest there is, light before dark: the key it is kept under
/// and its file. None when none was drawn yet. Nothing is drawn for the asking.
pub fn kept(core: &Core, url: &str) -> Option<(String, PathBuf)> {
	["light", "dark"]
		.iter()
		.flat_map(|theme| BUCKETS.iter().map(move |bucket| newest(url, *bucket, theme)))
		.filter_map(|remembered| core.db.kept(&remembered))
		.map(|key| (folder(core).join(format!("{key}.webp")), key))
		.find_map(|(file, key)| file.is_file().then_some((key, file)))
}

/// The picture of a URL as it is now, the largest there is, light before dark. None when the
/// newest one drawn shows an earlier state: a picture that leaves the machine (B.10) must never
/// show what has since been taken off. Nothing is drawn for the asking.
pub fn current(core: &Core, url: &str) -> Option<PathBuf> {
	let version = content_version(core, &Url::parse(url)).ok()?;
	["light", "dark"]
		.iter()
		.flat_map(|theme| BUCKETS.iter().rev().map(move |bucket| (*theme, *bucket)))
		.map(|(theme, bucket)| folder(core).join(format!("{}.webp", key(url, &version, bucket, theme))))
		.find(|file| file.is_file())
}

/// The longest `wait` holds a picture's answer, in milliseconds: a card may take its 6 s to settle
/// behind other pictures in the worker's line.
const LONGEST_WAIT: u64 = 20_000;

pub fn bind(table: &mut Table) {
	table.waits("picture.get", |core: Arc<Core>, args: Value, caller: Caller| async move {
		// an agent asks to look at what it made: it waits for that unless it says otherwise
		let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(caller.kind == crate::api::Who::Agent);
		let first = get(&core, &args, &caller)?;
		if !wait || first["stale"] != true {
			return Ok(first);
		}
		let started = now();
		while now().saturating_sub(started) < LONGEST_WAIT {
			tokio::time::sleep(std::time::Duration::from_millis(150)).await;
			let again = get(&core, &args, &caller)?;
			if again["stale"] != true {
				return Ok(again);
			}
		}
		get(&core, &args, &caller)
	});
}

fn get(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let written = text(args, "url");
	let url = Url::parse(written);
	let version = content_version(core, &url)?;
	let bucket = bucket(count(args, "width").unwrap_or(512));
	let theme = maybe(args, "theme").unwrap_or("light");
	let laid = laid_in(core, &url, args);
	let name = named(written, laid);
	let wanted = key(&name, &version, bucket, theme);
	if folder(core).join(format!("{wanted}.webp")).is_file() {
		let mut answer = json!({ "url": format!("/pictures/{wanted}.webp"), "version": version, "stale": false });
		if let Url::Card { name, .. } = &url
			&& laid.is_none()
			&& let Some((contents, note)) = fit::told(core, name)
		{
			answer["contents"] = contents;
			if let Some(note) = note {
				answer["note"] = json!(note);
			}
		}
		return Ok(answer);
	}
	// none for this version yet: it is drawn, and whoever asked hears picture.changed when it is ready
	let due = {
		let mut asked = core.pictures.asked.lock();
		asked.retain(|_, time| now().saturating_sub(*time) < 60_000);
		let due = asked.get(&wanted).is_none_or(|time| now().saturating_sub(*time) >= REMADE_EVERY);
		if due {
			asked.insert(wanted.clone(), now());
		}
		due
	};
	if due {
		core.pictures.draw(Job { core: core.clone(), url: written.to_string(), key: Some(wanted), width: bucket, dark: theme == "dark", laid });
	}
	let old = core.db.kept(&newest(&name, bucket, theme)).filter(|old| folder(core).join(format!("{old}.webp")).is_file());
	Ok(json!({ "url": old.map(|old| format!("/pictures/{old}.webp")), "version": version, "stale": true }))
}

impl Pictures {
	/// Has the browser lay a card out as it is now and say how tall its contents are (D.3).
	pub fn measure(&self, core: &Arc<Core>, name: &str) {
		self.draw(Job { core: core.clone(), url: cards::card_url(name), key: None, width: BUCKETS[0], dark: false, laid: None });
	}

	/// Waits until the page opened under a word is ready to be pictured, or has had its time.
	pub async fn held(&self, word: &str) {
		let page = self.open.lock().get(word).cloned();
		if let Some(page) = page {
			let _ = tokio::time::timeout(Duration::from_millis(CARD_SETTLES_IN.into()), page.notified()).await;
		}
	}

	/// That page is ready.
	pub fn release(&self, word: &str) {
		if let Some(page) = self.open.lock().get(word) {
			page.notify_one();
		}
	}

	/// Hands a picture to the worker, starting it when this is the first.
	fn draw(&self, job: Job) {
		let mut worker = self.worker.lock();
		let sender = worker.get_or_insert_with(|| {
			let (sender, jobs) = mpsc::channel::<Job>();
			std::thread::Builder::new().name("pictures".into()).spawn(move || work(jobs)).ok();
			sender
		});
		let _ = sender.send(job);
	}
}

/// The worker: draws each picture asked for, one at a time, and tells everyone when one is ready.
fn work(jobs: mpsc::Receiver<Job>) {
	// the graphics device and the fonts are opened once and kept: they are most of what a picture costs
	let mut shooter: Option<Shooter> = None;
	let mut icons: Option<Value> = None;
	while let Ok(job) = jobs.recv() {
		let core = &job.core;
		let Some(key) = &job.key else {
			if let Url::Card { name, .. } = Url::parse(&job.url)
				&& let Err(why) = card_picture(core, &name, None, false, None)
			{
				eprintln!("zimmod: {} was not measured: {why}", job.url);
			}
			continue;
		};
		let drawn = match Url::parse(&job.url) {
			Url::Card { name, .. } => card_picture(core, &name, Some(job.width), job.dark, job.laid),
			Url::Canvas(_) | Url::Item { .. } => {
				if shooter.is_none() {
					shooter = Shooter::open(&fonts(core));
				}
				match shooter.as_mut() {
					Some(shooter) => canvas_picture(core, shooter, icons.get_or_insert_with(|| icon_file(&core.options.install)), &job),
					None => Err("the server has no graphics device to draw on".to_string()),
				}
			}
			_ => Err("nothing to picture".to_string()),
		};
		match drawn {
			Ok(bytes) => {
				let file = folder(core).join(format!("{key}.webp"));
				let theme = if job.dark { "dark" } else { "light" };
				if fs::create_dir_all(folder(core)).and_then(|_| fs::write(&file, bytes)).is_ok() {
					core.db.keep(&newest(&named(&job.url, job.laid), job.width, theme), key);
					let mut told = json!({ "url": job.url, "theme": theme, "width": job.width, "picture": format!("/pictures/{key}.webp") });
					if let Some((width, height)) = job.laid {
						told["size"] = json!({ "width": width, "height": height });
					}
					core.emit("picture.changed", told, Some(&job.url));
					// a card that names no colour takes its box's hue from its picture (C.7), the one of its own size
					if let Url::Card { name, .. } = Url::parse(&job.url)
						&& job.laid.is_none()
						&& cards::color(core, &name).is_none()
					{
						crate::canvas::outlines::card_changed(core, &name);
					}
					thin(core);
				}
			}
			Err(why) => eprintln!("zimmod: no picture of {}: {why}", job.url),
		}
	}
}

/// The engine's font files, from where the page's own are.
pub(crate) fn fonts(core: &Core) -> Vec<Vec<u8>> {
	let mut found = vec![];
	for root in [core.options.install.join("public").join("fonts"), core.options.install.join("shell").join("fonts")] {
		let mut files: Vec<PathBuf> = fs::read_dir(&root)
			.into_iter()
			.flatten()
			.flatten()
			.flat_map(|family| fs::read_dir(family.path()).into_iter().flatten().flatten().map(|file| file.path()).collect::<Vec<_>>())
			.filter(|file| file.extension().is_some_and(|e| e == "ttf" || e == "otf"))
			.collect();
		files.sort();
		found.extend(files.iter().filter_map(|file| fs::read(file).ok()));
		if !found.is_empty() {
			break;
		}
	}
	found
}

/// The icons' paths, from the file the page's engine reads.
fn icon_file(install: &Path) -> Value {
	let file = install.join("src").join("stage").join("icons").join("lucide.json");
	fs::read(file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null)
}

/// A canvas, or one item of it, drawn by the engine.
fn canvas_picture(core: &Core, shooter: &mut Shooter, icons: &Value, job: &Job) -> Result<Vec<u8>, String> {
	let (canvas, item) = match Url::parse(&job.url) {
		Url::Canvas(name) => (name, None),
		Url::Item { canvas, id } => (canvas, Some(id)),
		_ => return Err("not a canvas".to_string()),
	};
	let pen = core.canvases.pen(core, &canvas).map_err(|e| e.message)?;
	// an image fill names its picture by URL: one in the deck's assets is read from there
	let image = |address: &str| -> Option<Vec<u8>> {
		match Url::parse(address) {
			Url::Asset(path) => fs::read(core.deck.within(&format!("assets/{path}")).ok()?).ok(),
			_ => None,
		}
	};
	// an icon is asked for as "library|name|weight": the file holds lucide's, by name, with older names beside
	let icon = |wanted: &str| -> Option<Vec<String>> {
		let name = wanted.split('|').nth(1)?;
		let name = icons["aliases"][name].as_str().unwrap_or(name);
		Some(icons["icons"][name].as_array()?.iter().filter_map(|path| path.as_str().map(str::to_string)).collect())
	};
	let ask = Ask {
		canvas: &canvas,
		pen: &pen,
		item: item.as_deref(),
		width: job.width,
		dark: job.dark,
		format: Format::Webp,
		image: Some(&image),
		icon: Some(&icon),
	};
	shooter.picture(&ask).map(|picture| picture.bytes)
}

/// The server's Chrome, or a browser built on it.
/// ZIMMO_BROWSER first, then where each system installs one, then one on the PATH.
fn browser() -> Option<PathBuf> {
	let mut known: Vec<PathBuf> = [
		// macOS
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
		// Linux
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
		"/snap/bin/chromium",
		"/usr/bin/microsoft-edge",
		"/usr/bin/brave-browser",
	]
	.iter()
	.map(PathBuf::from)
	.collect();
	// Windows: under Program Files, Program Files (x86) and the person's own programs
	for root in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(std::env::var_os).map(PathBuf::from) {
		for inside in [
			"Google/Chrome/Application/chrome.exe",
			"Microsoft/Edge/Application/msedge.exe",
			"Chromium/Application/chrome.exe",
			"BraveSoftware/Brave-Browser/Application/brave.exe",
		] {
			known.push(root.join(inside));
		}
	}
	let names: &[&str] = if cfg!(windows) { &["chrome.exe", "msedge.exe"] } else { &["google-chrome", "chromium", "chromium-browser", "microsoft-edge"] };
	let on_path = std::env::var_os("PATH")
		.map(|path| std::env::split_paths(&path).flat_map(|dir| names.iter().map(move |name| dir.join(name))).collect::<Vec<_>>())
		.unwrap_or_default();
	std::env::var_os("ZIMMO_BROWSER").map(PathBuf::from).into_iter().chain(known).chain(on_path).find(|path| path.is_file())
}

/// A card drawn by a headless browser, on the page that shows one card alone. One that is not
/// measured as it is now is first opened to say how tall its contents are (D.3): at its own size,
/// since a browser showing a page smaller rounds its lines up and makes it taller.
fn card_picture(core: &Core, name: &str, width: Option<u32>, dark: bool, laid: Option<(f64, f64)>) -> Result<Vec<u8>, String> {
	let browser = browser().ok_or("no Chrome, Edge, Chromium or Brave was found on the server to draw cards with (set ZIMMO_BROWSER to one)")?;
	let widths = fit::to_measure(core, name);
	if !widths.is_empty() {
		let size = fit::own_size(core, name);
		shoot(core, &browser, name, size, size.0, false, &widths)?;
	}
	match width {
		Some(width) => to_webp(&shoot(core, &browser, name, laid.unwrap_or_else(|| fit::own_size(core, name)), width.into(), dark, &[])?),
		None => Ok(vec![]),
	}
}

/// The browser, once: a card laid out at a size, as a PNG so many pixels wide, after its contents
/// were measured at `widths`.
fn shoot(core: &Core, browser: &Path, name: &str, (card_width, card_height): (f64, f64), width: f64, dark: bool, widths: &[f64]) -> Result<Vec<u8>, String> {
	let scale = width / card_width;
	let word = crate::new_id(10);
	let shot = std::env::temp_dir().join(format!("zimmo-card-{word}.png"));
	let profile = core.deck.own().join("browser");
	let widths: Vec<String> = widths.iter().map(f64::to_string).collect();
	let address = format!(
		"http://127.0.0.1:{}/shell/picture.html?url={}&theme={}&width={}&height={}&widths={}&held={word}",
		core.port(),
		crate::urls::encode(&cards::card_url(name)),
		if dark { "dark" } else { "light" },
		card_width.round(),
		card_height.round(),
		widths.join(",")
	);
	core.pictures.open.lock().insert(word.clone(), Default::default());
	let ran = Command::new(browser)
		.args(["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--mute-audio"])
		.arg(format!("--user-data-dir={}", profile.display()))
		.arg(format!("--window-size={},{}", card_width.round(), card_height.round()))
		.arg(format!("--force-device-scale-factor={scale:.4}"))
		// the picture is taken when the page has loaded, which an image it waits for holds back until the
		// card has started; a card that never starts is pictured as it is when the time runs out
		.arg(format!("--timeout={CARD_SETTLES_IN}"))
		.arg(format!("--screenshot={}", shot.display()))
		.arg(&address)
		.stdin(std::process::Stdio::null())
		.stdout(std::process::Stdio::null())
		.stderr(std::process::Stdio::null())
		.status();
	core.pictures.open.lock().remove(&word);
	let ran = ran.map_err(|e| format!("{} did not start: {e}", browser.display()))?;
	let png = fs::read(&shot);
	let _ = fs::remove_file(&shot);
	png.map_err(|_| format!("the browser took no picture ({ran})"))
}

/// A PNG as lossless WebP, the format pictures are kept in.
fn to_webp(png: &[u8]) -> Result<Vec<u8>, String> {
	let decoded = image::load_from_memory_with_format(png, image::ImageFormat::Png).map_err(|e| e.to_string())?;
	let mut out = std::io::Cursor::new(Vec::new());
	decoded.write_to(&mut out, image::ImageFormat::WebP).map_err(|e| e.to_string())?;
	Ok(out.into_inner())
}

/// Removes the least lately used pictures once there are more than 2 GB of them.
fn thin(core: &Core) {
	let mut pictures: Vec<(std::time::SystemTime, u64, PathBuf)> = fs::read_dir(folder(core))
		.into_iter()
		.flatten()
		.flatten()
		.filter_map(|entry| {
			let meta = entry.metadata().ok()?;
			Some((meta.accessed().or_else(|_| meta.modified()).ok()?, meta.len(), entry.path()))
		})
		.collect();
	let mut total: u64 = pictures.iter().map(|(_, size, _)| size).sum();
	if total <= MOST_KEPT {
		return;
	}
	pictures.sort();
	for (_, size, path) in pictures {
		if total <= MOST_KEPT * 9 / 10 {
			break;
		}
		if fs::remove_file(&path).is_ok() {
			total = total.saturating_sub(size);
		}
	}
}

/// True when a path is one of the pictures' own files: `<hash>.webp`.
pub fn is_picture(path: &Path) -> bool {
	path.extension().is_some_and(|e| e == "webp")
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::testing::{call, core};

	#[test]
	fn a_size_falls_into_the_bucket_that_holds_it() {
		assert_eq!(bucket(1), 128);
		assert_eq!(bucket(128), 128);
		assert_eq!(bucket(300), 512);
		assert_eq!(bucket(5000), 2048);
	}

	#[test]
	fn the_icons_are_where_the_page_keeps_them() {
		// a missing file draws every icon as nothing and says nothing, so the place is checked here
		let icons = icon_file(&Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(".."));
		assert!(icons["icons"]["check"].is_array());
	}

	#[tokio::test]
	async fn a_picture_is_stale_until_it_is_drawn_and_what_has_none_says_so() {
		let scratch = core();
		let core = &scratch.core;
		call(core, "canvas.create", json!({ "title": "Plan" })).await;
		let first = call(core, "picture.get", json!({ "url": "#canvas/plan", "width": 300 })).await;
		assert_eq!((&first["stale"], &first["url"]), (&json!(true), &Value::Null));
		let error = core.call("picture.get", json!({ "url": "#agent/ada", "width": 300 }), core.person()).await.expect_err("no picture of an agent");
		assert_eq!(error.code, "bad-arguments");
	}

	#[tokio::test]
	async fn a_card_in_a_box_of_another_size_has_a_picture_of_its_own_for_that_box() {
		let scratch = core();
		let core = &scratch.core;
		call(core, "card.create", json!({ "title": "Plan", "grow": false, "size": { "width": 600, "height": 400 } })).await;
		let url = Url::parse("#card/plan");
		let laid = |size: Value| laid_in(core, &url, &json!({ "size": size }));
		assert_eq!(laid(json!({ "width": 600, "height": 520 })), Some((600.0, 520.0)), "a taller box");
		assert_eq!(laid(json!({ "width": 300.4, "height": 400 })), Some((300.0, 400.0)), "a narrower one, in whole pixels");
		// its own size, said or not: the one picture every such box shares
		assert_eq!(laid(json!({ "width": 600.3, "height": 399.8 })), None);
		assert_eq!(laid_in(core, &url, &json!({})), None);
		// a box no page could be: its own
		assert_eq!(laid(json!({ "width": 600, "height": 4 })), None);
		assert_eq!(laid(json!({ "width": 90_000, "height": 400 })), None);
		assert_eq!(laid_in(core, &Url::parse("#canvas/plan"), &json!({ "size": { "width": 600, "height": 520 } })), None, "only a card is laid out");
		// kept apart from the card's own, so neither is answered for the other
		assert_ne!(named("#card/plan", Some((600.0, 520.0))), named("#card/plan", None));
		assert_eq!(named("#card/plan", None), "#card/plan");
	}
}
