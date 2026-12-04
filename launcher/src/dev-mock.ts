// Browser preview only (vite dev without Tauri). Never bundled into the app: api.ts loads it
// behind import.meta.env.DEV. Notices come from the shared test fixtures, moved to the present.
// Preview address options: ?state=fresh | empty | error | ingame | syncing | update | refused |
// signedout | launch-failed | signout-race | problems, ?view=settings | setup, and ?still to switch off animation.
// Since Companion 1.0.0 the app shows no announcements or events; the commands stay mocked because
// the Rust side still has them (reminders read the official events).
import fixture from "../../shared/fixtures/expected/alice-guild.notices.json";
import type { CharactersView, Notice, Overview } from "./api";

interface Announcement { id: string; author: string; content: string; createdAt: number; editedAt: number; url: string }

const now = () => Math.floor(Date.now() / 1000);
// The announcements keep one clock for the whole browser tab, so a reload (a "restart") does not look like an edit.
const announcedAt = (() => { try { const v = Number(sessionStorage.getItem("preview-announced-at")); if (v) return v; sessionStorage.setItem("preview-announced-at", String(now())); } catch { /* use the clock */ } return now(); })();
const shift = now() - 1800000000;
const fixtureNotices: Notice[] = fixture.notices.map((n) => ({ ...n, created: n.created + shift, expires: n.expires + shift, start: n.start + shift }));
// Two extra official events so the agenda layout can be checked in the preview.
const official = fixtureNotices.find((n) => n.category === 4)!;
const sample: Notice[] = [
  ...fixtureNotices,
  { ...official, id: "preview-2", title: "Officer meeting", location: "Stormwind Keep", body: "Planning the autumn season.", start: official.start + 86400 * 2 + 3600, expires: official.expires + 86400 * 3 },
  { ...official, id: "preview-3", story: true, title: "Road to Darkshire", location: "Duskwood", body: "Escort for the new members. Bring torches.", start: official.start + 86400 * 5, expires: official.expires + 86400 * 6 },
  // Members' adventures: one under way, one tonight, one secret place.
  { ...official, id: "preview-4", category: 3, title: "Stories by the fire", location: "Lion's Pride Inn", body: "Come as you are.", start: now() - 1200, expires: now() + 2400 },
  { ...official, id: "preview-5", category: 1, title: "Into the Redridge hills", location: "Lakeshire", body: "A short ride east. Mounts ready by the bridge.", start: now() + 3 * 3600, expires: now() + 6 * 3600 },
  { ...official, id: "preview-6", category: 2, title: "Lost caravan", location: "", body: "Help us find the wagons before dark.", start: now() + 86400 + 3600, expires: now() + 86400 + 4 * 3600 },
];
const params = new URLSearchParams(location.search);
const view = params.get("state");
if (params.has("still")) {
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{animation-play-state:paused!important;animation-delay:-0.6s!important;transition:none!important}";
  document.head.append(style);
}
export const previewView = params.get("view");
export const previewPage = params.get("page");
export const previewCalls: Record<string, number> = {};
Object.assign(window, { __emberlightPreviewCalls: previewCalls, __emberlightEditAnnouncement: (id: string) => previewEditAnnouncement(id) });
export function previewEditAnnouncement(id: string) { const item = announcements.find(a => a.id === id); if (item) item.editedAt++; }
let autostart = false;
let failedLaunch = false;

let state: Overview = {
  settings: { wowRoot: "C:\\Program Files (x86)\\World of Warcraft", flavor: "_forever_", server: "http://127.0.0.1:8787", memberName: "Wayfarer", discordId: "123456789012345678", autoUpdateAddon: true, keepInTray: true },
  signedIn: true,
  wow: { root: "C:\\Program Files (x86)\\World of Warcraft", problem: null, flavors: ["_forever_", "_classic_beta_", "_retail_", "_classic_"], forever: ["_forever_"], emberlight: "16001, 120105, 120100", version: "1.60.1.70755", accounts: ["WOW1"], gameRunning: false, running: [] },
  addon: { installed: "0.8.10", previous: "0.8.9" },
  lastAddonCheck: { at: now() - 600, message: "Emberlight 0.8.10 is up to date.", error: false, kind: "current", latest: "0.8.10" },
  notices: sample,
  archiveWritten: now() - 600,
  lastSync: { at: now() - 60, uploaded: 2, stored: 0, rejected: [], downloaded: 3, note: null, error: null },
  watching: false,
  launcherVersion: "0.3.6",
  launchState: "idle", launchProblem: null,
};

if (view === "fresh") {
  state = { ...state, signedIn: false, notices: [], archiveWritten: null, lastSync: null, addon: { installed: null, previous: null }, lastAddonCheck: null, settings: { ...state.settings, wowRoot: null, server: "http://127.0.0.1:8787", memberName: null }, wow: { ...state.wow, root: null, problem: "World of Warcraft was not found in the usual place.", flavors: [], forever: [], emberlight: null, accounts: [] } };
}
if (view === "empty") state = { ...state, notices: [] };
if (view === "error") state = { ...state, lastSync: { ...state.lastSync!, error: "Could not reach the Emberlight server." } };
// ?state=problems: the addon turned off for a character, and a stray copy in AddOns (1.0.0).
if (view === "problems") state = { ...state, wow: { ...state.wow, addonOff: ["Alice-ArgentDawn"], addonCopies: ["Emberlight-main"] } };
if (view === "ingame") state = { ...state, watching: true, wow: { ...state.wow, gameRunning: true, running: ["wow.exe"] } };
// ?state=update: a newer addon and a newer Companion are both waiting (auto-update switched off).
if (view === "update") {
  state = {
    ...state,
    settings: { ...state.settings, autoUpdateAddon: false },
    addon: { installed: "0.8.9", previous: null },
    lastAddonCheck: { at: now() - 60, message: "Emberlight 0.8.10 is ready to install.", error: false, kind: "available", latest: "0.8.10" },
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cancelled = false;

// Preview-only text to exercise the Discord formatting; never part of the app.
let announcements: Announcement[] = [
  {
    id: "1",
    author: "Wayfarer",
    content: `@everyone \n# Autumn muster at Goldshire\nAll members are called to the **Lion's Pride Inn** on <t:${now() + 3 * 86400}:F>.\n- Bring your tabard\n- New members welcome\n> Light the lanterns early.\nDetails on the [guild forum](https://example.com/forum).`,
    createdAt: announcedAt - 7200,
    editedAt: announcedAt - 7200,
    url: "https://discord.com/channels/1/2/1",
  },
  {
    id: "2",
    author: "Keeper",
    content: "## Launcher testing\nThe sync launcher is being tried by officers this week. Report anything odd in *#bugs*.",
    createdAt: announcedAt - 3 * 86400,
    editedAt: announcedAt - 3 * 86400,
    url: "https://discord.com/channels/1/2/2",
  },
];

let characters: CharactersView = {
  realm: "TestRealm",
  realms: ["TestRealm"],
  mine: [
    { id: 1, name: "Alice", status: "verified", method: "officer", createdAt: now() - 86400, main: true },
    { id: 2, name: "Alice Example", status: "pending", method: null, createdAt: now() - 3600 },
  ],
  found: [{ firstName: "Bob", surname: null, name: "Bob", realm: "TestRealm" }],
};

if (view === "signedout") state = { ...state, signedIn: false };
if (view === "not-synced") state = { ...state, watching: true, lastSync: null };
if (view === "empty") { announcements = []; characters = { ...characters, mine: [], found: [] }; }
if (view === "refused") characters = { ...characters, mine: [{ ...characters.mine[0], status: "refused", reason: "Please check the spelling of your character’s name." }] };
if (view === "fresh") characters = { ...characters, mine: [], found: [{ firstName: "Bob", surname: null, name: "Bob", realm: "TestRealm" }] };

// ?state=showcase: tidy example content for screenshots on the website (marked there as example).
if (view === "showcase") {
  const at = (days: number, hour: number, minute = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour, minute, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };
  const event = (id: string, title: string, location: string, body: string, start: number, author: string): Notice => ({
    scope: "3:123", id: `showcase:${id}`, owner: `${author.toLowerCase()}-realm`, author: `${author}-Realm`, revision: 1,
    created: now() - 86400, expires: start + 4 * 3600, start, category: 4, cancelled: false, title, location, body,
  });
  state = {
    ...state,
    notices: [
      event("1", "Autumn muster", "Lion's Pride Inn, Goldshire", "The first gathering of the season. Bring your tabard and a story from your travels.\nNew faces are very welcome.", at(3, 20), "Alice"),
      { ...event("2", "Road to Darkshire", "Duskwood", "An escort for the caravan through the woods. Torches and steady nerves required.", at(5, 19, 30), "Bob"), groupSize: 6, expect: "A small escort story, lots of talking on the road.", joining: 4 },
      event("3", "Lanterns on the lake", "Stormwind Harbour", "A quiet evening by the water to remember absent friends.", at(8, 21), "Alice"),
    ],
  };
  announcements = [
    { id: "s1", author: "Officers", content: "# Welcome, new adventurers\nThis week we welcome five new members. Say hello around the campfire and join the muster on Saturday.", createdAt: announcedAt - 7200, editedAt: announcedAt - 7200, url: "https://discord.com/channels/1/2/1" },
    { id: "s2", author: "Officers", content: "## The Chronicle is open\nOur first pages are written. Read about the founding night in the member portal.", createdAt: announcedAt - 3 * 86400, editedAt: announcedAt - 3 * 86400, url: "https://discord.com/channels/1/2/2" },
  ];
  characters = {
    ...characters,
    mine: [
      { id: 3, name: "Cora Example", status: "verified", method: "officer", createdAt: now() - 86400 * 10 },
      { id: 1, name: "Alice Example", status: "verified", method: "officer", createdAt: now() - 86400 * 20, main: true },
      { id: 2, name: "Bob Example", status: "pending", method: null, createdAt: now() - 3600 },
    ],
    found: [],
  };
  // Synced a moment ago, so the preview does not start a sync while the screenshot is taken.
  state = { ...state, lastSync: { at: now() - 60, uploaded: 0, stored: 0, rejected: [], downloaded: 3, note: null, error: null } };
}

// Deliberately difficult data for local layout checks only.
if (view === "stress") {
  state = { ...state, notices: sample.map(n => ({ ...n, title: n.title + " with a very long title ".repeat(12), location: "A long location name ".repeat(15), body: "Long event details. ".repeat(100) })) };
  announcements = Array.from({ length: 12 }, (_, i) => ({ ...announcements[i % 2], id: String(i), content: "# " + "An unusually long announcement title ".repeat(10) + "\n" + "A full paragraph for checking the reader. ".repeat(80) }));
  characters = { ...characters, mine: Array.from({ length: 12 }, (_, i) => ({ ...characters.mine[0], id: i, name: "Alexanderthewayfarer".repeat(5), status: (["verified", "pending", "refused"] as const)[i % 3] })) };
}

// Answers given in this preview, by event and character (the first showcase event starts as joined).
const mockAnswers: Record<string, Map<number, string>> = {};
{
  const first = state.notices.find(n => n.category === 4);
  if (first) mockAnswers[`${first.scope}/${first.id}`] = new Map([[1, "I will join"]]);
}

export async function handle(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  previewCalls[cmd] = (previewCalls[cmd] ?? 0) + 1;
  switch (cmd) {
    case "desktop_settings": return autostart;
    case "set_autostart": autostart = !!args?.on; return autostart;
    case "update_tray": (window as unknown as { __emberlightTray: unknown }).__emberlightTray = args; return;
    case "open_addons_folder":
    case "notify": return;
    case "overview":
      if (view === "startup-error") throw "Could not read the Companion settings.";
      if (view === "signout-race") { const snapshot = structuredClone(state); await wait(1000); return snapshot; }
      return state;
    case "sync_now":
      await wait(view === "syncing" ? 1e9 : 2400);
      state = { ...state, lastSync: { at: now(), uploaded: 0, stored: 0, rejected: [], downloaded: state.notices.length, note: null, error: null } };
      return state;
    case "update_addon":
      await wait(1500);
    {
      const latest = state.lastAddonCheck?.latest ?? "0.8.10";
      const changed = state.addon.installed !== latest;
      state = {
        ...state,
        addon: { installed: latest, previous: changed ? state.addon.installed : state.addon.previous },
        lastAddonCheck: changed
          ? { at: now(), message: `Emberlight ${latest} installed. It takes effect the next time you log in.`, error: false, kind: "installed", latest }
          : { at: now(), message: `Emberlight ${latest} is up to date.`, error: false, kind: "current", latest },
      };
      return state;
    }
    case "check_addon":
      await wait(500);
      return state;
    case "set_keep_in_tray":
      state = { ...state, settings: { ...state.settings, keepInTray: !!args?.on } };
      return state;
    case "set_auto_update_addon":
      state = { ...state, settings: { ...state.settings, autoUpdateAddon: !!args?.on } };
      return state;
    case "restore_addon":
      await wait(800);
      if (!state.addon.previous) throw "There is no previous version to restore.";
      state = { ...state, addon: { installed: state.addon.previous, previous: null }, lastAddonCheck: { at: now(), message: `Emberlight ${state.addon.previous} is back in place.`, error: false, kind: "restored", latest: state.lastAddonCheck?.latest ?? null } };
      return state;
    case "launcher_update":
      await wait(600);
      return view === "update" ? { version: "0.3.7", notes: "Desktop improvements." } : null;
    case "install_launcher_update":
      await wait(2000);
      throw "Preview only: the real app restarts into the new version here.";
    case "play":
      await wait(2000);
      state = { ...state, watching: false, launchState: "waiting", launchProblem: null };
      window.setTimeout(() => {
        if (view === "launch-failed" && !failedLaunch) {
          failedLaunch = true;
          state = { ...state, launchState: "failed", launchProblem: "World of Warcraft did not appear. Try again, or start it from Battle.net." };
        } else state = { ...state, launchState: "ingame", watching: true, wow: { ...state.wow, gameRunning: true } };
        window.dispatchEvent(new Event("focus"));
      }, 1000);
      return state;
    case "save_settings":
      state = { ...state, settings: { ...state.settings, wowRoot: (args?.wowRoot as string) ?? null, flavor: args?.flavor as string, server: args?.server as string } };
      if (args?.wowRoot) state = { ...state, wow: { ...state.wow, root: args.wowRoot as string, problem: null, flavors: ["_forever_", "_classic_beta_", "_retail_", "_classic_"], forever: ["_forever_"], accounts: ["WOW1"] } };
      return state;
    case "sign_in":
      await wait(800);
      if (String(args?.token).length < 32) throw "The session token is not valid.";
      state = { ...state, signedIn: true, settings: { ...state.settings, memberName: "Wayfarer" } };
      return state;
    case "sign_in_discord":
      await wait(2500);
      if (cancelled) {
        cancelled = false;
        throw "Sign-in was cancelled.";
      }
      state = { ...state, signedIn: true, settings: { ...state.settings, memberName: "Wayfarer" } };
      return state;
    case "cancel_sign_in":
      cancelled = true;
      return;
    case "remember_read_marks": {
      // Stands in for the settings file; sessionStorage survives a page reload like a file survives a restart,
      // and (unlike localStorage) is not what the app's own page copy uses.
      const k = `preview-read-marks.${args?.account}`;
      let saved: Record<string, number> = {};
      try { saved = JSON.parse(sessionStorage.getItem(k) ?? "{}"); } catch { /* start empty */ }
      for (const [id, at] of Object.entries((args?.marks ?? {}) as Record<string, number>)) saved[id] = Math.max(saved[id] ?? at, at);
      try { sessionStorage.setItem(k, JSON.stringify(saved)); } catch { /* the preview has no file either */ }
      return saved;
    }
    case "announcements":
      if (view === "offline") throw "Could not reach the Emberlight server.";
      if (view === "loading") return new Promise(() => {});
      await wait(400);
      return view === "fresh" ? [] : announcements;
    case "guild_events":
      if (view === "offline") throw "Could not reach the Emberlight server.";
      await wait(400);
      return state.notices
        .filter((n) => (args?.kind === "official" ? n.category === 4 : n.category !== 4) && !n.cancelled)
        .sort((a, b) => a.start - b.start)
        .map((n) => ({ scope: n.scope, id: n.id, kind: (["", "expedition", "help", "rp", "official"] as const)[n.category], title: n.title, location: n.location || null, body: n.body, start: n.start, expires: n.expires, author: n.author, authorName: n.author.split("-")[0], story: n.story === true, canReply: n.expires > now(), authorCharacterId: null, groupSize: n.groupSize ?? null, expect: n.expect ?? "", answers: n.joining === undefined ? undefined : { joining: n.joining }, ownReplies: [...(mockAnswers[`${n.scope}/${n.id}`] ?? new Map()).entries()].map(([characterId, response]) => ({ characterId, response })) }));
    case "answer_event": {
      // The server keeps one answer per character and event; the newest wins.
      if (view === "offline") throw "Could not reach the Emberlight server.";
      await wait(300);
      if (args?.response !== "I will join" && args?.response !== "Unable to attend") throw "That is not an answer the server takes.";
      const key = `${args.scope}/${args.id}`;
      const kept = mockAnswers[key] ?? new Map<number, string>();
      kept.set(args.characterId as number, args.response as string);
      mockAnswers[key] = kept;
      return { characterId: args.characterId, response: args.response };
    }
    case "open_link":
      return;
    case "characters":
      if (view === "offline") throw "Could not reach the Emberlight server.";
      if (view === "loading") return new Promise(() => {});
      await wait(300);
      return characters;
    case "sign_out":
      state = { ...state, signedIn: false, settings: { ...state.settings, memberName: null, discordId: null } };
      return state;
    case "refresh_account":
      await wait(300);
      state = { ...state, settings: { ...state.settings, memberName: "Wayfarer", discordId: "123456789012345678" } };
      return state;
    case "close_window":
      return;
  }
  throw `unknown command ${cmd}`;
}
