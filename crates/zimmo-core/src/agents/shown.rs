//! What there is to show of an agent's work (spec E.4): the canvas items and cards it made, the
//! pictures it took of them, the screenshots it looked at, the files it changed and the pages it
//! read. All of it is read from the agent's own events, so a task's report shows the work itself
//! and nobody has to describe it.
//!
//! A picture an agent takes is kept by the core under a name that never changes (C.3), so a step
//! shows its item as it was then: before and after, not as it is now. A screenshot outside the deck
//! is copied among those pictures the first time a report shows it, since such files soon go.

use crate::agents::{NARRATOR, conversations, folder, id_of};
use crate::canvas::links;
use crate::urls::Url;
use crate::{Core, deck, files, pictures};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use zimmo_history::pen;

/// The most one gallery holds, and the most a task's list of what was made does.
const GALLERY: usize = 4;
const MADE: usize = 24;
/// A picture this small, in bytes, has nothing on it.
const EMPTY: u64 = 1800;
/// A copied screenshot is at most this wide.
const WIDEST: u32 = 1400;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
	/// A canvas, an item of one, or a card.
	Item,
	Image,
	Video,
	Audio,
	/// A file changed, with its lines.
	Code,
	/// A page on the web.
	Source,
}

/// One thing in an agent's events that can be shown.
#[derive(Clone, Debug)]
pub struct Frame {
	seq: u64,
	at: u64,
	kind: Kind,
	/// A deck URL, a web address, or a file's path.
	url: String,
	/// The picture of it as it was then, "/pictures/<name>.webp".
	still: Option<String>,
	/// Which state of it that picture shows.
	version: String,
	/// The agent made or changed it, rather than only looked.
	made: bool,
	added: u64,
	removed: u64,
}

/// The events of an agent in a stretch of time that can hold something to show, over all its
/// conversations. Lines are passed over by their time and kind before they are read as JSON: a long
/// conversation is megabytes.
fn events(core: &Core, agent: &str, since: u64, until: u64) -> Vec<Value> {
	let mut out = vec![];
	for entry in fs::read_dir(folder(core, agent).join("conversations")).into_iter().flatten().flatten() {
		let changed = entry.metadata().map_or(u64::MAX, |meta| written_at(&meta));
		if changed < since {
			continue;
		}
		let whole = fs::read_to_string(entry.path()).unwrap_or_default();
		out.extend(
			whole
				.lines()
				.filter(|line| line.contains("\"tool.call\"") || line.contains("\"tool.result\""))
				.filter(|line| time_of(line).is_none_or(|time| time >= since && time <= until))
				.filter_map(|line| serde_json::from_str::<Value>(line).ok()),
		);
	}
	out.sort_by_key(|event| (event["time"].as_u64().unwrap_or(0), event["seq"].as_u64().unwrap_or(0)));
	out
}

fn time_of(line: &str) -> Option<u64> {
	let after = line.split_once("\"time\":")?.1.trim_start();
	after[..after.find(|c: char| !c.is_ascii_digit())?].parse().ok()
}

/// What an agent did between two times that can be shown, in order.
pub fn frames(core: &Core, agent: &str, since: u64, until: u64) -> Vec<Frame> {
	let events = events(core, agent, since, until);
	let answers: HashMap<&str, &Value> =
		events.iter().filter(|event| event["kind"] == "tool.result").filter_map(|event| Some((event["data"]["use"].as_str()?, &event["data"]))).collect();
	let mut out = vec![];
	let mut named: HashMap<String, String> = HashMap::new();
	for event in events.iter().filter(|event| event["kind"] == "tool.call") {
		let data = &event["data"];
		let answer = data["id"].as_str().and_then(|id| answers.get(id));
		if answer.is_some_and(|answer| answer["error"] == true) {
			continue;
		}
		// a deck's call is its name after the server's, or inside zimmo_call; each runtime writes it its own way
		let mut name = data["name"].as_str().unwrap_or_default().rsplit("__").next().unwrap_or_default().replace('.', "_");
		let mut input = &data["input"];
		if name == "zimmo_call" {
			name = input["call"].as_str().unwrap_or_default().replace('.', "_");
			input = &input["args"];
		}
		let said = answer.and_then(|answer| first_json(answer["content"].as_str().unwrap_or_default())).unwrap_or(Value::Null);
		let mut frame = Frame {
			seq: event["seq"].as_u64().unwrap_or(0),
			at: event["time"].as_u64().unwrap_or(0),
			kind: Kind::Item,
			url: String::new(),
			still: None,
			version: String::new(),
			made: false,
			added: 0,
			removed: 0,
		};
		let path = input["file_path"].as_str().or(input["path"].as_str()).or(input["notebook_path"].as_str());
		match name.as_str() {
			"picture_get" => {
				frame.url = input["url"].as_str().unwrap_or_default().to_string();
				frame.still = said["url"].as_str().filter(|still| kept(core, still)).map(str::to_string);
				frame.version = said["version"].as_str().unwrap_or_default().to_string();
			}
			"canvas_insert" | "canvas_update" => {
				let item = input["item"].as_str().or(said["id"].as_str()).or(input["item"]["id"].as_str());
				let (Some(canvas), Some(item)) = (input["canvas"].as_str(), item) else { continue };
				frame.made = true;
				frame.url = Url::Item { canvas: canvas.to_string(), id: item.to_string() }.to_string();
			}
			"card_create" => {
				frame.made = true;
				frame.url = said["url"].as_str().unwrap_or_default().to_string();
			}
			"WebFetch" | "web_fetch" => {
				frame.kind = Kind::Source;
				frame.url = input["url"].as_str().unwrap_or_default().to_string();
			}
			"Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
				let Some(path) = path else { continue };
				(frame.added, frame.removed) = lines_changed(input);
				place(core, path, true, &mut frame);
			}
			"Read" if path.is_some_and(|path| files::picture_type(path).is_some()) => place(core, path.unwrap_or_default(), false, &mut frame),
			"Bash" | "shell" | "exec_command" => {
				out.extend(media_in(core, input["command"].as_str().unwrap_or_default(), frame.at.saturating_sub(1000)).into_iter().map(|(kind, url)| Frame {
					kind,
					url,
					made: true,
					..frame.clone()
				}));
				continue;
			}
			_ => continue,
		}
		if frame.url.starts_with("#item/") {
			let key = format!("{} {}", frame.made, frame.url);
			frame.url = named.entry(key).or_insert_with(|| thing_at(core, &frame.url, frame.made)).clone();
		}
		if !frame.url.is_empty() {
			out.push(frame);
		}
	}
	out
}

/// What an item is told as. A card put on a canvas is the card. A piece of a drawing that was made or
/// changed is the whole drawing, the frame it stands in; a loose line, shape or word is nothing to
/// show by itself, and its address comes back empty.
fn thing_at(core: &Core, url: &str, made: bool) -> String {
	let Url::Item { canvas, id } = Url::parse(url) else { return url.to_string() };
	let Ok(document) = core.canvases.pen(core, &canvas) else { return url.to_string() };
	let Some(item) = pen::find(&document, &id) else { return url.to_string() };
	if item["type"] == "card" {
		return item["url"].as_str().unwrap_or(url).to_string();
	}
	if !made {
		return url.to_string();
	}
	let outer = document["children"].as_array().into_iter().flatten().find(|one| one["id"] == id.as_str() || pen::find(one, &id).is_some()).unwrap_or(item);
	let picture = outer["fill"]["type"] == "image";
	if !picture && matches!(outer["type"].as_str(), Some("text" | "rectangle" | "ellipse" | "path" | "line" | "polygon" | "icon" | "icon_font")) {
		return String::new();
	}
	Url::Item { canvas, id: outer["id"].as_str().unwrap_or(&id).to_string() }.to_string()
}

/// The pictures, videos and sounds in the deck's assets that a command names and that were written
/// since: what it rendered, copied or cut.
fn media_in(core: &Core, command: &str, since: u64) -> Vec<(Kind, String)> {
	let mut out: Vec<(Kind, String)> = vec![];
	for word in command.split(|c: char| c.is_whitespace() || "'\"`;|&()<>=,".contains(c)) {
		let Some(asset) = word.split_once("assets/").map(|(_, asset)| asset) else { continue };
		let Some(kind) = media_of(asset) else { continue };
		let file = core.deck.within(&format!("assets/{asset}")).ok();
		let written = file.and_then(|file| fs::metadata(file).ok()).filter(|meta| meta.is_file()).map(|meta| written_at(&meta));
		let url = Url::Asset(asset.to_string()).to_string();
		if written.is_some_and(|time| time >= since) && !out.iter().any(|(_, known)| *known == url) {
			out.push((kind, url));
		}
	}
	out
}

/// When a file was last written, in milliseconds; a system that does not say counts as just now.
fn written_at(meta: &fs::Metadata) -> u64 {
	meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map_or(u64::MAX, |time| time.as_millis() as u64)
}

/// The first JSON value a tool answered with; what follows it (a picture's note) is left out.
fn first_json(content: &str) -> Option<Value> {
	serde_json::Deserializer::from_str(content).into_iter::<Value>().next()?.ok()
}

/// Whether a picture's file is still there, since the least used go once there are very many, and
/// shows something: one taken before its card was drawn is an even sheet, a few hundred bytes.
fn kept(core: &Core, still: &str) -> bool {
	let Some(name) = still.strip_prefix("/pictures/").filter(|name| deck::is_name(name.trim_end_matches(".webp"))) else { return false };
	fs::metadata(pictures::folder(core).join(name)).is_ok_and(|meta| meta.is_file() && meta.len() > EMPTY)
}

/// Lines put in and taken out by a write or an edit, as its input says.
fn lines_changed(input: &Value) -> (u64, u64) {
	let count = |value: &Value| value.as_str().map_or(0, |text| text.lines().count() as u64);
	let edits = input["edits"].as_array().map(Vec::as_slice).unwrap_or_default();
	let one = (count(&input["content"]) + count(&input["new_string"]) + count(&input["new_source"]), count(&input["old_string"]));
	edits.iter().fold(one, |(added, removed), edit| (added + count(&edit["new_string"]), removed + count(&edit["old_string"])))
}

/// What a file is, for a report: a card's part is the card; a picture, a video or a sound is itself;
/// anything else is lines of code.
fn place(core: &Core, path: &str, made: bool, frame: &mut Frame) {
	let inside = core.deck.relative(Path::new(path));
	frame.made = made;
	if let Some(card) = inside.as_deref().and_then(|path| path.strip_prefix("cards/")).and_then(|rest| rest.split('/').next()) {
		frame.url = crate::canvas::cards::card_url(card);
		return;
	}
	let kind = media_of(path);
	frame.kind = kind.unwrap_or(Kind::Code);
	frame.url = match inside.as_deref().and_then(|path| path.strip_prefix("assets/")).filter(|_| kind.is_some()) {
		Some(asset) => Url::Asset(asset.to_string()).to_string(),
		None => path.to_string(),
	};
}

fn media_of(path: &str) -> Option<Kind> {
	if files::picture_type(path).is_some() {
		return Some(Kind::Image);
	}
	match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
		"svg" => Some(Kind::Image),
		"mp4" | "webm" | "mov" => Some(Kind::Video),
		"mp3" | "wav" | "m4a" | "ogg" => Some(Kind::Audio),
		_ => None,
	}
}

/// A picture file outside the deck, copied among the core's own pictures under the hash of what it shows.
pub fn still_of(core: &Core, path: &str) -> Option<String> {
	let path = Path::new(path.strip_prefix("file://").unwrap_or(path));
	files::picture_type(path.to_str()?)?;
	let bytes = fs::metadata(path).ok().filter(|meta| meta.len() <= files::LARGEST_PICTURE).and_then(|_| fs::read(path).ok())?;
	let name = format!("{}.webp", deck::hash(&bytes));
	let file = pictures::folder(core).join(&name);
	if !file.is_file() {
		let mut shown = image::load_from_memory(&bytes).ok()?;
		if shown.width() > WIDEST {
			shown = shown.resize(WIDEST, u32::MAX, image::imageops::FilterType::Triangle);
		}
		fs::create_dir_all(pictures::folder(core)).ok()?;
		shown.to_rgba8().save_with_format(&file, image::ImageFormat::WebP).ok()?;
	}
	Some(format!("/pictures/{name}"))
}

/// One frame as a picture of a report. None when it is gone and no picture of it was kept.
fn picture(core: &Core, frame: &Frame) -> Option<Value> {
	let mut out = match frame.kind {
		Kind::Item => {
			let found = links::resolve(core, &frame.url);
			let title = found["title"].as_str().or(found["lastTitle"].as_str()).unwrap_or_default();
			if found["exists"] != true && frame.still.is_none() {
				return None;
			}
			json!({ "kind": "item", "url": frame.url, "title": title })
		}
		Kind::Image | Kind::Video | Kind::Audio if frame.url.starts_with('#') => {
			let asset = frame.url.strip_prefix("#asset/")?;
			core.deck.within(&format!("assets/{asset}")).ok().filter(|file| file.is_file())?;
			json!({ "kind": match frame.kind { Kind::Video => "video", Kind::Audio => "audio", _ => "image" }, "url": frame.url, "title": name_of(asset) })
		}
		Kind::Image => return Some(json!({ "kind": "image", "still": still_of(core, &frame.url)?, "title": name_of(&frame.url) })),
		_ => return None,
	};
	if let Some(still) = &frame.still {
		out["still"] = json!(still);
	}
	Some(out)
}

/// A file's name as words: "fig_17-steps.png" is "fig 17 steps".
fn name_of(path: &str) -> String {
	let name = path.rsplit('/').next().unwrap_or(path);
	name.rsplit_once('.').map_or(name, |(name, _)| name).replace(['-', '_'], " ")
}

/// The picture that shows a stretch of work: what was made, else what was looked at. One thing seen
/// in two states is a before and an after, several are a gallery; with nothing to see, the files that
/// changed, then the pages that were read.
pub fn best(core: &Core, frames: &[Frame]) -> Option<Value> {
	let seen = |frame: &&Frame| matches!(frame.kind, Kind::Item | Kind::Image | Kind::Video | Kind::Audio);
	let made: Vec<&str> = frames.iter().filter(seen).filter(|frame| frame.made).map(|frame| frame.url.as_str()).collect();
	// newest first, each thing once; a canvas whole says less than the items on it
	let mut things: Vec<&Frame> = vec![];
	for frame in frames.iter().rev().filter(seen).filter(|frame| made.is_empty() || made.contains(&frame.url.as_str())) {
		match things.iter_mut().find(|known| known.url == frame.url) {
			// the newest picture of it, where the newest word of it was a change nobody looked at
			Some(known) if known.still.is_none() && frame.still.is_some() => *known = frame,
			Some(_) => {}
			None => things.push(frame),
		}
	}
	if things.iter().any(|frame| !frame.url.starts_with("#canvas/")) {
		things.retain(|frame| !frame.url.starts_with("#canvas/"));
	}
	let shown: Vec<(&Frame, Value)> = things.into_iter().filter_map(|frame| Some((frame, picture(core, frame)?))).take(GALLERY).collect();
	match shown.as_slice() {
		[] => lines(frames).or_else(|| sources(frames)),
		[(frame, after)] => {
			let before =
				frames.iter().find(|first| first.url == frame.url && first.still.is_some() && first.version != frame.version && first.still != frame.still);
			match before.filter(|_| frame.still.is_some()).and_then(|first| picture(core, first)) {
				Some(before) => Some(json!({ "kind": "compare", "before": before, "after": after })),
				None => Some(after.clone()),
			}
		}
		// in the order they were made
		several => Some(json!({ "kind": "gallery", "items": several.iter().rev().map(|(_, picture)| picture).collect::<Vec<_>>() })),
	}
}

fn lines(frames: &[Frame]) -> Option<Value> {
	let mut files: Vec<(&str, u64, u64)> = vec![];
	for frame in frames.iter().filter(|frame| frame.kind == Kind::Code && frame.added + frame.removed > 0) {
		match files.iter_mut().find(|(path, ..)| *path == frame.url) {
			Some((_, added, removed)) => (*added, *removed) = (*added + frame.added, *removed + frame.removed),
			None => files.push((&frame.url, frame.added, frame.removed)),
		}
	}
	files.sort_by_key(|(_, added, removed)| std::cmp::Reverse(added + removed));
	(!files.is_empty())
		.then(|| json!({ "kind": "diff", "files": files.iter().take(8).map(|(path, added, removed)| json!({ "path": path, "added": added, "removed": removed })).collect::<Vec<_>>() }))
}

fn sources(frames: &[Frame]) -> Option<Value> {
	let mut pages: Vec<&str> = vec![];
	for frame in frames.iter().filter(|frame| frame.kind == Kind::Source && frame.url.starts_with("http")) {
		if !pages.contains(&frame.url.as_str()) {
			pages.push(&frame.url);
		}
	}
	(!pages.is_empty()).then(|| json!({ "kind": "sources", "items": pages.iter().take(6).map(|url| json!({ "url": url, "title": "" })).collect::<Vec<_>>() }))
}

/// Gives a report its pictures: each step that has none of its own gets what was made or looked at
/// while it was worked on, the task one that shows the work, and what was made is listed. A picture
/// given here says `auto`, and goes on following the work until the narrator sets one.
pub fn illustrate(core: &Core, task: &mut Value) {
	let started = task["started"].as_u64().unwrap_or_else(crate::now);
	// what its agents did once it was over is other work
	let until = task["ended"].as_u64().unwrap_or(u64::MAX);
	let mut frames: Vec<Frame> =
		task["agents"].as_array().into_iter().flatten().filter_map(Value::as_str).flat_map(|agent| self::frames(core, &id_of(agent), started, until)).collect();
	frames.sort_by_key(|frame| frame.at);
	let free = |picture: &Value| picture.is_null() || picture["auto"] == true;
	let auto = |mut picture: Value| {
		picture["auto"] = json!(true);
		picture
	};
	for step in task["steps"].as_array_mut().into_iter().flatten() {
		// steps from before they kept their times cannot be matched with what was done in them
		let Some(since) = step["since"].as_u64().filter(|_| free(&step["picture"]) && step["status"] != "todo") else { continue };
		let until = step["at"].as_u64().unwrap_or(u64::MAX);
		let during: Vec<Frame> = frames.iter().filter(|frame| frame.at >= since && frame.at <= until).cloned().collect();
		if let Some(picture) = best(core, &during) {
			step["picture"] = auto(picture);
		}
	}
	let mut made: Vec<Value> = task["made"].as_array().cloned().unwrap_or_default();
	for frame in frames.iter().filter(|frame| !matches!(frame.kind, Kind::Code | Kind::Source)) {
		let known = made.iter_mut().find(|one| one["url"] == frame.url.as_str());
		match (known, &frame.still) {
			// a later picture of something on the list is how it ended up
			(Some(one), Some(still)) => one["still"] = json!(still),
			(None, _) if frame.made && frame.url.starts_with('#') => {
				if let Some(picture) = picture(core, frame) {
					made.push(json!({ "url": frame.url, "title": picture["title"], "still": picture["still"] }));
				}
			}
			_ => {}
		}
	}
	let over = made.len().saturating_sub(MADE);
	task["made"] = Value::Array(made.split_off(over));
	if free(&task["hero"]) {
		let seen: Vec<Frame> = frames.into_iter().filter(|frame| !matches!(frame.kind, Kind::Code | Kind::Source)).collect();
		let last = seen
			.iter()
			.rev()
			.find(|frame| frame.made && frame.still.is_some())
			.or_else(|| seen.iter().rev().find(|frame| frame.still.is_some()))
			.or(seen.last());
		// the last thing made, as it ended up: its newest picture, whoever took it
		let newest = last.and_then(|last| seen.iter().rev().find(|frame| frame.url == last.url && frame.still.is_some()).or(Some(last)));
		if let Some(picture) = newest.and_then(|frame| picture(core, frame)) {
			task["hero"] = auto(picture);
		}
	}
}

/// What is new to show in a range of an agent's events, as pictures the narrator can put in a
/// report as they are.
pub fn to_show(core: &Core, agent: &str, (first, last): (u64, u64)) -> Vec<Value> {
	let from = conversations::events(core, agent, Some((first, first)), false).first().and_then(|event| event["time"].as_u64()).unwrap_or(0);
	let mut out: Vec<Value> = vec![];
	for frame in frames(core, agent, from, u64::MAX).iter().rev().filter(|frame| frame.seq >= first && frame.seq <= last) {
		let Some(mut picture) = picture(core, frame) else { continue };
		if frame.kind == Kind::Item
			&& let Some(fields) = picture.as_object_mut()
		{
			// the core finds the kept picture by the address
			fields.remove("still");
		}
		if !out.contains(&picture) {
			out.push(picture);
		}
		if out.len() == 8 {
			break;
		}
	}
	out.reverse();
	out
}

/// A picture the narrator gave, made whole: an item gets the newest picture kept of it, and a file
/// outside the deck is copied in. The answer is why it cannot be shown.
pub fn complete(core: &Core, task: &Value, picture: &mut Value) -> Result<(), String> {
	for key in ["before", "after"] {
		if picture["kind"] == "compare" && picture[key].is_object() {
			complete(core, task, &mut picture[key])?;
		}
	}
	if picture["kind"] == "gallery" {
		for one in picture["items"].as_array_mut().into_iter().flatten() {
			complete(core, task, one)?;
		}
	}
	let Some(url) = picture["url"].as_str().filter(|_| picture["still"].is_null()).map(str::to_string) else { return Ok(()) };
	if picture["kind"] == "image" && (url.starts_with("file://") || url.starts_with('/')) {
		picture["still"] =
			json!(still_of(core, &url).ok_or_else(|| format!("{url} is not a picture there that can be read (png, jpg, gif or webp, up to 5 MB)"))?);
		if let Some(fields) = picture.as_object_mut() {
			fields.remove("url");
		}
	} else if url.starts_with("#item/") || url.starts_with("#card/") || url.starts_with("#canvas/") {
		// a little before the task too: it may be told of only once something was made
		let since = task["started"].as_u64().unwrap_or(0).saturating_sub(60 * 60 * 1000);
		let still = task["agents"]
			.as_array()
			.into_iter()
			.flatten()
			.filter_map(Value::as_str)
			.flat_map(|agent| frames(core, &id_of(agent), since, u64::MAX))
			.filter(|frame| frame.url == url && frame.still.is_some())
			.max_by_key(|frame| frame.at)
			.and_then(|frame| frame.still);
		picture["still"] = json!(still);
	}
	Ok(())
}

/// When the narrator told of each step, by its title: what its own conversation holds of the steps
/// told before they kept their times.
pub fn steps_told(core: &Core) -> HashMap<String, u64> {
	let mut out = HashMap::new();
	for event in events(core, NARRATOR, 0, u64::MAX).iter().filter(|event| event["kind"] == "tool.call") {
		for change in event["data"]["input"]["changes"].as_array().into_iter().flatten() {
			if let (Some(title), Some(time)) = (change["addStep"]["title"].as_str(), event["time"].as_u64()) {
				out.insert(title.to_string(), time);
			}
		}
	}
	out
}

#[cfg(test)]
#[path = "shown_tests.rs"]
mod tests;
