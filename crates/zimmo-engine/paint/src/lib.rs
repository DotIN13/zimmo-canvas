//! What the canvas looks like, without a graphics card: the draw list, the [`Backend`] interface
//! every graphics backend implements, the painter that writes draw lists (with what it draws of
//! hosts and of links, and the boxes a portal is drawn as), the overlay the editor asks for, and the
//! tile grid.

pub mod backend;
pub mod fixtures;
pub mod hosts;
pub mod links;
pub mod list;
pub mod look;
pub mod mesh;
pub mod outline;
pub mod outline_of;
pub mod overlay;
pub mod painter;
pub mod tiles;

pub use backend::{Backend, DeviceLimits, PICTURE_MAX, Recording, Target, TextureKind, flush_glyphs};
pub use list::{Affine, Align, Clip, Color, DrawList, GlyphQuad, Op, Paint, Shape};

#[cfg(test)]
mod tests;
