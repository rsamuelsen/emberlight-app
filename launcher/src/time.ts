import { useEffect, useState } from "react";

/** The realm's clock. Every time the Companion shows is server time, like the addon and website. */
export const SERVER_TIME_ZONE = "Europe/Paris";
export const fmtTime = new Intl.DateTimeFormat("en-GB", { timeZone: SERVER_TIME_ZONE, hour: "2-digit", minute: "2-digit" });
const fmtLong = new Intl.DateTimeFormat("en-GB", { timeZone: SERVER_TIME_ZONE, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const calendar = new Intl.DateTimeFormat("en-GB", { timeZone: SERVER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const localCalendar = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const localTime = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const localLong = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const parts = (formatter: Intl.DateTimeFormat, at: number) => Object.fromEntries(formatter.formatToParts(at * 1000).filter(p => p.type !== "literal").map(p => [p.type, p.value]));

/** "20:00 server time (21:00 your time)": the member's own time only when it differs. */
export function serverWhen(at: number, full = false) {
  const server = parts(calendar, at), local = parts(localCalendar, at);
  const differs = ["year", "month", "day", "hour", "minute"].some(k => server[k] !== local[k]);
  const otherDay = ["year", "month", "day"].some(k => server[k] !== local[k]);
  return (full ? fmtLong : fmtTime).format(at * 1000) + " server time" + (differs ? " (" + (otherDay ? localLong : localTime).format(at * 1000) + " your time)" : "");
}

const fmtShort = new Intl.DateTimeFormat("en-GB", { timeZone: SERVER_TIME_ZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "Sat 6 Dec, 20:00 server time": short, for one line under Play. */
export const eventWhen = (at: number) => fmtShort.format(at * 1000) + " server time";

/** Current time in seconds, updated every minute (reminders and the tray's next event). */
export function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    let timer: number;
    const tick = () => { setNow(Math.floor(Date.now() / 1000)); timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000 + 20); };
    timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000 + 20);
    return () => window.clearTimeout(timer);
  }, []);
  return now;
}

/** "2 minutes ago", "at 14:05" (today) or "on 3 Dec, 14:05": when the last sync finished. */
export function syncedWhen(at: number, now = Math.floor(Date.now() / 1000)) {
  const ago = Math.max(0, now - at);
  if (ago < 60) return "just now";
  if (ago < 3600) { const m = Math.floor(ago / 60); return `${m} minute${m === 1 ? "" : "s"} ago`; }
  const d = new Date(at * 1000);
  const clock = localTime.format(d);
  return new Date().toDateString() === d.toDateString() ? `at ${clock}` : `on ${localLong.format(d)}`;
}
