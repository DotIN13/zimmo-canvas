//! Open anything (spec 3.4): one search over what the deck holds. Canvases, cards, apps and agents
//! are few and matched as they are; the words on canvases come from the index in the database.

use crate::Core;
use crate::api::Caller;
use crate::calls::{Answer, Table, count, text};
use crate::canvas::cards;
use crate::urls::Url;
use serde_json::{Value, json};
use std::fs;
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("search.find", find);
}

/// How well a title answers what was typed: lower is better, None is no match.
fn rank(title: &str, typed: &str) -> Option<u32> {
	let title = title.to_lowercase();
	if typed.is_empty() {
		return Some(3);
	}
	if title == typed {
		return Some(0);
	}
	if title.starts_with(typed) {
		return Some(1);
	}
	if title.split(|c: char| !c.is_alphanumeric()).any(|word| word.starts_with(typed)) {
		return Some(2);
	}
	title.contains(typed).then_some(3)
}

fn find(core: &Arc<Core>, args: &Value, _: &Caller) -> Answer {
	let typed = text(args, "query").trim().to_lowercase();
	let limit = count(args, "limit").unwrap_or(30).clamp(1, 200);
	let kinds: Vec<&str> = args["kinds"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
	let wanted = |kind: &str| kinds.is_empty() || kinds.contains(&kind);
	// each match with its rank, and the order kinds come in when ranks tie
	let mut found: Vec<(u32, u32, Value)> = vec![];
	let mut add = |order: u32, url: String, kind: &str, title: &str, place: &str| {
		if let Some(rank) = rank(title, &typed) {
			found.push((rank, order, json!({ "url": url, "kind": kind, "title": title, "where": place })));
		}
	};
	if wanted("canvas") {
		// with nothing typed, the canvases changed lately come first
		let mut names = core.canvases.names(core);
		if typed.is_empty() {
			let changed = |name: &String| core.canvases.revisions(core, name, 1).ok().and_then(|mut newest| newest.pop()).map(|r| r.time).unwrap_or(0);
			names.sort_by_key(|name| std::cmp::Reverse(changed(name)));
		}
		for name in names {
			let title =
				core.canvases.pen(core, &name).ok().and_then(|d| d.get("name").and_then(Value::as_str).map(str::to_string)).unwrap_or_else(|| name.clone());
			add(0, Url::Canvas(name).to_string(), "canvas", &title, "Canvas");
		}
	}
	if wanted("app") {
		for app in crate::apps::all(core) {
			add(
				1,
				Url::App { name: app["name"].as_str().unwrap_or_default().to_string(), part: None }.to_string(),
				"app",
				app["title"].as_str().unwrap_or_default(),
				"App",
			);
		}
	}
	if wanted("agent") {
		for agent in crate::agents::all(core) {
			add(2, Url::Agent(agent["id"].as_str().unwrap_or_default().to_string()).to_string(), "agent", agent["name"].as_str().unwrap_or_default(), "Agent");
		}
	}
	if wanted("card") {
		for name in core.cards.names(core) {
			let title = cards::manifest(core, &name).get("title").and_then(Value::as_str).unwrap_or(&name).to_string();
			add(3, cards::card_url(&name), "card", &title, "Card");
		}
	}
	// the words on canvases and the deck's files are only looked through once something is typed
	if wanted("item") && !typed.is_empty() {
		for row in core.db.find_texts(&typed, limit * 2) {
			add(4, row.url, "item", &row.title, &row.place);
		}
	}
	if wanted("asset") && typed.len() >= 2 {
		let mut folders = vec![core.deck.assets()];
		let mut seen = 0;
		while let Some(folder) = folders.pop() {
			for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
				seen += 1;
				if seen > 5000 {
					break;
				}
				let path = entry.path();
				if path.is_dir() {
					folders.push(path);
				} else if let (Some(name), Some(inside)) =
					(path.file_name().and_then(|n| n.to_str()), path.strip_prefix(core.deck.assets()).ok().and_then(|p| p.to_str()))
				{
					add(5, Url::Asset(inside.replace('\\', "/")).to_string(), "asset", name, inside.split('/').next().unwrap_or("assets"));
				}
			}
		}
	}
	// words in agents' conversations, opened at the message (3.22)
	if wanted("conversation") && typed.len() >= 2 {
		for row in core.db.find_said(&typed, limit) {
			let name = crate::agents::name(core, &row.agent).unwrap_or_else(|| row.agent.clone());
			let place = if row.author == "person" { format!("You, to {name}") } else { name };
			found.push((
				2,
				6,
				json!({ "url": format!("{}?at={}", Url::Agent(row.agent.clone()), row.seq), "kind": "conversation", "title": row.piece, "where": place, "turn": row.turn }),
			));
		}
	}
	// by how well it answers, then by kind; among equals by name, or as they came when nothing is typed
	if typed.is_empty() {
		found.sort_by_key(|row| (row.0, row.1));
	} else {
		found.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then_with(|| a.2["title"].as_str().cmp(&b.2["title"].as_str())));
	}
	Ok(Value::Array(found.into_iter().take(limit).map(|(_, _, value)| value).collect()))
}
