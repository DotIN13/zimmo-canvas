//! Which graphics API the engine draws with in this browser: WebGPU where it has an adapter, else
//! WebGL 2, else an error the page shows.
//!
//! The order matters for more than taste: a canvas that has once had a `webgpu` context can never
//! have a `webgl2` one, so WebGPU's adapter is asked for before any canvas is touched, and a canvas
//! gets a WebGPU context only when there is an adapter to go with it. WebGPU present but with no
//! adapter (a blocklisted card, WebGPU turned off) falls back to WebGL 2 as if it were not there.
//!
//! Only the build with the `webgl` feature (`pkg-gl/`) has WebGL 2; the other (`pkg/`) is WebGPU
//! only, and the page chooses which to load before it loads either (`engine.ts`).
//!
//! The page draws on two canvases, the drawing under its cards and the overlays over them. One
//! WebGPU device draws on both. A WebGL 2 device is its canvas's context and draws on no other, so
//! there the overlays get a device of their own.

use engine_gpu::Gpu;
use engine_gpu::targets::Canvas;
#[cfg(feature = "webgl")]
use engine_gpu::targets::webgl;
use engine_gpu::targets::webgpu;
use engine_render::limits;

/// A graphics API the page asks for by name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Api {
	WebGpu,
	WebGl2,
}

impl Api {
	/// `"webgpu"` or `"webgl2"`; anything else is an error.
	pub fn parse(name: &str) -> Result<Api, String> {
		match name {
			"webgpu" => Ok(Api::WebGpu),
			"webgl2" => Ok(Api::WebGl2),
			other => Err(format!("There is no graphics API called {other:?}: \"webgpu\" or \"webgl2\"")),
		}
	}
}

/// `navigator.deviceMemory`, in GiB, where the browser gives it (Chromium does; Safari and Firefox
/// do not), on the page or in a worker.
fn device_memory() -> Option<f64> {
	let navigator = js_sys::Reflect::get(&js_sys::global(), &"navigator".into()).ok()?;
	js_sys::Reflect::get(&navigator, &"deviceMemory".into()).ok()?.as_f64()
}

/// The page's two canvases, each `width` by `height` pixels: the device that draws the drawing
/// (and, on WebGPU, the overlays as its second surface), and on WebGL 2 the overlays' own device.
/// `prefer` is tried first, then the other; a device short of memory draws with one sample a pixel.
pub async fn open_page(
	drawing: Canvas,
	overlays: Canvas,
	width: u32,
	height: u32,
	prefer: Option<Api>,
	short_of_memory: Option<bool>,
) -> Result<(Gpu, Option<Gpu>), String> {
	let short = short_of_memory.unwrap_or_else(|| limits::short_of_memory(device_memory()));
	let mut why = Vec::new();
	for api in order(prefer) {
		let opened = match api {
			// No canvas context is made unless there is an adapter for it.
			Api::WebGpu => match webgpu::adapter().await {
				Ok(found) => {
					webgpu::open_all(found, vec![drawing.target(), overlays.target()], width, height, limits::samples(None, short)).await.map(|gpu| (gpu, None))
				}
				Err(e) => Err(e),
			},
			#[cfg(feature = "webgl")]
			Api::WebGl2 => match webgl::open(drawing.clone(), width, height, short).await {
				Ok(gpu) => webgl::open(overlays.clone(), width, height, short).await.map(|over| (gpu, Some(over))),
				Err(e) => Err(e),
			},
			#[cfg(not(feature = "webgl"))]
			Api::WebGl2 => Err("this build of the engine draws with WebGPU only".to_string()),
		};
		match opened {
			Ok(devices) => return Ok(devices),
			Err(e) => why.push(e),
		}
	}
	Err(nothing(why))
}

/// The worker's one canvas. It passes the page's API as `prefer`, so both draw alike.
pub async fn open(canvas: Canvas, width: u32, height: u32, prefer: Option<Api>, short_of_memory: Option<bool>) -> Result<Gpu, String> {
	let short = short_of_memory.unwrap_or_else(|| limits::short_of_memory(device_memory()));
	let mut why = Vec::new();
	for api in order(prefer) {
		let opened = match api {
			Api::WebGpu => match webgpu::adapter().await {
				Ok(found) => webgpu::open(found, canvas.target(), width, height, limits::samples(None, short)).await,
				Err(e) => Err(e),
			},
			#[cfg(feature = "webgl")]
			Api::WebGl2 => webgl::open(canvas.clone(), width, height, short).await,
			#[cfg(not(feature = "webgl"))]
			Api::WebGl2 => Err("this build of the engine draws with WebGPU only".to_string()),
		};
		match opened {
			Ok(gpu) => return Ok(gpu),
			Err(e) => why.push(e),
		}
	}
	Err(nothing(why))
}

fn order(prefer: Option<Api>) -> [Api; 2] {
	match prefer {
		Some(Api::WebGl2) => [Api::WebGl2, Api::WebGpu],
		_ => [Api::WebGpu, Api::WebGl2],
	}
}

fn nothing(why: Vec<String>) -> String {
	format!("This browser cannot draw the canvas: it needs WebGPU or WebGL 2 ({})", why.join("; "))
}
