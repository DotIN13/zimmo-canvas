//! The program that runs Zimmo Cloud for ZimmoCanvas.
//!
//! ```text
//! zimmo-cloud --data <folder> [--port 4780] [--listen 127.0.0.1] [--address https://cloud.example]
//!             [--viewer <folder>] [--backup <folder>]
//! zimmo-cloud check --data <folder>              reads all of a folder and says whether it is whole
//! zimmo-cloud restored --data <folder>           after a backup was put in place: every deck starts a new life
//! zimmo-cloud reports --data <folder>            what people reported of shared canvases
//! zimmo-cloud takedown --data <folder> <share>   takes a shared canvas down (putback puts it back)
//! ```
//!
//! It keeps everything under one folder and speaks plain HTTP: in front of it stands whatever
//! ends TLS. `--address` is how people and machines reach it from outside, for the links it
//! writes and the cookie it sets: the one address everything is answered at, a person's own deck
//! and the canvases shared with them alike. `--viewer` is the folder the viewer was built into
//! (`npm run build:viewer`): the page that draws and edits a deck in a browser, and opens a
//! shared canvas; without it a deck is shown as a list and a share as words and pictures.
//! `--backup` is a folder it keeps a second copy of everything in, brought level every quarter
//! of an hour.

use std::path::PathBuf;

fn stop(words: &str, code: i32) -> ! {
	eprintln!("zimmo-cloud: {words}");
	std::process::exit(code)
}

#[tokio::main]
async fn main() {
	let mut args = std::env::args().skip(1).peekable();
	let doing = args.next_if(|first| !first.starts_with("--"));
	let (mut data, mut port, mut listen, mut address, mut backup, mut named, mut viewer) =
		(None::<PathBuf>, 4780u16, "127.0.0.1".to_string(), None::<String>, None::<PathBuf>, None::<String>, None::<PathBuf>);
	while let Some(arg) = args.next() {
		let mut value = || args.next().unwrap_or_default();
		match arg.as_str() {
			"--data" => data = Some(PathBuf::from(value())),
			"--port" => port = value().parse().unwrap_or(port),
			"--listen" => listen = value(),
			"--address" => address = Some(value()),
			"--backup" => backup = Some(PathBuf::from(value())),
			"--viewer" => viewer = Some(PathBuf::from(value())),
			other if !other.starts_with("--") && named.is_none() => named = Some(other.to_string()),
			other => stop(&format!("{other} is not something it takes. It takes --data, --port, --listen, --address, --viewer and --backup"), 2),
		}
	}
	let Some(data) = data else { stop("say where it keeps everything, with --data <folder>", 2) };
	match doing.as_deref() {
		None => {}
		Some("check") => {
			let found = zimmo_cloud::keep::check(&data);
			println!(
				"{} accounts, {} decks holding {} changes in {} histories, {} files, {} shares",
				found.accounts, found.decks, found.changes, found.histories, found.blobs, found.shares
			);
			for wrong in &found.wrong {
				println!("WRONG: {wrong}");
			}
			std::process::exit(if found.wrong.is_empty() { 0 } else { 1 });
		}
		Some("restored") => match zimmo_cloud::keep::restored(&data) {
			Ok(decks) => return println!("{decks} decks start a new life: each machine sends what it holds when it next joins"),
			Err(e) => stop(&format!("{e}"), 1),
		},
		Some("reports") => {
			for report in zimmo_cloud::shares::Shares::new(data).reports() {
				println!("{}", report);
			}
			return;
		}
		Some(which @ ("takedown" | "putback")) => {
			let Some(share) = named else { stop("say which share, by its id", 2) };
			match zimmo_cloud::shares::Shares::new(data).take_down(&share, which == "takedown") {
				Ok(()) => return println!("{share} is {}", if which == "takedown" { "down: nobody is shown it" } else { "back" }),
				Err(_) => stop("there is no such share", 1),
			}
		}
		Some(other) => stop(&format!("{other} is not something it does. It does check, restored, reports, takedown and putback"), 2),
	}
	let address = address.unwrap_or_else(|| format!("http://{listen}:{port}"));
	if let Some(folder) = &viewer
		&& !folder.join("index.html").is_file()
	{
		stop(&format!("{} holds no viewer: build it with npm run build:viewer", folder.display()), 2);
	}
	let opened = zimmo_cloud::Opened { address: address.clone(), backup, viewer, rounds: None };
	let cloud = match zimmo_cloud::Cloud::open_as(&data, opened) {
		Ok(cloud) => cloud,
		Err(e) => stop(&e, 1),
	};
	let listener = match tokio::net::TcpListener::bind((listen.as_str(), port)).await {
		Ok(listener) => listener,
		Err(e) => stop(&format!("{listen}:{port} could not be listened on: {e}"), 1),
	};
	println!("zimmo-cloud: keeping {} and answering at {address}", data.display());
	let stop_when = async {
		let _ = tokio::signal::ctrl_c().await;
	};
	if let Err(e) = zimmo_cloud::serve(cloud, listener, stop_when).await {
		stop(&format!("{e}"), 1);
	}
}
