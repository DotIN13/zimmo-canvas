//! A share kept by the cloud (spec B.10): the copy this machine makes is sent there whole, and
//! the cloud hands it to whoever may look. Sharing is the person's own act, so every call here
//! that sends or changes anything is theirs alone.
//!
//! ```text
//! share.create   makes the copy, sends it, answers the link
//! share.update   sends the canvas as it is now, as the share's next version
//! share.set      who may look, whether it may be forked, how it follows the canvas
//! share.revoke   takes it away: the link opens nothing
//! share.list     the shares of this account, with the canvas each is of where this machine knows
//! ```
//!
//! What this machine remembers of its shares is in `.zc/share/shares.json`: which canvas each
//! is of and what was sent last. A share that follows its canvas is sent again once the canvas
//! has rested; one that does not is sent only when the person says.

use super::copy::{self, Copy, Wanted, fingerprint};
use super::{canvas_of, pictures_first, rule, wanted};
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table, maybe, text};
use crate::sync::{ask, files::bytes_to, said, signed_in};
use crate::{Core, deck, now};
use serde_json::{Map, Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::UNIX_EPOCH;

pub fn bind(table: &mut Table) {
	table.waits("share.create", create);
	table.waits("share.update", update);
	table.waits("share.set", set);
	table.waits("share.revoke", revoke);
	table.waits("share.list", list);
}

fn file(core: &Core) -> PathBuf {
	core.deck.own().join("share").join("shares.json")
}

/// What this machine remembers of its shares, by id.
pub(crate) fn kept(core: &Core) -> Map<String, Value> {
	fs::read(file(core)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).and_then(|all| all.as_object().cloned()).unwrap_or_default()
}

fn keep(core: &Core, all: &Map<String, Value>) -> ApiResult<()> {
	let file = file(core);
	if let Some(folder) = file.parent() {
		fs::create_dir_all(folder)?;
	}
	let beside = file.with_extension("json.next");
	fs::write(&beside, deck::pretty(&Value::Object(all.clone())))?;
	Ok(fs::rename(beside, file)?)
}

fn remember(core: &Core, id: &str, change: impl FnOnce(&mut Value)) -> ApiResult<()> {
	let mut all = kept(core);
	let one = all.entry(id.to_string()).or_insert_with(|| json!({}));
	change(one);
	keep(core, &all)
}

/// A share's id as a call names it: the id itself, or its address.
fn id_of(args: &Value) -> ApiResult<String> {
	let written = text(args, "share").trim().trim_end_matches('/');
	let id = written.rsplit('/').next().unwrap_or_default();
	if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
		return Err(ApiError::bad_args("share is a share's id or its address"));
	}
	Ok(id.to_string())
}

/// The settings a call gives, as the cloud takes them.
fn settings(args: &Value) -> Value {
	let mut set = Map::new();
	for key in ["who", "fork", "live", "follows", "licence"] {
		if let Some(value) = args.get(key) {
			set.insert(key.into(), value.clone());
		}
	}
	Value::Object(set)
}

/// The address of one file of a share being sent, each part of its path written as an address
/// may hold it.
fn file_address(cloud: &str, id: &str, path: &str) -> ApiResult<reqwest::Url> {
	let mut address = reqwest::Url::parse(&format!("{cloud}/api/shares/{id}/files")).map_err(|_| ApiError::failed("the cloud's address is not one"))?;
	address.path_segments_mut().map_err(|()| ApiError::failed("the cloud's address is not one"))?.extend(path.split('/'));
	Ok(address)
}

/// Sends a copy to the cloud as the share's next version: every file, then the word that it is
/// whole. Nobody is shown any of it until the cloud has checked every file against its name.
async fn send(core: &Core, cloud: &str, key: &str, id: &str, made: &Copy) -> ApiResult<Value> {
	let all = made.all();
	let mut named = Map::new();
	for (path, bytes) in &all {
		named.insert(path.clone(), json!({ "size": bytes.len(), "fingerprint": fingerprint(bytes) }));
		let (status, answer) = bytes_to(core, reqwest::Method::PUT, file_address(cloud, id, path)?.as_str(), key, bytes.clone()).await?;
		if status != 200 {
			return Err(said(status, &serde_json::from_slice(&answer).unwrap_or(Value::Null)));
		}
	}
	match ask(core, reqwest::Method::POST, &format!("{cloud}/api/shares/{id}/publish"), Some(key), Some(json!({ "files": named }))).await? {
		(200, record) => Ok(record),
		(status, answer) => Err(said(status, &answer)),
	}
}

/// A share as a call answers it: what the cloud says of it, and the canvas it is of here.
fn told(record: &Value, mine: Option<&Value>) -> Value {
	let mut told = record.clone();
	told["canvas"] = mine.map(|mine| mine["canvas"].clone()).unwrap_or(Value::Null);
	told["frame"] = mine.map(|mine| mine["frame"].clone()).unwrap_or(Value::Null);
	told["here"] = json!(mine.is_some());
	told
}

/// What a copy holds, for the answer of a call that sent it.
fn sent(made: &Copy) -> Value {
	let all = made.all();
	json!({ "files": all.len(), "bytes": all.values().map(|bytes| bytes.len() as u64).sum::<u64>(), "left": made.share["left"] })
}

async fn create(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	let canvas = canvas_of(&core, &args)?;
	let wanted = wanted(&args);
	pictures_first(&core, &canvas, wanted.frame.as_deref()).await;
	let made = copy::make(&core, &canvas, &wanted)?;
	let mut asked = settings(&args);
	asked["title"] = made.share["title"].clone();
	asked["canvas"] = json!(canvas);
	let record = match ask(&core, reqwest::Method::POST, &format!("{cloud}/api/shares"), Some(&key), Some(asked)).await? {
		(200, record) => record,
		(status, answer) => return Err(said(status, &answer)),
	};
	let id = record["id"].as_str().ok_or_else(|| ApiError::failed("the cloud gave the share no id"))?.to_string();
	let published = match send(&core, &cloud, &key, &id, &made).await {
		Ok(published) => published,
		Err(problem) => {
			// a share with nothing in it is not left behind
			let _ = ask(&core, reqwest::Method::DELETE, &format!("{cloud}/api/shares/{id}"), Some(&key), None).await;
			return Err(problem);
		}
	};
	let sameness = made.sameness();
	remember(&core, &id, |one| {
		*one = json!({
			"canvas": canvas, "frame": wanted.frame, "live": wanted.live, "follows": published["follows"], "address": published["address"],
			"version": published["version"], "sameness": sameness, "sent": now(), "looked": now(),
		});
	})?;
	core.emit("deck.changed", json!({ "what": "shares" }), None);
	let mut answer = told(&published, kept(&core).get(&id));
	answer["sent"] = sent(&made);
	Ok(answer)
}

/// The copy of a share's canvas as it is now, made the way the share was.
fn made_now(core: &Core, mine: &Value) -> ApiResult<(String, Copy)> {
	let canvas = mine["canvas"].as_str().unwrap_or_default().to_string();
	if !core.canvases.exists(core, &canvas) {
		return Err(ApiError::not_found(format!("the canvas {canvas} this share is of")));
	}
	let wanted = Wanted {
		frame: mine["frame"].as_str().map(str::to_string),
		live: mine["live"] == true,
		fork: true,
		follows: mine["follows"].as_str().unwrap_or("published").to_string(),
		licence: None,
	};
	Ok((canvas.clone(), copy::make(core, &canvas, &wanted)?))
}

/// Sends a share's canvas again when what it shows has changed. Answers the share as it now
/// stands, and whether anything was sent.
async fn send_again(core: &Arc<Core>, id: &str, even_if_same: bool) -> ApiResult<(Value, bool, Option<Value>)> {
	let (cloud, key) = signed_in(core)?;
	let Some(mine) = kept(core).get(id).cloned() else {
		return Err(ApiError::refused("that share was made on another machine: its canvas is sent from there"));
	};
	pictures_first(core, mine["canvas"].as_str().unwrap_or_default(), mine["frame"].as_str()).await;
	let (_, made) = made_now(core, &mine)?;
	let sameness = made.sameness();
	if !even_if_same && mine["sameness"] == sameness.as_str() {
		remember(core, id, |one| one["looked"] = json!(now()))?;
		return Ok((mine, false, None));
	}
	let published = send(core, &cloud, &key, id, &made).await?;
	remember(core, id, |one| {
		one["version"] = published["version"].clone();
		one["sameness"] = json!(sameness);
		one["sent"] = json!(now());
		one["looked"] = json!(now());
	})?;
	core.emit("deck.changed", json!({ "what": "shares" }), None);
	Ok((published, true, Some(sent(&made))))
}

async fn update(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let id = id_of(&args)?;
	let (record, changed, what) = send_again(&core, &id, false).await?;
	let mut answer =
		if changed { told(&record, kept(&core).get(&id)) } else { json!({ "id": id, "version": record["version"], "address": record["address"] }) };
	answer["changed"] = json!(changed);
	if let Some(what) = what {
		answer["sent"] = what;
	}
	Ok(answer)
}

async fn set(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	let id = id_of(&args)?;
	let record = match ask(&core, reqwest::Method::POST, &format!("{cloud}/api/shares/{id}"), Some(&key), Some(settings(&args))).await? {
		(200, record) => record,
		(status, answer) => return Err(said(status, &answer)),
	};
	let mine = kept(&core).get(&id).cloned();
	let mut answer = record.clone();
	if let Some(mine) = &mine {
		// whether cards' own files go along is part of the copy: it is made and sent again
		let live_changed = mine["live"] != record["live"];
		remember(&core, &id, |one| {
			one["live"] = record["live"].clone();
			one["follows"] = record["follows"].clone();
		})?;
		if live_changed {
			answer = send_again(&core, &id, true).await?.0;
		}
	} else if args.get("live").is_some() {
		return Err(ApiError::refused("that share was made on another machine: whether its cards' files go along is set there"));
	}
	core.emit("deck.changed", json!({ "what": "shares" }), None);
	Ok(told(&answer, kept(&core).get(&id)))
}

async fn revoke(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	let id = id_of(&args)?;
	match ask(&core, reqwest::Method::DELETE, &format!("{cloud}/api/shares/{id}"), Some(&key), None).await? {
		// one the cloud no longer has is gone all the same
		(200 | 404, _) => {}
		(status, answer) => return Err(said(status, &answer)),
	}
	let mut all = kept(&core);
	all.remove(&id);
	keep(&core, &all)?;
	core.emit("deck.changed", json!({ "what": "shares" }), None);
	Ok(Value::Null)
}

async fn list(core: Arc<Core>, args: Value, _: Caller) -> Answer {
	let (cloud, key) = signed_in(&core)?;
	let mine = kept(&core);
	let shares = match ask(&core, reqwest::Method::GET, &format!("{cloud}/api/shares"), Some(&key), None).await? {
		(200, answer) => answer["shares"].as_array().cloned().unwrap_or_default(),
		(status, answer) => return Err(said(status, &answer)),
	};
	let of = maybe(&args, "canvas");
	let shares: Vec<Value> = shares
		.iter()
		.map(|record| told(record, mine.get(record["id"].as_str().unwrap_or_default())))
		.filter(|share| {
			of.is_none_or(|canvas| share["canvas"] == canvas || (share["here"] == false && share.get("canvas").is_some_and(|named| named == canvas)))
		})
		.collect();
	Ok(json!({ "shares": shares }))
}

/// When a file was last written, in epoch milliseconds.
fn written(path: &std::path::Path) -> u64 {
	fs::metadata(path)
		.and_then(|meta| meta.modified())
		.ok()
		.and_then(|at| at.duration_since(UNIX_EPOCH).ok())
		.map(|since| since.as_millis() as u64)
		.unwrap_or(0)
}

/// When a canvas, or any card on it, last changed on disk.
fn last_change(core: &Core, canvas: &str) -> u64 {
	let mut newest = written(&core.deck.canvases().join(canvas).join("canvas.pen"));
	let mut cards = vec![];
	if let Ok(pen) = core.canvases.pen(core, canvas) {
		super::cards_on(&pen, None, false, &mut cards);
	}
	for url in cards {
		let crate::urls::Url::Card { name, .. } = crate::urls::Url::parse(&url) else { continue };
		for entry in fs::read_dir(core.deck.cards().join(&name)).into_iter().flatten().flatten() {
			newest = newest.max(written(&entry.path()));
		}
	}
	newest
}

/// The shares that follow their canvas: one whose canvas changed since it was last looked at,
/// and has rested since, is copied again, and sent when the copy shows something new.
pub async fn tick(core: &Arc<Core>) {
	if signed_in(core).is_err() {
		return;
	}
	let settles = rule("/current/settles");
	for (id, mine) in kept(core) {
		if mine["follows"] != "current" {
			continue;
		}
		let changed = last_change(core, mine["canvas"].as_str().unwrap_or_default());
		if changed <= mine["looked"].as_u64().unwrap_or(0) || now().saturating_sub(changed) < settles {
			continue;
		}
		// the canvas as one picture goes along when one of it as it is now is drawn in time: it is
		// asked for here, and the share waits a while for it
		let canvas = mine["canvas"].as_str().unwrap_or_default();
		let shown = match mine["frame"].as_str() {
			Some(frame) => format!("#item/{canvas}/{frame}"),
			None => format!("#canvas/{canvas}"),
		};
		if crate::pictures::current(core, &shown).is_none() && now().saturating_sub(changed) < settles + rule("/current/pictureWaits") {
			let _ = core.call("picture.get", json!({ "url": shown, "width": 1024 }), Caller::person("")).await;
			continue;
		}
		if let Err(problem) = send_again(core, &id, false).await {
			// tried again when the canvas next changes, not every few seconds
			let _ = remember(core, &id, |one| one["looked"] = json!(now()));
			eprintln!("zimmod: the share {id} could not follow its canvas: {problem}");
		}
	}
}
