//! JSON values to and from Loro's own values.

use loro::LoroValue;
use serde_json::{Map, Number, Value};

/// A JSON value as a Loro value: lists and objects whole, so a field holding one is replaced as
/// one thing.
pub fn to_loro(value: &Value) -> LoroValue {
	match value {
		Value::Null => LoroValue::Null,
		Value::Bool(b) => (*b).into(),
		Value::Number(n) => match n.as_i64() {
			Some(i) => i.into(),
			None => n.as_f64().unwrap_or(0.0).into(),
		},
		Value::String(s) => s.as_str().into(),
		Value::Array(items) => LoroValue::List(items.iter().map(to_loro).collect::<Vec<_>>().into()),
		Value::Object(fields) => LoroValue::Map(fields.iter().map(|(k, v)| (k.clone(), to_loro(v))).collect::<Vec<_>>().into()),
	}
}

/// A Loro value as JSON. A map's keys come out sorted, since a Loro map keeps no order.
pub fn from_loro(value: &LoroValue) -> Value {
	match value {
		LoroValue::Null => Value::Null,
		LoroValue::Bool(b) => Value::Bool(*b),
		LoroValue::I64(i) => Value::Number((*i).into()),
		LoroValue::Double(f) => whole(*f),
		LoroValue::String(s) => Value::String(s.to_string()),
		LoroValue::List(items) => Value::Array(items.iter().map(from_loro).collect()),
		LoroValue::Map(fields) => {
			let mut keys: Vec<&String> = fields.keys().collect();
			keys.sort();
			Value::Object(keys.into_iter().map(|k| (k.clone(), from_loro(&fields[k]))).collect::<Map<String, Value>>())
		}
		LoroValue::Binary(_) | LoroValue::Container(_) => Value::Null,
	}
}

/// A number that is whole reads as an integer, so 120.0 written by one side is 120 to the other.
fn whole(f: f64) -> Value {
	if f.fract() == 0.0 && f.abs() < 9.0e15 {
		return Value::Number((f as i64).into());
	}
	Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde_json::json;

	#[test]
	fn json_goes_there_and_back() {
		let value = json!({ "a": [1, 2.5, "x", null, true], "b": { "c": { "d": [] } } });
		assert_eq!(from_loro(&to_loro(&value)), value);
	}

	#[test]
	fn a_whole_number_reads_as_an_integer() {
		assert_eq!(from_loro(&LoroValue::Double(120.0)), json!(120));
		assert_eq!(from_loro(&LoroValue::Double(0.5)), json!(0.5));
	}
}
