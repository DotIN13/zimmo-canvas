//! How Preview's marks are drawn into a PDF (spec D.13): each mark as an ordinary annotation with
//! its own picture, so every reader shows it, and form values written with NeedAppearances, so
//! each reader draws them its own way. Carried from ZimmoOS's Preview (`pdf.rs` there); pdf.rs
//! here turns D.13's marks into the shapes these functions take and calls them.

use crate::api::{ApiError, ApiResult};
use lopdf::{Dictionary, Document, IncrementalDocument, Object, ObjectId, Stream, StringFormat, dictionary};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

pub(crate) fn bad(e: impl std::fmt::Display) -> ApiError {
	ApiError::new("bad-pdf", format!("That PDF could not be read: {e}"))
}

/// Reading a mark's fields as the drawing below writes them.
trait Rec {
	fn s(&self, key: &str) -> &str;
	fn opt_s(&self, key: &str) -> Option<&str>;
	fn i(&self, key: &str) -> i64;
	fn list(&self, key: &str) -> Vec<Value>;
	fn b(&self, key: &str) -> bool;
	fn strings(&self, key: &str) -> Vec<String>;
}
impl Rec for Value {
	fn s(&self, key: &str) -> &str {
		self.get(key).and_then(Value::as_str).unwrap_or_default()
	}
	fn opt_s(&self, key: &str) -> Option<&str> {
		self.get(key).and_then(Value::as_str)
	}
	fn i(&self, key: &str) -> i64 {
		self.get(key).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))).unwrap_or(0)
	}
	fn list(&self, key: &str) -> Vec<Value> {
		self.get(key).and_then(Value::as_array).cloned().unwrap_or_default()
	}
	fn b(&self, key: &str) -> bool {
		self.get(key).and_then(Value::as_bool).unwrap_or(false)
	}
	fn strings(&self, key: &str) -> Vec<String> {
		self.list(key).iter().filter_map(|v| v.as_str().map(str::to_string)).collect()
	}
}

/// A page's annotations as they are in the PDF as it came.
pub(crate) fn annots_of(doc: &Document, page: ObjectId) -> Vec<Object> {
	let Ok(dict) = doc.get_dictionary(page) else { return vec![] };
	match dict.get(b"Annots") {
		Ok(Object::Array(list)) => list.clone(),
		Ok(Object::Reference(id)) => doc.get_object(*id).and_then(Object::as_array).cloned().unwrap_or_default(),
		_ => vec![],
	}
}

/// A page's own value for a key, or the one it inherits from the page tree.
pub(crate) fn inherited(doc: &Document, page: ObjectId, key: &[u8]) -> Option<Object> {
	let mut at = page;
	for _ in 0..32 {
		let dict = doc.get_dictionary(at).ok()?;
		if let Ok(value) = dict.get(key) {
			return doc.dereference(value).ok().map(|(_, o)| o.clone());
		}
		at = dict.get(b"Parent").and_then(Object::as_reference).ok()?;
	}
	None
}

// ── one mark, as an annotation ───────────────────────────────────────────────

fn num(v: f64) -> Object {
	Object::Real(v as f32)
}
fn nums(list: &[f64]) -> Object {
	Object::Array(list.iter().map(|v| num(*v)).collect())
}
/// A number as a content stream writes it: short, never in exponent form.
fn n(v: f64) -> String {
	let s = format!("{v:.2}");
	s.trim_end_matches('0').trim_end_matches('.').to_string()
}
fn floats(v: Option<&Value>) -> Vec<f64> {
	v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_f64).collect()).unwrap_or_default()
}
/// "#rrggbb" as three numbers from 0 to 1.
fn rgb(hex: Option<&str>) -> Option<[f64; 3]> {
	let hex = hex?.strip_prefix('#')?;
	if hex.len() < 6 {
		return None;
	}
	let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok().map(|v| v as f64 / 255.0);
	Some([part(0)?, part(2)?, part(4)?])
}
fn bounds(points: &[f64], pad: f64) -> [f64; 4] {
	let (mut x1, mut y1, mut x2, mut y2) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
	for xy in points.as_chunks::<2>().0 {
		x1 = x1.min(xy[0]);
		y1 = y1.min(xy[1]);
		x2 = x2.max(xy[0]);
		y2 = y2.max(xy[1]);
	}
	[x1 - pad, y1 - pad, x2 + pad, y2 + pad]
}
/// Text as a PDF text string: plain when it is ASCII, else UTF-16 with its mark.
fn text(s: &str) -> Object {
	if s.is_ascii() {
		return Object::String(s.as_bytes().to_vec(), StringFormat::Literal);
	}
	let mut bytes = vec![0xfe, 0xff];
	for unit in s.encode_utf16() {
		bytes.extend_from_slice(&unit.to_be_bytes());
	}
	Object::String(bytes, StringFormat::Hexadecimal)
}
/// A moment as a PDF date.
pub(crate) fn date(ms: i64) -> String {
	let secs = ms.div_euclid(1000);
	let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
	// days since 1970 to a calendar date (the civil-from-days rule)
	let z = days + 719_468;
	let era = z.div_euclid(146_097);
	let doe = z.rem_euclid(146_097);
	let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
	let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
	let mp = (5 * doy + 2) / 153;
	let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
	let y = yoe + era * 400 + i64::from(m <= 2);
	format!("D:{y:04}{m:02}{d:02}{:02}{:02}{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// What draws a mark: the stream's operators, and what it needs by name.
struct Look {
	ops: String,
	bbox: [f64; 4],
	/// drawn multiplied over the page, as a highlighter is
	multiply: bool,
	opacity: f64,
	font: Option<Dictionary>,
}

/// One mark as an annotation dictionary with its appearance, or None for a mark this cannot draw.
pub(crate) fn annotation(doc: &mut Document, page: ObjectId, id: &str, mark: &Value) -> Option<Dictionary> {
	let kind = mark.s("k");
	let color = rgb(mark.opt_s("c")).unwrap_or([1.0, 0.8, 0.0]);
	let width = mark.get("w").and_then(Value::as_f64).unwrap_or(1.5).clamp(0.25, 40.0);
	let opacity = mark.get("o").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.05, 1.0);
	let paint = format!("{} {} {}", n(color[0]), n(color[1]), n(color[2]));
	let mut dict = dictionary! { "Type" => "Annot", "F" => 4, "P" => page, "NM" => text(id), "C" => nums(&color) };
	if let Some(who) = mark.opt_s("as").or(mark.opt_s("by")) {
		dict.set("T", text(who));
	}
	if mark.i("at") > 0 {
		dict.set("M", Object::string_literal(date(mark.i("at"))));
	}
	if let Some(note) = mark.opt_s("note").filter(|t| !t.is_empty()) {
		dict.set("Contents", text(note));
	}
	if opacity < 1.0 {
		dict.set("CA", num(opacity));
	}

	let look = match kind {
		"highlight" | "underline" | "strike" => {
			let quads: Vec<Vec<f64>> = mark.list("q").iter().map(|q| floats(Some(q))).filter(|q| q.len() == 8).collect();
			if quads.is_empty() {
				return None;
			}
			let all: Vec<f64> = quads.iter().flatten().copied().collect();
			dict.set(
				"Subtype",
				match kind {
					"highlight" => "Highlight",
					"underline" => "Underline",
					_ => "StrikeOut",
				},
			);
			dict.set("QuadPoints", nums(&all));
			let mut ops = String::new();
			for q in &quads {
				// a quad is its top left, top right, bottom left, bottom right
				if kind == "highlight" {
					ops += &format!("{paint} rg {} {} m {} {} l {} {} l {} {} l h f\n", n(q[0]), n(q[1]), n(q[2]), n(q[3]), n(q[6]), n(q[7]), n(q[4]), n(q[5]));
				} else {
					let up = if kind == "underline" { 0.08 } else { 0.42 };
					let (ax, ay, bx, by) = (q[4] + (q[0] - q[4]) * up, q[5] + (q[1] - q[5]) * up, q[6] + (q[2] - q[6]) * up, q[7] + (q[3] - q[7]) * up);
					let tall = ((q[0] - q[4]).powi(2) + (q[1] - q[5]).powi(2)).sqrt();
					ops += &format!("{paint} RG {} w {} {} m {} {} l S\n", n((tall / 14.0).clamp(0.6, 2.0)), n(ax), n(ay), n(bx), n(by));
				}
			}
			Look { ops, bbox: bounds(&all, 1.0), multiply: kind == "highlight", opacity, font: None }
		}
		"ink" => {
			let paths: Vec<Vec<f64>> = mark.list("paths").iter().map(|p| floats(Some(p))).filter(|p| p.len() >= 2).collect();
			if paths.is_empty() {
				return None;
			}
			dict.set("Subtype", "Ink");
			dict.set("InkList", Object::Array(paths.iter().map(|p| nums(p)).collect()));
			dict.set("BS", dictionary! { "W" => num(width), "S" => "S" });
			let mut ops = format!("{paint} RG {} w 1 J 1 j\n", n(width));
			for p in &paths {
				ops += &format!("{} {} m ", n(p[0]), n(p[1]));
				if p.len() == 2 {
					// a dot: a line to itself, drawn by its round ends
					ops += &format!("{} {} l ", n(p[0]), n(p[1]));
				}
				for xy in p[2..].as_chunks::<2>().0 {
					ops += &format!("{} {} l ", n(xy[0]), n(xy[1]));
				}
				ops += "S\n";
			}
			let all: Vec<f64> = paths.iter().flatten().copied().collect();
			Look { ops, bbox: bounds(&all, width), multiply: mark.b("mul"), opacity, font: None }
		}
		"rect" | "ellipse" => {
			let r = floats(mark.get("r"));
			if r.len() != 4 {
				return None;
			}
			let (x1, y1, x2, y2) = (r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3]));
			dict.set("Subtype", if kind == "rect" { "Square" } else { "Circle" });
			dict.set("BS", dictionary! { "W" => num(width), "S" => "S" });
			let fill = rgb(mark.opt_s("fill"));
			if let Some(fill) = fill {
				dict.set("IC", nums(&fill));
			}
			let half = width / 2.0;
			let (ix1, iy1, ix2, iy2) = (x1 + half, y1 + half, (x2 - half).max(x1 + half), (y2 - half).max(y1 + half));
			let mut ops = format!("{paint} RG {} w\n", n(width));
			if let Some(f) = fill {
				ops += &format!("{} {} {} rg\n", n(f[0]), n(f[1]), n(f[2]));
			}
			if kind == "rect" {
				ops += &format!("{} {} {} {} re ", n(ix1), n(iy1), n(ix2 - ix1), n(iy2 - iy1));
			} else {
				// an ellipse as four curves
				let (cx, cy, rx, ry) = ((ix1 + ix2) / 2.0, (iy1 + iy2) / 2.0, (ix2 - ix1) / 2.0, (iy2 - iy1) / 2.0);
				let (kx, ky) = (rx * 0.552_284_75, ry * 0.552_284_75);
				ops += &format!("{} {} m ", n(cx + rx), n(cy));
				ops += &format!("{} {} {} {} {} {} c ", n(cx + rx), n(cy + ky), n(cx + kx), n(cy + ry), n(cx), n(cy + ry));
				ops += &format!("{} {} {} {} {} {} c ", n(cx - kx), n(cy + ry), n(cx - rx), n(cy + ky), n(cx - rx), n(cy));
				ops += &format!("{} {} {} {} {} {} c ", n(cx - rx), n(cy - ky), n(cx - kx), n(cy - ry), n(cx), n(cy - ry));
				ops += &format!("{} {} {} {} {} {} c h ", n(cx + kx), n(cy - ry), n(cx + rx), n(cy - ky), n(cx + rx), n(cy));
			}
			ops += if fill.is_some() { "B\n" } else { "S\n" };
			dict.set("Rect", nums(&[x1, y1, x2, y2]));
			Look { ops, bbox: [x1, y1, x2, y2], multiply: false, opacity, font: None }
		}
		"line" | "arrow" => {
			let l = floats(mark.get("l"));
			if l.len() != 4 {
				return None;
			}
			dict.set("Subtype", "Line");
			dict.set("L", nums(&l));
			dict.set("BS", dictionary! { "W" => num(width), "S" => "S" });
			let mut ops = format!("{paint} RG {} w 1 J 1 j\n{} {} m {} {} l S\n", n(width), n(l[0]), n(l[1]), n(l[2]), n(l[3]));
			let reach = (width * 4.0).max(8.0);
			if kind == "arrow" {
				dict.set("LE", vec![Object::Name(b"None".to_vec()), Object::Name(b"OpenArrow".to_vec())]);
				let back = (l[1] - l[3]).atan2(l[0] - l[2]);
				for side in [-0.45_f64, 0.45] {
					ops += &format!("{} {} m {} {} l S\n", n(l[2] + reach * (back + side).cos()), n(l[3] + reach * (back + side).sin()), n(l[2]), n(l[3]));
				}
			}
			Look { ops, bbox: bounds(&l, reach + width), multiply: false, opacity, font: None }
		}
		"text" => {
			let r = floats(mark.get("r"));
			if r.len() != 4 {
				return None;
			}
			let (x1, y1, x2, y2) = (r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3]));
			let size = mark.get("size").and_then(Value::as_f64).unwrap_or(12.0).clamp(4.0, 144.0);
			let words = mark.s("text");
			dict.set("Subtype", "FreeText");
			dict.set("Contents", text(words));
			dict.set("DA", Object::string_literal(format!("{paint} rg /Helv {} Tf", n(size))));
			dict.set("Rect", nums(&[x1, y1, x2, y2]));
			dict.remove(b"C"); // on text a colour here would be a filled background
			let given: Vec<String> = mark.strings("lines");
			let lines: Vec<&str> = if given.is_empty() { words.split('\n').collect() } else { given.iter().map(String::as_str).collect() };
			let Some((font, show)) = typeface(&lines.concat()) else {
				// letters no font named here can show: the reader draws the words from Contents
				dict.set("Rect", nums(&[x1, y1, x2, y2]));
				return Some(dict);
			};
			let mut ops = format!("BT {paint} rg /F {} Tf {} TL {} {} Td\n", n(size), n(size * 1.25), n(x1 + 2.0), n(y2 - 2.0 - size * 0.95));
			for (at, line) in lines.iter().enumerate() {
				if at > 0 {
					ops += "T* ";
				}
				ops += &format!("{} Tj\n", show(line));
			}
			ops += "ET\n";
			Look { ops, bbox: [x1, y1, x2, y2], multiply: false, opacity, font: Some(font) }
		}
		"note" => {
			let r = floats(mark.get("r"));
			if r.len() < 2 {
				return None;
			}
			let (x, y, s) = (r[0], r[1], 20.0);
			dict.set("Subtype", "Text");
			dict.set("Name", "Comment");
			dict.set("Rect", nums(&[x, y, x + s, y + s]));
			dict.set("F", 28); // shown at one size and upright, whatever the zoom or the page's turn
			// a small speech bubble with three lines in it
			let mut ops = format!("{paint} rg 0.25 G 0.6 w\n");
			ops += &format!(
				"{} {} m {} {} l {} {} l {} {} l {} {} l {} {} l {} {} l h B\n",
				n(x + 1.0),
				n(y + 6.0),
				n(x + 1.0),
				n(y + 19.0),
				n(x + 19.0),
				n(y + 19.0),
				n(x + 19.0),
				n(y + 6.0),
				n(x + 9.0),
				n(y + 6.0),
				n(x + 5.0),
				n(y + 1.0),
				n(x + 5.0),
				n(y + 6.0)
			);
			for row in [15.5, 12.5, 9.5] {
				ops += &format!("{} {} m {} {} l S\n", n(x + 4.0), n(y + row), n(x + 16.0), n(y + row));
			}
			Look { ops, bbox: [x, y, x + s, y + s], multiply: false, opacity, font: None }
		}
		_ => return None,
	};

	if !dict.has(b"Rect") {
		dict.set("Rect", nums(&look.bbox));
	}
	let mut resources = Dictionary::new();
	if look.multiply || look.opacity < 1.0 {
		let mut state = dictionary! { "Type" => "ExtGState", "CA" => num(look.opacity), "ca" => num(look.opacity) };
		if look.multiply {
			state.set("BM", "Multiply");
		}
		resources.set("ExtGState", dictionary! { "G" => state });
	}
	if let Some(font) = look.font {
		let font = doc.add_object(font);
		resources.set("Font", dictionary! { "F" => font });
	}
	let ops = if resources.has(b"ExtGState") { format!("/G gs\n{}", look.ops) } else { look.ops };
	let form = dictionary! { "Type" => "XObject", "Subtype" => "Form", "FormType" => 1, "BBox" => nums(&look.bbox), "Resources" => resources };
	let stream = doc.add_object(Stream::new(form, ops.into_bytes()));
	dict.set("AP", dictionary! { "N" => stream });
	Some(dict)
}

/// The typographic marks a standard PDF font has outside Latin-1, and their codes there.
const WIN: [(char, u8); 11] =
	[('€', 0x80), ('…', 0x85), ('‘', 0x91), ('’', 0x92), ('“', 0x93), ('”', 0x94), ('•', 0x95), ('–', 0x96), ('—', 0x97), ('™', 0x99), ('‚', 0x82)];

type Show = Box<dyn Fn(&str) -> String>;

/// A font every reader has for these words, and how a line is written in it: Helvetica for
/// Western text; for Chinese, Japanese and Korean, one of the fonts readers stand in for
/// themselves (named, not carried). None when the words need something else.
fn typeface(words: &str) -> Option<(Dictionary, Show)> {
	let western = |c: char| (c as u32) < 0x100 && !(0x80..0xa0).contains(&(c as u32)) || WIN.iter().any(|(w, _)| *w == c);
	if words.chars().all(|c| western(c) || c == '\t') {
		let font = dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" };
		let show: Show = Box::new(|line: &str| {
			let mut out = String::from("(");
			for c in line.chars() {
				let code = WIN.iter().find(|(w, _)| *w == c).map(|(_, b)| *b).unwrap_or(if c == '\t' { b' ' } else { c as u32 as u8 });
				match code {
					b'(' | b')' | b'\\' => out += &format!("\\{}", code as char),
					32..=126 => out.push(code as char),
					_ => out += &format!("\\{code:03o}"),
				}
			}
			out + ")"
		});
		return Some((font, show));
	}
	let has = |from: u32, to: u32| words.chars().any(|c| (from..=to).contains(&(c as u32)));
	let east = |c: char| {
		let u = c as u32;
		u < 0x80
			|| (0x2000..=0x206f).contains(&u)
			|| (0x3000..=0x30ff).contains(&u)
			|| (0x3400..=0x9fff).contains(&u)
			|| (0xac00..=0xd7af).contains(&u)
			|| (0xff00..=0xffef).contains(&u)
	};
	if !words.chars().all(east) {
		return None;
	}
	let (name, map, ordering, supplement) = if has(0x3040, 0x30ff) {
		("HeiseiKakuGo-W5", "UniJIS-UCS2-H", "Japan1", 2)
	} else if has(0xac00, 0xd7af) {
		("HYGoThic-Medium", "UniKS-UCS2-H", "Korea1", 1)
	} else {
		("STSong-Light", "UniGB-UCS2-H", "GB1", 2)
	};
	let descriptor = dictionary! { "Type" => "FontDescriptor", "FontName" => name, "Flags" => 6, "FontBBox" => vec![(-25).into(), (-254).into(), 1000.into(), 880.into()], "ItalicAngle" => 0, "Ascent" => 880, "Descent" => -120, "CapHeight" => 880, "StemV" => 93 };
	let inner = dictionary! { "Type" => "Font", "Subtype" => "CIDFontType0", "BaseFont" => name, "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal(ordering), "Supplement" => supplement }, "FontDescriptor" => descriptor, "DW" => 1000 };
	let font =
		dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => name, "Encoding" => map, "DescendantFonts" => vec![Object::Dictionary(inner)] };
	let show: Show = Box::new(|line: &str| format!("<{}>", line.encode_utf16().map(|u| format!("{u:04X}")).collect::<String>()));
	Some((font, show))
}

// ── form fields ──────────────────────────────────────────────────────────────

/// Writes the values of filled form fields: each field's value, the tick of each box, and a
/// word to the reader to draw the fields again from their values.
pub(crate) fn fill(inc: &mut IncrementalDocument, values: &Map<String, Value>) -> ApiResult<()> {
	/// One field to write: its object, whether it is a tick box, and the boxes that show it (each with the name it has when on).
	struct Field {
		name: String,
		id: ObjectId,
		ticks: bool,
		boxes: Vec<(ObjectId, Option<Vec<u8>>)>,
	}
	// first, what the PDF has: every field by its whole name ("form.person.name")
	let (form_id, form, catalog_id, fields) = {
		let prev = inc.get_prev_documents();
		let Ok(catalog) = prev.catalog() else { return Ok(()) };
		let Some((form_id, form)) =
			catalog.get(b"AcroForm").ok().and_then(|o| prev.dereference(o).ok()).and_then(|(id, o)| Some((id, o.as_dict().ok()?.clone())))
		else {
			return Ok(());
		};
		let refs = |dict: &Dictionary, key: &[u8]| -> Vec<ObjectId> {
			dict.get(key)
				.ok()
				.and_then(|o| prev.dereference(o).ok())
				.and_then(|(_, o)| o.as_array().ok())
				.map(|a| a.iter().filter_map(|o| o.as_reference().ok()).collect())
				.unwrap_or_default()
		};
		// the name a tick box has when it is on: the one key of its pictures that is not Off
		let on_of = |id: ObjectId| -> Option<Vec<u8>> {
			let pictures = prev.get_dictionary(id).ok()?.get(b"AP").ok().and_then(|o| prev.dereference(o).ok())?.1.as_dict().ok()?;
			let normal = pictures.get(b"N").ok().and_then(|o| prev.dereference(o).ok())?.1.as_dict().ok()?;
			normal.iter().map(|(k, _)| k.clone()).find(|k| k != b"Off")
		};
		let mut fields: Vec<Field> = vec![];
		let mut walk: Vec<(ObjectId, String)> = refs(&form, b"Fields").into_iter().map(|id| (id, String::new())).collect();
		let mut seen = BTreeSet::new();
		while let Some((id, parent)) = walk.pop() {
			if !seen.insert(id) {
				continue;
			}
			let Ok(dict) = prev.get_dictionary(id) else { continue };
			let part = dict.get(b"T").ok().and_then(|o| o.as_str().ok()).map(decode);
			let name = match (&part, parent.is_empty()) {
				(Some(part), true) => part.clone(),
				(Some(part), false) => format!("{parent}.{part}"),
				(None, _) => parent.clone(),
			};
			let kids = refs(dict, b"Kids");
			let named: Vec<ObjectId> = kids.iter().copied().filter(|k| prev.get_dictionary(*k).is_ok_and(|d| d.has(b"T"))).collect();
			if part.is_some() && named.is_empty() && values.contains_key(&name) {
				let ticks = inherited_field(prev, id, b"FT").and_then(|o| o.as_name().ok()) == Some(b"Btn".as_slice());
				let boxes = if kids.is_empty() { vec![id] } else { kids.clone() };
				fields.push(Field { name: name.clone(), id, ticks, boxes: boxes.into_iter().map(|b| (b, on_of(b))).collect() });
			}
			walk.extend(named.into_iter().map(|k| (k, name.clone())));
		}
		let catalog_id = prev.trailer.get(b"Root").and_then(Object::as_reference).map_err(bad)?;
		(form_id, form, catalog_id, fields)
	};
	if fields.is_empty() {
		return Ok(());
	}
	// then the update: each field's value, and each box's state
	let change = |inc: &mut IncrementalDocument, id: ObjectId, f: &dyn Fn(&mut Dictionary)| -> ApiResult<()> {
		inc.opt_clone_object_to_new_document(id).map_err(bad)?;
		f(inc.new_document.get_object_mut(id).and_then(Object::as_dict_mut).map_err(bad)?);
		Ok(())
	};
	for field in &fields {
		let value = &values[&field.name];
		if field.ticks {
			// a tick box or a set of them: the value is the name of the box that is on
			let want: Option<Vec<u8>> = match value {
				Value::Bool(true) => Some(field.boxes.iter().find_map(|(_, on)| on.clone()).unwrap_or(b"Yes".to_vec())),
				Value::String(s) if !s.is_empty() && s != "Off" => Some(s.as_bytes().to_vec()),
				_ => None,
			};
			let named = want.clone().unwrap_or(b"Off".to_vec());
			change(inc, field.id, &|d| d.set("V", Object::Name(named.clone())))?;
			for (id, on) in &field.boxes {
				let state = if want.is_some() && *on == want { want.clone().unwrap_or_default() } else { b"Off".to_vec() };
				change(inc, *id, &|d| d.set("AS", Object::Name(state.clone())))?;
			}
		} else {
			let words = match value {
				Value::String(s) => s.clone(),
				Value::Null => String::new(),
				other => other.to_string(),
			};
			change(inc, field.id, &|d| d.set("V", text(&words)))?;
			for (id, _) in &field.boxes {
				// the old picture of the field no longer shows its value: the reader draws a new one
				change(inc, *id, &|d| {
					d.remove(b"AP");
				})?;
			}
		}
	}
	let mut form = form;
	form.set("NeedAppearances", true);
	match form_id {
		Some(id) => inc.new_document.set_object(id, form),
		None => change(inc, catalog_id, &|d| d.set("AcroForm", form.clone()))?,
	}
	Ok(())
}

fn inherited_field<'a>(doc: &'a Document, field: ObjectId, key: &[u8]) -> Option<&'a Object> {
	let mut at = field;
	for _ in 0..32 {
		let dict = doc.get_dictionary(at).ok()?;
		if let Ok(value) = dict.get(key) {
			return doc.dereference(value).ok().map(|(_, o)| o);
		}
		at = dict.get(b"Parent").and_then(Object::as_reference).ok()?;
	}
	None
}

/// A PDF text string as text: UTF-16 when it carries the mark, else one byte a letter.
fn decode(bytes: &[u8]) -> String {
	if bytes.starts_with(&[0xfe, 0xff]) {
		let units: Vec<u16> = bytes[2..].as_chunks::<2>().0.iter().map(|p| u16::from_be_bytes([p[0], p[1]])).collect();
		return String::from_utf16_lossy(&units);
	}
	bytes.iter().map(|b| *b as char).collect()
}
