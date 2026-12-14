//! The same everywhere, and checked (spec B.7): a short name for all a history holds, which a
//! machine and its cell each work out for themselves and compare.
//!
//! Two holders that have the same changes of a history hold the same state: that is what the
//! histories are built to give. When they have the same changes and the names differ, one of the
//! two copies is damaged, and no amount of syncing will mend it, since neither lacks a change.
//! The name is not a secret and guards against nothing but accident, so it is a plain hash.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What a machine says it holds of one history: which changes, and the name of its state.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Held {
	pub history: String,
	/// What it has, as hexadecimal: the same text `Pushed` confirms.
	pub version: String,
	pub state: String,
}

/// The name of a state: the same for the same value however its keys are ordered and however
/// a whole number is written.
pub fn sameness(value: &Value) -> String {
	let mut hash = Fnv(0xcbf2_9ce4_8422_2325);
	match value {
		// a part of a history that holds nothing is there on a holder that has looked into it
		// and not on one that has not: it says nothing of what is held, so it is left out
		Value::Object(parts) => {
			let held: serde_json::Map<String, Value> =
				parts.iter().filter(|(_, part)| !is_empty(part)).map(|(name, part)| (name.clone(), part.clone())).collect();
			write(&Value::Object(held), &mut hash);
		}
		other => write(other, &mut hash),
	}
	format!("{:016x}", hash.0)
}

fn is_empty(part: &Value) -> bool {
	match part {
		Value::Object(fields) => fields.is_empty(),
		Value::Array(many) => many.is_empty(),
		Value::String(text) => text.is_empty(),
		_ => false,
	}
}

struct Fnv(u64);

impl Fnv {
	fn take(&mut self, bytes: &[u8]) {
		for byte in bytes {
			self.0 ^= u64::from(*byte);
			self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
		}
	}
}

fn write(value: &Value, hash: &mut Fnv) {
	match value {
		Value::Null => hash.take(b"n"),
		Value::Bool(yes) => hash.take(if *yes { b"t" } else { b"f" }),
		// 3 and 3.0 are one number
		Value::Number(number) => match number.as_f64() {
			Some(float) => {
				hash.take(b"#");
				hash.take(&float.to_bits().to_le_bytes());
			}
			None => hash.take(number.to_string().as_bytes()),
		},
		Value::String(text) => {
			hash.take(b"\"");
			hash.take(&(text.len() as u64).to_le_bytes());
			hash.take(text.as_bytes());
		}
		Value::Array(many) => {
			hash.take(b"[");
			hash.take(&(many.len() as u64).to_le_bytes());
			many.iter().for_each(|one| write(one, hash));
		}
		Value::Object(fields) => {
			hash.take(b"{");
			hash.take(&(fields.len() as u64).to_le_bytes());
			let mut keys: Vec<&String> = fields.keys().collect();
			keys.sort();
			for key in keys {
				hash.take(&(key.len() as u64).to_le_bytes());
				hash.take(key.as_bytes());
				write(&fields[key], hash);
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn the_same_value_has_the_same_name_however_it_is_written() {
		let one = json!({ "a": 1, "b": [1.5, "x", null, true], "c": { "d": 2, "e": 3 } });
		let other: Value = serde_json::from_str(r#"{ "c": { "e": 3.0, "d": 2 }, "b": [1.5, "x", null, true], "a": 1.0 }"#).unwrap();
		assert_eq!(sameness(&one), sameness(&other));
		// and anything else has another
		for changed in [
			json!({ "a": 2, "b": [1.5, "x", null, true], "c": { "d": 2, "e": 3 } }),
			json!({ "a": 1, "b": [1.5, "x", true, null], "c": { "d": 2, "e": 3 } }),
			json!({ "a": 1, "b": [1.5, "x", null, true], "c": { "d": 2 }, "e": 3 }),
			json!(["ab", "c"]),
			json!(["a", "bc"]),
		] {
			assert_ne!(sameness(&one), sameness(&changed), "{changed}");
		}
		assert_ne!(sameness(&json!(["ab", "c"])), sameness(&json!(["a", "bc"])));
		assert_eq!(sameness(&json!(null)).len(), 16);
		// a part that holds nothing is the same as one that is not there; inside a part, it is not
		assert_eq!(sameness(&json!({ "tree": [1], "notes": {}, "labels": [], "text": "" })), sameness(&json!({ "tree": [1] })));
		assert_ne!(sameness(&json!({ "tree": [{ "meta": {} }] })), sameness(&json!({ "tree": [{}] })));
	}
}
