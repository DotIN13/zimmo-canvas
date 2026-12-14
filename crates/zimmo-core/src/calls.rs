//! The table of calls: which code answers each call of the schema, and what every call goes
//! through on its way there (spec A.2, A.3).
//!
//! Each part of the core binds its handlers to names in its own file. A name that is not in the
//! schema panics when the core starts, and a test checks that every call of the schema is bound,
//! so the schema and the code cannot drift apart.

use crate::Core;
use crate::api::{self, ApiError, ApiResult, Caller};
use serde_json::Value;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Instant;

pub type Answer = ApiResult<Value>;
type Waiting = Pin<Box<dyn Future<Output = Answer> + Send>>;
type Handler = Box<dyn Fn(Arc<Core>, Value, Caller) -> Waiting + Send + Sync>;

#[derive(Default)]
pub struct Table {
	handlers: HashMap<&'static str, Handler>,
}

impl Table {
	/// Binds a call that answers at once.
	pub fn now(&mut self, name: &'static str, handler: fn(&Arc<Core>, &Value, &Caller) -> Answer) {
		self.bind(name, Box::new(move |core, args, caller| Box::pin(async move { handler(&core, &args, &caller) })));
	}

	/// Binds a call that may wait: for a page to run a control, for an agent's runtime.
	pub fn waits<F, Fut>(&mut self, name: &'static str, handler: F)
	where
		F: Fn(Arc<Core>, Value, Caller) -> Fut + Send + Sync + 'static,
		Fut: Future<Output = Answer> + Send + 'static,
	{
		self.bind(name, Box::new(move |core, args, caller| Box::pin(handler(core, args, caller))));
	}

	fn bind(&mut self, name: &'static str, handler: Handler) {
		assert!(api::call(name).is_some(), "{name} is not a call of the schema");
		assert!(self.handlers.insert(name, handler).is_none(), "{name} is bound twice");
	}

	/// The calls of the schema no code answers yet.
	pub fn unbound(&self) -> Vec<&'static str> {
		api::CALLS.iter().map(|c| c.name).filter(|name| !self.handlers.contains_key(name)).collect()
	}
}

impl Core {
	/// Makes a call: checks who may make it and that its arguments fit the schema, runs it, and
	/// writes it in the log of calls.
	pub async fn call(self: &Arc<Self>, name: &str, args: Value, caller: Caller) -> Answer {
		let started = Instant::now();
		let answer = self.run(name, args, &caller).await;
		let error = answer.as_ref().err().map(|e| e.to_string());
		self.db.log_call(crate::now(), &caller.to_json().to_string(), name, answer.is_ok(), started.elapsed().as_millis() as u64, error.as_deref());
		answer
	}

	async fn run(self: &Arc<Self>, name: &str, args: Value, caller: &Caller) -> Answer {
		let info = api::call(name).ok_or_else(|| ApiError::new("unknown-call", format!("there is no call named {name}")))?;
		// who is for attribution and sense, not a fence: the core itself may make any call
		if caller.kind != api::Who::Core && !info.who.contains(&caller.kind) {
			return Err(ApiError::refused(format!("{name} is not a call {} makes", who_in_words(caller))));
		}
		api::check_args(name, &args)?;
		// a sandboxed agent works only in its folders (3.23)
		crate::sandbox::check_call(self, name, &args, caller, info.changes)?;
		let handler = self.table_handler(name)?;
		handler(self.clone(), args, caller.clone()).await
	}

	fn table_handler(&self, name: &str) -> ApiResult<&Handler> {
		self.table.handlers.get(name).ok_or_else(|| ApiError::new("not-built", format!("{name} is in the schema but no code answers it yet")))
	}
}

fn who_in_words(caller: &Caller) -> &'static str {
	match caller.kind {
		api::Who::Person => "the person",
		api::Who::Agent => "an agent",
		api::Who::Card => "a card",
		api::Who::App => "an app",
		api::Who::File => "a file",
		api::Who::Core => "the core",
	}
}

// ---- reading arguments, once the schema has checked them

/// A text argument; empty when it was left out.
pub fn text<'a>(args: &'a Value, key: &str) -> &'a str {
	args.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// A text argument that may be left out.
pub fn maybe<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
	args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// A whole-number argument that may be left out.
pub fn count(args: &Value, key: &str) -> Option<usize> {
	args.get(key).and_then(Value::as_u64).map(|n| n as usize)
}

/// A number argument that may be left out.
pub fn number(args: &Value, key: &str) -> Option<f64> {
	args.get(key).and_then(Value::as_f64)
}
