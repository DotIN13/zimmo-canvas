//! A picture without what its file says about where and how it was taken (spec B.10): the
//! camera's notes (EXIF), the editor's (XMP, IPTC), comments and times. The picture itself is
//! not decoded or written again, so it loses nothing: only the parts of the file that hold such
//! notes are left out.

/// The picture's bytes without its notes. A file that is not a JPEG, a PNG or a WebP, or is not
/// laid out as one should be, is given back as it is.
pub fn plain(bytes: &[u8]) -> Vec<u8> {
	if bytes.starts_with(&[0xFF, 0xD8]) {
		return jpeg(bytes).unwrap_or_else(|| bytes.to_vec());
	}
	if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
		return png(bytes).unwrap_or_else(|| bytes.to_vec());
	}
	if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
		return webp(bytes).unwrap_or_else(|| bytes.to_vec());
	}
	bytes.to_vec()
}

/// A JPEG is a row of segments, each a marker and a length. The ones that hold notes are APP1
/// (EXIF and XMP), APP3 to APP15 except Adobe's APP14, which says how the colours are kept, and
/// comments. APP0 (JFIF) and APP2 (the colour profile) stay.
fn jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
	let mut out = vec![0xFF, 0xD8];
	let mut at = 2;
	loop {
		if *bytes.get(at)? != 0xFF {
			return None;
		}
		let marker = *bytes.get(at + 1)?;
		// the picture's own data starts here and runs to the end: copied whole
		if marker == 0xDA {
			out.extend_from_slice(&bytes[at..]);
			return Some(out);
		}
		// markers that stand alone
		if marker == 0xFF || (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
			out.extend_from_slice(&bytes[at..at + 2]);
			at += 2;
			continue;
		}
		let length = u16::from_be_bytes([*bytes.get(at + 2)?, *bytes.get(at + 3)?]) as usize;
		if length < 2 {
			return None;
		}
		let end = at + 2 + length;
		let segment = bytes.get(at..end)?;
		let notes = marker == 0xE1 || marker == 0xFE || ((0xE3..=0xEF).contains(&marker) && marker != 0xEE);
		if !notes {
			out.extend_from_slice(segment);
		}
		at = end;
	}
}

/// A PNG is a row of chunks. The ones that hold notes are text of every kind, EXIF and the
/// time it was last changed.
fn png(bytes: &[u8]) -> Option<Vec<u8>> {
	let mut out = bytes[..8].to_vec();
	let mut at = 8;
	while at < bytes.len() {
		let length = u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
		let end = at.checked_add(12)?.checked_add(length)?;
		let chunk = bytes.get(at..end)?;
		let kind = &chunk[4..8];
		if !matches!(kind, b"tEXt" | b"zTXt" | b"iTXt" | b"eXIf" | b"tIME") {
			out.extend_from_slice(chunk);
		}
		at = end;
		if kind == b"IEND" {
			break;
		}
	}
	Some(out)
}

/// A WebP is a RIFF file of chunks. The ones that hold notes are EXIF and XMP; the header
/// chunk says whether there are any, and the file says how long it is, so both are set right.
fn webp(bytes: &[u8]) -> Option<Vec<u8>> {
	let mut chunks: Vec<u8> = vec![];
	let mut at = 12;
	while at + 8 <= bytes.len() {
		let kind: [u8; 4] = bytes[at..at + 4].try_into().ok()?;
		let length = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().ok()?) as usize;
		let end = at.checked_add(8)?.checked_add(length + (length & 1))?;
		let chunk = bytes.get(at..end.min(bytes.len()))?;
		if &kind != b"EXIF" && &kind != b"XMP " {
			let from = chunks.len();
			chunks.extend_from_slice(chunk);
			// bits 3 and 2 of the header's flags say an EXIF and an XMP chunk follow
			if &kind == b"VP8X" && chunk.len() > 8 {
				chunks[from + 8] &= !0b0000_1100;
			}
		}
		at = end;
	}
	let mut out = b"RIFF".to_vec();
	out.extend_from_slice(&((chunks.len() + 4) as u32).to_le_bytes());
	out.extend_from_slice(b"WEBP");
	out.extend_from_slice(&chunks);
	Some(out)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
		let mut out = vec![0xFF, marker];
		out.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
		out.extend_from_slice(body);
		out
	}

	fn chunk(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
		let mut out = (body.len() as u32).to_be_bytes().to_vec();
		out.extend_from_slice(kind);
		out.extend_from_slice(body);
		out.extend_from_slice(&[0, 0, 0, 0]);
		out
	}

	#[test]
	fn a_jpeg_loses_where_it_was_taken_and_keeps_its_picture() {
		let mut file = vec![0xFF, 0xD8];
		file.extend(segment(0xE0, b"JFIF\0"));
		file.extend(segment(0xE1, b"Exif\0\0GPS 52.37N 4.89E"));
		file.extend(segment(0xE2, b"ICC_PROFILE\0"));
		file.extend(segment(0xFE, b"taken at home"));
		file.extend(segment(0xDB, &[1, 2, 3]));
		file.extend([0xFF, 0xDA, 0, 2, 9, 9, 9, 0xFF, 0xD9]);
		let out = plain(&file);
		let text = String::from_utf8_lossy(&out);
		assert!(!text.contains("GPS") && !text.contains("taken at home"));
		assert!(text.contains("JFIF") && text.contains("ICC_PROFILE"));
		assert!(out.ends_with(&[0xFF, 0xDA, 0, 2, 9, 9, 9, 0xFF, 0xD9]), "the picture's own data is untouched");
		// one that is not laid out as a JPEG should be is left as it is
		assert_eq!(plain(&[0xFF, 0xD8, 0x00, 0x01]), [0xFF, 0xD8, 0x00, 0x01]);
	}

	#[test]
	fn a_png_loses_its_text_and_a_webp_its_exif() {
		let mut file = b"\x89PNG\r\n\x1a\n".to_vec();
		file.extend(chunk(b"IHDR", &[0; 13]));
		file.extend(chunk(b"tEXt", b"Author\0Ada"));
		file.extend(chunk(b"eXIf", b"GPS"));
		file.extend(chunk(b"IDAT", &[7, 7]));
		file.extend(chunk(b"IEND", &[]));
		let out = plain(&file);
		let text = String::from_utf8_lossy(&out);
		assert!(!text.contains("Ada") && !text.contains("GPS") && text.contains("IDAT") && text.contains("IEND"));

		let riff = |kind: &[u8; 4], body: &[u8]| {
			let mut out = kind.to_vec();
			out.extend_from_slice(&(body.len() as u32).to_le_bytes());
			out.extend_from_slice(body);
			if body.len() % 2 == 1 {
				out.push(0);
			}
			out
		};
		let mut chunks = riff(b"VP8X", &[0b0000_1100, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
		chunks.extend(riff(b"VP8 ", &[1, 2, 3]));
		chunks.extend(riff(b"EXIF", b"GPS 52.37N"));
		let mut file = b"RIFF".to_vec();
		file.extend(((chunks.len() + 4) as u32).to_le_bytes());
		file.extend(b"WEBP");
		file.extend(chunks);
		let out = plain(&file);
		assert!(!String::from_utf8_lossy(&out).contains("GPS"));
		assert_eq!(u32::from_le_bytes(out[4..8].try_into().unwrap()) as usize, out.len() - 8, "the file says its own length");
		assert_eq!(out[20] & 0b0000_1100, 0, "and no longer says it holds EXIF");
		assert_eq!(plain(b"GIF89a..."), b"GIF89a...");
	}
}
