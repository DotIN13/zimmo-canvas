use crate::testing::{call, core_with};
use serde_json::json;

/// A stand-in sidecar: as `login`, it shows a sign-in page, then takes a code; one starting with
/// "good" signs in as Ada, any other is refused as Claude refuses it.
const STAND_IN: &str = r#"
case "$1" in
	login)
		printf '{"type":"link","url":"https://claude.ai/oauth/authorize?code=true"}\n'
		while IFS= read -r line; do
			case "$line" in
				*'"code":"good'*) printf '{"type":"done","email":"ada@example.com","plan":"max","kind":"subscription"}\n'; exit 0 ;;
				*) printf '{"type":"failed","message":"Invalid authorization code"}\n'; exit 0 ;;
			esac
		done ;;
esac
"#;

fn with_stand_in() -> crate::testing::Scratch {
	core_with(Some(vec!["sh".into(), "-c".into(), STAND_IN.into(), "stand-in".into()]))
}

#[tokio::test]
async fn a_sign_in_shows_its_page_takes_the_code_and_keeps_the_account() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	let started = call(core, "account.signin", json!({ "action": "start", "method": "subscription" })).await;
	assert_eq!((&started["phase"], &started["url"]), (&json!("link"), &json!("https://claude.ai/oauth/authorize?code=true")));
	assert_eq!(call(core, "account.signin", json!({ "action": "status" })).await["phase"], "link");
	let done = call(core, "account.signin", json!({ "action": "code", "code": "good-123" })).await;
	let account = &done["account"];
	assert_eq!(
		(&account["title"], &account["kind"], &account["method"], &account["plan"]),
		(&json!("ada@example.com"), &json!("login"), &json!("subscription"), &json!("max"))
	);
	let id = account["id"].as_str().expect("an id").to_string();
	let folder = account["folder"].as_str().expect("a folder").to_string();
	assert!(std::path::Path::new(&folder).is_dir() && folder.contains("/logins/"));
	// an agent paid by it runs in its folder
	let env = super::accounts::env(core, Some(&id));
	assert!(env.contains(&("CLAUDE_CONFIG_DIR".to_string(), folder.clone())));
	assert_eq!(call(core, "account.signin", json!({ "action": "status" })).await["phase"], "none");
	// signing in again as the same person takes its place: the same id, a new folder, the old one gone
	call(core, "account.signin", json!({ "action": "start", "method": "subscription" })).await;
	let again = call(core, "account.signin", json!({ "action": "code", "code": "good-456" })).await;
	assert_eq!((&again["account"]["id"], &again["account"]["replaced"]), (&json!(id), &json!(true)));
	assert!(!std::path::Path::new(&folder).exists());
	let logins = call(core, "account.list", json!({})).await.as_array().expect("a list").iter().filter(|one| one["kind"] == "login").count();
	assert_eq!(logins, 1);
	// removed, its folder goes with it
	let kept = again["account"]["folder"].as_str().expect("a folder").to_string();
	call(core, "account.remove", json!({ "account": id })).await;
	assert!(!std::path::Path::new(&kept).exists());
}

#[tokio::test]
async fn a_refused_code_or_a_cancel_leaves_nothing_behind() {
	let scratch = with_stand_in();
	let core = &scratch.core;
	call(core, "account.signin", json!({ "action": "start", "method": "api" })).await;
	let refused = core.call("account.signin", json!({ "action": "code", "code": "wrong" }), core.person()).await.expect_err("refused");
	assert_eq!(refused.message, "Invalid authorization code");
	assert_eq!(call(core, "account.signin", json!({ "action": "status" })).await["phase"], "none");
	call(core, "account.signin", json!({ "action": "start", "method": "subscription" })).await;
	call(core, "account.signin", json!({ "action": "cancel" })).await;
	let left = std::fs::read_dir(core.deck.own().join("logins")).map(|entries| entries.count()).unwrap_or(0);
	assert_eq!(left, 0, "no half-made folder is left");
	assert!(!call(core, "account.list", json!({})).await.as_array().expect("a list").iter().any(|one| one["kind"] == "login"));
	let no_flow = core.call("account.signin", json!({ "action": "code", "code": "good" }), core.person()).await.expect_err("nothing under way");
	assert_eq!(no_flow.code, "not-found");
	// a login's folder is made and kept by the core, never one the person names
	let folder = core.call("account.add", json!({ "title": "Mine", "folder": "/tmp" }), core.person()).await.expect_err("not taken");
	assert!(matches!(folder.code.as_str(), "refused" | "bad-arguments"), "{}", folder.code);
	let method = core.call("account.signin", json!({ "action": "start", "method": "team" }), core.person()).await.expect_err("not a method");
	assert_eq!(method.code, "bad-arguments");
}

/// A stand-in sidecar with a runtime that signs in by a device code: it lists the runtime with its
/// way to sign in and the variable its folder goes in, shows a page and a code to enter there, and
/// finishes by itself a moment later, as if the person had entered it.
const DEVICE_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"tool","title":"Tool","ready":true,"models":[],"can":{},"auth":{"key":"TOOL_API_KEY","login":[{"method":"device","title":"Tool account"}],"folderEnv":["TOOL_HOME"]}},{"runtime":"echo","title":"Echo","ready":true,"models":[],"can":{}}]\n' ;;
	login)
		[ "$2" = tool ] && [ "$3" = device ] || { printf '{"type":"failed","message":"wrong runtime or method"}\n'; exit 0; }
		printf '{"type":"link","url":"https://tool.example/device","code":"ABCD-1234","paste":false}\n'
		sleep 1
		printf '{"type":"done","email":"grace@example.com","kind":"subscription"}\n' ;;
esac
"#;

#[tokio::test]
async fn a_device_code_sign_in_shows_the_code_ends_by_itself_and_its_folder_goes_in_the_runtimes_variable() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), DEVICE_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	// a way the runtime does not list is refused, and so is a runtime that lists none
	let wrong = core.call("account.signin", json!({ "action": "start", "runtime": "tool", "method": "subscription" }), core.person()).await.expect_err("not its way");
	assert_eq!(wrong.code, "bad-arguments");
	let none = core.call("account.signin", json!({ "action": "start", "runtime": "echo", "method": "device" }), core.person()).await.expect_err("no sign-in");
	assert_eq!(none.code, "bad-arguments");
	let started = call(core, "account.signin", json!({ "action": "start", "runtime": "tool", "method": "device" })).await;
	assert_eq!((&started["url"], &started["code"], &started["paste"]), (&json!("https://tool.example/device"), &json!("ABCD-1234"), &json!(false)));
	// nothing is pasted back into a device-code sign-in
	let pasted = core.call("account.signin", json!({ "action": "code", "code": "x" }), core.person()).await.expect_err("nothing to paste");
	assert_eq!(pasted.code, "bad-arguments");
	let mut done = json!(null);
	for _ in 0..60 {
		done = call(core, "account.signin", json!({ "action": "status" })).await;
		if done["phase"] == "done" {
			break;
		}
		tokio::time::sleep(std::time::Duration::from_millis(100)).await;
	}
	let account = &done["account"];
	assert_eq!((&account["runtime"], &account["title"], &account["kind"]), (&json!("tool"), &json!("grace@example.com"), &json!("login")));
	let folder = account["folder"].as_str().expect("a folder").to_string();
	assert_eq!(super::accounts::env(core, account["id"].as_str()), vec![("TOOL_HOME".to_string(), folder)]);
}

/// A stand-in sidecar with a runtime whose sign-in is its own login on the server (Antigravity's):
/// it shows Google's page, takes the code and says who signed in.
const SHARED_STAND_IN: &str = r#"
case "$1" in
	list) printf '[{"runtime":"own","title":"Own","ready":true,"models":[],"can":{},"auth":{"login":[{"method":"google","title":"Google account","shared":true}]}}]\n' ;;
	login)
		printf '{"type":"link","url":"https://accounts.google.com/o/oauth2/auth","paste":true}\n'
		while IFS= read -r line; do printf '{"type":"done","method":"google","email":"ada@example.com"}\n'; exit 0; done ;;
esac
"#;

#[tokio::test]
async fn a_sign_in_of_the_runtimes_own_login_is_listed_under_its_runtime_and_leaves_no_folder() {
	let scratch = core_with(Some(vec!["sh".into(), "-c".into(), SHARED_STAND_IN.into(), "stand-in".into()]));
	let core = &scratch.core;
	let before = call(core, "account.list", json!({})).await.as_array().expect("a list").len();
	call(core, "account.signin", json!({ "action": "start", "runtime": "own", "method": "google" })).await;
	let done = call(core, "account.signin", json!({ "action": "code", "code": "4/abc" })).await;
	assert_eq!((&done["account"]["id"], &done["account"]["shared"], &done["account"]["title"]), (&json!("server-own"), &json!(true), &json!("ada@example.com")));
	// listed once, under its own runtime, as the server's login: not with Claude's, and with no folder or key
	call(core, "account.signin", json!({ "action": "start", "runtime": "own", "method": "google" })).await;
	call(core, "account.signin", json!({ "action": "code", "code": "4/def" })).await;
	let listed = call(core, "account.list", json!({})).await;
	let listed = listed.as_array().expect("a list");
	assert_eq!(listed.len(), before + 1);
	let own = listed.iter().find(|one| one["id"] == "server-own").expect("listed");
	assert_eq!((&own["runtime"], &own["kind"], own.get("folder")), (&json!("own"), &json!("machine"), None));
	assert!(super::accounts::env(core, Some("server-own")).is_empty());
	let left = std::fs::read_dir(core.deck.own().join("logins")).map(|entries| entries.count()).unwrap_or(0);
	assert_eq!(left, 0, "the folder it was given is gone");
}
