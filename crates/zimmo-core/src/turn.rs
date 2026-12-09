//! Undoing one agent's turn (spec B.4, D.8): `turn.undo` takes back what the agent did in that
//! turn everywhere it reached, the canvases and the cards' code and state together. Later work by
//! others is kept, and whatever could not be taken back because someone changed it since is
//! listed as a clash.

use crate::Core;
use crate::agents::id_of;
use crate::api::Caller;
use crate::calls::{Answer, Table, text};
use crate::canvas::cards::Changed;
use crate::now;
use crate::urls::Url;
use serde_json::{Value, json};
use std::sync::Arc;
use zimmo_history::Meta;

pub fn bind(table: &mut Table) {
	table.now("turn.undo", undo);
}

fn undo(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	let (agent, turn) = (id_of(text(args, "agent")), text(args, "turn"));
	let (mut canvases, mut cards, mut clashes) = (vec![], vec![], vec![]);
	for name in core.canvases.touched_by(core, &agent, turn) {
		let (changed, kept) = core.canvases.undo_turn(core, &name, &agent, turn, caller)?;
		if changed {
			canvases.push(name.clone());
		}
		clashes.extend(kept.into_iter().map(|clash| format!("{name}: {clash}")));
	}
	for name in core.cards.touched_by(core, &agent, turn) {
		let holder = Url::Card { name: name.clone(), part: None };
		let meta = Meta { caller: caller.to_json(), turn: caller.turn.clone(), time: now(), ..Meta::default() };
		let mut kept = vec![];
		let (changed, _) = core.cards.change(core, &holder, caller, |history| {
			let (files, keys, clashes) = history.undo_turn(&agent, turn, &meta).map_err(|e| crate::api::ApiError::failed(e.to_string()))?;
			kept = clashes;
			Ok(Changed { files, keys })
		})?;
		if !changed.files.is_empty() || !changed.keys.is_empty() {
			cards.push(holder.to_string());
		}
		clashes.extend(kept.into_iter().map(|clash| format!("{name}: {clash}")));
	}
	Ok(json!({ "canvases": canvases, "cards": cards, "clashes": clashes }))
}
