mod game;
mod store;

use emberlight_sync::{api, auth, records::Notice, wow};
use game::{AddonStatus, WowStatus};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use store::{AddonCheck, ReadMarks, Saved, Settings, SyncReport};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_window_state::{AppHandleExt as WindowStateExt, StateFlags};

struct AppState {
    path: PathBuf,
    saved: Mutex<Saved>,
    watching: AtomicBool,
    /// When Play was last pressed, until the game is seen running.
    launched: Mutex<Option<(Instant, game::LaunchMethod)>>,
    starting: AtomicBool,
    launch_problem: Mutex<Option<String>>,
    signing_in: AtomicBool,
    cancel_sign_in: AtomicBool,
    updating_addon: AtomicBool,
    /// Held while a sync runs.
    syncing: Mutex<()>,
    /// A launcher update found by `launcher_update`, waiting for the member to install it.
    launcher_update: Mutex<Option<tauri_plugin_updater::Update>>,
}

impl AppState {
    fn settings(&self) -> Settings {
        self.saved.lock().expect("state lock").settings.clone()
    }

    fn update(&self, f: impl FnOnce(&mut Saved)) -> Result<(), String> {
        let mut saved = self.saved.lock().expect("state lock");
        f(&mut saved);
        store::save(&self.path, &saved)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Overview {
    settings: Settings,
    signed_in: bool,
    wow: WowStatus,
    addon: AddonStatus,
    last_addon_check: Option<AddonCheck>,
    notices: Vec<Notice>,
    archive_written: Option<i64>,
    last_sync: Option<SyncReport>,
    watching: bool,
    launcher_version: String,
    launch_state: String,
    launch_problem: Option<String>,
}

fn overview_now(app: &AppHandle) -> Overview {
    let state = app.state::<AppState>();
    let settings = state.settings();
    let (notices, archive_written) = game::installed_notices(&settings);
    let saved = state.saved.lock().expect("state lock").clone();
    Overview {
        wow: game::status(&settings),
        addon: game::addon_status(&settings),
        last_addon_check: saved.last_addon_check,
        signed_in: store::token().is_some(),
        notices,
        archive_written,
        last_sync: saved.last_sync,
        watching: state.watching.load(Ordering::SeqCst),
        launcher_version: app.package_info().version.to_string(),
        launch_state: if state.starting.load(Ordering::SeqCst) { "starting" } else if state.watching.load(Ordering::SeqCst) { "ingame" }
            else if state.launched.lock().expect("launch lock").is_some() { "waiting" }
            else if state.launch_problem.lock().expect("launch error lock").is_some() { "failed" } else { "idle" }.into(),
        launch_problem: state.launch_problem.lock().expect("launch error lock").clone(),
        settings,
    }
}

/// Run blocking work (file scans, network, process list) off the UI thread.
async fn blocking<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn overview(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| Ok(overview_now(app))).await
}

#[tauri::command]
async fn save_settings(app: AppHandle, wow_root: Option<String>, flavor: String, server: String) -> Result<Overview, String> {
    blocking(app, move |app| {
        let wow_root = wow_root.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        if let Some(root) = &wow_root
            && !PathBuf::from(root).is_dir()
        {
            return Err("That World of Warcraft folder does not exist.".into());
        }
        if !emberlight_sync::paths::valid_flavor(&flavor) {
            return Err("Choose a game version.".into());
        }
        let server = server.trim().trim_end_matches('/').to_owned();
        if !server.is_empty() {
            api::server_url(&server).map_err(|e| e.to_string())?;
        }
        let state = app.state::<AppState>();
        state.update(|s| {
            if s.settings.server != server {
                s.settings.member_name = None;
                s.settings.discord_id = None;
            }
            // Choosing another game version is the member's choice from then on.
            if s.settings.flavor != flavor {
                s.settings.flavor_chosen = true;
            }
            s.settings.wow_root = wow_root;
            let folder = (s.settings.wow_root.clone(), s.settings.flavor.clone());
            s.settings.flavor = flavor;
            s.settings.server = server;
            if game::prefer_forever(&mut s.settings) {
                s.settings.install_addon_after_move = true;
            }
            if folder != (s.settings.wow_root.clone(), s.settings.flavor.clone()) {
                // Another game folder: the last addon check was about the old one.
                s.last_addon_check = None;
            }
        })?;
        Ok(overview_now(app))
    })
    .await
}

#[tauri::command]
async fn sign_in(app: AppHandle, token: String) -> Result<Overview, String> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let settings = state.settings();
        if settings.server.is_empty() {
            return Err("Add the server address first.".into());
        }
        let token = token.trim().to_owned();
        let me = api::Client::new(&settings.server, &token).and_then(|c| c.me()).map_err(|e| e.to_string())?;
        store::set_token(&token)?;
        state.update(|s| {
            s.settings.member_name = Some(me.name);
            s.settings.discord_id = me.discord_id;
            // A result from before this sign-in no longer says anything about it.
            s.last_sync = None;
        })?;
        Ok(overview_now(app))
    })
    .await
}

/// Sign in through Discord in the system browser. The server checks guild membership; this app
/// only ever sees a one-time grant, which it redeems with its PKCE verifier.
#[tauri::command]
async fn sign_in_discord(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| {
        let state = app.state::<AppState>();
        let settings = state.settings();
        if settings.server.is_empty() {
            return Err("Add the server address first.".into());
        }
        if state.signing_in.swap(true, Ordering::SeqCst) {
            return Err("A sign-in is already waiting in your browser.".into());
        }
        state.cancel_sign_in.store(false, Ordering::SeqCst);
        let result = (|| -> Result<(), String> {
            let base = api::server_url(&settings.server).map_err(|e| e.to_string())?;
            let pkce = auth::Pkce::new();
            let app_state = auth::random_token();
            let loopback = auth::Loopback::bind().map_err(|e| format!("Could not start sign-in ({e})."))?;
            let url = auth::start_url(&base, loopback.port(), &app_state, &pkce.challenge);
            app.opener().open_url(url, None::<&str>).map_err(|e| format!("Could not open your browser ({e})."))?;
            let code = loopback.wait(&app_state, Duration::from_secs(300), &state.cancel_sign_in).map_err(|e| e.to_string())?;
            let (token, name) = api::exchange_grant(&settings.server, &code, &pkce.verifier).map_err(|e| e.to_string())?;
            store::set_token(&token)?;
            // The Discord id comes from /v1/me; the sign-in still counts if that read fails.
            let discord_id = api::Client::new(&settings.server, &token).and_then(|c| c.me()).ok().and_then(|me| me.discord_id);
            state.update(|s| {
                s.settings.member_name = Some(name);
                s.settings.discord_id = discord_id;
                // A result from before this sign-in no longer says anything about it.
                s.last_sync = None;
            })?;
            Ok(())
        })();
        state.signing_in.store(false, Ordering::SeqCst);
        result?;
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_focus();
        }
        Ok(overview_now(app))
    })
    .await
}

#[tauri::command]
fn cancel_sign_in(app: AppHandle) {
    app.state::<AppState>().cancel_sign_in.store(true, Ordering::SeqCst);
}

#[tauri::command]
async fn sign_out(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| {
        // End the session on the server first, so the token is useless even if the keychain keeps
        // it. Offline, signing out here still goes ahead; the session then ends when it expires.
        let settings = app.state::<AppState>().settings();
        let revoked = match store::token() {
            Some(token) => api::Client::new(&settings.server, &token).and_then(|c| c.logout()).is_ok(),
            None => true,
        };
        let cleared = store::clear_token();
        let _ = update_tray(app.clone(), None, None);
        app.state::<AppState>().update(|s| {
            s.settings.member_name = None;
            s.settings.discord_id = None;
            s.last_sync = None;
        })?;
        match (cleared, revoked) {
            (Err(e), true) => Err(format!("Signed out, and the server ended the session. {e} Remove \"{}\" from the system's credential manager.", store::KEYCHAIN_SERVICE)),
            (Err(e), false) => Err(format!(
                "Signed out on this computer only: the server could not be reached, and {} Sign in and out again when you are online, or remove \"{}\" from the system's credential manager.",
                e.to_lowercase(),
                store::KEYCHAIN_SERVICE
            )),
            (Ok(()), _) => Ok(overview_now(app)),
        }
    })
    .await
}

/// Read the member's name and Discord id again (a nickname may have changed since sign-in).
#[tauri::command]
async fn refresh_account(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| {
        let me = signed_in_client(app)?.me().map_err(|e| e.to_string())?;
        app.state::<AppState>().update(|s| {
            s.settings.member_name = Some(me.name);
            s.settings.discord_id = me.discord_id;
        })?;
        Ok(overview_now(app))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Found {
    first_name: String,
    surname: Option<String>,
    name: String,
    realm: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CharactersView {
    realm: String,
    realms: Vec<String>,
    mine: Vec<api::Claim>,
    /// Characters seen on this computer on the guild's realm that are not linked or requested yet.
    found: Vec<Found>,
}

fn signed_in_client(app: &AppHandle) -> Result<api::Client, String> {
    let settings = app.state::<AppState>().settings();
    let token = store::token().ok_or("Sign in first.")?;
    api::Client::new(&settings.server, &token).map_err(|e| e.to_string())
}

fn realm_key(realm: &str) -> String {
    realm.chars().filter(|c| !c.is_whitespace() && *c != '-').collect::<String>().to_lowercase()
}

fn characters_view(app: &AppHandle) -> Result<CharactersView, String> {
    let client = signed_in_client(app)?;
    let mine = client.characters().map_err(|e| e.to_string())?;
    let realms = if mine.realms.is_empty() { vec![mine.realm.clone()] } else { mine.realms.clone() };
    let known: Vec<String> = mine.characters.iter().filter(|c| c.status != "refused").map(|c| c.name.to_lowercase()).collect();
    let found = game::local_characters(&app.state::<AppState>().settings())
        .into_iter()
        .filter_map(|full| {
            let (name, realm) = full.rsplit_once('-')?;
            if !realms.iter().any(|r| realm_key(r) == realm_key(realm)) {
                return None;
            }
            let mut parts = name.splitn(2, char::is_whitespace);
            let first_name = parts.next()?.to_owned();
            let surname = parts.next().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
            let name = name.trim().to_owned();
            (!known.contains(&name.to_lowercase())).then_some(Found { first_name, surname, name, realm: realm.to_owned() })
        })
        .collect();
    Ok(CharactersView { realm: mine.realm, realms, mine: mine.characters, found })
}

/// Read only: characters are linked and removed on the guild website (owner's decision, 4 October 2026).
#[tauri::command]
async fn characters(app: AppHandle) -> Result<CharactersView, String> {
    blocking(app, characters_view).await
}

#[tauri::command]
async fn announcements(app: AppHandle) -> Result<Vec<api::Announcement>, String> {
    blocking(app, |app| signed_in_client(app)?.announcements().map_err(|e| e.to_string())).await
}

/// The guild's official events (`official`) or members' adventures (`member`) straight from the
/// server, so a member sees them whichever game folder or guild their characters are in, and
/// before they are near enough to reach the game.
#[tauri::command]
async fn guild_events(app: AppHandle, kind: String) -> Result<Vec<api::GuildEvent>, String> {
    blocking(app, move |app| signed_in_client(app)?.events(&kind).map_err(|e| e.to_string())).await
}

/// "I'll join" or "I can't attend" for one of the member's own verified characters. This is the
/// website's own answer route (4 October 2026), so website, game and Companion never make double
/// answers: the server keeps one per character and event, and the newest wins.
#[tauri::command]
async fn answer_event(app: AppHandle, scope: String, id: String, character_id: i64, response: String) -> Result<api::OwnReply, String> {
    blocking(app, move |app| signed_in_client(app)?.answer_event(&scope, &id, character_id, &response).map_err(|e| e.to_string())).await
}

#[tauri::command]
fn desktop_settings(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<bool, String> {
    if on { app.autolaunch().enable() } else { app.autolaunch().disable() }.map_err(|e| e.to_string())?;
    desktop_settings(app)
}

/// Add to the announcements a member has marked as read, and return all marks saved for the account.
/// Saved to the settings file at once, so a restart, a crash or an update cannot lose them; the page
/// keeps only a copy (Companion 0.4.16).
#[tauri::command]
fn remember_read_marks(app: AppHandle, account: String, marks: ReadMarks) -> Result<ReadMarks, String> {
    let state = app.state::<AppState>();
    let mut merged = ReadMarks::new();
    state.update(|s| merged = store::remember_read_marks(s, &account, marks))?;
    Ok(merged)
}

/// The tray icon with a small red mark, for when a sync failed or something needs the member
/// (Companion 1.0.0). Raw 64x64 RGBA made from icons/64x64.png, so no image decoder is needed.
static TRAY_ALERT_ICON: &[u8] = include_bytes!("../icons/tray-alert-64.rgba");
static TRAY_ALERT_SHOWN: AtomicBool = AtomicBool::new(false);

/// The tray tooltip (the next guild event) and, since 1.0.0, the red mark when `alert` is true.
#[tauri::command]
fn update_tray(app: AppHandle, next_event: Option<String>, alert: Option<bool>) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        let alert = alert.unwrap_or(false);
        let mut text = "Emberlight Companion".to_string();
        if alert { text.push_str("\nSomething needs your attention"); }
        if let Some(event) = next_event.filter(|s| !s.trim().is_empty()) { text.push('\n'); text.extend(event.chars().take(100)); }
        tray.set_tooltip(Some(text)).map_err(|e| e.to_string())?;
        if TRAY_ALERT_SHOWN.swap(alert, Ordering::SeqCst) != alert {
            let icon = if alert { Some(tauri::image::Image::new(TRAY_ALERT_ICON, 64, 64)) } else { app.default_window_icon().cloned() };
            tray.set_icon(icon).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Opens the game's AddOns folder in Explorer or Finder, so the member can remove a stray copy of
/// the addon by hand (Companion 1.0.0). The Companion never deletes it itself.
#[tauri::command]
fn open_addons_folder(app: AppHandle) -> Result<(), String> {
    let settings = app.state::<AppState>().settings();
    let root = game::root(&settings)?;
    let dir = emberlight_sync::paths::flavor_dir(&root, &settings.flavor).map_err(|e| e.to_string())?;
    let addons = emberlight_sync::paths::addons_dir(&dir);
    app.opener().open_path(addons.display().to_string(), None::<&str>).map_err(|e| format!("Could not open the folder ({e})."))
}

/// After the game closes the window is usually hidden, so a failed sync would go unseen: say so in
/// a notification (Companion 1.0.0). Nothing is sent when the window is showing.
fn notify_sync_failed(app: &AppHandle) {
    let visible = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    if visible { return; }
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder()
        .title("Your guild data did not sync")
        .body("Nothing was lost. Open Emberlight Companion to try again.")
        .show();
}

/// A Windows notification: a new guild event, or one the member joins starting soon. Sent from
/// Rust, so the page needs no notification permission of its own.
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    if store::token().is_none() { return Err("Sign in to receive guild reminders.".into()); }
    use tauri_plugin_notification::NotificationExt;
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

/// Links from announcements and events open in the member's own browser, never inside the launcher.
#[tauri::command]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|_| "That link is not valid.".to_string())?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err("Only https links can be opened.".into());
    }
    app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|e| format!("Could not open your browser ({e})."))
}

fn record_sync(app: &AppHandle) -> Option<SyncReport> {
    let state = app.state::<AppState>();
    // One sync at a time: Sync now, Play and the game watcher can ask at once; a second waits.
    let _one = state.syncing.lock().unwrap_or_else(|e| e.into_inner());
    let token = store::token()?;
    let report = game::sync(&state.settings(), &token);
    let _ = state.update(|s| s.last_sync = Some(report.clone()));
    Some(report)
}

#[tauri::command]
async fn sync_now(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| {
        record_sync(app).ok_or("Sign in under Settings first.")?;
        Ok(overview_now(app))
    })
    .await
}

/// Run one addon change at a time and remember how it went.
fn addon_change(app: &AppHandle, change: fn(&Settings) -> Result<game::AddonOutcome, String>) -> Result<Overview, String> {
    let state = app.state::<AppState>();
    if state.updating_addon.swap(true, Ordering::SeqCst) {
        return Err("The addon is already being updated.".into());
    }
    let result = change(&state.settings());
    state.updating_addon.store(false, Ordering::SeqCst);
    let previous_latest = state.saved.lock().expect("state lock").last_addon_check.as_ref().and_then(|c| c.latest.clone());
    let check = match &result {
        Ok((kind, message, latest)) => AddonCheck { at: game::now(), message: message.clone(), error: false, kind: (*kind).into(), latest: latest.clone().or(previous_latest) },
        Err(e) => AddonCheck { at: game::now(), message: e.clone(), error: true, kind: "failed".into(), latest: previous_latest },
    };
    let in_place = matches!(&result, Ok((kind, _, _)) if *kind == "installed" || *kind == "current");
    state.update(|s| {
        s.last_addon_check = Some(check);
        if in_place {
            s.settings.install_addon_after_move = false;
        }
    })?;
    result?;
    Ok(overview_now(app))
}

/// Install the Emberlight addon, or update it to the guild's newest signed release.
#[tauri::command]
async fn update_addon(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| addon_change(app, game::update_addon)).await
}

/// Only look for a newer addon; nothing is installed.
#[tauri::command]
async fn check_addon(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| addon_change(app, game::check_addon)).await
}

/// Whether the app installs a newer addon by itself when it opens.
#[tauri::command]
async fn set_auto_update_addon(app: AppHandle, on: bool) -> Result<Overview, String> {
    blocking(app, move |app| {
        app.state::<AppState>().update(|s| s.settings.auto_update_addon = on)?;
        Ok(overview_now(app))
    })
    .await
}

/// Whether closing the window keeps the app in the tray.
#[tauri::command]
async fn set_keep_in_tray(app: AppHandle, on: bool) -> Result<Overview, String> {
    blocking(app, move |app| {
        app.state::<AppState>().update(|s| s.settings.keep_in_tray = on)?;
        Ok(overview_now(app))
    })
    .await
}

/// Put back the version kept by the last update.
#[tauri::command]
async fn restore_addon(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| addon_change(app, game::restore_addon)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LauncherUpdate {
    version: String,
    notes: Option<String>,
}

/// Ask the guild's server whether a newer launcher is published. Its installer is signed with the
/// launcher update key; the updater checks that signature against the key built into this app.
#[tauri::command]
async fn launcher_update(app: AppHandle) -> Result<Option<LauncherUpdate>, String> {
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|_| "Could not check for a new version of Emberlight Companion.".to_string())?;
    let info = found.as_ref().map(|u| LauncherUpdate { version: u.version.clone(), notes: u.body.clone().filter(|b| !b.trim().is_empty()) });
    *app.state::<AppState>().launcher_update.lock().expect("update lock") = found;
    Ok(info)
}

/// Windows error 4551 means an application-control policy (Smart App Control, or a company's
/// AppLocker/WDAC rule) refused to run the downloaded installer, which is not signed with a paid
/// certificate. Say so in plain words; the page recognises "Smart App Control" and adds the steps.
fn update_error_message(detail: &str) -> String {
    if detail.contains("4551") || detail.contains("Application Control policy") {
        return format!("Windows blocked the update (Smart App Control). It stops programs it does not know, and the Emberlight installer is not signed with a paid certificate. ({detail})");
    }
    format!("The update could not be installed ({detail}).")
}

/// Download and install the update found by `launcher_update`, then restart into it.
#[tauri::command]
async fn install_launcher_update(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.watching.load(Ordering::SeqCst) || state.starting.load(Ordering::SeqCst) || state.launched.lock().expect("launch lock").is_some()
        || !wow::running_clients(game::root(&state.settings()).ok().as_deref()).is_empty() {
        return Err("Update Emberlight Companion after you close World of Warcraft.".into());
    }
    let update = state.launcher_update.lock().expect("update lock").take().ok_or("There is no launcher update waiting.")?;
    let progress_app = app.clone();
    let install_app = app.clone();
    let mut downloaded = 0u64;
    let mut last_progress = Instant::now();
    let outcome = update
        .download_and_install(move |bytes, total| {
            downloaded += bytes as u64;
            if downloaded == bytes as u64 || last_progress.elapsed() >= Duration::from_millis(200) || total == Some(downloaded) {
            last_progress = Instant::now();
            let _ = progress_app.emit("launcher-update-progress", serde_json::json!({"stage":"downloading", "downloaded":downloaded, "total":total}));
            }
        }, move || { let _ = install_app.emit("launcher-update-progress", serde_json::json!({"stage":"installing"})); })
        .await
        .map_err(|e| update_error_message(&e.to_string()));
    if let Err(error) = outcome {
        *state.launcher_update.lock().expect("update lock") = Some(update);
        let _ = app.emit("launcher-update-progress", serde_json::json!({"stage":"failed"}));
        return Err(error);
    }
    app.restart();
}

#[tauri::command]
async fn play(app: AppHandle) -> Result<Overview, String> {
    blocking(app, |app| {
        let state = app.state::<AppState>();
        if state.starting.swap(true, Ordering::SeqCst) { return Err("The game is already starting.".into()); }
        let result: Result<(), String> = (|| {
            let settings = state.settings();
            let root = game::root(&settings)?;
            if !wow::running_clients(Some(&root)).is_empty() { return Err("World of Warcraft is already running.".into()); }
            if state.launched.lock().expect("launch lock").is_some() { return Err("Waiting for the game to start.".into()); }
            if state.updating_addon.load(Ordering::SeqCst) { return Err("Wait a moment: the addon is being updated.".into()); }
            *state.launch_problem.lock().expect("launch error lock") = None;
            let _ = app.emit("overview-changed", ());
            record_sync(app);
            *state.launched.lock().expect("launch lock") = Some((Instant::now(), game::LaunchMethod::Direct));
            match game::launch(&settings) {
                Ok(method) => {
                    let mut pending = state.launched.lock().expect("launch lock");
                    if pending.is_some() { *pending = Some((Instant::now(), method)); }
                },
                Err(error) => { *state.launched.lock().expect("launch lock") = None; return Err(error); }
            }
            Ok(())
        })();
        state.starting.store(false, Ordering::SeqCst);
        if let Err(error) = &result { *state.launch_problem.lock().expect("launch error lock") = Some(error.clone()); }
        let _ = app.emit("overview-changed", ());
        result?;
        Ok(overview_now(app))
    }).await
}

/// Close from the title bar: stay in the tray while a game session is being watched, or always when
/// the member keeps the app in the tray (the default). Quit is in the tray menu.
#[tauri::command]
fn close_window(app: AppHandle) {
    let _ = app.emit("window-activity", false);
    let state = app.state::<AppState>();
    if state.watching.load(Ordering::SeqCst) || state.settings().keep_in_tray {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        if !state.settings().tray_notice_seen {
            use tauri_plugin_notification::NotificationExt;
            if app.notification().builder().title("Emberlight Companion is still running")
                .body("Open it from the lantern beside the clock. Choose Quit there to close it.").show().is_ok() {
                let _ = state.update(|s| s.settings.tray_notice_seen = true);
            }
        }
    } else {
        app.exit(0);
    }
}

/// Watch for the game for as long as the app is open, however it was started (Play here, or
/// Battle.net directly). When it starts or closes the window is told, and when it closes what it
/// saved is synced. Battle.net that is still opening is asked again every few seconds; then a
/// Battle.net start and a direct start each get a minute to appear.
fn monitor_game(app: AppHandle) {
    std::thread::spawn(move || {
        let mut clients = wow::Clients::new();
        let mut seen = false;
        loop {
            std::thread::sleep(Duration::from_secs(3));
            let state = app.state::<AppState>();
            let running = !clients.running(game::root(&state.settings()).ok().as_deref()).is_empty();
            if running == seen {
                let mut launched = state.launched.lock().expect("launch lock");
                // Battle.net is still opening: ask it again to start the game (see game::nudge_battle_net).
                if !running && let Some((at, method @ game::LaunchMethod::BattleNetOpening { .. })) = *launched {
                    if at.elapsed() >= game::BATTLE_NET_RETRY { *launched = Some((Instant::now(), game::nudge_battle_net(&state.settings(), method))); }
                    continue;
                }
                if !running && launched.is_some_and(|(at, _)| at.elapsed() >= Duration::from_secs(60)) {
                    if launched.is_some_and(|(_, method)| method == game::LaunchMethod::Direct) && game::fallback_launch(&state.settings()).is_ok() {
                        *launched = Some((Instant::now(), game::LaunchMethod::BattleNet));
                    } else {
                        *launched = None;
                        *state.launch_problem.lock().expect("launch error lock") = Some("World of Warcraft did not appear. Try again, or start it from Battle.net.".into());
                        drop(launched);
                        show_window(&app);
                    }
                    let _ = app.emit("overview-changed", ());
                }
                continue;
            }
            seen = running;
            if running {
                let launched_here = state.launched.lock().expect("launch lock").take().is_some();
                *state.launch_problem.lock().expect("launch error lock") = None;
                state.watching.store(true, Ordering::SeqCst);
                if launched_here && let Some(window) = app.get_webview_window("main") { let _ = window.hide(); }
            } else {
                // WoW writes SavedVariables before it exits; give the file system a moment.
                std::thread::sleep(Duration::from_secs(2));
                if record_sync(&app).is_some_and(|report| report.error.is_some()) { notify_sync_failed(&app); }
                state.watching.store(false, Ordering::SeqCst);
            }
            let _ = app.emit("overview-changed", ());
        }
    });
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = app.emit("overview-changed", ());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be first. A quiet login launch never steals focus from an existing instance.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| { if !args.iter().any(|a| a == "--quiet") { show_window(app); } }))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--quiet"])))
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::POSITION).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            let mut saved = store::load(&path);
            let before = saved.settings.clone();
            if game::prefer_forever(&mut saved.settings) {
                saved.settings.install_addon_after_move = true;
            }
            if saved.settings.flavor != before.flavor {
                // The last addon check was about the old game folder.
                saved.last_addon_check = None;
            }
            if saved.settings != before {
                // Keep the move, so the settings file never points at the finished beta again.
                let _ = store::save(&path, &saved);
            }
            // Released builds always talk to the guild's own server; only a development build can be
            // pointed at another one (Settings, Advanced, shown in development only).
            if !cfg!(debug_assertions) {
                saved.settings.server = store::DEFAULT_SERVER.into();
            }
            app.manage(AppState {
                path,
                saved: Mutex::new(saved),
                watching: AtomicBool::new(false),
                launched: Mutex::new(None),
                starting: AtomicBool::new(false),
                launch_problem: Mutex::new(None),
                signing_in: AtomicBool::new(false),
                cancel_sign_in: AtomicBool::new(false),
                updating_addon: AtomicBool::new(false),
                syncing: Mutex::new(()),
                launcher_update: Mutex::new(None),
            });

            let open = MenuItem::with_id(app, "open", "Open Emberlight", true, None::<&str>)?;
            let sync = MenuItem::with_id(app, "sync", "Sync now", true, None::<&str>)?;
            let play_item = MenuItem::with_id(app, "play", "Play", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &sync, &play_item, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Emberlight")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_window(app),
                    "sync" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let failed = match sync_now(handle.clone()).await {
                                Ok(view) => view.last_sync.is_some_and(|report| report.error.is_some() || !report.rejected.is_empty()),
                                Err(_) => true,
                            };
                            if failed { show_window(&handle); }
                            let _ = handle.emit("overview-changed", ());
                        });
                    }
                    "play" => { let handle = app.clone(); tauri::async_runtime::spawn(async move { if play(handle.clone()).await.is_err() { show_window(&handle); } }); }
                    "quit" => { let _ = app.save_window_state(StateFlags::POSITION); app.exit(0); },
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            monitor_game(app.handle().clone());
            if !std::env::args().any(|a| a == "--quiet") { show_window(app.handle()); }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(focused) = event { let _ = window.app_handle().emit("window-activity", *focused && window.is_visible().unwrap_or(false)); }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); close_window(window.app_handle().clone()); }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_settings,
            set_autostart,
            update_tray,
            open_addons_folder,
            remember_read_marks,
            overview,
            save_settings,
            sign_in,
            sign_in_discord,
            cancel_sign_in,
            sign_out,
            refresh_account,
            characters,
            announcements,
            guild_events,
            answer_event,
            notify,
            open_link,
            sync_now,
            update_addon,
            check_addon,
            set_auto_update_addon,
            set_keep_in_tray,
            restore_addon,
            launcher_update,
            install_launcher_update,
            play,
            close_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running Emberlight Companion");
}
