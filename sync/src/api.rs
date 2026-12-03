//! Client for the Emberlight server (server/ in this repository).

use crate::records::{BankScan, GameSeen, Notice, ProfessionScan, Proof, Removal, Removed, Reply};
use anyhow::{Context, Result, bail};
use reqwest::blocking::{Client as Http, RequestBuilder};
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const MAX_UPLOAD: usize = 200;

#[derive(Debug, Deserialize)]
pub struct Character {
    pub name: String,
    pub officer: bool,
}

#[derive(Debug, Deserialize)]
pub struct Me {
    pub name: String,
    /// The Discord account's id. Optional: older servers do not send it.
    #[serde(default, rename = "discordId")]
    pub discord_id: Option<String>,
    #[serde(default)]
    pub officer: bool,
    #[serde(default)]
    pub realm: String,
    /// Verified characters, by addon identity.
    pub characters: Vec<Character>,
    pub scopes: Vec<String>,
    /// Party boards sync too (the server's test switch).
    #[serde(default, rename = "partyScopes")]
    pub party_scopes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub id: i64,
    pub name: String,
    /// "pending", "verified" or "refused".
    pub status: String,
    pub method: Option<String>,
    pub created_at: i64,
    #[serde(default, alias = "refuseReason")]
    pub reason: Option<String>,
    /// The member's main character (the website lists it first when answering events).
    #[serde(default)]
    pub main: bool,
}

#[derive(Debug, Deserialize)]
pub struct MyCharacters {
    pub realm: String,
    /// Every realm the guild plays on; one on Forever.
    #[serde(default)]
    pub realms: Vec<String>,
    pub characters: Vec<Claim>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingClaim {
    pub id: i64,
    pub name: String,
    pub member: String,
    pub created_at: i64,
    /// Other members waiting for the same character.
    pub competing: i64,
}

#[derive(Debug, Deserialize)]
pub struct UploadResult {
    pub scope: Option<String>,
    pub id: Option<String>,
    pub status: String,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Download {
    pub generated: i64,
    pub notices: Vec<Notice>,
    #[serde(default)]
    pub replies: Vec<Reply>,
    /// Notices an officer removed; servers before 5 October 2026 do not send it.
    #[serde(default)]
    pub removed: Vec<Removed>,
}

/// One verified character in the officers' roster check: its name as members read it, and its
/// identity's name part (`key`: lower case, a space as "_", no realm), which the addon matches with
/// the in-game guild.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct RosterCharacter {
    pub name: String,
    pub key: String,
    #[serde(default)]
    pub main: bool,
    /// The in-game rank this one character should hold instead of the member's usual one: "Guild
    /// Artisan" for an Artisan's crafting character (server 3 December 2026). Older servers leave it out.
    #[serde(default)]
    pub rank: Option<String>,
}

/// A current member: their Discord rank (`guildMaster`, `keeper`, `veteran`, `firstFlame`, `kindled`,
/// `wayfarer`, or none), the in-game rank for their main and for their alts, and their verified
/// characters, main first.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RosterMember {
    #[serde(default)]
    pub rank: Option<String>,
    #[serde(default)]
    pub in_game_rank: Option<String>,
    /// The in-game rank of this member's characters other than their main ("Alt", or
    /// "Officer Alt" for an officer's).
    #[serde(default)]
    pub alt_rank: Option<String>,
    pub characters: Vec<RosterCharacter>,
}

/// `GET /v1/professions/requests/game`: crafting requests this member can make, or asked for.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CraftRequests {
    pub generated: i64,
    pub requests: Vec<CraftRequest>,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CraftRequest {
    pub id: i64,
    pub skill: String,
    pub recipe: String,
    pub quantity: i64,
    pub for_character: String,
    #[serde(default)]
    pub note: String,
    pub status: String,
    #[serde(default)]
    pub crafter: Option<String>,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub taken_by_me: bool,
    #[serde(default)]
    pub can_make_with: Vec<String>,
    pub created_at: i64,
    // Crafting orders (Quartermaster step 1D, server 3 December 2026). An older server sends none.
    /// "personal" or "guild".
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub item_id: Option<i64>,
    #[serde(default)]
    pub delivered: i64,
    #[serde(default)]
    pub due_at: Option<i64>,
    #[serde(default)]
    pub uses_bank: bool,
    /// "none", "set_aside" or "taken".
    #[serde(default)]
    pub materials: Option<String>,
    /// What one craft needs.
    #[serde(default)]
    pub reagents: Vec<CraftReagent>,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CraftReagent {
    #[serde(default)]
    pub item_id: Option<i64>,
    pub name: String,
    pub count: i64,
}

/// Member-visible recipe data from the same directory as the website. Ignore profile
/// metadata when deserializing. Only recipe information and character names go to WoW.
#[derive(Debug, Deserialize)]
pub struct CraftDirectory {
    pub characters: Vec<DirectoryCharacter>,
    pub recipes: Vec<DirectoryRecipe>,
}

#[derive(Debug, Deserialize)]
pub struct DirectoryCharacter {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryRecipe {
    pub skill: String,
    pub name: String,
    #[serde(default)]
    pub other_names: Vec<String>,
    pub crafters: Vec<i64>,
    pub reagents: Vec<DirectoryReagent>,
}

#[derive(Debug, Deserialize)]
pub struct DirectoryReagent {
    pub name: String,
    pub count: i64,
}

/// `GET /v1/officer/roster-check`: the website's member list for the addon's in-game roster check.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RosterCheck {
    pub generated: i64,
    /// Whether Warden's Discord roster (and so each rank) is up to date.
    #[serde(default)]
    pub fresh: bool,
    #[serde(default)]
    pub checked_at: Option<i64>,
    pub members: Vec<RosterMember>,
}

/// `GET /v1/bank/game`: the guild bank as the website last saw it, for the addon's bank panel and
/// item tooltips (22 November 2026). Only the tabs this member may see.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BankGame {
    pub generated: i64,
    #[serde(default)]
    pub read_at: Option<i64>,
    #[serde(default)]
    pub copper: Option<i64>,
    #[serde(default)]
    pub tabs: Vec<BankGameTab>,
    #[serde(default)]
    pub items: Vec<BankGameItem>,
    #[serde(default)]
    pub wanted: Vec<BankGameWanted>,
    /// Item requests, read only in game (22 November 2026): officers get every open one, a member their own.
    #[serde(default)]
    pub requests_open: bool,
    #[serde(default)]
    pub requests: Vec<BankGameRequest>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BankGameRequest {
    pub id: i64,
    pub character: String,
    #[serde(default)]
    pub item_id: Option<i64>,
    pub item: String,
    pub count: i64,
    #[serde(default)]
    pub note: String,
    pub status: String,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub decided_by: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub mine: bool,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BankGameTab {
    pub tab: i64,
    pub name: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BankGameItem {
    pub item_id: i64,
    #[serde(default)]
    pub name: String,
    pub count: i64,
    #[serde(default)]
    pub quality: Option<i64>,
    #[serde(default)]
    pub tabs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BankGameWanted {
    #[serde(default)]
    pub item_id: Option<i64>,
    pub name: String,
    pub target: i64,
    pub have: i64,
}

/// `GET /v1/officer/wayfarers/game`: the officers' Wayfarers list for the addon (22 November 2026).
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WayfarersGame {
    pub generated: i64,
    pub wayfarers: Vec<WayfarerGame>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WayfarerGame {
    pub name: String,
    #[serde(default)]
    pub main: Option<String>,
    #[serde(default)]
    pub days: Option<i64>,
    pub group: String,
    #[serde(default)]
    pub quiet_days: Option<i64>,
    #[serde(default)]
    pub next_follow_up: Option<String>,
    #[serde(default)]
    pub follow_up_by: Option<String>,
    #[serde(default)]
    pub last_follow_up: Option<WayfarerFollowUp>,
    #[serde(default)]
    pub mentor: Option<String>,
    #[serde(default)]
    pub away: Option<i64>,
    #[serde(default)]
    pub last_seen: Option<i64>,
    #[serde(default)]
    pub characters: Vec<RosterCharacter>,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WayfarerFollowUp {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub by: String,
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Announcement {
    pub id: String,
    pub author: String,
    /// Discord markdown as posted, mentions already resolved to names by Warden.
    pub content: String,
    pub created_at: i64,
    pub edited_at: i64,
    pub url: String,
}

/// An event as `GET /v1/events` shapes it for reading: open and not withdrawn, however far ahead.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuildEvent {
    pub scope: String,
    pub id: String,
    /// `official`, or a member kind: `expedition`, `help` or `rp` (all three are Adventures now).
    pub kind: String,
    /// A Story Event (an official event the server marks as one; 19 November 2026). False on
    /// older servers.
    #[serde(default)]
    pub story: bool,
    pub title: String,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub body: String,
    pub start: i64,
    pub expires: i64,
    pub author: String,
    #[serde(default)]
    pub author_name: Option<String>,
    /// The signed-in member's own answers (website attendance; absent on older servers).
    #[serde(default)]
    pub own_replies: Vec<OwnReply>,
    /// The member's character that hosts this event: it cannot answer its own event.
    #[serde(default)]
    pub author_character_id: Option<i64>,
    /// Whether the server takes answers for this event (false once it has ended).
    #[serde(default = "answers_open")]
    pub can_reply: bool,
    /// How many said "I will join" (absent on older servers).
    #[serde(default)]
    pub answers: Option<EventAnswers>,
    /// The host's suggested group size and "What to expect" line (29 November 2026): a guide, never
    /// a limit. None and "" when not set, or on older servers.
    #[serde(default)]
    pub group_size: Option<i64>,
    #[serde(default)]
    pub expect: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventAnswers {
    #[serde(default)]
    pub joining: i64,
}

fn answers_open() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnReply {
    pub response: String,
    /// Which of the member's characters gave it (missing on older servers).
    #[serde(default)]
    pub character_id: Option<i64>,
}

/// The only two answers the server knows (`server/src/replies.ts`). There is no "Maybe".
pub const ANSWER_JOIN: &str = "I will join";
pub const ANSWER_DECLINE: &str = "Unable to attend";

#[derive(Deserialize)]
struct ErrorBody {
    error: String,
}

pub struct Client {
    base: Url,
    token: String,
    http: Http,
}

/// HTTPS only, except for a server on this computer during development.
pub fn server_url(server: &str) -> Result<Url> {
    let url = Url::parse(server.trim_end_matches('/')).with_context(|| format!("'{server}' is not a web address"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        bail!("the server address must start with https://");
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
        bail!("the server address must not contain a user name, password or query");
    }
    Ok(url)
}

/// Redeem a Discord sign-in grant for a session token. Returns (token, member name).
pub fn exchange_grant(server: &str, code: &str, verifier: &str) -> Result<(String, String)> {
    #[derive(Serialize)]
    struct Body<'a> {
        code: &'a str,
        verifier: &'a str,
    }
    #[derive(Deserialize)]
    struct Reply {
        token: String,
        name: String,
    }
    let base = server_url(server)?;
    let res = Http::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("emberlight-sync/", env!("CARGO_PKG_VERSION")))
        .build()?
        .post(format!("{}/v1/auth/token", base.as_str().trim_end_matches('/')))
        .json(&Body { code, verifier })
        .send()
        .context("could not reach the Emberlight server")?;
    if !res.status().is_success() {
        bail!("the server did not accept the sign-in; try again");
    }
    let reply: Reply = res.json().context("the server sent an unexpected reply")?;
    Ok((reply.token, reply.name))
}

impl Client {
    pub fn new(server: &str, token: &str) -> Result<Self> {
        if !(32..=128).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            bail!("the session token is not valid");
        }
        let http = Http::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(concat!("emberlight-sync/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Client { base: server_url(server)?, token: token.to_owned(), http })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base.as_str().trim_end_matches('/'), path)
    }

    fn request(&self, req: RequestBuilder) -> Result<reqwest::blocking::Response> {
        let res = req.bearer_auth(&self.token).send().context("could not reach the Emberlight server")?;
        let status = res.status();
        if status == StatusCode::UNAUTHORIZED {
            bail!("the server did not accept your sign-in; sign in again");
        }
        if !status.is_success() {
            // Server error messages are written for members and shown as they are.
            let message = res.json::<ErrorBody>().map(|e| e.error).unwrap_or_else(|_| format!("the server refused the request ({status})"));
            bail!("{message}");
        }
        Ok(res)
    }

    fn send<T: for<'de> Deserialize<'de>>(&self, req: RequestBuilder) -> Result<T> {
        self.request(req)?.json().context("the server sent an unexpected reply")
    }

    pub fn upload_replies(&self, replies: &[Reply]) -> Result<Vec<UploadResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            replies: &'a [Reply],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in replies.chunks(MAX_UPLOAD) {
            let reply: Reply2 = self.send(self.http.post(self.url("/v1/replies")).json(&Body { replies: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }

    /// Ends this session on the server, so the token stops working everywhere.
    pub fn logout(&self) -> Result<()> {
        self.request(self.http.post(self.url("/v1/auth/logout")))?;
        Ok(())
    }

    /// An officer's in-game removals; the server checks officer rights and hides the notices.
    pub fn upload_removals(&self, removals: &[Removal]) -> Result<Vec<UploadResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            removals: &'a [Removal],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in removals.chunks(MAX_UPLOAD) {
            let reply: Reply2 = self.send(self.http.post(self.url("/v1/removals")).json(&Body { removals: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }

    /// This member's characters' professions (`POST /v1/professions/scans`), a few at a time.
    pub fn upload_professions(&self, scans: &[ProfessionScan]) -> Result<Vec<UploadResult>> {
        self.upload_scans("/v1/professions/scans", scans)
    }

    /// Guildmates' professions their addons shared in game (`POST /v1/professions/relayed`), for
    /// members without the Companion. The server stores each share once.
    pub fn upload_relayed_professions(&self, scans: &[ProfessionScan]) -> Result<Vec<UploadResult>> {
        self.upload_scans("/v1/professions/relayed", scans)
    }

    fn upload_scans(&self, path: &str, scans: &[ProfessionScan]) -> Result<Vec<UploadResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            characters: &'a [ProfessionScan],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in scans.chunks(5) {
            let reply: Reply2 = self.send(self.http.post(self.url(path)).json(&Body { characters: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }

    /// Guild bank log scans. An officer's go to `POST /v1/admin/contributions/bank/uploads` (addon
    /// 0.8.14); every other member's to `POST /v1/bank/reads` (Quartermaster step 1D, addon 1.0.6),
    /// where the server trusts them less. The server stores each scan once and only new lines.
    pub fn upload_bank_scans(&self, scans: &[BankScan], officer: bool) -> Result<Vec<UploadResult>> {
        let path = if officer { "/v1/admin/contributions/bank/uploads" } else { "/v1/bank/reads" };
        #[derive(Serialize)]
        struct Body<'a> {
            scans: &'a [BankScan],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in scans.chunks(5) {
            let reply: Reply2 = self.send(self.http.post(self.url(path)).json(&Body { scans: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }

    /// When guildmates' characters were last in game, as the guild window showed it
    /// (`POST /v1/activity/game`, addon 0.8.15). Returns how many members the server found later.
    /// An older server answers 404; the caller treats any failure as "not sent".
    pub fn upload_game_seen(&self, seen: &[GameSeen]) -> Result<usize> {
        #[derive(Serialize)]
        struct Body<'a> {
            characters: &'a [GameSeen],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            updated: usize,
        }
        let mut updated = 0;
        for chunk in seen.chunks(500) {
            let reply: Reply2 = self.send(self.http.post(self.url("/v1/activity/game")).json(&Body { characters: chunk }))?;
            updated += reply.updated;
        }
        Ok(updated)
    }

    /// Character proofs this computer saw in game; the server matches them to waiting claims.
    pub fn upload_proofs(&self, proofs: &[Proof]) -> Result<Vec<UploadResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            proofs: &'a [Proof],
        }
        #[derive(Deserialize)]
        struct Reply2 {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in proofs.chunks(50) {
            let reply: Reply2 = self.send(self.http.post(self.url("/v1/characters/proofs")).json(&Body { proofs: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }

    pub fn announcements(&self) -> Result<Vec<Announcement>> {
        #[derive(Deserialize)]
        struct Reply {
            announcements: Vec<Announcement>,
        }
        Ok(self.send::<Reply>(self.http.get(self.url("/v1/announcements")))?.announcements)
    }

    /// The guild's official events (`official`) or members' notices (`member`), soonest first.
    pub fn events(&self, kind: &str) -> Result<Vec<GuildEvent>> {
        #[derive(Deserialize)]
        struct Reply {
            events: Vec<GuildEvent>,
        }
        if kind != "official" && kind != "member" {
            bail!("unknown kind of event");
        }
        Ok(self.send::<Reply>(self.http.get(self.url(&format!("/v1/events?kind={kind}"))))?.events)
    }

    /// Answers an event as one of the member's own verified characters, the same request the
    /// website sends (`POST /v1/events/reply`): one answer per character and event, the newest
    /// wins, and the member's name never has to be typed. Returns the answer the server kept.
    pub fn answer_event(&self, scope: &str, id: &str, character_id: i64, response: &str) -> Result<OwnReply> {
        if response != ANSWER_JOIN && response != ANSWER_DECLINE {
            bail!("unknown answer");
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Body<'a> {
            scope: &'a str,
            id: &'a str,
            character_id: i64,
            response: &'a str,
        }
        #[derive(Deserialize)]
        struct Kept {
            response: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Reply {
            character_id: i64,
            reply: Kept,
        }
        let kept: Reply = self.send(self.http.post(self.url("/v1/events/reply")).json(&Body { scope, id, character_id, response }))?;
        Ok(OwnReply { response: kept.reply.response, character_id: Some(kept.character_id) })
    }

    pub fn characters(&self) -> Result<MyCharacters> {
        self.send(self.http.get(self.url("/v1/characters")))
    }

    pub fn claim(&self, first_name: &str, surname: Option<&str>, realm: Option<&str>) -> Result<Claim> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Body<'a> {
            first_name: &'a str,
            surname: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            realm: Option<&'a str>,
        }
        #[derive(Deserialize)]
        struct Reply {
            character: Claim,
        }
        let reply: Reply = self.send(self.http.post(self.url("/v1/characters")).json(&Body { first_name, surname, realm }))?;
        Ok(reply.character)
    }

    pub fn remove_character(&self, id: i64) -> Result<()> {
        self.request(self.http.delete(self.url(&format!("/v1/characters/{id}")))).map(|_| ())
    }

    pub fn pending_claims(&self) -> Result<Vec<PendingClaim>> {
        #[derive(Deserialize)]
        struct Reply {
            claims: Vec<PendingClaim>,
        }
        Ok(self.send::<Reply>(self.http.get(self.url("/v1/officer/claims")))?.claims)
    }

    pub fn decide_claim(&self, id: i64, approve: bool) -> Result<()> {
        #[derive(Serialize)]
        struct Body {
            approve: bool,
        }
        self.request(self.http.post(self.url(&format!("/v1/officer/claims/{id}"))).json(&Body { approve })).map(|_| ())
    }

    pub fn me(&self) -> Result<Me> {
        self.send(self.http.get(self.url("/v1/me")))
    }

    /// The officers' roster check, or `None` when this member is not an officer (or the server is
    /// older than the roster check): then nothing of the member list may be kept on this computer.
    pub fn roster_check(&self) -> Result<Option<RosterCheck>> {
        let res = self.http.get(self.url("/v1/officer/roster-check")).bearer_auth(&self.token).send().context("could not reach the Emberlight server")?;
        if matches!(res.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) {
            return Ok(None);
        }
        if res.status() == StatusCode::UNAUTHORIZED {
            bail!("the server did not accept your sign-in; sign in again");
        }
        if !res.status().is_success() {
            let status = res.status();
            let message = res.json::<ErrorBody>().map(|e| e.error).unwrap_or_else(|_| format!("the server refused the request ({status})"));
            bail!("{message}");
        }
        Ok(Some(res.json().context("the server sent an unexpected reply")?))
    }

    /// Crafting requests for the game, or `None` from a server without them (before 7 November 2026).
    pub fn craft_requests(&self) -> Result<Option<CraftRequests>> {
        let res = self.http.get(self.url("/v1/professions/requests/game")).bearer_auth(&self.token).send().context("could not reach the Emberlight server")?;
        if matches!(res.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) {
            return Ok(None);
        }
        if !res.status().is_success() {
            bail!("the server refused the request ({})", res.status());
        }
        Ok(Some(res.json().context("the server sent an unexpected reply")?))
    }

    /// The guild bank for the game, or `None` from a server without it (before 22 November 2026).
    pub fn bank_game(&self) -> Result<Option<BankGame>> {
        let res = self.http.get(self.url("/v1/bank/game")).bearer_auth(&self.token).send().context("could not reach the Emberlight server")?;
        if matches!(res.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) {
            return Ok(None);
        }
        if !res.status().is_success() {
            bail!("the server refused the request ({})", res.status());
        }
        Ok(Some(res.json().context("the server sent an unexpected reply")?))
    }

    /// The officers' Wayfarers list, or `None` when this member is not an officer (or the server is
    /// older): then no list may be kept on this computer.
    pub fn wayfarers_game(&self) -> Result<Option<WayfarersGame>> {
        let res = self.http.get(self.url("/v1/officer/wayfarers/game")).bearer_auth(&self.token).send().context("could not reach the Emberlight server")?;
        if matches!(res.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) {
            return Ok(None);
        }
        if !res.status().is_success() {
            bail!("the server refused the request ({})", res.status());
        }
        Ok(Some(res.json().context("the server sent an unexpected reply")?))
    }

    pub fn craft_directory(&self) -> Result<CraftDirectory> {
        self.send(self.http.get(self.url("/v1/professions")))
    }

    pub fn download(&self) -> Result<Download> {
        self.send(self.http.get(self.url("/v1/notices")))
    }

    pub fn upload(&self, notices: &[Notice]) -> Result<Vec<UploadResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            notices: &'a [Notice],
        }
        #[derive(Deserialize)]
        struct Reply {
            results: Vec<UploadResult>,
        }
        let mut out = Vec::new();
        for chunk in notices.chunks(MAX_UPLOAD) {
            let reply: Reply = self.send(self.http.post(self.url("/v1/notices")).json(&Body { notices: chunk }))?;
            out.extend(reply.results);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn character_refusal_reasons_work_with_current_and_older_servers() {
        let current: Claim = serde_json::from_str(r#"{"id":1,"name":"Example","status":"refused","method":null,"createdAt":1,"refuseReason":"Check the name"}"#).unwrap();
        assert_eq!(current.reason.as_deref(), Some("Check the name"));
        let legacy: Claim = serde_json::from_str(r#"{"id":1,"name":"Example","status":"verified","method":"officer","createdAt":1}"#).unwrap();
        assert_eq!(legacy.reason, None);
        assert_eq!(serde_json::to_value(current).unwrap()["reason"], "Check the name");
    }

    #[test]
    fn events_carry_the_answer_details_the_buttons_need() {
        let e: GuildEvent = serde_json::from_str(r#"{"scope":"s","id":"i","kind":"official","title":"T","start":1,"expires":2,"author":"A-R",
            "ownReplies":[{"characterId":7,"response":"I will join","revision":3,"line":""}],"authorCharacterId":9,"canReply":false}"#).unwrap();
        assert_eq!(e.own_replies[0].character_id, Some(7));
        assert_eq!(e.author_character_id, Some(9));
        assert!(!e.can_reply);
        // An older server sends none of these: answering stays possible, nobody is the host.
        let older: GuildEvent = serde_json::from_str(r#"{"scope":"s","id":"i","kind":"rp","title":"T","start":1,"expires":2,"author":"A-R","ownReplies":[{"response":"I will join"}]}"#).unwrap();
        assert_eq!(older.own_replies[0].character_id, None);
        assert_eq!(older.author_character_id, None);
        assert!(older.can_reply);
        let main: Claim = serde_json::from_str(r#"{"id":1,"name":"Example","status":"verified","method":"officer","createdAt":1,"main":true}"#).unwrap();
        assert!(main.main);
    }

    #[test]
    fn only_the_two_known_answers_are_sent() {
        let client = Client::new("https://emberlight.example", &"a".repeat(40)).unwrap();
        assert!(client.answer_event("s", "i", 1, "Maybe").is_err());
    }

    #[test]
    fn only_https_or_local() {
        assert!(server_url("https://emberlight.example").is_ok());
        assert!(server_url("http://localhost:8787/").is_ok());
        assert!(server_url("http://127.0.0.1:8787").is_ok());
        assert!(server_url("http://emberlight.example").is_err());
        assert!(server_url("http://localhost.example.com").is_err());
        assert!(server_url("https://user:pw@emberlight.example").is_err());
        assert!(server_url("ftp://localhost").is_err());
        assert!(Client::new("https://emberlight.example", "short").is_err());
        assert!(Client::new("https://emberlight.example", &"a".repeat(40)).is_ok());
    }
}
