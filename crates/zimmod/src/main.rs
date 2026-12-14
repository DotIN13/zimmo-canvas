//! zimmod: the program that starts the ZimmoCanvas core on a deck.
//!
//! ```text
//! zimmod --deck <folder> [--port 4747] [--install <folder>] [--person <name>] [--open] [--no-narrator] [--origin <address>]
//! ```

// the core holds Loro documents, whose types are deep: see zimmo-core's own note
#![recursion_limit = "512"]

use std::path::PathBuf;
use std::process::ExitCode;
use zimmo_core::{Core, Options, http};

const USAGE: &str = "zimmod --deck <folder> [--port 4747] [--install <folder>] [--person <name>] [--open] [--no-narrator] [--origin <address>]

  --deck      the deck's folder; made when it is not there (default: ~/ZimmoCanvas)
  --port      the port to listen on, on this machine only (default: 4747)
  --install   where the built page (shell/) and the agent sidecar (src/sidecar) are
              (default: the ZIMMO_INSTALL variable, else the folder zimmod is run from)
  --person    the name changes made in the page are kept under (default: the signed-in user)
  --open      open the page in the browser once the core listens
  --no-narrator   keep the narrator asleep: no model is asked to tell agents' progress
  --origin    another address the page is opened at, such as this machine's name on a private
              network (https://mac.example.ts.net:8476); may be given more than once. There is
              no sign-in: whoever can open that address is the person";

fn options() -> Result<(Options, bool), String> {
	// the person's own folder: HOME on macOS and Linux, USERPROFILE on Windows
	let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
	let mut options = Options {
		deck: home.join("ZimmoCanvas"),
		install: std::env::var_os("ZIMMO_INSTALL").map(PathBuf::from).or_else(|| std::env::current_dir().ok()).unwrap_or_default(),
		port: 4747,
		person: std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "you".to_string()),
		sidecar: None,
		narrate: true,
		origins: vec![],
	};
	let mut open = false;
	let mut args = std::env::args().skip(1);
	while let Some(arg) = args.next() {
		let mut value = |name: &str| args.next().ok_or_else(|| format!("{name} needs a value"));
		match arg.as_str() {
			"--deck" => options.deck = PathBuf::from(value("--deck")?),
			"--install" => options.install = PathBuf::from(value("--install")?),
			"--port" => options.port = value("--port")?.parse().map_err(|_| "--port is a number from 0 to 65535".to_string())?,
			"--person" => options.person = value("--person")?,
			"--open" => open = true,
			"--no-narrator" => options.narrate = false,
			"--origin" => options.origins.push(value("--origin")?.trim_end_matches('/').to_string()),
			"--help" | "-h" => return Err(String::new()),
			other => return Err(format!("{other} is not an option of zimmod")),
		}
	}
	Ok((options, open))
}

#[tokio::main]
async fn main() -> ExitCode {
	let (options, open) = match options() {
		Ok(parsed) => parsed,
		Err(why) => {
			if !why.is_empty() {
				eprintln!("zimmod: {why}\n");
			}
			eprintln!("{USAGE}");
			return if why.is_empty() { ExitCode::SUCCESS } else { ExitCode::from(2) };
		}
	};
	let core = match Core::open(options) {
		Ok(core) => core,
		Err(error) => {
			eprintln!("zimmod: the deck could not be opened: {}", error.message);
			return ExitCode::FAILURE;
		}
	};
	core.start();
	// Control-C and a plain kill both end the core the same way: what waits is written out first
	let stop = async {
		#[cfg(unix)]
		{
			let mut ended = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
			tokio::select! {
				_ = tokio::signal::ctrl_c() => {}
				_ = async { match ended.as_mut() { Some(signal) => { signal.recv().await; } None => std::future::pending().await } } => {}
			}
		}
		#[cfg(not(unix))]
		let _ = tokio::signal::ctrl_c().await;
	};
	let serving = tokio::spawn(http::serve(core.clone(), stop));
	// the port is known once the core listens
	tokio::time::sleep(std::time::Duration::from_millis(150)).await;
	if !serving.is_finished() {
		let address = format!("http://127.0.0.1:{}", core.port());
		println!("ZimmoCanvas is at {address}\nThe deck is {}", core.deck.root.display());
		if open {
			// the system's own way to open an address: open on macOS, start on Windows, xdg-open elsewhere
			let opened = if cfg!(target_os = "macos") {
				std::process::Command::new("open").arg(&address).spawn()
			} else if cfg!(windows) {
				std::process::Command::new("cmd").args(["/C", "start", "", &address]).spawn()
			} else {
				std::process::Command::new("xdg-open").arg(&address).spawn()
			};
			if opened.is_err() {
				println!("Open {address} in a browser");
			}
		}
	}
	let ended = serving.await;
	core.stop().await;
	match ended {
		Ok(Ok(())) => ExitCode::SUCCESS,
		Ok(Err(error)) => {
			eprintln!("zimmod: could not listen on port {}: {error}", core.options.port);
			ExitCode::FAILURE
		}
		Err(_) => ExitCode::FAILURE,
	}
}
