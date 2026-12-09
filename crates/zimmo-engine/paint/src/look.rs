//! The colours the engine draws its own things in: a host's paper and line, a chip, an arrow, a
//! text with no fill of its own, the editor's accent. They are the shell's tokens
//! (`src/look/tokens.css`), light and dark, so what the engine draws sits with what the page does.

use engine_scene::values::parse_color;

pub type Rgba = [f32; 4];

/// One scheme's colours, straight (not premultiplied) red, green, blue and alpha, 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look {
	/// The canvas's own ground, behind everything.
	pub desk: Rgba,
	/// What a card, a chip or a handle is filled with.
	pub paper: Rgba,
	pub ink: Rgba,
	pub muted: Rgba,
	/// The one-pixel line round a host or a chip.
	pub edge: Rgba,
	pub accent: Rgba,
	/// A pen note's paper and the words on it.
	pub note: Rgba,
	pub note_ink: Rgba,
	/// A broken link, a guide.
	pub red: Rgba,
}

impl Look {
	pub fn of(dark: bool) -> Look {
		let hex = |light: &str, dark_one: &str| parse_color(if dark { dark_one } else { light }).unwrap_or([0.5, 0.5, 0.5, 1.0]);
		Look {
			desk: hex("#f3f4f6", "#15161a"),
			paper: hex("#ffffff", "#222329"),
			ink: hex("#16181d", "#ececf0"),
			muted: hex("#666c76", "#a0a4ad"),
			edge: hex("#e2e4e9", "#383a42"),
			accent: hex("#2563eb", "#6d9bff"),
			note: hex("#fff2a6", "#6b5d17"),
			note_ink: hex("#3d3606", "#fff6c9"),
			red: hex("#e5484d", "#ff6b70"),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn each_scheme_has_its_own_colours() {
		let (light, dark) = (Look::of(false), Look::of(true));
		assert_eq!(light.paper, [1.0, 1.0, 1.0, 1.0]);
		assert!(dark.paper[0] < 0.2 && dark.ink[0] > 0.9);
		assert_ne!(light.accent, dark.accent);
	}
}
