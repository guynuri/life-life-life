// Pure Google Calendar rules (SPEC 1). No DOM, no network. Times are epoch ms.

export interface GoogleEvent {
  id: string;
  summary?: string;
  status?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: { private?: Record<string, string> };
}

export interface Span {
  start: number;
  end: number;
}

// A calendar in the user's list. writable is true for owner and writer access.
export interface CalendarInfo {
  id: string;
  summary: string;
  writable: boolean;
}

// Categories are the calendars the app can write fixed events to, in list order.
export function writableCalendars(calendars: readonly CalendarInfo[]): CalendarInfo[] {
  return calendars.filter((c) => c.writable);
}

// A timed event carries dateTime; an all-day event carries date ("YYYY-MM-DD", end date exclusive).
export type EventTime = { dateTime: string } | { date: string };

export interface EventBody {
  summary: string;
  start: EventTime;
  end: EventTime;
  extendedProperties: { private: Record<string, string> };
  reminders?: { useDefault: boolean };
  colorId?: string;
  transparency?: "opaque" | "transparent";
}

// Google Calendar event colors for task sessions: Blueberry for work, Tangerine for home.
export const PLACE_COLORS = { work: "9", home: "6" } as const;
export type SessionPlace = keyof typeof PLACE_COLORS;

export type SyncDecision = { kind: "keep" } | { kind: "move"; start: number; end: number } | { kind: "deleted" };

// Google wants RFC 3339 without milliseconds.
export function rfc3339(time: number): string {
  return new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// One event per session, titled with the task, linked back to the task and session, colored by where it happens.
export function eventBody(task: { id: string; title: string }, session: { id: string } & Span, place: SessionPlace): EventBody {
  return {
    summary: task.title,
    start: { dateTime: rfc3339(session.start) },
    end: { dateTime: rfc3339(session.end) },
    colorId: PLACE_COLORS[place],
    extendedProperties: { private: { taskId: task.id, sessionId: session.id } },
  };
}

// Work day tasks have no time slot, so their event is all-day on the assigned day. It is marked free, so it never
// blocks time for other tasks or shows as busy to others. The day is the device's local day of the session.
export function allDayEventBody(task: { id: string; title: string }, session: { id: string; start: number }): EventBody {
  const day = new Date(session.start);
  return {
    summary: task.title,
    start: { date: localDate(day) },
    end: { date: localDate(new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) },
    colorId: PLACE_COLORS.work,
    transparency: "transparent",
    extendedProperties: { private: { taskId: task.id, sessionId: session.id } },
  };
}

function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Sessions I placed myself: I moved their event in Google, or used Move on the Tasks screen. The app tags the event
// `pinned`, and the clash check leaves these sessions where they are (SPEC 1: my edits win over the app).
export function pinnedSessionIds(events: readonly GoogleEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    const tags = event.extendedProperties?.private;
    if (tags?.pinned === "1" && tags.sessionId) ids.add(tags.sessionId);
  }
  return ids;
}

// The private tags of a session event that I placed myself.
export function pinnedTags(session: { id: string; taskId: string }): { extendedProperties: { private: Record<string, string> } } {
  return { extendedProperties: { private: { taskId: session.taskId, sessionId: session.id, pinned: "1" } } };
}

// The app created this event for a task session.
export function isSessionEvent(event: GoogleEvent): boolean {
  return Boolean(event.extendedProperties?.private?.taskId);
}

// The span of a timed event, or null for all-day events (they carry no time slot).
export function eventSpan(event: GoogleEvent): Span | null {
  if (!event.start?.dateTime || !event.end?.dateTime) return null;
  return { start: Date.parse(event.start.dateTime), end: Date.parse(event.end.dateTime) };
}

// Busy times for the scheduler: timed events that are not cancelled and not marked free (transparent).
export function busySpans(events: readonly GoogleEvent[]): Span[] {
  const spans: Span[] = [];
  for (const event of events) {
    if (event.status === "cancelled" || event.transparency === "transparent") continue;
    const span = eventSpan(event);
    if (span) spans.push(span);
  }
  return spans;
}

// Sync outcome for one stored session (SPEC 1). `event` is null when Google no longer has it.
// A moved event moves the session, even if the new time breaks the task's Condition. Other edits are ignored.
export function decideSync(session: Span, event: GoogleEvent | null): SyncDecision {
  if (event === null || event.status === "cancelled") return { kind: "deleted" };
  const span = eventSpan(event);
  if (span === null) return allDayMove(session, event.start?.date);
  if (span.start === session.start && span.end === session.end) return { kind: "keep" };
  return { kind: "move", start: span.start, end: span.end };
}

// An all-day event (a Work day session) moved to another day in Google moves its session to that day, at the same
// time of day and with the same length. The day is the device's local day, as in allDayEventBody.
function allDayMove(session: Span, date: string | undefined): SyncDecision {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { kind: "keep" };
  const was = new Date(session.start);
  const start = new Date(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    was.getHours(),
    was.getMinutes(),
    was.getSeconds(),
    was.getMilliseconds(),
  ).getTime();
  if (start === session.start) return { kind: "keep" };
  return { kind: "move", start, end: start + (session.end - session.start) };
}

// Busy times must cover every window where an unplaced task could land (SPEC 2.2, 1). A big task's window is
// now to the earlier of its deadline and now + spread days; other tasks use their deadline, or 14 days without one.
export interface WindowTask {
  type: string;
  deadline: string | null;
  spreadDays: number | null;
}

const WINDOW_DAY_MS = 86_400_000;

export function busyHorizon(tasks: readonly WindowTask[], now: number): number {
  return tasks.reduce((end, task) => Math.max(end, windowEnd(task, now)), now);
}

function windowEnd(task: WindowTask, now: number): number {
  if (task.type === "big") {
    return Math.min(task.deadline ? Date.parse(task.deadline) : Infinity, now + (task.spreadDays ?? 0) * WINDOW_DAY_MS);
  }
  return task.deadline ? Date.parse(task.deadline) : now + 14 * WINDOW_DAY_MS;
}
