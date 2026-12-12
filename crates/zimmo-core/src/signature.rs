//! The person's signature for Preview (spec D.13): kept by the core in Preview's own folder under
//! .zc (`.zc/apps/preview/signature.json`), never in state, never exposed, and read or kept only by
//! the person or by Preview at their press. No control places it.

use crate::Core;
use crate::api::{ApiError, ApiResult, Caller};
use crate::calls::{Answer, Table};
use serde_json::{Value, json};
use std::fs;
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("signature.read", read);
	table.now("signature.keep", keep);
}


fn signature_file(core: &Core) -> std::path::PathBuf {
	core.deck.own().join("apps").join("preview").join("signature.json")
}

/// Only the person, or Preview itself, reads or keeps the signature: no agent, no card, no other app.
fn the_persons(caller: &Caller) -> ApiResult<()> {
	use crate::api::Who;
	let preview = caller.url.as_deref().is_some_and(|u| crate::urls::split_open(u).0 == "#app/preview");
	match caller.kind {
		Who::Person => Ok(()),
		Who::App if preview => Ok(()),
		_ => Err(ApiError::refused("the signature is the person's: only the person, or Preview at their press, reads or keeps it")),
	}
}

fn read(core: &Arc<Core>, _: &Value, caller: &Caller) -> Answer {
	the_persons(caller)?;
	let kept = fs::read(signature_file(core)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
	Ok(json!({ "signature": kept.unwrap_or(Value::Null) }))
}

fn keep(core: &Arc<Core>, args: &Value, caller: &Caller) -> Answer {
	the_persons(caller)?;
	let file = signature_file(core);
	match &args["signature"] {
		Value::Null => {
			let _ = fs::remove_file(&file);
		}
		given => {
			if !given["paths"].is_array() || given["w"].as_f64().is_none() || given["h"].as_f64().is_none() {
				return Err(ApiError::bad_args("a signature is { paths, w, h }"));
			}
			if let Some(parent) = file.parent() {
				fs::create_dir_all(parent)?;
			}
			fs::write(&file, given.to_string())?;
		}
	}
	Ok(Value::Null)
}

#[cfg(test)]
mod tests {
	use crate::api::Caller;
	use crate::testing::{call, core};
	use serde_json::{Value, json};

	#[tokio::test]
	async fn the_signature_is_kept_by_the_core_for_the_person_only() {
		let scratch = core();
		let core = &scratch.core;
		assert_eq!(call(core, "signature.read", json!({})).await["signature"], Value::Null);
		let drawn = json!({ "paths": [[1, 2, 30, 4]], "w": 40, "h": 10 });
		call(core, "signature.keep", json!({ "signature": drawn })).await;
		assert_eq!(call(core, "signature.read", json!({})).await["signature"], drawn);
		assert!(core.deck.own().join("apps/preview/signature.json").is_file());
		// Preview may; an agent, a card or another app may not
		assert!(core.call("signature.read", json!({}), Caller::app("#app/preview?open=%23asset/a.pdf", None)).await.is_ok());
		for other in [Caller::agent("ada", None), Caller::app("#app/notes", None), Caller::card("#card/x", None)] {
			assert!(core.call("signature.read", json!({}), other).await.is_err());
		}
		call(core, "signature.keep", json!({ "signature": null })).await;
		assert_eq!(call(core, "signature.read", json!({})).await["signature"], Value::Null);
	}
}
