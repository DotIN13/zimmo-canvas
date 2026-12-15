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
//! Until a new picture is ready the last one is served with `stale: true`, and a picture is
//! remade at most every two seconds.

use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, count, maybe, text};
use crate::canvas::cards;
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
	key: String,
	width: u32,
	dark: bool,
}

#[derive(Default)]
pub struct Pictures {
	/// When each picture was last asked for, by its key.
	asked: Mutex<HashMap<String, u64>>,
	/// The worker that draws, started with the first picture.
	worker: Mutex<Option<mpsc::Sender<Job>>>,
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
	let wanted = key(written, &version, bucket, theme);
	if folder(core).join(format!("{wanted}.webp")).is_file() {
		return Ok(json!({ "url": format!("/pictures/{wanted}.webp"), "version": version, "stale": false }));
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
		core.pictures.draw(Job { core: core.clone(), url: written.to_string(), key: wanted, width: bucket, dark: theme == "dark" });
	}
	let old = core.db.kept(&newest(written, bucket, theme)).filter(|old| folder(core).join(format!("{old}.webp")).is_file());
	Ok(json!({ "url": old.map(|old| format!("/pictures/{old}.webp")), "version": version, "stale": true }))
}

impl Pictures {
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
		let drawn = match Url::parse(&job.url) {
			Url::Card { name, .. } => card_picture(core, &name, job.width, job.dark),
			Url::Canvas(_) | Url::Item { .. } => {
				if shooter.is_none() {
					shooter = Shooter::open(&fonts(core));
				}
				match shooter.as_mut() {
					Some(shooter) => canvas_picture(core, shooter, icons.get_or_insert_with(|| icon_file(core)), &job),
					None => Err("the server has no graphics device to draw on".to_string()),
				}
			}
			_ => Err("nothing to picture".to_string()),
		};
		match drawn {
			Ok(bytes) => {
				let file = folder(core).join(format!("{}.webp", job.key));
				let theme = if job.dark { "dark" } else { "light" };
				if fs::create_dir_all(folder(core)).and_then(|_| fs::write(&file, bytes)).is_ok() {
					core.db.keep(&newest(&job.url, job.width, theme), &job.key);
					core.emit(
						"picture.changed",
						json!({ "url": job.url, "theme": theme, "width": job.width, "picture": format!("/pictures/{}.webp", job.key) }),
						Some(&job.url),
					);
					// a card that names no colour takes its box's hue from its picture (C.7)
					if let Url::Card { name, .. } = Url::parse(&job.url)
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
fn icon_file(core: &Core) -> Value {
	let file = core.options.install.join("src").join("canvas").join("stage").join("icons").join("lucide.json");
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

/// A card drawn by a headless browser, on the page that shows one card alone.
fn card_picture(core: &Core, name: &str, width: u32, dark: bool) -> Result<Vec<u8>, String> {
	let browser = browser().ok_or("no Chrome, Edge, Chromium or Brave was found on the server to draw cards with (set ZIMMO_BROWSER to one)")?;
	let manifest = cards::manifest(core, name);
	let size = |key: &str, fallback: f64| manifest["size"][key].as_f64().filter(|n| *n >= 40.0).unwrap_or(fallback);
	let (card_width, card_height) = (size("width", 1000.0), size("height", 625.0));
	let scale = f64::from(width) / card_width;
	let shot = std::env::temp_dir().join(format!("zimmo-card-{}.png", crate::new_id(10)));
	let profile = core.deck.own().join("browser");
	let address = format!(
		"http://127.0.0.1:{}/shell/picture.html?url={}&theme={}&width={}&height={}",
		core.port(),
		crate::urls::encode(&cards::card_url(name)),
		if dark { "dark" } else { "light" },
		card_width.round(),
		card_height.round()
	);
	let ran = Command::new(&browser)
		.args(["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--mute-audio"])
		.arg(format!("--user-data-dir={}", profile.display()))
		.arg(format!("--window-size={},{}", card_width.round(), card_height.round()))
		.arg(format!("--force-device-scale-factor={scale:.4}"))
		// the picture is taken when the page has loaded, which the page holds back until the card has
		// started; a card that never starts is pictured as it is when the time runs out
		.arg(format!("--timeout={CARD_SETTLES_IN}"))
		.arg(format!("--screenshot={}", shot.display()))
		.arg(&address)
		.stdin(std::process::Stdio::null())
		.stdout(std::process::Stdio::null())
		.stderr(std::process::Stdio::null())
		.status()
		.map_err(|e| format!("{} did not start: {e}", browser.display()))?;
	let png = fs::read(&shot);
	let _ = fs::remove_file(&shot);
	let png = png.map_err(|_| format!("the browser took no picture ({ran})"))?;
	to_webp(&png)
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
}
