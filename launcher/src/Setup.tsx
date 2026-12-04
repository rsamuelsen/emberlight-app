import { useState } from "react";
import { api, charactersUrl, flavorName, foreverFlavors, inTauri, openInBrowser, type CharactersView, type Overview } from "./api";
import { External } from "./Icons";

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong.");

/** Remembered in this app's own storage once the first-start screen has been finished or left. */
const DONE_KEY = "emberlight.setup-done";
export const setupDone = () => {
  try { return localStorage.getItem(DONE_KEY) === "1"; } catch { return false; }
};
const rememberDone = () => {
  try { localStorage.setItem(DONE_KEY, "1"); } catch { /* Without storage the screen shows again while something is missing. */ }
};

/** What the first start sets up, and whether each part is in place. */
export function setupState(overview: Overview, characters: CharactersView | null) {
  const folder = !!overview.wow.root && !overview.wow.problem;
  return {
    folder,
    addon: folder && !!overview.addon.installed,
    account: overview.signedIn,
    character: overview.signedIn && !!characters?.mine.some((c) => c.status !== "refused"),
  };
}

interface Props {
  overview: Overview;
  onUpdate: (o: Overview) => void;
  characters: CharactersView | null;
  onDone: () => void;
}

/** The first start: four steps on one screen, each with its own button. Any step can wait. */
export function Setup({ overview, onUpdate, characters, onDone }: Props) {
  const { wow, addon, signedIn, settings } = overview;
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const state = setupState(overview, characters);
  const flavors = foreverFlavors(wow);
  const ready = state.folder && state.addon && state.account && state.character;
  const finish = () => { rememberDone(); onDone(); };

  async function run<T>(what: string, action: () => Promise<T>, apply: (value: T) => void) {
    setBusy(what);
    setProblem(null);
    try { apply(await action()); } catch (e) { setProblem(message(e)); } finally { setBusy(null); }
  }

  async function chooseFolder() {
    let picked: string | null = null;
    if (inTauri) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const answer = await open({ directory: true, title: "World of Warcraft folder" });
      picked = typeof answer === "string" ? answer : null;
    } else if (import.meta.env.DEV) {
      picked = "C:\\Program Files (x86)\\World of Warcraft";
    }
    if (picked) run("folder", () => api.saveSettings(picked, settings.flavor, settings.server), onUpdate);
  }

  const step = (n: number, done: boolean, title: string, note: string, action?: React.ReactNode) => (
    <div className="row">
      <span className={`step${done ? " is-done" : ""}`} aria-label={done ? "Done" : `Step ${n}`}>{done ? "✓" : n}</span>
      <div className="row-text">{title}<small>{note}</small></div>
      {action}
    </div>
  );

  return (
    <main className="page setup">
      <h1>Welcome</h1>
      <p className="under">The Companion keeps the Emberlight addon up to date and syncs your guild data when the game closes. It never sees your Discord or Battle.net password.</p>

      <section className="block" aria-label="Setup steps">
        {step(1, state.folder, state.folder ? "World of Warcraft found" : "Find World of Warcraft",
          state.folder ? wow.root ?? "" : wow.problem ?? "Choose the folder the game is installed in.",
          <button className="btn" disabled={!!busy} onClick={chooseFolder}>{busy === "folder" ? "Saving" : state.folder ? "Change" : "Choose"}</button>)}
        {state.folder && flavors.length > 1 && (
          <div className="row is-sub">
            <label className="row-text" htmlFor="setup-flavor">Game version</label>
            <select id="setup-flavor" value={settings.flavor} disabled={!!busy} onChange={(e) => run("folder", () => api.saveSettings(settings.wowRoot, e.target.value, settings.server), onUpdate)}>
              {flavors.map((f) => <option key={f} value={f}>{flavorName(f, wow.forever)}</option>)}
            </select>
          </div>
        )}
        {step(2, state.addon, state.addon ? "Emberlight addon installed" : "Install the Emberlight addon",
          state.addon ? `Version ${addon.installed}` : !state.folder ? "Find the game first." : wow.gameRunning ? "Close World of Warcraft first." : "It goes into the game's AddOns folder. Nothing else changes.",
          !state.addon && <button className="btn" disabled={!!busy || !state.folder || wow.gameRunning} onClick={() => run("addon", api.updateAddon, onUpdate)}>{busy === "addon" ? "Installing" : "Install"}</button>)}
        {step(3, state.account, state.account ? `Signed in as ${settings.memberName ?? "a guild member"}` : "Sign in with Discord",
          state.account ? "The Companion knows you are in the guild." : busy === "discord" ? "Finish signing in in your browser, then come back here." : "Use the Discord account you have in the Emberlight server.",
          !state.account && (busy === "discord"
            ? <button className="btn" onClick={() => api.cancelSignIn()}>Cancel</button>
            : <button className="btn is-gold" disabled={!!busy || !settings.server} onClick={() => run("discord", api.signInDiscord, onUpdate)}>Sign in</button>))}
        {step(4, state.character, state.character ? "Character linked" : "Link your character",
          !signedIn ? "Sign in first." : state.character ? "More characters can be linked on the member portal." : "On the member portal. An officer checks it; you don't need to wait.",
          signedIn && !state.character && <button className="btn" onClick={() => openInBrowser(charactersUrl(characters?.found.length === 1 ? characters.found[0].name : undefined))}>Link<External /></button>)}
      </section>

      {problem && <p className="note is-problem" role="alert">{problem}</p>}

      <div className="setup-foot">
        {!ready && <button className="link" onClick={finish}>Set up later</button>}
        <span className="titlebar-space" />
        <button className="play is-small" disabled={busy === "discord"} onClick={finish}>{ready ? "Open Emberlight" : "Continue"}</button>
      </div>
    </main>
  );
}
