import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CharactersView, type GuildEvent } from "./api";

const FRESH_FOR = 180_000;
const message = (e: unknown) => typeof e === "string" ? e : e instanceof Error ? e.message : "Could not refresh the guild’s information.";

/**
 * What the Companion still reads from the server since 1.0.0: the member's characters (for the
 * "Needs your attention" box) and the official events (only for reminders and the tray's next
 * event; there is no events page). One in-flight read per resource, account boundaries and a
 * three-minute freshness window.
 */
export function useGuildData(account: string | null, signal: number) {
  const [official, setOfficial] = useState<GuildEvent[] | null>(null);
  const [characters, setCharacters] = useState<CharactersView | null>(null);
  const [charactersProblem, setCharactersProblem] = useState<string | null>(null);
  const cache = useRef<{ account: string | null; stamps: Record<string, number>; pending: Set<string> }>({ account: null, stamps: {}, pending: new Set() });
  const refresh = useCallback((force = false) => {
    const request = cache.current;
    if (!account || request.account !== account) return;
    const read = <T,>(key: string, action: () => Promise<T>, apply: (value: T) => void, failed?: (e: unknown) => void) => {
      if (request.pending.has(key) || (!force && Date.now() - (request.stamps[key] ?? 0) < FRESH_FOR)) return;
      request.pending.add(key);
      request.stamps[key] = Date.now();
      action().then(value => { if (cache.current === request) apply(value); }, e => { if (cache.current === request) failed?.(e); })
        .finally(() => request.pending.delete(key));
    };
    read("official", () => api.guildEvents("official"), setOfficial);
    read("characters", api.characters, c => { setCharacters(c); setCharactersProblem(null); }, e => setCharactersProblem(message(e)));
  }, [account]);
  useEffect(() => {
    cache.current = { account, stamps: {}, pending: new Set() };
    setOfficial(null); setCharacters(null); setCharactersProblem(null);
    refresh();
    const timer = window.setInterval(() => refresh(), FRESH_FOR);
    return () => { window.clearInterval(timer); cache.current = { account: null, stamps: {}, pending: new Set() }; };
  }, [account, refresh]);
  useEffect(() => { refresh(); }, [refresh, signal]);
  return { official, characters, charactersProblem, refresh };
}
