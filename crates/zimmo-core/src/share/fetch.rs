//! Fetching someone's shared copy (spec B.10): from the address of a share on a cloud, from a
//! copy on any web server, or from a folder on this machine.
//!
//! Nothing fetched is believed. Every file is named in share.json with its size and its
//! fingerprint, and one that is not what it was named is not taken; the whole is held to the
//! same limits a copy is made under. What was fetched is kept as it came in the deck's own
//! folder, where nothing serves or runs it:
//!
//! ```text
//! .zc/shared/<canvas>/origin.json    where the canvas came from, at which version, and what is trusted
//! .zc/shared/<canvas>/copy/…         the copy as it came, for telling later what its owner changed
//! ```

use super::copy::fingerprint;
use super::rule;
use crate::api::{ApiError, ApiResult};
use crate::{Core, deck};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A copy as it came.
pub struct Received {
	pub share: Value,
	pub pen: Value,
	/// Every file of the copy but canvas.pen and share.json, by its path in the copy.
	pub files: BTreeMap<String, Vec<u8>>,
	/// Where it came from, without a version: what a later look asks again.
	pub address: String,
}

impl Received {
	pub fn version(&self) -> u64 {
		self.share["version"].as_u64().unwrap_or(0)
	}
}

/// Where a copy is: a folder here, or an address, with this machine's key when the address is
/// the cloud it is signed in to.
pub struct Place {
	pub address: String,
	folder: Option<PathBuf>,
	key: Option<String>,
	/// The version the address named, when it named one.
	pub version: Option<u64>,
}

/// True for a path a file of a copy may have: plain parts between slashes, no way up or out.
pub fn is_path(path: &str) -> bool {
	!path.is_empty()
		&& path.len() <= 300
		&& path.split('/').all(|part| {
			!part.is_empty()
				&& part != "."
				&& part != ".."
				&& !part.starts_with('.')
				&& part.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ' | '(' | ')'))
		})
}

pub async fn place(core: &Core, written: &str) -> ApiResult<Place> {
	let written = written.trim();
	if Path::new(written).is_absolute() {
		let folder = PathBuf::from(written);
		if !folder.join("share.json").is_file() {
			return Err(ApiError::not_found(format!("a shared copy in {written}")));
		}
		return Ok(Place { address: written.to_string(), folder: Some(folder), key: None, version: None });
	}
	if !(written.starts_with("https://") || written.starts_with("http://")) {
		return Err(ApiError::bad_args("address is a share's link (https://…), or the whole path of a copy's folder on this machine"));
	}
	let mut address = written.split(['?', '#']).next().unwrap_or_default().trim_end_matches('/');
	address = address.strip_suffix("/share.json").unwrap_or(address);
	// …/v/<n> names one version of it
	let mut version = None;
	if let Some((before, n)) = address.rsplit_once("/v/") {
		if let Ok(n) = n.parse::<u64>() {
			version = Some(n);
			address = before;
		}
	}
	Ok(Place { address: address.to_string(), folder: None, key: key_for(core, address).await, version })
}

/// This machine's key, when the address is a share of the cloud it is signed in to: the key
/// goes nowhere else. A cloud may hand out shares at an address of their own, which it says.
async fn key_for(core: &Core, address: &str) -> Option<String> {
	let (cloud, key) = crate::sync::signed_in(core).ok()?;
	if address.starts_with(&format!("{cloud}/s/")) {
		return Some(key);
	}
	let said = core.http.get(format!("{cloud}/health")).timeout(Duration::from_secs(5)).send().await.ok()?.text().await.ok()?;
	let said: Value = serde_json::from_str(&said).ok()?;
	let shares = said["shares"].as_str()?.trim_end_matches('/');
	(!shares.is_empty() && address.starts_with(&format!("{shares}/s/"))).then_some(key)
}

/// One file from the web, no larger than said.
async fn get(core: &Core, address: &str, key: Option<&str>, most: u64) -> ApiResult<Vec<u8>> {
	let mut request = core.http.get(address).timeout(Duration::from_secs(120));
	if let Some(key) = key {
		request = request.header("authorization", format!("Bearer {key}"));
	}
	let answer = request.send().await.map_err(|e| ApiError::failed(format!("The share could not be reached: {e}")))?;
	match answer.status().as_u16() {
		200 => {}
		401 | 403 | 404 => return Err(ApiError::not_found("anything shared at that address, or it is not shared with you")),
		status => return Err(ApiError::failed(format!("The share's address answered {status}"))),
	}
	if answer.content_length().is_some_and(|length| length > most) {
		return Err(ApiError::refused("a file of that share is larger than a shared copy may hold"));
	}
	let bytes = answer.bytes().await.map_err(|e| ApiError::failed(format!("The share broke off: {e}")))?;
	if bytes.len() as u64 > most {
		return Err(ApiError::refused("a file of that share is larger than a shared copy may hold"));
	}
	Ok(bytes.to_vec())
}

impl Place {
	async fn read(&self, core: &Core, version: Option<u64>, path: &str, most: u64) -> ApiResult<Vec<u8>> {
		match &self.folder {
			Some(folder) => {
				let file = path.split('/').fold(folder.clone(), |file, part| file.join(part));
				if fs::metadata(&file).map(|meta| meta.len()).unwrap_or(0) > most {
					return Err(ApiError::refused("a file of that copy is larger than a shared copy may hold"));
				}
				fs::read(&file).map_err(|_| ApiError::not_found(format!("{path} in that copy")))
			}
			None => {
				let mut address = reqwest::Url::parse(&self.address).map_err(|_| ApiError::bad_args("that is not an address"))?;
				{
					let mut parts = address.path_segments_mut().map_err(|()| ApiError::bad_args("that is not an address"))?;
					if let Some(version) = version {
						parts.push("v").push(&version.to_string());
					}
					parts.extend(path.split('/'));
				}
				get(core, address.as_str(), self.key.as_deref(), most).await
			}
		}
	}
}

/// What a share says of itself now: its share.json, and nothing else fetched.
pub async fn latest(core: &Core, place: &Place) -> ApiResult<Value> {
	let share: Value = serde_json::from_slice(&place.read(core, None, "share.json", 8 * 1_048_576).await?)
		.map_err(|_| ApiError::refused("what is at that address is not a shared canvas"))?;
	Ok(share)
}

/// Fetches a copy whole: the version said, else the one shown now. Every file is checked
/// against what share.json names it as.
pub async fn fetch(core: &Core, place: &Place, version: Option<u64>) -> ApiResult<Received> {
	let version = version.or(place.version);
	let not_a_copy = || ApiError::refused("what is at that address is not a shared canvas");
	let share: Value = serde_json::from_slice(&place.read(core, version, "share.json", 8 * 1_048_576).await?).map_err(|_| not_a_copy())?;
	if !share.is_object() {
		return Err(not_a_copy());
	}
	// all of one version: a version published while this one is being fetched is not mixed in
	let version = if place.folder.is_none() { version.or(share["version"].as_u64()) } else { None };
	let pen: Value = serde_json::from_slice(&place.read(core, version, "canvas.pen", rule("/copy/fileMost")).await?).map_err(|_| not_a_copy())?;
	if !pen["children"].is_array() {
		return Err(not_a_copy());
	}
	let named = share["files"].as_object().cloned().unwrap_or_default();
	let sizes: u64 = named.values().map(|said| said["size"].as_u64().unwrap_or(0)).sum();
	if named.len() as u64 > rule("/copy/filesMost") || sizes > rule("/copy/bytesMost") {
		return Err(ApiError::refused("that share is larger than a shared copy may be"));
	}
	let mut files = BTreeMap::new();
	for (path, said) in &named {
		if !is_path(path) || path == "canvas.pen" || path == "share.json" {
			return Err(not_a_copy());
		}
		let size = said["size"].as_u64().unwrap_or(0);
		if size > rule("/copy/fileMost") {
			return Err(ApiError::refused("a file of that share is larger than a shared copy may hold"));
		}
		let bytes = place.read(core, version, path, size).await?;
		if bytes.len() as u64 != size || said["fingerprint"].as_str() != Some(fingerprint(&bytes).as_str()) {
			return Err(ApiError::refused(format!("{path} of that share is not the file it is named as: nothing was taken")));
		}
		files.insert(path.clone(), bytes);
	}
	Ok(Received { share, pen, files, address: place.address.clone() })
}

// ---- what this machine keeps of where a canvas came from

fn folder(core: &Core, canvas: &str) -> PathBuf {
	core.deck.own().join("shared").join(canvas)
}

/// Where a canvas came from, when it was forked from a share on this machine.
pub fn origin(core: &Core, canvas: &str) -> Option<Value> {
	if !deck::is_name(canvas) {
		return None;
	}
	fs::read(folder(core, canvas).join("origin.json")).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(Value::is_object)
}

pub fn keep_origin(core: &Core, canvas: &str, origin: &Value) -> ApiResult<()> {
	let folder = folder(core, canvas);
	fs::create_dir_all(&folder)?;
	let beside = folder.join("origin.json.next");
	fs::write(&beside, deck::pretty(origin))?;
	Ok(fs::rename(beside, folder.join("origin.json"))?)
}

/// Keeps a copy as it came, in place of the one kept before.
pub fn keep_copy(core: &Core, canvas: &str, received: &Received) -> ApiResult<()> {
	let folder = folder(core, canvas);
	let coming = folder.join("copy.next");
	let _ = fs::remove_dir_all(&coming);
	fs::create_dir_all(&coming)?;
	fs::write(coming.join("canvas.pen"), deck::pretty(&received.pen))?;
	fs::write(coming.join("share.json"), deck::pretty(&received.share))?;
	for (path, bytes) in &received.files {
		let file = path.split('/').fold(coming.clone(), |file, part| file.join(part));
		if let Some(parent) = file.parent() {
			fs::create_dir_all(parent)?;
		}
		fs::write(file, bytes)?;
	}
	let copy = folder.join("copy");
	let _ = fs::remove_dir_all(&copy);
	Ok(fs::rename(coming, copy)?)
}

/// The copy a canvas was forked from, or last took its owner's changes from, as it came.
pub fn kept_copy(core: &Core, canvas: &str) -> ApiResult<Received> {
	let copy = folder(core, canvas).join("copy");
	let gone = || ApiError::failed(format!("the copy {canvas} was forked from is not on this machine any more"));
	let read = |name: &str| fs::read(copy.join(name)).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
	let (share, pen) = read("share.json").zip(read("canvas.pen")).ok_or_else(gone)?;
	let mut files = BTreeMap::new();
	for path in share["files"].as_object().into_iter().flatten().map(|(path, _)| path).filter(|path| is_path(path)) {
		let file = path.split('/').fold(copy.clone(), |file, part| file.join(part));
		files.insert(path.clone(), fs::read(file).map_err(|_| gone())?);
	}
	let address = origin(core, canvas).and_then(|origin| origin["address"].as_str().map(str::to_string)).unwrap_or_default();
	Ok(Received { share, pen, files, address })
}
