import { api, type Announcement } from "./api";
// Which announcements the member has read. The saved copy lives in the app's own settings file
// (Rust, `remember_read_marks`), because the web page's storage is not reliably written out when
// the app quits or updates. The page's storage below is a fast copy for drawing the list.
const key = (account: string) => `emberlight.read-announcements.${account}`;
const KEEP = 500;
const load = (account: string): Record<string, number> => {
  try { const data = JSON.parse(localStorage.getItem(key(account)) ?? "{}"); return data && typeof data === "object" && !Array.isArray(data) ? data : {}; } catch { return {}; }
};
const save = (account: string, marks: Record<string, number>) => {
  try { localStorage.setItem(key(account), JSON.stringify(Object.fromEntries(Object.entries(marks).slice(-KEEP)))); return true; } catch { return false; }
};
export const announcementUnread = (account: string | null, item: Announcement) => !!account && load(account)[item.id] !== item.editedAt;
export function markAnnouncementRead(account: string | null, item: Announcement): boolean {
  if (!account || !announcementUnread(account, item)) return false;
  const marks = load(account); delete marks[item.id]; marks[item.id] = item.editedAt;
  save(account, marks);
  // Saved for good in the settings file; if that fails the page copy still holds until the app closes.
  api.rememberReadMarks(account, { [item.id]: item.editedAt }).catch(() => undefined);
  return true;
}
/** At sign-in and start-up: bring what the settings file remembers into the page copy, and hand
 *  the file anything only the page copy knows (marks made before Companion 0.4.16). */
export async function restoreReadMarks(account: string): Promise<void> {
  try {
    const own = load(account);
    const saved = await api.rememberReadMarks(account, own);
    save(account, { ...own, ...saved });
  } catch { /* The page copy keeps working on its own. */ }
}
