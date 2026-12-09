//! The narrator (spec E.3): one ordinary agent per deck that keeps every other agent's progress
//! story. This file is only how it is woken: after ten new events from any agents, or eight
//! seconds after the last one, at most every five seconds, each turn naming only what is new.
//!
//! It starts a fresh conversation each day or when its context is three quarters full, from the
//! open stories. Its budget is 0.05 US dollars per working agent per hour, pooled for the deck;
//! over it, it is woken at most once a minute.

use crate::agents::{NARRATOR, conversations, name, progress, record, runtimes, turns, url};
use crate::api::Caller;
use crate::{Core, now};
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::Arc;

const EVENTS_THAT_WAKE: u64 = 10;
const QUIET_THAT_WAKES: u64 = 8000;
const AT_MOST_EVERY: u64 = 5000;
const OVER_BUDGET_EVERY: u64 = 60_000;
const DOLLARS_PER_AGENT_HOUR: f64 = 0.05;
const HOUR: u64 = 60 * 60 * 1000;
const DAY: u64 = 24 * HOUR;

#[derive(Default)]
struct State {
	/// For each agent with events the narrator has not been told of: the first and the last.
	unread: HashMap<String, (u64, u64)>,
	count: u64,
	last_event: u64,
	last_woken: u64,
	/// What its turns cost, each with when, for the hour's budget.
	spent: Vec<(u64, f64)>,
	/// The agents that had events, each with when it last did.
	worked: HashMap<String, u64>,
	/// How full its context was after its last turn, from 0 to 1.
	fullness: f64,
}

#[derive(Default)]
pub struct Narrator {
	state: Mutex<State>,
}

impl Narrator {
	/// An agent's conversation got one more event.
	pub fn heard(&self, agent: &str, seq: u64) {
		let mut state = self.state.lock();
		let range = state.unread.entry(agent.to_string()).or_insert((seq, seq));
		range.1 = seq;
		state.count += 1;
		state.last_event = now();
		state.worked.insert(agent.to_string(), now());
	}

	/// The narrator's own turn ended: what it cost and how full its context is.
	pub fn turn_done(&self, usage: &Value) {
		let mut state = self.state.lock();
		if let Some(cost) = usage["cost"].as_f64() {
			state.spent.push((now(), cost));
		}
		if let (Some(used), Some(max)) = (usage["context"]["used"].as_f64(), usage["context"]["max"].as_f64().filter(|max| *max > 0.0)) {
			state.fullness = used / max;
		}
	}

	/// Wakes the narrator when there is enough that is new. Called about once a second.
	pub async fn tick(&self, core: &Arc<Core>) {
		let due = {
			let mut state = self.state.lock();
			state.spent.retain(|(time, _)| now().saturating_sub(*time) < HOUR);
			state.worked.retain(|_, time| now().saturating_sub(*time) < HOUR);
			let budget = DOLLARS_PER_AGENT_HOUR * state.worked.len().max(1) as f64;
			let spent: f64 = state.spent.iter().map(|(_, cost)| cost).sum();
			let every = if spent > budget { OVER_BUDGET_EVERY } else { AT_MOST_EVERY };
			let enough = state.count >= EVENTS_THAT_WAKE || (state.count > 0 && now().saturating_sub(state.last_event) >= QUIET_THAT_WAKES);
			enough && now().saturating_sub(state.last_woken) >= every
		};
		if !due {
			return;
		}
		// one turn at a time, and only when it can run at all: without it the core's own plain stories stand
		let busy = core.agents.live.lock().get(NARRATOR).is_some_and(|live| live.turn.is_some() || !live.queue.is_empty());
		let Some(narrator) = record(core, NARRATOR) else { return };
		if busy || !runtimes::ready(core, narrator["runtime"].as_str().unwrap_or("claude")).await {
			self.state.lock().last_woken = now();
			return;
		}
		let (unread, fullness) = {
			let mut state = self.state.lock();
			state.count = 0;
			state.last_woken = now();
			(std::mem::take(&mut state.unread), state.fullness)
		};
		// a fresh conversation each day, or when its context is three quarters full
		let started = conversations::runtime_state(core, NARRATOR)["started"].as_u64().unwrap_or(0);
		let mut opening = String::new();
		if now().saturating_sub(started) > DAY || fullness >= 0.75 {
			core.agents.runtimes.end(NARRATOR).await;
			conversations::start_fresh(core, NARRATOR);
			self.state.lock().fullness = 0.0;
			let open: Vec<String> = crate::agents::all(core)
				.iter()
				.filter_map(|agent| progress::story(core, agent["id"].as_str()?))
				.filter(|story| story["status"] != "done")
				.map(|story| story.to_string())
				.collect();
			if !open.is_empty() {
				opening = format!("The stories open now:\n{}\n\n", open.join("\n"));
			}
		}
		let mut named: Vec<String> = vec![];
		let mut ranges = Map::new();
		for (agent, (first, last)) in &unread {
			named.push(format!("{} {first} to {last}", name(core, agent).unwrap_or_else(|| agent.clone())));
			ranges.insert(url(agent), json!([first, last]));
		}
		named.sort();
		let waiting = turns::Waiting {
			message: format!("{opening}new events: {}", named.join(", ")),
			caller: Caller::core(),
			more: json!({ "events": ranges }),
			..turns::Waiting::default()
		};
		let _ = turns::send(core, NARRATOR, waiting);
	}
}
