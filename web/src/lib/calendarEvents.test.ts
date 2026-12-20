import { describe, expect, it } from "vitest";
import { allDayEventBody, busyHorizon, busySpans, decideSync, eventBody, eventSpan, isSessionEvent, pinnedSessionIds, pinnedTags, PLACE_COLORS, rfc3339, writableCalendars, type GoogleEvent } from "./calendarEvents";

it("keeps only writable calendars, in order", () => {
  const cals = [
    { id: "a", summary: "Work", writable: true },
    { id: "h", summary: "Holidays", writable: false },
    { id: "b", summary: "Haircut", writable: true },
  ];
  expect(writableCalendars(cals).map((c) => c.id)).toEqual(["a", "b"]);
});

// Monday 12 October 2026, device local time.
const at = (hour: number, minute = 0) => new Date(2026, 9, 12, hour, minute).getTime();
const timed = (id: string, startHour: number, endHour: number, extra: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id,
  start: { dateTime: rfc3339(at(startHour)) },
  end: { dateTime: rfc3339(at(endHour)) },
  ...extra,
});

describe("eventBody", () => {
  it("titles the event with the task and links it back to the task and session", () => {
    const body = eventBody({ id: "task-1", title: "Pay rent" }, { id: "session-1", start: at(10), end: at(10, 20) }, "home");
    expect(body.summary).toBe("Pay rent");
    expect(body.start).toEqual({ dateTime: rfc3339(at(10)) });
    expect(body.end).toEqual({ dateTime: rfc3339(at(10, 20)) });
    expect(body.extendedProperties.private).toEqual({ taskId: "task-1", sessionId: "session-1" });
  });

  it("colors work and home sessions differently", () => {
    const span = { id: "s", start: at(10), end: at(11) };
    expect(eventBody({ id: "t", title: "x" }, span, "work").colorId).toBe(PLACE_COLORS.work);
    expect(eventBody({ id: "t", title: "x" }, span, "home").colorId).toBe(PLACE_COLORS.home);
    expect(PLACE_COLORS.work).not.toBe(PLACE_COLORS.home);
  });
});

describe("allDayEventBody", () => {
  it("puts a Work day task on its local day as a free, work-colored all-day event", () => {
    const start = new Date(2026, 11, 31, 9).getTime(); // crosses into the next year
    const body = allDayEventBody({ id: "task-1", title: "Reports" }, { id: "session-1", start });
    expect(body.start).toEqual({ date: "2026-12-31" });
    expect(body.end).toEqual({ date: "2027-01-01" });
    expect(body.transparency).toBe("transparent");
    expect(body.colorId).toBe(PLACE_COLORS.work);
    expect(body.extendedProperties.private).toEqual({ taskId: "task-1", sessionId: "session-1" });
  });
});

describe("pinned sessions", () => {
  it("collects the sessions whose event I moved, and tags a moved session's event", () => {
    const events: GoogleEvent[] = [
      { id: "a", extendedProperties: { private: { taskId: "t", sessionId: "s1", pinned: "1" } } },
      { id: "b", extendedProperties: { private: { taskId: "t", sessionId: "s2" } } },
      { id: "c" },
    ];
    expect([...pinnedSessionIds(events)]).toEqual(["s1"]);
    expect(pinnedTags({ id: "s2", taskId: "t" })).toEqual({ extendedProperties: { private: { taskId: "t", sessionId: "s2", pinned: "1" } } });
  });
});

describe("isSessionEvent", () => {
  it("is true only for events the app created for a task", () => {
    expect(isSessionEvent({ id: "a", extendedProperties: { private: { taskId: "t" } } })).toBe(true);
    expect(isSessionEvent({ id: "b" })).toBe(false);
  });
});

describe("rfc3339", () => {

  it("writes RFC 3339 times without milliseconds", () => {
    expect(rfc3339(Date.UTC(2026, 9, 12, 8, 0, 0, 500))).toBe("2026-10-12T08:00:00Z");
  });
});

describe("busySpans", () => {
  it("counts timed events, and ignores cancelled, free and all-day events", () => {
    const events: GoogleEvent[] = [
      timed("meeting", 10, 11),
      timed("cancelled", 12, 13, { status: "cancelled" }),
      timed("free", 14, 15, { transparency: "transparent" }),
      { id: "holiday", start: { date: "2026-10-12" }, end: { date: "2026-10-13" } },
    ];
    expect(busySpans(events)).toEqual([{ start: at(10), end: at(11) }]);
  });

  it("returns null span for all-day events", () => {
    expect(eventSpan({ id: "x", start: { date: "2026-10-12" }, end: { date: "2026-10-13" } })).toBeNull();
  });
});

describe("decideSync", () => {
  const session = { start: at(10), end: at(10, 20) };

  it("keeps the session when the event has not changed", () => {
    const same = { id: "e", start: { dateTime: rfc3339(at(10)) }, end: { dateTime: rfc3339(at(10, 20)) } };
    expect(decideSync(session, same)).toEqual({ kind: "keep" });
  });

  it("moves the session to a moved event's time, even outside work hours", () => {
    const moved = { id: "e", start: { dateTime: rfc3339(at(21)) }, end: { dateTime: rfc3339(at(21, 20)) } };
    expect(decideSync(session, moved)).toEqual({ kind: "move", start: at(21), end: at(21, 20) });
  });

  it("treats a missing or cancelled event as deleted", () => {
    expect(decideSync(session, null)).toEqual({ kind: "deleted" });
    expect(decideSync(session, { id: "e", status: "cancelled" })).toEqual({ kind: "deleted" });
  });

  it("moves a Work day session when its all-day event moves to another day, and keeps it otherwise", () => {
    const workDay = { start: at(9), end: at(11) };
    const sameDay = { id: "e", start: { date: "2026-10-12" }, end: { date: "2026-10-13" } };
    expect(decideSync(workDay, sameDay)).toEqual({ kind: "keep" });
    const nextDay = { id: "e", start: { date: "2026-10-13" }, end: { date: "2026-10-14" } };
    expect(decideSync(workDay, nextDay)).toEqual({ kind: "move", start: new Date(2026, 9, 13, 9).getTime(), end: new Date(2026, 9, 13, 9).getTime() + 2 * 3_600_000 });
  });

  it("ignores edits that do not change the time", () => {
    const renamed = { id: "e", summary: "Renamed in Google", start: { dateTime: rfc3339(at(10)) }, end: { dateTime: rfc3339(at(10, 20)) } };
    expect(decideSync(session, renamed)).toEqual({ kind: "keep" });
  });
});

describe("busyHorizon", () => {
  const now = at(9);
  const day = 86_400_000;
  it("covers a big task's spread window, not a fixed span", () => {
    expect(busyHorizon([{ type: "big", deadline: null, spreadDays: 120 }], now)).toBe(now + 120 * day);
  });
  it("stops at the deadline when it is earlier than the spread", () => {
    const deadline = new Date(now + 10 * day).toISOString();
    expect(busyHorizon([{ type: "big", deadline, spreadDays: 120 }], now)).toBe(Date.parse(deadline));
  });
  it("uses 14 days for a task without a deadline and the deadline otherwise", () => {
    expect(busyHorizon([{ type: "short_fixed", deadline: null, spreadDays: null }], now)).toBe(now + 14 * day);
    const deadline = new Date(now + 40 * day).toISOString();
    expect(busyHorizon([{ type: "work_day", deadline, spreadDays: null }], now)).toBe(Date.parse(deadline));
  });
  it("is now when there are no tasks", () => {
    expect(busyHorizon([], now)).toBe(now);
  });
});
