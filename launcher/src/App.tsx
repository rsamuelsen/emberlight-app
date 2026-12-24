import { useCallback, useEffect, useRef, useState } from "react";
import { api, BLOCKED_UPDATE_HELP, charactersUrl, eventUrl, inTauri, openInBrowser, PORTAL, type LauncherUpdate, type Overview, type UpdateProgress } from "./api";
import { checkNotifications, clearReminderSession } from "./notifications";
import { Settings } from "./Settings";
import { Setup, setupDone, setupState } from "./Setup";
import { useGuildData } from "./useGuildData";
import { syncRecovery, syncShort } from "./syncStatus";
import { eventWhen, syncedWhen, useNow } from "./time";
import { isNewer } from "./versions";
import { External } from "./Icons";
import crest from "./assets/crest.png";
import flame from "./assets/flame.png";

/** The website did not answer: no connection, or a server error page (5xx). */
const unreachable = (text: string | null | undefined) => !!text && /could not reach the emberlight server|refused the request \(5\d\d/i.test(text);
/** "Alice" from "Alice-ArgentDawn" (character names never hold a hyphen). */
const characterName = (full: string) => full.split("-")[0];
const nameList = (names: string[]) => names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong.");

async function windowAction(action: "minimize") {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow()[action]();
}

/** A wrench for Settings: open jaw at the top right, handle to the bottom left. */
const WRENCH = "M12.4 4.3a4.2 4.2 0 0 0-4.5 5.6l-5 5a1.6 1.6 0 0 0 2.3 2.3l5-5a4.2 4.2 0 0 0 5.6-4.5l-2.5 2.5-2.4-.5-.5-2.4z";

/** The title bar: crest and name (dragging moves the window), Settings, minimise and close. */
function TitleBar({ onSettings, settingsOpen }: { onSettings?: () => void; settingsOpen?: boolean }) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <img className="titlebar-crest" src={crest} alt="" data-tauri-drag-region />
      <span className="titlebar-name" data-tauri-drag-region>Emberlight<small data-tauri-drag-region>Companion</small></span>
      <span className="titlebar-space" data-tauri-drag-region />
      {onSettings && (
        <button className={`stud${settingsOpen ? " is-on" : ""}`} aria-label="Settings" aria-pressed={settingsOpen} title="Settings" onClick={onSettings}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d={WRENCH} /></svg>
        </button>
      )}
      <button className="stud" aria-label="Minimise" onClick={() => windowAction("minimize")}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 H9.5" /></svg>
      </button>
      <button className="stud" aria-label="Close" onClick={() => (inTauri ? api.closeWindow() : undefined)}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3 L9 9 M9 3 L3 9" /></svg>
      </button>
    </header>
  );
}

interface Attention { key: string; tone: "bad" | "warn"; title: string; note?: string; action?: { label: string; run: () => void; external?: boolean; disabled?: boolean } }

/**
 * Emberlight Companion 1.0.0 (December 2026): a small sync tool. One window with Play, the guild
 * sync, the addon's and the Companion's versions, and a "Needs your attention" box that only
 * appears when something is wrong. Events, announcements and characters are read on the member
 * portal and in game; there are no pages for them here any more.
 */
export function App() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const authEpoch = useRef(0);
  const signingOut = useRef(false);
  const applyOverview = (next: Overview) => { if (!signingOut.current) setOverview(next); };
  const [busy, setBusy] = useState<"sync" | "play" | "addon" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<"main" | "settings">("main");
  // The first-run screen: decided once, when the app opens, and shown until the member leaves it.
  const [guide, setGuide] = useState<boolean | null>(null);
  const now = useNow();
  const [notificationRevision, setNotificationRevision] = useState(0);
  const [launchProgress, setLaunchProgress] = useState<UpdateProgress | null>(null);
  useEffect(() => {
    const changed = () => setNotificationRevision(n => n + 1);
    window.addEventListener("emberlight-notification-settings", changed);
    return () => window.removeEventListener("emberlight-notification-settings", changed);
  }, []);

  // Each overview refresh also asks the guild-data cache to refresh stale information.
  const [refreshed, setRefreshed] = useState(0);
  const overviewRead = useRef<Promise<void> | null>(null);
  const refresh = useCallback(() => {
    if (overviewRead.current) return overviewRead.current;
    const epoch = authEpoch.current;
    const read = api.overview().then(next => { if (epoch === authEpoch.current && !signingOut.current) setOverview(next); }, e => setProblem(message(e))).finally(() => { overviewRead.current = null; });
    overviewRead.current = read;
    setRefreshed(n => n + 1);
    return read;
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV || inTauri) return;
    import("./dev-mock").then(({ previewView }) => {
      if (previewView === "settings") setView("settings");
      if (new URLSearchParams(location.search).get("state") === "syncing") act("sync", api.syncNow);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (inTauri) {
      import("@tauri-apps/api/event").then(async ({ listen }) => {
        const stop = await listen("overview-changed", refresh);
        if (disposed) stop(); else unlisten = stop;
      });
    }
    return () => { disposed = true; window.removeEventListener("focus", refresh); unlisten?.(); };
  }, [refresh]);

  const signedInNow = overview?.signedIn ?? false;
  const account = signedInNow ? overview?.settings.discordId ?? overview?.settings.memberName ?? "signed-in" : null;
  const notificationAccount = signedInNow ? overview?.settings.discordId ?? null : null;
  const guild = useGuildData(account, refreshed);
  const { characters, official, charactersProblem } = guild;
  const accountRead = useRef(false);
  useEffect(() => {
    if (!signedInNow) { accountRead.current = false; clearReminderSession(); return; }
    if (!accountRead.current) { accountRead.current = true; const epoch = authEpoch.current; api.refreshAccount().then(next => { if (epoch === authEpoch.current && !signingOut.current) setOverview(next); }, () => undefined); }
  }, [signedInNow]);
  useEffect(() => { clearReminderSession(); }, [notificationAccount]);
  // Reminders and new-event alerts keep working with no events page: they come from the server's list.
  useEffect(() => { if (official && notificationAccount) void checkNotifications(official, now, notificationAccount); }, [official, now, notificationAccount, notificationRevision]);
  const nextEvent = signedInNow ? official?.filter(e => e.start > now).sort((a, b) => a.start - b.start)[0] ?? null : null;
  // The tray's red mark: the sync failed or something in "Needs your attention" is red.
  const trayAlert = !!overview && (!overview.signedIn || !!overview.lastSync?.error || !overview.wow.root || !!overview.wow.problem || !overview.addon.installed
    || !!overview.wow.addonOff?.length || unreachable(charactersProblem) || !!characters?.found.length || !!characters?.mine.some(c => c.status === "refused"));
  useEffect(() => {
    api.updateTray(nextEvent ? "Next event: " + nextEvent.title : null, trayAlert).catch(() => undefined);
  }, [nextEvent, trayAlert]);

  const [signingIn, setSigningIn] = useState(false);
  const signIn = async () => {
    if (signingOut.current) return false;
    setSigningIn(true); setProblem(null);
    try { setOverview(await api.signInDiscord()); return true; } catch (e) { setProblem(message(e)); return false; } finally { setSigningIn(false); }
  };
  // "Sign in again" after a failed sync: sign in, then sync at once, so the member sees a fresh result.
  const signInAndSync = async () => { if (await signIn()) await act("sync", api.syncNow); };
  const signOut = async () => {
    signingOut.current = true; authEpoch.current++;
    clearReminderSession();
    setOverview(o => o ? { ...o, signedIn: false } : o);
    try { const next = await api.signOut(); setOverview(next); return next; }
    catch (e) { refresh(); throw e; }
    finally { signingOut.current = false; }
  };

  // When the Companion opens: update the addon if the guild published a newer version (at most
  // hourly), then sync, unless the game is running or it synced a moment ago.
  const opened = useRef(false);
  const [addonNote, setAddonNote] = useState<string | null>(null);
  const [launcherUpdate, setLauncherUpdate] = useState<LauncherUpdate | null>(null);
  const [launcherChecked, setLauncherChecked] = useState(false);
  const launcherResult = (update: LauncherUpdate | null) => { setLauncherUpdate(update); setLauncherChecked(true); };
  useEffect(() => {
    if (!overview || opened.current) return;
    opened.current = true;
    const nowSecs = Date.now() / 1000;
    const idle = !overview.watching && !overview.wow.gameRunning && !overview.wow.problem;
    // After the move off the finished beta the addon may be missing in Forever: put it there too.
    const wanted = !!overview.addon.installed || !!(overview.settings.installAddonAfterMove && overview.settings.autoUpdateAddon);
    const due = wanted && !overview.wow.problem && !(overview.lastAddonCheck && nowSecs - overview.lastAddonCheck.at < 3600);
    const recent = overview.lastSync && nowSecs - overview.lastSync.at < 300;
    const sync = idle && overview.signedIn && !recent;
    (async () => {
      if (due) await addonUpdate(overview, idle);
      if (sync) await act("sync", api.syncNow);
      // Last, and quietly: a newer Companion is offered, never installed without the member's press.
      api.launcherUpdate().then(launcherResult, () => undefined);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview]);

  /** Installs a newer addon by itself when the member allows it and the game is closed;
   *  otherwise only looks, so Versions can say a new version is ready. */
  async function addonUpdate(o: Overview, idle: boolean) {
    if (idle && o.settings.autoUpdateAddon) {
      const before = o.addon.installed;
      const after = await act("addon", api.updateAddon, true);
      if (after && after.addon.installed !== before && after.lastAddonCheck) setAddonNote(after.lastAddonCheck.message);
    } else {
      await act("addon", api.checkAddon, true);
    }
  }

  // While the app keeps running (in the tray, for days), look again every four hours.
  const latest = useRef(overview);
  latest.current = overview;
  useEffect(() => {
    const timer = window.setInterval(() => {
      const o = latest.current;
      if (!o) return;
      if ((o.addon.installed || o.settings.installAddonAfterMove) && !o.wow.problem) addonUpdate(o, !o.watching && !o.wow.gameRunning);
      api.launcherUpdate().then(launcherResult, () => undefined);
    }, 4 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Runs an action; a quiet one (the automatic addon check) keeps its failure in Settings only. */
  async function act(kind: "sync" | "play" | "addon", action: () => Promise<Overview>, quiet = false) {
    setBusy(kind);
    setProblem(null);
    try {
      const epoch = authEpoch.current;
      const next = await action();
      if (epoch === authEpoch.current && !signingOut.current) setOverview(next);
      if (kind === "sync") guild.refresh(true);
      return next;
    } catch (e) {
      if (!quiet) setProblem(message(e));
      if (quiet) refresh();
      return null;
    } finally {
      setBusy(null);
    }
  }

  // The Companion updates itself in the background (Windows: the installer runs hidden, then the
  // Companion opens again by itself). Only the progress here shows it is happening.
  const [updatingLauncher, setUpdatingLauncher] = useState(false);
  const installLauncher = async () => {
    setUpdatingLauncher(true);
    setProblem(null);
    setLaunchProgress({ stage: "downloading", downloaded: 0, total: null });
    try {
      await api.installLauncherUpdate();
    } catch (e) {
      setProblem(message(e));
      setUpdatingLauncher(false);
      setLaunchProgress(null);
    }
  };
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/event").then(({ listen }) => listen<UpdateProgress>("launcher-update-progress", ({ payload }) => {
      setLaunchProgress(payload.stage === "failed" ? null : payload); setUpdatingLauncher(payload.stage !== "failed");
    })).then(stop => { if (disposed) stop(); else unlisten = stop; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const installAddon = async () => {
    setAddonNote(null);
    const after = await act("addon", api.updateAddon);
    if (after?.lastAddonCheck) setAddonNote(after.lastAddonCheck.message);
  };

  useEffect(() => {
    if (!overview || guide !== null) return;
    const forced = import.meta.env.DEV && new URLSearchParams(location.search).get("view") === "setup";
    const ready = setupState(overview, null);
    setGuide(forced || (!setupDone() && !(ready.folder && ready.addon && ready.account)));
  }, [overview, guide]);

  if (!overview) return (
    <div className="frame is-loading">
      <TitleBar />
      <div className="loading">
        <img src={crest} alt="" width="72" height="72" />
        <p role="status">{problem ? "Could not open Emberlight Companion." : "Opening Emberlight Companion…"}</p>
        {problem && <><p className="loading-problem">{problem}</p><button className="btn" onClick={refresh}>Try again</button></>}
      </div>
    </div>
  );

  if (guide) return (
    <div className="frame">
      <TitleBar />
      <Setup overview={overview} onUpdate={applyOverview} characters={characters} onDone={() => setGuide(false)} />
    </div>
  );

  if (view === "settings") return (
    <div className="frame">
      <TitleBar onSettings={() => setView("main")} settingsOpen />
      <Settings
        overview={overview}
        onUpdate={applyOverview}
        onBack={() => setView("main")}
        launcherUpdate={launcherUpdate}
        onLauncherUpdate={launcherResult}
        onInstallLauncher={installLauncher}
        updatingLauncher={updatingLauncher}
        onSignOut={signOut}
        onSetup={() => { setView("main"); setGuide(true); }}
      />
    </div>
  );

  const { wow, signedIn, settings, lastSync, addon, lastAddonCheck } = overview;
  const gameFound = !!wow.root && !wow.problem;
  const inGame = overview.watching || wow.gameRunning;
  const waiting = overview.launchState === "waiting" || overview.launchState === "starting";
  const closeFirst = inGame || waiting;
  const playLabel = busy === "play" || overview.launchState === "starting" ? "Starting the game" : inGame ? "In game" : waiting ? "Waiting for the game" : overview.launchProblem ? "Try again" : "Play";
  const playNote = overview.launchProblem && !busy
    ? overview.launchProblem
    : !gameFound
      ? "Choose your World of Warcraft folder first."
      : updatingLauncher
        ? "Play waits until the update is done."
        : inGame
          ? "The Companion syncs as soon as the game closes."
          : "Your guild data syncs by itself when the game closes.";
  // The next guild event takes the place of the plain line under Play when nothing else needs saying.
  const showNext = !!nextEvent && !(overview.launchProblem && !busy) && gameFound && !updatingLauncher && !inGame;
  const play = () => (!gameFound ? setView("settings") : inGame || busy || waiting ? undefined : act("play", api.play));

  // Guild sync, in words.
  const syncTone = !signedIn ? "idle" : busy === "sync" || busy === "play" ? "busy" : lastSync?.error ? "bad" : inGame ? "idle" : lastSync ? "ok" : "idle";
  const syncLine = busy === "addon"
    ? "Checking the addon"
    : busy === "sync" || busy === "play"
      ? "Syncing"
      : !signedIn
        ? "Not signed in"
        : lastSync?.error
          ? "Could not sync"
          : inGame
            ? "Waiting for you to log out"
            : lastSync
              ? `Synced ${syncedWhen(lastSync.at, now)}`
              : "Not synced yet";
  const recovery = syncRecovery(lastSync);
  const failed = !!(lastSync?.error || lastSync?.rejected.length);
  const syncNote = !signedIn
    ? "Sign in so your guild data can sync."
    : busy
      ? null
      : inGame
        ? "Nothing is sent while you play."
        : syncShort(lastSync);
  const extraNote = !busy && signedIn && !lastSync?.error ? lastSync?.note ?? (lastSync?.rejected.length ? `${lastSync.rejected.length} update${lastSync.rejected.length === 1 ? " was" : "s were"} not accepted.` : null) : null;
  const syncAction = !signedIn ? null : failed
    ? { label: recovery === "signin" ? "Sign in again" : recovery === "characters" ? "Check characters" : "Try again", run: () => recovery === "signin" ? signInAndSync() : recovery === "characters" ? openInBrowser(charactersUrl()) : act("sync", api.syncNow) }
    : inGame ? null : { label: "Sync now", run: () => act("sync", api.syncNow) };

  // Needs your attention: only what stops the sync or the addon from working.
  const attention: Attention[] = [];
  if (!signedIn) attention.push(signingIn
    ? { key: "signin", tone: "bad", title: "Signing in with Discord", note: "Finish signing in in your browser, then come back here.", action: { label: "Cancel", run: () => api.cancelSignIn() } }
    : { key: "signin", tone: "bad", title: "You are not signed in", note: "Sign in with the Discord account you have in the Emberlight server.", action: { label: "Sign in", run: signIn, disabled: signingOut.current || !settings.server } });
  if (signedIn && (unreachable(lastSync?.error) || unreachable(charactersProblem))) attention.push({ key: "offline", tone: "bad", title: "Can’t reach the Emberlight website", note: "Check your internet. Nothing is lost.", // Try again sits on the Guild sync line when the sync failed; otherwise it reads the characters again.
    action: lastSync?.error ? undefined : { label: "Try again", run: () => guild.refresh(true) } });
  if (!gameFound) attention.push({ key: "folder", tone: "bad", title: "World of Warcraft was not found", note: wow.problem ?? "Choose the game folder in Settings.", action: { label: "Choose", run: () => setView("settings") } });
  else if (!addon.installed) attention.push({ key: "addon", tone: "bad", title: "The Emberlight addon is not installed", note: closeFirst ? "Close World of Warcraft first." : "The Companion puts it in the game's AddOns folder.", action: { label: busy === "addon" ? "Installing" : "Install", run: installAddon, disabled: !!busy || closeFirst } });
  const turnedOff = (wow.addonOff ?? []).map(characterName);
  if (gameFound && addon.installed && turnedOff.length) attention.push({ key: "addonoff", tone: "bad", title: `Addon turned off for ${nameList(turnedOff)}`, note: "Turn it on under AddOns at character select." });
  const copies = wow.addonCopies ?? [];
  if (gameFound && copies.length) attention.push({ key: "copies", tone: "warn", title: copies.length === 1 ? `Extra addon copy: ${copies[0]}` : `${copies.length} extra copies of the addon`, note: "The game ignores it. Delete it to avoid mix-ups.", action: { label: "Show folder", run: () => api.openAddonsFolder().catch(e => setProblem(message(e))) } });
  if (signedIn && gameFound && addon.installed && !turnedOff.length && lastSync && !lastSync.error && lastSync.addonFiles === 0) attention.push({ key: "nodata", tone: "warn", title: "The addon has not saved anything yet", note: "Check that it is turned on in game, and that Settings shows WoW: Forever." });
  if (signedIn && characters) {
    for (const c of characters.mine.filter(c => c.status === "refused")) attention.push({ key: `refused-${c.id}`, tone: "bad", title: `${c.name} was not approved`, note: c.reason ?? "An officer did not approve this link.", action: { label: "Fix", run: () => openInBrowser(charactersUrl()), external: true } });
    for (const f of characters.found) attention.push({ key: `found-${f.name}-${f.realm}`, tone: "bad", title: `${f.name} is not linked`, note: `Nothing ${f.name} does in game reaches the guild.`, action: { label: "Link", run: () => openInBrowser(charactersUrl(f.name)), external: true } });
    for (const c of characters.mine.filter(c => c.status === "pending")) attention.push({ key: `pending-${c.id}`, tone: "warn", title: `${c.name} waits for an officer`, note: "Linked on the portal, not checked yet." });
    if (!characters.mine.length && !characters.found.length) attention.push({ key: "none", tone: "warn", title: "No character linked yet", note: "Link the character you play, so it reaches the guild.", action: { label: "Link", run: () => openInBrowser(charactersUrl()), external: true } });
  }
  // Three at most (two and "And N more" when there are more), so Guild sync and the versions always
  // stay in view; the rest waits its turn.
  const shown = attention.length > 3 ? attention.slice(0, 2) : attention;

  // Versions.
  const latestAddon = lastAddonCheck?.latest ?? null;
  const addonNew = !!addon.installed && !!latestAddon && isNewer(latestAddon, addon.installed);
  const percent = launchProgress?.total ? Math.min(100, Math.floor((launchProgress.downloaded ?? 0) / launchProgress.total * 100)) : null;

  return (
    <div className="frame">
      <TitleBar onSettings={() => setView("settings")} />
      <main className="page">
        <p className="who">
          {signedIn ? <>Signed in as <b>{settings.memberName ?? "a guild member"}</b></> : "Not signed in"}
          {gameFound && <> · WoW: Forever</>}
        </p>

        <button className={`play${inGame || waiting || busy === "play" ? " is-quiet" : ""}`} disabled={!!busy || inGame || waiting || updatingLauncher} onClick={play} aria-busy={busy === "play" || waiting}>
          {inGame && <img src={flame} alt="" />}
          <span>{playLabel}</span>
        </button>
        {showNext && nextEvent
          ? <p className="under"><button className="link next-event" title={`${nextEvent.title}, ${eventWhen(nextEvent.start)}`} onClick={() => openInBrowser(eventUrl(nextEvent))}><span>Next: <b>{nextEvent.title}</b> · {eventWhen(nextEvent.start)}</span><External /></button></p>
          : <p className={`under${overview.launchProblem && !busy ? " is-problem" : ""}`} role={overview.launchProblem ? "alert" : undefined}>{playNote}</p>}

        {shown.length > 0 && (
          <section className="attention" aria-label="Needs your attention">
            <h2>Needs your attention</h2>
            {shown.map(item => (
              <div key={item.key} className="row">
                <span className={`dot is-${item.tone}`} aria-hidden="true" />
                <div className="row-text">{item.title}{item.note && <small>{item.note}</small>}</div>
                {item.action && <button className="btn" disabled={item.action.disabled} onClick={item.action.run}>{item.action.label}{item.action.external && <External />}</button>}
              </div>
            ))}
            {attention.length > shown.length && <p className="more">And {attention.length - shown.length} more after these.</p>}
          </section>
        )}

        <section className="block" aria-label="Guild sync">
          <h2>Guild sync</h2>
          <div className="row">
            <span className={`dot is-${syncTone}`} aria-hidden="true" />
            <div className="row-text">
              <span role="status" className="sync-line">{syncLine}</span>
              {syncNote && <small>{syncNote}</small>}
            </div>
            {syncAction && <button className="btn" disabled={!!busy || signingIn} onClick={syncAction.run}>{syncAction.label}</button>}
          </div>
          {signedIn && lastSync?.error && !busy && <details className="details"><summary>Error details</summary><p tabIndex={0}>{lastSync.error}</p></details>}
          {signedIn && !!lastSync?.rejected.length && !busy && <details className="details"><summary>Updates needing attention</summary>{lastSync.rejected.map((reason, index) => <p key={index} tabIndex={0}>{reason}</p>)}</details>}
          {extraNote && <p className="note" role="status">{extraNote}</p>}
          {addonNote && !busy && <p className="note" role="status">{addonNote}</p>}
          {problem && <details className="details is-problem" open><summary>That did not work</summary><p role="alert" tabIndex={0}>{problem}</p>
            {problem.includes("Smart App Control") && (
              <div className="help-steps">
                <p>To update, turn Smart App Control off, press Update again, and (if you like) turn it back on afterwards:</p>
                <ol>
                  <li>Open <b>Windows Security</b> from the Start menu.</li>
                  <li>Choose <b>App &amp; browser control</b>, then <b>Smart App Control settings</b>.</li>
                  <li>Choose <b>Off</b>.</li>
                </ol>
                <p>Your game and your other programs are not affected. If you would rather not change it, keep using this version: it keeps working.</p>
                <button className="link" onClick={() => openInBrowser(BLOCKED_UPDATE_HELP)}>Read the full steps <External /></button>
              </div>
            )}
          </details>}
        </section>

        <section className="block" aria-label="Versions">
          <h2>Versions</h2>
          <div className="row">
            <div className="row-text">Emberlight addon
              {gameFound && addon.installed && (addonNew || lastAddonCheck?.error || lastAddonCheck?.kind === "unpublished") && (
                <small className={lastAddonCheck?.error && !addonNew ? "is-problem" : undefined} title={lastAddonCheck?.message}>
                  {addonNew ? (closeFirst ? "Close the game to update" : settings.autoUpdateAddon ? "Installs by itself when the game is closed" : "A new version is ready") : lastAddonCheck?.error ? "Could not check for updates" : "No guild release yet"}
                </small>
              )}
            </div>
            {!gameFound || !addon.installed ? <span className="faint">Not installed</span> : (
              <span className="version">
                <b>{addon.installed}</b>
                {addonNew ? <><span className="arrow">→</span><b>{latestAddon}</b></> : lastAddonCheck && !lastAddonCheck.error && <span className="tick" aria-label="Up to date">✓</span>}
              </span>
            )}
            {addonNew && <button className="btn" disabled={!!busy || closeFirst} onClick={installAddon}>{busy === "addon" ? "Updating" : "Update"}</button>}
          </div>
          <div className="row">
            <div className="row-text">Companion
              {launcherUpdate && !updatingLauncher && <small>{closeFirst ? "Close the game to update" : "A new version is ready"}</small>}
              {!launcherUpdate && !launcherChecked && <small>Not checked yet</small>}
            </div>
            <span className="version">
              <b>{overview.launcherVersion}</b>
              {launcherUpdate ? <><span className="arrow">→</span><b>{launcherUpdate.version}</b></> : launcherChecked && <span className="tick" aria-label="Up to date">✓</span>}
            </span>
            {launcherUpdate && !updatingLauncher && <button className="btn is-gold" disabled={!!busy || closeFirst} onClick={installLauncher}>Update</button>}
          </div>
          {updatingLauncher && (
            <div className="progress" role="status">
              <div className="progress-line"><span>{launchProgress?.stage === "installing" ? "Installing" : "Downloading"} <b>{launcherUpdate?.version}</b></span>{percent !== null && launchProgress?.stage !== "installing" && <span>{percent}%</span>}</div>
              <div className="bar"><i style={{ width: `${launchProgress?.stage === "installing" ? 100 : percent ?? 8}%` }} /></div>
              <small>The Companion closes for a few seconds and opens again by itself. Nothing to click.</small>
            </div>
          )}
        </section>
      </main>
      <footer className="foot">
        <button className="link" onClick={() => openInBrowser(PORTAL)}>Member portal <External /></button>
        <span className="titlebar-space" />
        <button className="link" onClick={() => setView("settings")}>Settings</button>
      </footer>
    </div>
  );
}
