//! Keys (spec A.3): what an agent's runtime or a server app shows the core to say who it is. There
//! is no sandbox, so a key grants nothing: it only names the caller, for history and attribution.
//! Keys live as long as the core runs; a runtime or an app gets a new one each time it starts.

use crate::api::Caller;
use parking_lot::Mutex;
use std::collections::HashMap;

#[derive(Default)]
pub struct Keys {
	callers: Mutex<HashMap<String, Caller>>,
}

impl Keys {
	/// A new key for a caller.
	pub fn issue(&self, caller: Caller) -> String {
		let key = format!("zk-{}", crate::new_id(32));
		self.callers.lock().insert(key.clone(), caller);
		key
	}

	pub fn who(&self, key: &str) -> Option<Caller> {
		self.callers.lock().get(key).cloned()
	}

	pub fn revoke(&self, key: &str) {
		self.callers.lock().remove(key);
	}
}
