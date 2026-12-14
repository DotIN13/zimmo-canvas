//! The person's notifications on the line (spec B.7, B.9): how sync reads what their history
//! holds and takes another machine's changes into it, so the center is the same on every machine
//! and an answer given on one reaches whatever asked on another. Part of `notifications.rs`.

use super::*;
use zimmo_history::{Replica, Synced};

impl Notifications {
	/// Shows the history to the line.
	pub(crate) fn on_line<T>(&self, core: &Core, run: impl FnOnce(&dyn Synced) -> T) -> ApiResult<T> {
		self.with(core, |held| Ok(run(&held.history)))
	}

	/// Takes another machine's changes. Every page is told of each notification that is different
	/// after them, and one that was waiting here and was answered there is answered to whatever
	/// asked. A history that arrives takes the place of this machine's, which is not put aside
	/// but entered into it: nothing that waits on the person here is lost by joining a deck.
	pub(crate) fn take_from_line(&self, core: &Arc<Core>, update: &[u8], arrives: bool) -> ApiResult<()> {
		let mut answered = vec![];
		let changed = self.with(core, |held| {
			let before: HashMap<String, Map<String, Value>> = by_id(held.history.all());
			let ids = if arrives {
				let mut replica = Replica::new();
				if !replica.take(update).map_err(history_error)? {
					return Err(ApiError::new("behind", "the changes to the notifications stand on others this machine does not hold"));
				}
				let mut fresh = NotificationHistory::load(&replica.snapshot()).map_err(history_error)?;
				let kept = meta(&json!({ "kind": "core" }), "kept from this machine");
				for (id, one) in &before {
					if fresh.get(id).is_none() {
						fresh.put(id, one, &kept).map_err(history_error)?;
					}
				}
				let path = file(core);
				if let Some(parent) = path.parent() {
					fs::create_dir_all(parent)?;
				}
				let next = path.with_extension("loro.next");
				fs::write(&next, fresh.snapshot())?;
				fs::rename(&next, &path)?;
				held.history = fresh;
				// what was entered from this machine is new to the cloud
				core.sync.touched(crate::sync::own::NOTIFICATIONS);
				held.history.all().iter().filter_map(|one| one.get("id").and_then(Value::as_str).map(str::to_string)).collect()
			} else {
				held.history.import(update).map_err(history_error)?
			};
			let mut changed = vec![];
			for id in ids {
				let Some(one) = held.history.get(&id) else { continue };
				if before.get(&id) == Some(&one) {
					continue;
				}
				let waited = before.get(&id).is_some_and(|was| was.get("state") == Some(&json!("waiting")));
				if waited && one.get("state") == Some(&json!("answered")) {
					answered.push(one.clone());
				}
				changed.push(one);
			}
			Ok(changed)
		})?;
		for one in &changed {
			tell(core, one);
		}
		for one in answered {
			let chosen = one.get("answer").and_then(|answer| answer["id"].as_str()).unwrap_or_default().to_string();
			let label = one.get("answer").and_then(|answer| answer["label"].as_str()).unwrap_or(&chosen).to_string();
			let picked = one
				.get("answers")
				.and_then(Value::as_array)
				.and_then(|answers| answers.iter().find(|a| a["id"] == chosen.as_str()).cloned())
				.unwrap_or(Value::Null);
			core.emit(
				"notify.answered",
				json!({ "id": one.get("id"), "key": one.get("key"), "from": one.get("from"), "answer": { "id": chosen, "label": label } }),
				None,
			);
			let core = core.clone();
			tokio::spawn(async move {
				let person = core.person();
				if let Err(e) = back(&core, &one, &chosen, &label, &picked, &person, false).await {
					eprintln!("zimmod: an answer given on another machine did not reach what asked: {e}");
				}
			});
		}
		Ok(())
	}
}

fn by_id(all: Vec<Map<String, Value>>) -> HashMap<String, Map<String, Value>> {
	all.into_iter().filter_map(|one| Some((one.get("id")?.as_str()?.to_string(), one))).collect()
}
