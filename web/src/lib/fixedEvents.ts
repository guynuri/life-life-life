// Pure fixed-event rules (design: pre-timed events). No DOM, no network. Times are epoch ms.
import { eventSpan, rfc3339, writableCalendars, type CalendarInfo, type EventBody, type GoogleEvent } from "./calendarEvents";
import { createEvent, deleteEvent, listCalendars, moveEventToCalendar, patchEvent } from "./calendar";

// A fixed event as the Today view and the form see it.
export interface FixedEvent {
  eventId: string;
  calendarId: string;
  title: string;
  start: number;
  end: number;
}

export interface FixedEventInput {
  title: string;
  start: number;
  durationMinutes: number;
  calendarId: string;
}

const MINUTE_MS = 60_000;
const MIN_DURATION_MINUTES = 5;

// Events for one local day. day is that day's local midnight, in epoch ms.
export interface DayGroup {
  day: number;
  events: FixedEvent[];
}

// Groups events by the local day they start on: days in order, events in start order within each day.
export function groupByDay(events: readonly FixedEvent[]): DayGroup[] {
  const byDay = new Map<number, FixedEvent[]>();
  for (const event of events) {
    const d = new Date(event.start);
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    byDay.set(day, [...(byDay.get(day) ?? []), event]);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, list]) => ({ day, events: [...list].sort((a, b) => a.start - b.start) }));
}

// The first problem with the input as a message, or null when it can be saved.
export function validateFixedEvent(input: FixedEventInput, now: number): string | null {
  if (input.title.trim() === "") return "Add a title.";
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < MIN_DURATION_MINUTES) {
    return `Duration must be whole hours and minutes, ${MIN_DURATION_MINUTES} minutes or more in total.`;
  }
  if (input.calendarId === "") return "Choose a category.";
  if (input.start < now) return "The start is in the past.";
  return null;
}

// The writable calendars (categories), kept in memory for the session. A failed read is not kept.
let calendarCache: Promise<CalendarInfo[]> | null = null;

export function getCalendars(token: string | null): Promise<CalendarInfo[]> {
  if (calendarCache === null) {
    calendarCache = listCalendars(token).then(
      (list) => writableCalendars(list),
      (e: unknown) => {
        calendarCache = null;
        throw e;
      },
    );
  }
  return calendarCache;
}

// Called by Refresh, so a calendar added in Google shows up.
export function clearCalendarCache(): void {
  calendarCache = null;
}

// Device-local "YYYY-MM-DDTHH:mm", the value a datetime-local input uses.
const pad = (n: number) => String(n).padStart(2, "0");
export function toLocalInput(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The epoch ms for a datetime-local value read as device time; NaN when empty or malformed.
export function parseLocalInput(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  return new Date(y, mo - 1, d, h, mi).getTime();
}

// Google calls. Each validates first and throws the message, so the form can show it; nothing is hidden.
export interface FixedEventRef {
  eventId: string;
  calendarId: string;
  start?: number; // the start as stored; lets an edit that keeps the start skip the past-start check
}

export async function createFixedEvent(token: string | null, input: FixedEventInput): Promise<string> {
  const problem = validateFixedEvent(input, Date.now());
  if (problem) throw new Error(problem);
  return createEvent(token, input.calendarId, fixedEventBody(input));
}

// Fields are patched first, on the calendar the form holds, then a category change moves the event. If the move
// fails, the form still holds the old calendar, so a retry patches and moves again.
export async function updateFixedEvent(token: string | null, current: FixedEventRef, next: FixedEventInput): Promise<void> {
  // An event that already started can be renamed or moved to another category; only a new start must be in the future.
  const startChanged = current.start === undefined || current.start !== next.start;
  const problem = validateFixedEvent(next, startChanged ? Date.now() : Number.NEGATIVE_INFINITY);
  if (problem) throw new Error(problem);
  const body = fixedEventBody(next);
  await patchEvent(token, current.calendarId, current.eventId, { summary: body.summary, start: body.start, end: body.end });
  if (next.calendarId !== current.calendarId) {
    await moveEventToCalendar(token, current.calendarId, current.eventId, next.calendarId);
  }
}

export async function deleteFixedEvent(token: string | null, current: FixedEventRef): Promise<void> {
  await deleteEvent(token, current.calendarId, current.eventId);
}

// The fixed events among the given items, in start order. Cancelled and all-day events are skipped.
export function fixedEventsFrom(items: readonly { calendarId: string; event: GoogleEvent }[]): FixedEvent[] {
  const fixed: FixedEvent[] = [];
  for (const { calendarId, event } of items) {
    if (event.extendedProperties?.private?.lifeKind !== "fixed" || event.status === "cancelled") continue;
    const span = eventSpan(event);
    if (span === null) continue;
    fixed.push({ eventId: event.id, calendarId, title: event.summary ?? "", start: span.start, end: span.end });
  }
  return fixed.sort((a, b) => a.start - b.start);
}

// Calendar defaults apply to the event. The private tag marks it as a fixed event the app created.
export function fixedEventBody(input: FixedEventInput): EventBody & { start: { dateTime: string }; end: { dateTime: string } } {
  return {
    summary: input.title.trim(),
    start: { dateTime: rfc3339(input.start) },
    end: { dateTime: rfc3339(input.start + input.durationMinutes * MINUTE_MS) },
    extendedProperties: { private: { lifeKind: "fixed" } },
    reminders: { useDefault: true },
  };
}
