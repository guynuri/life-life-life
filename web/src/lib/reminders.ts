// Pure reminder rules (SPEC 5). No DOM, no network: "now", the time zone and the reminder time are inputs.
// The send-reminders Edge Function imports this file too, so it is the only copy of these rules. Keep it free of browser and Deno APIs.
import { dueAtMs, isDue, type Person } from "./people.ts";

export const SESSION_LEAD_MS = 10 * 60_000; // [Decided] a session reminder goes out 10 minutes before it starts

// One row per reminder. The dedupe key makes each reminder go out at most once.
export interface Reminder {
  dedupeKey: string;
  fireAt: number;
  title: string;
  body: string;
}

export interface SessionStart {
  id: string;
  start: number;
  taskTitle: string;
}

export interface PlacedSession {
  taskTitle: string;
  start: number;
}

function parts(ms: number, zone: string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", ...options }).formatToParts(ms)) {
    out[part.type] = part.value;
  }
  return out;
}

// Minutes after local midnight in the given zone.
export function localMinutes(ms: number, zone: string): number {
  const p = parts(ms, zone, { hour: "2-digit", minute: "2-digit" });
  return Number(p.hour) * 60 + Number(p.minute);
}

export function formatTime(ms: number, zone: string): string {
  const p = parts(ms, zone, { hour: "2-digit", minute: "2-digit" });
  return `${p.hour}:${p.minute}`;
}

export function formatWhen(ms: number, zone: string): string {
  const p = parts(ms, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute}`;
}

// Sessions that start within the next 10 minutes (SPEC 5). The caller keeps the ones already sent.
export function sessionReminders(sessions: readonly SessionStart[], now: number, zone: string): Reminder[] {
  return sessions
    .filter((s) => now >= s.start - SESSION_LEAD_MS && now < s.start)
    .map((s) => ({
      dedupeKey: `session:${s.id}:${s.start}`,
      fireAt: s.start - SESSION_LEAD_MS,
      title: s.taskTitle,
      body: `Starts at ${formatTime(s.start, zone)}.`,
    }));
}

// Due people, once the reminder time has passed on the day they are due (SPEC 5, 3.2). Due rule: people.ts.
// A reminder is keyed by the due time, so each due instance is reminded once; contacting the person starts a new one.
export function personReminders(people: readonly Person[], now: number, zone: string, reminderMin: number): Reminder[] {
  if (localMinutes(now, zone) < reminderMin) return [];
  return people
    .filter((p) => isDue(p, now))
    .map((p) => ({
      dedupeKey: `person:${p.id}:${dueAtMs(p)}`,
      fireAt: now,
      title: `Contact ${p.name}`,
      body: `Due for contact (tier ${p.tier}).`,
    }));
}

// Today's date in the zone as "YYYY-MM-DD", the same key the moods table uses.
export function localDay(ms: number, zone: string): string {
  const p = parts(ms, zone, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${p.year}-${p.month}-${p.day}`;
}

// Fill in today's mood at 22:00 if the day is still blank. One reminder per local day.
export const MOOD_REMINDER_MIN = 22 * 60;

export function moodReminders(now: number, zone: string, moodSetToday: boolean): Reminder[] {
  if (localMinutes(now, zone) < MOOD_REMINDER_MIN || moodSetToday) return [];
  return [{ dedupeKey: `mood:${localDay(now, zone)}`, fireAt: now, title: "Set today's mood", body: "Pick today's mood color." }];
}

// One batched message per scheduler run (SPEC 5). Returns null when the run placed and unplaced nothing.
export function placementReminder(
  placed: readonly PlacedSession[],
  unplaced: readonly string[],
  now: number,
  zone: string,
  runId: string,
): Reminder | null {
  if (placed.length === 0 && unplaced.length === 0) return null;
  const lines = [
    ...placed.map((p) => `Placed: ${p.taskTitle}, ${formatWhen(p.start, zone)}.`),
    ...unplaced.map((title) => `Could not fit by its deadline: ${title}.`),
  ];
  return { dedupeKey: `placement:${runId}`, fireAt: now, title: "Schedule updated", body: lines.join("\n") };
}

// "HH:MM" from a time input, as minutes after midnight; null when it is not a time of day.
export function parseTimeOfDay(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

export function formatTimeOfDay(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  return `${String(hour).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// SPEC 5: a task with no deadline that becomes unplaced is not announced. Only deadline tasks that newly became unplaced are.
export interface UnplacedTask {
  title: string;
  deadline: string | null;
  wasUnplaced: boolean;
}

export function newlyUnplacedTitles(tasks: readonly UnplacedTask[]): string[] {
  return tasks.filter((t) => !t.wasUnplaced && t.deadline !== null).map((t) => t.title);
}

// SPEC 5: a reminder is sent once a push works. Each failed run is one attempt; the third failed attempt marks it failed.
export const MAX_ATTEMPTS = 3;

export type AttemptOutcome = { state: "sent" } | { state: "failed" } | { state: "retry"; attempts: number };

// attempts: attempts made before this run. delivered: at least one device accepted the push in this run.
export function afterAttempt(attempts: number, delivered: boolean): AttemptOutcome {
  if (delivered) return { state: "sent" };
  const next = attempts + 1;
  return next >= MAX_ATTEMPTS ? { state: "failed" } : { state: "retry", attempts: next };
}

// Daily summary. Two pushes a day, so the plan for the day arrives without opening the app:
// - Morning, at work start (work_settings, 09:00 by default): on a work day, today's work tasks; on a day off, all of today.
// - Evening, at 18:30: today's home tasks still ahead and the people due for contact.
// Each list shows its first 3 items and how many more there are. A summary with nothing in it is not sent.
// A summary is only sent within 3 hours of its time, so a late run (backend down, then back) does not send a stale one.
export const HOME_SUMMARY_MIN = 18 * 60 + 30;
const SUMMARY_WINDOW_MIN = 180;
const SUMMARY_TOP = 3;

export interface SummaryWorkHours {
  startMin: number;
  endMin: number;
  lunchStartMin: number;
  lunchEndMin: number;
}

export interface SummarySession {
  title: string;
  start: number;
  type: string; // "work_day" sessions have no time of day
  conditionPlace: string; // "any" | "work" | "home"
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Sunday to Thursday, in the zone (SPEC 2.4).
export function isWorkDay(ms: number, zone: string): boolean {
  return WEEKDAYS.indexOf(parts(ms, zone, { weekday: "short" }).weekday ?? "") <= 4;
}

// Where a session happens, in the zone. Same rule as the scheduler's sessionPlace, which works in device time.
export function summaryPlace(session: SummarySession, zone: string, work: SummaryWorkHours): "work" | "home" {
  if (session.type === "work_day" || session.conditionPlace === "work") return "work";
  if (session.conditionPlace === "home") return "home";
  const minute = localMinutes(session.start, zone);
  const inWork = isWorkDay(session.start, zone) && minute >= work.startMin && minute < work.endMin;
  const inLunch = minute >= work.lunchStartMin && minute < work.lunchEndMin;
  return inWork && !inLunch ? "work" : "home";
}

export function summaryReminders(
  now: number,
  zone: string,
  work: SummaryWorkHours,
  sessions: readonly SummarySession[],
  duePeople: readonly string[],
): Reminder[] {
  const minute = localMinutes(now, zone);
  const day = localDay(now, zone);
  const today = [...sessions].filter((s) => localDay(s.start, zone) === day).sort((a, b) => a.start - b.start);
  const line = (s: SummarySession) => (s.type === "work_day" ? s.title : `${formatTime(s.start, zone)} ${s.title}`);
  const due = (at: number) => minute >= at && minute < at + SUMMARY_WINDOW_MIN;
  const out: Reminder[] = [];

  if (due(work.startMin)) {
    const workDay = isWorkDay(now, zone);
    const picked = workDay ? today.filter((s) => summaryPlace(s, zone, work) === "work") : today;
    // Home sessions too early for the evening summary (lunch, for one) go in the morning one, so every session is listed once.
    const early = workDay
      ? today.filter((s) => summaryPlace(s, zone, work) === "home" && localMinutes(s.start, zone) < HOME_SUMMARY_MIN - 60)
      : [];
    const body = [
      ...section(workDay ? "Work" : "Tasks", picked.map(line)),
      ...section("Home", early.map(line)),
      ...(workDay ? [] : section("Contact", duePeople)),
    ];
    if (body.length > 0) {
      out.push({ dedupeKey: `summary:morning:${day}`, fireAt: now, title: workDay ? "Work today" : "Today", body: body.join("\n") });
    }
  }
  if (due(HOME_SUMMARY_MIN)) {
    // Home tasks still ahead: anything that started more than an hour ago is left out.
    const home = today.filter((s) => summaryPlace(s, zone, work) === "home" && s.start >= now - 60 * 60_000);
    const body = [...section("Home", home.map(line)), ...section("Contact", duePeople)];
    if (body.length > 0) out.push({ dedupeKey: `summary:home:${day}`, fireAt: now, title: "Home today", body: body.join("\n") });
  }
  return out;
}

// "Work: a, b, c (+2 more)", or nothing for an empty list.
function section(label: string, items: readonly string[]): string[] {
  if (items.length === 0) return [];
  const extra = items.length - SUMMARY_TOP;
  return [`${label}: ${items.slice(0, SUMMARY_TOP).join(", ")}${extra > 0 ? ` (+${extra} more)` : ""}`];
}
