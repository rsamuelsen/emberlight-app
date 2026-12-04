import type { SyncReport } from "./api";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What was sent, in words: "2 notices, 1 reply and 3 profession updates". */
export function sentList(report: SyncReport) {
  const s = report.sent ?? { notices: 0, replies: 0, removals: 0, professions: 0 };
  const parts = [
    s.notices && count(s.notices, "notice", "notices"),
    s.replies && count(s.replies, "reply", "replies"),
    s.removals && count(s.removals, "removal", "removals"),
    s.professions && count(s.professions, "profession update", "profession updates"),
    s.bankScans && count(s.bankScans, "guild bank log", "guild bank logs"),
  ].filter(Boolean) as string[];
  // A report saved by an older Companion has only the total.
  if (!parts.length && report.stored > 0) parts.push(count(report.stored, "update", "updates"));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "";
}

export function syncRecovery(report: SyncReport | null): "signin" | "characters" | "retry" {
  const text = [report?.error, ...(report?.rejected ?? [])].join(" ").toLowerCase();
  if (/sign.?in|session|unauthori|401|expired.*token/.test(text)) return "signin";
  if (/character|verif|not.*yours|ownership/.test(text)) return "characters";
  return "retry";
}

/** The same in one short line, for the main window (Companion 1.0.0). */
export function syncShort(report: SyncReport | null) {
  if (!report) return "Not synced yet.";
  if (report.error) return "Nothing was lost. See Error details below.";
  const list = sentList(report);
  const sent = list ? `Sent ${list}.` : report.addonFiles === 0 ? "The addon has not saved anything in this game folder yet." : "Nothing new to send.";
  return `${sent} ${report.downloaded !== null ? "You have the latest guild events." : "New guild events arrive after the game closes."}`;
}
