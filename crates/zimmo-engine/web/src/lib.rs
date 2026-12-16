//! The engine's face in the page (spec C.1), and the worker that paints its tiles.
//!
//! One wasm module, loaded by the page and by its render worker.
//!
//! - `canvas`: one open canvas, without the browser: the document, input, the camera, hosts, text on
//!   demand, and what each frame draws. The page's `Engine` is this.
//! - `mirror`: the canvas's history (Loro) and the drawing's document kept in step with it.
//! - `camera`: the wheel, the pinch and the coast, with the rules' limits and feel.
//! - `hosts`: the table that places cards and apps, and the state of each.
//! - `words`: text on demand: lines, ranges, find, the reading copy.
//! - `screen`: the tiles and pictures the page holds, and how tiles are laid on the screen.
//! - `painter`: the worker's half: the same canvas, painted as tiles.
//! - `portals`: the tiles on Home, and where a portal's canvas lies on this one.
//! - `press`: the long press, timed for the editor.
//! - `scripts`: which font files a canvas's words call for beyond the ones the engine starts with.
//! - `wire`, `events`: the JSON that crosses between the two halves, and out to the page.
//! - `bind`, `select` (wasm only): the calls JavaScript makes, and which graphics API is opened.

pub mod camera;
pub mod canvas;
pub mod events;
pub mod fills;
pub mod hosts;
pub mod mirror;
pub mod painter;
pub mod portals;
pub mod press;
pub mod screen;
pub mod scripts;
pub mod wire;
pub mod words;

#[cfg(target_arch = "wasm32")]
mod bind;
#[cfg(target_arch = "wasm32")]
mod select;
