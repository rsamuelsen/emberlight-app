//! Launcher settings (a JSON file in the app's config folder) and the session token (OS keychain).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const KEYCHAIN_SERVICE: &str = "Emberlight Launcher";
/// The guild's server; members can still change it in Settings.
pub const DEFAULT_SERVER: &str = "https://emberlightrp.com";
const KEYCHAIN_USER: &str = "session";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub wow_root: Option<String>,
    pub flavor: String,
    /// The member picked the game version in Settings. Until then the app follows the guild:
    /// WoW: Forever (`_forever_`, else the beta) when it is installed (game::prefer_forever).
    pub flavor_chosen: bool,
    pub server: String,
    pub member_name: Option<String>,
    /// The signed-in Discord account's id, shown in Settings; `None` until the server sends it.
    pub discord_id: Option<String>,
    /// Install a newer addon by itself when the app opens. When off, the app only says a new
    /// version is ready and the member presses Update.
    pub auto_update_addon: bool,
    /// Closing the window keeps the app in the tray (notifications, update checks); Quit is in the
    /// tray menu. When off, closing quits unless a game session is being watched.
    pub keep_in_tray: bool,
    /// The one-time explanation shown when Close first leaves the app in the tray.
    pub tray_notice_seen: bool,
    /// The app moved this member off the finished Forever beta (game::prefer_forever) where the
    /// addon was installed: install it in WoW: Forever too, once, if updates are automatic.
    pub install_addon_after_move: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            wow_root: None,
            flavor: "_forever_".into(),
            flavor_chosen: false,
            server: DEFAULT_SERVER.into(),
            member_name: None,
            discord_id: None,
            auto_update_addon: true,
            keep_in_tray: true,
            tray_notice_seen: false,
            install_addon_after_move: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub at: i64,
    pub uploaded: usize,
    pub stored: usize,
    pub rejected: Vec<String>,
    pub downloaded: Option<usize>,
    pub note: Option<String>,
    pub error: Option<String>,
    /// What the website took, by kind, so the app can say what was sent (Companion 0.4.6).
    #[serde(default)]
    pub sent: SentCounts,
    /// How many of Emberlight's saved-data files the game has written in this game folder: none
    /// means the addon has never run there (wrong folder, or addon off). `None` in older reports.
    #[serde(default)]
    pub addon_files: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SentCounts {
    pub notices: usize,
    pub replies: usize,
    pub removals: usize,
    pub professions: usize,
    /// Guild bank log scans (officers, addon 0.8.14).
    pub bank_scans: usize,
}

/// The last addon update check: what happened, in words a member can read.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonCheck {
    pub at: i64,
    pub message: String,
    pub error: bool,
    /// "current", "available" (a newer version is ready, not installed), "installed", "restored",
    /// "unpublished" or "failed".
    #[serde(default)]
    pub kind: String,
    /// The guild's newest published version, when the check reached the server.
    #[serde(default)]
    pub latest: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    pub settings: Settings,
    pub last_sync: Option<SyncReport>,
    pub last_addon_check: Option<AddonCheck>,
    /// Announcements the member marked as read, per Discord account (Companion 0.4.16). Kept in
    /// this file, not only in the web page's storage, so a restart or update cannot lose them.
    pub read_announcements: BTreeMap<String, ReadMarks>,
}

/// Post id -> the edit time that was read. A post edited later reads as new again.
pub type ReadMarks = BTreeMap<String, i64>;
const MAX_READ_MARKS: usize = 500;
const MAX_READ_ACCOUNTS: usize = 8;

/// Merge `incoming` into the marks saved for `account`, newest edit time wins, and keep the newest
/// 500 posts (Discord ids grow with time). Returns what is saved for the account afterwards.
pub fn remember_read_marks(saved: &mut Saved, account: &str, incoming: ReadMarks) -> ReadMarks {
    let account = account.trim();
    if account.is_empty() || account.len() > 64 {
        return ReadMarks::new();
    }
    if !saved.read_announcements.contains_key(account) && saved.read_announcements.len() >= MAX_READ_ACCOUNTS {
        // An old sign-in on this computer makes room.
        if let Some(old) = saved.read_announcements.keys().next().cloned() {
            saved.read_announcements.remove(&old);
        }
    }
    let marks = saved.read_announcements.entry(account.to_owned()).or_default();
    for (id, edited) in incoming {
        if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let slot = marks.entry(id).or_insert(edited);
        *slot = (*slot).max(edited);
    }
    if marks.len() > MAX_READ_MARKS {
        let mut ids: Vec<String> = marks.keys().cloned().collect();
        ids.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
        for id in &ids[..ids.len() - MAX_READ_MARKS] {
            marks.remove(id);
        }
    }
    marks.clone()
}

pub fn load(path: &Path) -> Saved {
    fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save(path: &Path, saved: &Saved) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp: PathBuf = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).map_err(|e| format!("The system keychain is not available ({e})."))
}

/// The keychain is read once per launch and the answer kept in memory: every keychain read can
/// show a system prompt (macOS asks each time for unsigned builds).
static TOKEN: Mutex<Option<Option<String>>> = Mutex::new(None);

pub fn token() -> Option<String> {
    let mut cached = TOKEN.lock().expect("token lock");
    cached.get_or_insert_with(|| entry().ok()?.get_password().ok()).clone()
}

pub fn set_token(token: &str) -> Result<(), String> {
    entry()?.set_password(token).map_err(|e| format!("Could not save the sign-in to the keychain ({e})."))?;
    *TOKEN.lock().expect("token lock") = Some(Some(token.to_owned()));
    Ok(())
}

/// Forget the sign-in. This launch is signed out whatever happens; an error says the keychain
/// still holds it, so it would come back at the next start.
pub fn clear_token() -> Result<(), String> {
    *TOKEN.lock().expect("token lock") = Some(None);
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("The keychain could not remove the saved sign-in ({e}).")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn marks(items: &[(&str, i64)]) -> ReadMarks {
        items.iter().map(|(id, at)| ((*id).to_owned(), *at)).collect()
    }

    #[test]
    fn read_marks_survive_a_restart() {
        let dir = std::env::temp_dir().join(format!("emberlight-read-marks-test-{}", std::process::id()));
        let path = dir.join("state.json");
        let mut saved = Saved::default();
        remember_read_marks(&mut saved, "111", marks(&[("1001", 50)]));
        save(&path, &saved).unwrap();
        // A new launch reads the file again.
        let mut again = load(&path);
        assert_eq!(remember_read_marks(&mut again, "111", ReadMarks::new()), marks(&[("1001", 50)]));
        assert!(remember_read_marks(&mut again, "222", ReadMarks::new()).is_empty(), "another account has its own marks");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn newest_edit_time_wins_and_garbage_is_ignored() {
        let mut saved = Saved::default();
        remember_read_marks(&mut saved, "111", marks(&[("1001", 50)]));
        let merged = remember_read_marks(&mut saved, "111", marks(&[("1001", 40), ("1002", 60), ("not-an-id", 1), ("", 1)]));
        assert_eq!(merged, marks(&[("1001", 50), ("1002", 60)]));
        assert!(remember_read_marks(&mut saved, " ", marks(&[("1003", 1)])).is_empty());
    }

    #[test]
    fn only_the_newest_500_posts_are_kept() {
        let mut saved = Saved::default();
        let many: ReadMarks = (1..=520).map(|n| ((1_000_000 + n).to_string(), 1)).collect();
        let kept = remember_read_marks(&mut saved, "111", many);
        assert_eq!(kept.len(), 500);
        assert!(kept.contains_key("1000520") && !kept.contains_key("1000020") && kept.contains_key("1000021"));
    }

    #[test]
    fn old_files_without_marks_still_load() {
        let saved: Saved = serde_json::from_str(r#"{"settings":{"flavor":"_forever_"}}"#).unwrap();
        assert!(saved.read_announcements.is_empty());
    }
}
