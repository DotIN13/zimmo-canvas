//! The templates a task's picture may start from (spec E.4): free HTML the narrator fills in, as a
//! Decks progress card starts from its template. Their `t-…` classes are styled by the page that
//! shows the picture (the Progress app), so each stays short and every report reads as one family;
//! the words and addresses in them are examples, to be replaced.

use crate::Core;
use crate::api::Caller;
use crate::calls::{Answer, Table};
use serde_json::{Value, json};
use std::sync::Arc;

pub fn bind(table: &mut Table) {
	table.now("progress.templates", list);
}

/// The most an HTML picture may hold, in bytes.
pub const MOST: usize = 24_000;

/// Name, what it is for, and its HTML.
pub const TEMPLATES: &[(&str, &str, &str)] = &[
	(
		"numbers",
		"Two to four large figures, each with what it counts; the one that matters in the accent (t-key), an earlier one faint (t-was).",
		r##"<div class="t-numbers">
  <div class="t-num t-key"><b>20 of 20</b><span>runs pass now</span></div>
  <div class="t-num t-was"><b>17 of 20</b><span>before the fix</span></div>
</div>"##,
	),
	(
		"compare",
		"A before and an after, side by side, each with a caption saying what changed.",
		r##"<div class="t-compare">
  <figure><img src="#asset/project/before.png" alt=""><figcaption>Before: the title wraps</figcaption></figure>
  <figure class="t-after"><img src="#asset/project/after.png" alt=""><figcaption>After: one line</figcaption></figure>
</div>"##,
	),
	(
		"shot",
		"One screenshot or canvas item (an #item/ or #card/ address shows it as it is now), with what to see in it.",
		r##"<figure class="t-shot">
  <img src="#item/canvas/item-id" alt="">
  <figcaption><b>What to see</b> the three plans now share one price row</figcaption>
</figure>"##,
	),
	(
		"checklist",
		"What was checked, each held (t-held), failed (t-failed) or not looked at yet (t-open).",
		r##"<ul class="t-checklist">
  <li class="t-held">Slides 1 to 7 previewed</li>
  <li class="t-failed">Slide 9 overflows</li>
  <li class="t-open">Slides 10 to 18 not seen yet</li>
</ul>"##,
	),
	(
		"timeline",
		"What happened in order, each with its time.",
		r##"<ol class="t-timeline">
  <li><time>10:02</time><span>Read the lesson plan</span></li>
  <li><time>10:20</time><span>Built 18 slides</span></li>
  <li class="t-now"><time>10:41</time><span>Redrawing in a cartoon style</span></li>
</ol>"##,
	),
	(
		"table",
		"A few rows to compare, the chosen one marked (t-pick); numbers right-aligned (t-n).",
		r##"<table class="t-table">
  <thead><tr><th>Prompt</th><th class="t-n">Runs</th><th class="t-n">Features hit</th></tr></thead>
  <tbody>
    <tr><td>Name only</td><td class="t-n">6</td><td class="t-n">61%</td></tr>
    <tr class="t-pick"><td>Name and spec</td><td class="t-n">6</td><td class="t-n">84%</td></tr>
  </tbody>
</table>"##,
	),
	(
		"diagram",
		"Boxes and arrows in SVG: t-box (t-key for the one that matters), t-label inside, t-arrow lines with t-head points.",
		r##"<svg class="t-diagram" viewBox="0 0 360 80" role="img" aria-label="Name, then spec, then build">
  <rect class="t-box" x="2" y="20" width="96" height="40" rx="8"/><text class="t-label" x="50" y="45">Name</text>
  <path class="t-arrow" d="M98 40 H128"/><path class="t-head" d="M130 40 l-7 -4 v8 z"/>
  <rect class="t-box" x="132" y="20" width="96" height="40" rx="8"/><text class="t-label" x="180" y="45">Spec</text>
  <path class="t-arrow" d="M228 40 H258"/><path class="t-head" d="M260 40 l-7 -4 v8 z"/>
  <rect class="t-box t-key" x="262" y="20" width="96" height="40" rx="8"/><text class="t-label" x="310" y="45">Build</text>
</svg>"##,
	),
	(
		"brief",
		"The words that were asked, quoted, with who and when.",
		r##"<blockquote class="t-brief">
  <p>More cartoon, more pictures, text with images, less monotone</p>
  <cite>You, 10:02</cite>
</blockquote>"##,
	),
];

fn list(_: &Arc<Core>, _: &Value, _: &Caller) -> Answer {
	Ok(Value::Array(TEMPLATES.iter().map(|(name, used, html)| json!({ "name": name, "use": used, "html": html })).collect()))
}

#[cfg(test)]
mod tests {
	use super::{MOST, TEMPLATES};
	use crate::agents::progress::{PICTURE_WORDS, words_in};

	#[test]
	fn every_template_is_named_once_short_and_free_of_scripts() {
		let mut names: Vec<&str> = TEMPLATES.iter().map(|(name, _, _)| *name).collect();
		names.sort_unstable();
		names.dedup();
		assert_eq!(names.len(), TEMPLATES.len());
		for (name, _, html) in TEMPLATES {
			assert!(html.len() < MOST / 8, "{name} is short");
			assert!(words_in(html) <= PICTURE_WORDS, "{name} is within the words a picture may hold");
			assert!(!html.contains("<script") && !html.split_whitespace().any(|word| word.starts_with("on") && word.contains('=')), "{name} runs nothing");
			assert!(html.contains("class=\"t-"), "{name} uses the page's classes");
		}
	}
}
