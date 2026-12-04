import { useEffect, useState } from "react";
import { api, DEFAULT_SERVER, flavorName, foreverFlavors, inTauri, type LauncherUpdate, type Overview } from "./api";
import { notificationSettings, setNotificationSettings, type NotificationSettings } from "./notifications";
import { bugReport } from "./bugReport";

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong.");

interface Props {
  overview: Overview;
  onUpdate: (o: Overview) => void;
  onBack: () => void;
  launcherUpdate: LauncherUpdate | null;
  onLauncherUpdate: (u: LauncherUpdate | null) => void;
  onInstallLauncher: () => void;
  updatingLauncher: boolean;
  onSignOut: () => Promise<Overview>;
  onSetup: () => void;
}

/** Settings, behind the gear: account, game, updates, reminders and help. Changes save as they are made. */
export function Settings({ overview, onUpdate, onBack, launcherUpdate, onLauncherUpdate, onInstallLauncher, updatingLauncher, onSignOut, onSetup }: Props) {
  const { settings, wow, signedIn, addon, lastAddonCheck } = overview;
  const [wowRoot, setWowRoot] = useState(settings.wowRoot ?? "");
  const [server, setServer] = useState(settings.server);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [notify, setNotify] = useState(notificationSettings);
  const [autostart, setAutostart] = useState(false);
  const [autostartRead, setAutostartRead] = useState(false);
  useEffect(() => { api.desktopSettings().then(value => { setAutostart(value); setAutostartRead(true); }, e => setProblem(message(e))); }, []);
  const notificationChange = (next: NotificationSettings) => { setNotificationSettings(next); setNotify(next); };
  const report = bugReport(overview);
  const copyDetails = async () => {
    try { await navigator.clipboard.writeText(report); setDone("Details copied. Account names, IDs and tokens are left out."); }
    catch { setDone("Open “What is copied” below and copy the text by hand."); }
  };

  async function run<T>(what: string, action: () => Promise<T>, apply: (v: T) => void, doneText?: string) {
    setBusy(what);
    setProblem(null);
    setDone(null);
    try {
      apply(await action());
      if (doneText) setDone(doneText);
      return true;
    } catch (e) {
      setProblem(message(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  const save = (root: string, flavor: string, address: string) => run("save", () => api.saveSettings(root || null, flavor, address), onUpdate, "Saved.");
  const rootDirty = wowRoot !== (settings.wowRoot ?? "");
  const serverDirty = server.trim().replace(/\/+$/, "") !== settings.server;
  const flavors = foreverFlavors(wow);
  const gameBusy = wow.gameRunning || overview.watching;

  async function choose() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, title: "World of Warcraft folder", defaultPath: wowRoot || undefined });
    if (typeof picked === "string") {
      setWowRoot(picked);
      save(picked, settings.flavor, settings.server);
    }
  }

  const row = (label: React.ReactNode, note: React.ReactNode, control: React.ReactNode) => (
    <div className="row"><div className="row-text">{label}{note && <small>{note}</small>}</div>{control}</div>
  );
  const check = (label: string, note: string | null, checked: boolean, disabled: boolean, change: (on: boolean) => void) => (
    <label className="row is-check">
      <span className="row-text">{label}{note && <small>{note}</small>}</span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => change(e.target.checked)} />
    </label>
  );

  return (
    <main className="page settings">
      <button className="link back" onClick={onBack}>‹ Back</button>
      <h1>Settings</h1>
      {(problem || done) && <p className={`note${problem ? " is-problem" : ""}`} role="status">{problem ?? done}</p>}

      <section className="block" aria-label="Account">
        <h2>Account</h2>
        {signedIn
          ? row(<>Signed in as <b>{settings.memberName ?? "a guild member"}</b></>, settings.discordId ? `Discord ID ${settings.discordId}` : null,
            <button className="btn" disabled={!!busy} onClick={() => run("signout", onSignOut, onUpdate)}>Sign out</button>)
          : busy === "discord"
            ? row("Signing in", "Finish signing in with Discord in your browser.", <button className="btn" onClick={() => api.cancelSignIn()}>Cancel</button>)
            : row("Not signed in", "Use the Discord account you have in the Emberlight server.",
              <button className="btn is-gold" disabled={!!busy || !settings.server} onClick={() => run("discord", api.signInDiscord, onUpdate)}>Sign in</button>)}
      </section>

      <section className="block" aria-label="Game">
        <h2>Game</h2>
        <div className="row is-stack">
          <div className="row-text">Game folder<small>{wow.root && !wow.problem ? "Found. Only change it if it picked the wrong one." : wow.problem ?? "Not found"}</small></div>
          <div className="field-line">
            <input aria-label="Game folder" value={wowRoot} onChange={(e) => setWowRoot(e.target.value)} placeholder={wow.root ?? "Not found"} spellCheck={false} />
            {inTauri && <button className="btn" disabled={!!busy} onClick={choose}>Choose</button>}
            {rootDirty && <button className="btn" disabled={!!busy} onClick={() => save(wowRoot, settings.flavor, settings.server)}>Save</button>}
          </div>
        </div>
        {row("Game version", null,
          <select aria-label="Game version" value={settings.flavor} disabled={!!busy || !flavors.length} onChange={(e) => save(wowRoot, e.target.value, settings.server)}>
            {(flavors.length ? flavors : ["_forever_"]).map((f) => <option key={f} value={f}>{flavorName(f, wow.forever)}</option>)}
          </select>)}
      </section>

      <section className="block" aria-label="Emberlight addon">
        <h2>Emberlight addon</h2>
        {row(addon.installed ? <>Version <b>{addon.installed}</b></> : "Not installed", lastAddonCheck?.message ?? null,
          wow.root && !wow.problem && <button className="btn" disabled={!!busy || gameBusy} onClick={() => run("addon", api.updateAddon, onUpdate)}>{busy === "addon" ? "Checking" : addon.installed ? "Check now" : "Install"}</button>)}
        {check("Update the addon by itself", "When the Companion opens and the game is closed.", settings.autoUpdateAddon, !!busy, on => run("auto", () => api.setAutoUpdateAddon(on), onUpdate))}
        {addon.previous && wow.root && !wow.problem && row(`Go back to ${addon.previous}`, "If the new version causes trouble.",
          <button className="btn" disabled={!!busy || gameBusy} onClick={() => run("restore", api.restoreAddon, onUpdate)}>{busy === "restore" ? "Going back" : "Go back"}</button>)}
        {gameBusy && <p className="note">Close World of Warcraft to change the addon.{wow.running.length > 0 && ` Still running: ${wow.running.join(", ")}.`}</p>}
      </section>

      <section className="block" aria-label="Emberlight Companion">
        <h2>Emberlight Companion</h2>
        {row(<>Version <b>{overview.launcherVersion}</b></>, launcherUpdate ? `Version ${launcherUpdate.version} is ready.` : null,
          launcherUpdate
            ? <button className="btn is-gold" disabled={!!busy || updatingLauncher || gameBusy || overview.launchState === "waiting" || overview.launchState === "starting"} onClick={() => { onInstallLauncher(); onBack(); }}>Update</button>
            : <button className="btn" disabled={!!busy} onClick={() => run("launcher-check", api.launcherUpdate, (u) => { onLauncherUpdate(u); if (!u) setDone("This is the newest version of Emberlight Companion."); })}>{busy === "launcher-check" ? "Checking" : "Check now"}</button>)}
        {check("Keep running in the tray", "Closing the window keeps it beside the clock, for reminders and updates. Quit from the tray icon.", settings.keepInTray, !!busy, on => run("tray", () => api.setKeepInTray(on), onUpdate))}
        {check("Start with Windows", "Quietly, in the tray.", autostart, !!busy || !autostartRead, on => run("autostart", () => api.setAutostart(on), setAutostart))}
      </section>

      <section className="block" aria-label="Reminders">
        <h2>Reminders</h2>
        {check("New guild event alerts", "When an officer posts a new guild event.", notify.newEvents, false, on => notificationChange({ ...notify, newEvents: on }))}
        {check("My event reminders", "For events you said you will join, while the Companion is running.", notify.myReminders, false, on => notificationChange({ ...notify, myReminders: on }))}
        {row("Remind me", null,
          <select aria-label="Reminder time" value={notify.reminderMinutes} disabled={!notify.myReminders} onChange={e => notificationChange({ ...notify, reminderMinutes: +e.target.value as 15 | 60 })}>
            <option value={15}>15 minutes before</option><option value={60}>1 hour before</option>
          </select>)}
      </section>

      <section className="block" aria-label="Help">
        <h2>Help</h2>
        {row("Copy details for a bug report", "Nothing is sent by this button.", <button className="btn" onClick={copyDetails}>Copy</button>)}
        {row("First-start steps", "Go through the setup screen again.", <button className="btn" onClick={onSetup}>Open</button>)}
        <details className="details"><summary>What is copied</summary><pre tabIndex={0}>{report}</pre>
          <p>Game accounts on this computer: {wow.accounts.length ? wow.accounts.join(", ") : "none yet. Log in once with the addon enabled."} These names are shown only here and are never copied.</p>
        </details>
      </section>

      {/* The guild owns its server address (emberlightrp.com), so members never change it: the server
          address and the sign-in code for a development server are only offered in development builds. */}
      {import.meta.env.DEV && (
        <section className="block" aria-label="Development">
          <h2>Development</h2>
          <div className="row is-stack">
            <div className="row-text">Server address<small>Only in development builds.</small></div>
            <div className="field-line">
              <input aria-label="Server address" value={server} onChange={(e) => setServer(e.target.value)} placeholder={DEFAULT_SERVER} spellCheck={false} />
              {serverDirty && <button className="btn" disabled={!!busy} onClick={() => save(wowRoot, settings.flavor, server)}>Save</button>}
              {!serverDirty && settings.server !== DEFAULT_SERVER && <button className="btn" disabled={!!busy} onClick={() => { setServer(DEFAULT_SERVER); save(wowRoot, settings.flavor, DEFAULT_SERVER); }}>Use default</button>}
            </div>
          </div>
          {!signedIn && (
            <div className="row is-stack">
              <div className="row-text">Sign-in code<small>For testing on a development server.</small></div>
              <div className="field-line">
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Sign-in code" />
                <button className="btn" disabled={!!busy || !token.trim()} onClick={async () => { if (await run("signin", () => api.signIn(token), onUpdate, "Signed in.")) setToken(""); }}>{busy === "signin" ? "Checking" : "Sign in"}</button>
              </div>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
