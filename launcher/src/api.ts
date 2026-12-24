import { invoke } from "@tauri-apps/api/core";

export interface Notice {
  scope: string;
  id: string;
  owner: string;
  author: string;
  revision: number;
  created: number;
  expires: number;
  start: number;
  category: number;
  cancelled: boolean;
  title: string;
  location: string;
  body: string;
  ownReplies?: OwnReply[];
  authorName?: string | null;
  /** The member's own character that hosts this event (it cannot answer it). */
  authorCharacterId?: number | null;
  /** False once the server takes no more answers (an event that ended). */
  canReply?: boolean;
  /** A Story Event: an official event (category 4) the server marks as one (19 November 2026). */
  story?: boolean;
  /** The host's suggested group size (29 November 2026): a guide, never a limit. Server events only. */
  groupSize?: number | null;
  /** The host's "What to expect" line, "" when none. Server events only. */
  expect?: string;
  /** How many said "I will join". Server events only. */
  joining?: number;
}

/** One answer of the member's own: which character gave it, and "I will join" or "Unable to attend". */
export interface OwnReply { response: string; characterId?: number | null }

export interface Settings {
  wowRoot: string | null;
  flavor: string;
  server: string;
  memberName: string | null;
  discordId: string | null;
  autoUpdateAddon: boolean;
  keepInTray: boolean;
  /** Moved off the finished Forever beta, which had the addon: install it in Forever once. */
  installAddonAfterMove?: boolean;
}

export interface WowStatus {
  root: string | null;
  problem: string | null;
  flavors: string[];
  /** The game folders that are WoW: Forever, whatever their name (never the finished beta). */
  forever?: string[];
  emberlight: string | null;
  version?: string | null;
  accounts: string[];
  gameRunning: boolean;
  /** The game programs still running. */
  running: string[];
  /** "Name-Realm" of characters played lately with the addon turned off at character select (1.0.0). */
  addonOff?: string[];
  /** Folders in AddOns that look like an unused second copy of the addon (1.0.0). */
  addonCopies?: string[];
}

export interface SyncReport {
  at: number;
  uploaded: number;
  stored: number;
  rejected: string[];
  downloaded: number | null;
  note: string | null;
  error: string | null;
  /** What the website took, by kind (Companion 0.4.6). */
  sent?: { notices: number; replies: number; removals: number; professions: number; bankScans?: number };
  /** Emberlight saved-data files found in the game folder; 0 means the addon never ran there. */
  addonFiles?: number | null;
}

export interface AddonStatus {
  installed: string | null;
  previous: string | null;
}

export interface AddonCheck {
  at: number;
  message: string;
  error: boolean;
  kind: "current" | "available" | "installed" | "restored" | "unpublished" | "failed" | "";
  /** The guild's newest published version, when known. */
  latest: string | null;
}

export interface Overview {
  settings: Settings;
  signedIn: boolean;
  wow: WowStatus;
  addon: AddonStatus;
  lastAddonCheck: AddonCheck | null;
  notices: Notice[];
  archiveWritten: number | null;
  lastSync: SyncReport | null;
  watching: boolean;
  launchState?: "idle" | "starting" | "waiting" | "ingame" | "failed";
  launchProblem?: string | null;
  launcherVersion: string;
}

export interface UpdateProgress { stage: "downloading" | "installing" | "failed"; downloaded?: number; total?: number | null; }

export interface LauncherUpdate {
  version: string;
  notes: string | null;
}

export interface Claim {
  id: number;
  name: string;
  status: "pending" | "verified" | "refused";
  method: string | null;
  createdAt: number;
  reason?: string | null;
  /** The member's main character (listed first when answering an event). */
  main?: boolean;
}

/** An event from the server (`GET /v1/events`): official, or a member's adventure. */
export interface GuildEvent {
  scope: string;
  id: string;
  kind: "official" | "expedition" | "help" | "rp";
  title: string;
  location: string | null;
  body: string;
  start: number;
  expires: number;
  author: string;
  authorName: string | null;
  /** The signed-in member's own answers (empty on older servers). */
  ownReplies?: OwnReply[];
  authorCharacterId?: number | null;
  canReply?: boolean;
  /** A Story Event (false or missing on older servers). */
  story?: boolean;
  /** Missing on older servers. */
  answers?: { joining: number } | null;
  groupSize?: number | null;
  expect?: string;
}

export interface CharactersView {
  realm: string;
  realms: string[];
  mine: Claim[];
  found: { firstName: string; surname: string | null; name: string; realm: string }[];
}

export const inTauri = "__TAURI_INTERNALS__" in window;

/** The guild's server (store.rs DEFAULT_SERVER). */
export const DEFAULT_SERVER = "https://emberlightrp.com";
/** The guild website, on the same address as its server. */
export const WEBSITE = DEFAULT_SERVER;
/** The member portal, where events, characters and everything else are read and answered. */
export const PORTAL = `${WEBSITE}/portal`;
/** Steps for "Windows blocked the update" (Smart App Control), in the public install guide. */
export const BLOCKED_UPDATE_HELP = "https://github.com/rsamuelsen/emberlight-app/blob/main/INSTALL-WINDOWS.md#if-windows-blocks-the-installer-or-an-update";
/** My characters on the portal. With a name the Companion found in the game's files, the portal fills it in. */
/** One event on the member portal, as the website links it. */
export const eventUrl = (event: { scope: string; id: string }) => `${PORTAL}/events?event=${encodeURIComponent(event.scope)}/${encodeURIComponent(event.id)}`;
export const charactersUrl = (name?: string) => `${PORTAL}/characters${name ? `?name=${encodeURIComponent(name)}` : ""}`;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri && import.meta.env.DEV) {
    const mock = await import("./dev-mock");
    return mock.handle(cmd, args) as Promise<T>;
  }
  return invoke<T>(cmd, args);
}

export const api = {
  notify: (title: string, body: string) => call<void>("notify", { title, body }),
  desktopSettings: () => call<boolean>("desktop_settings"),
  setAutostart: (on: boolean) => call<boolean>("set_autostart", { on }),
  updateTray: (nextEvent: string | null, alert: boolean) => call<void>("update_tray", { nextEvent, alert }),
  openAddonsFolder: () => call<void>("open_addons_folder"),
  overview: () => call<Overview>("overview"),
  saveSettings: (wowRoot: string | null, flavor: string, server: string) => call<Overview>("save_settings", { wowRoot, flavor, server }),
  signIn: (token: string) => call<Overview>("sign_in", { token }),
  signInDiscord: () => call<Overview>("sign_in_discord"),
  cancelSignIn: () => call<void>("cancel_sign_in"),
  signOut: () => call<Overview>("sign_out"),
  refreshAccount: () => call<Overview>("refresh_account"),
  characters: () => call<CharactersView>("characters"),
  /** Official events, for the reminders and the tray's "next event" only (no events page since 1.0.0). */
  guildEvents: (kind: "official" | "member") => call<GuildEvent[]>("guild_events", { kind }),
  openLink: (url: string) => call<void>("open_link", { url }),
  syncNow: () => call<Overview>("sync_now"),
  updateAddon: () => call<Overview>("update_addon"),
  checkAddon: () => call<Overview>("check_addon"),
  setAutoUpdateAddon: (on: boolean) => call<Overview>("set_auto_update_addon", { on }),
  setKeepInTray: (on: boolean) => call<Overview>("set_keep_in_tray", { on }),
  restoreAddon: () => call<Overview>("restore_addon"),
  launcherUpdate: () => call<LauncherUpdate | null>("launcher_update"),
  installLauncherUpdate: () => call<void>("install_launcher_update"),
  play: () => call<Overview>("play"),
  closeWindow: () => call<void>("close_window"),
};

/** Links always open in the member's own browser, never inside the Companion. */
export function openInBrowser(url: string) {
  if (inTauri) api.openLink(url).catch(() => undefined);
  else window.open(url, "_blank", "noopener");
}

export const FLAVOR_NAMES: Record<string, string> = {
  _retail_: "Retail",
  _forever_: "WoW: Forever",
  _classic_: "Classic",
  _classic_era_: "Classic Era",
  _ptr_: "Test realm",
  _xptr_: "Test realm",
  _beta_: "Beta",
};

/** Only released Forever clients belong in the Companion's game-version controls. The Forever
 *  beta closed at launch (4 November 2026) and is never offered. */
export const foreverFlavors = (wow: WowStatus) => wow.flavors
  .filter(f => f === "_forever_" || wow.forever?.includes(f))
  .sort((a, b) => Number(b === "_forever_") - Number(a === "_forever_"));

export const flavorName = (f: string, forever: string[] = []) =>
  f === "_forever_" || forever.includes(f) ? "WoW: Forever" : FLAVOR_NAMES[f] ?? f.replace(/^_|_$/g, "").replace(/_/g, " ");
