import { describe, expect, it } from "vitest";
import { afterAttempt, formatTimeOfDay, HOME_SUMMARY_MIN, isWorkDay, summaryPlace, summaryReminders, localDay, localMinutes, MAX_ATTEMPTS, moodReminders, newlyUnplacedTitles, parseTimeOfDay, personReminders, placementReminder, sessionReminders, SESSION_LEAD_MS } from "./reminders";
import type { Person } from "./people";

const ZONE = "UTC";
const at = (h: number, m = 0, day = 12) => Date.UTC(2026, 9, day, h, m);
const DAY = 24 * 60 * 60 * 1000;

function person(overrides: Partial<Person>): Person {
  return {
    id: "p1",
    name: "Dana",
    tier: 2,
    intervalDays: null,
    lastContactedAt: null,
    createdAt: new Date(at(8, 0, 1)).toISOString(),
    ...overrides,
  };
}

describe("session reminders", () => {
  const start = at(10, 0);

  it("fires for a session starting within the next 10 minutes", () => {
    const [reminder] = sessionReminders([{ id: "s1", start, taskTitle: "Pay rent" }], start - 10 * 60_000, ZONE);
    expect(reminder?.fireAt).toBe(start - SESSION_LEAD_MS);
    expect(reminder?.title).toBe("Pay rent");
    expect(reminder?.dedupeKey).toBe(`session:s1:${start}`);
  });

  it("does not fire 11 minutes before, or after the start", () => {
    const session = [{ id: "s1", start, taskTitle: "Pay rent" }];
    expect(sessionReminders(session, start - 11 * 60_000, ZONE)).toEqual([]);
    expect(sessionReminders(session, start, ZONE)).toEqual([]);
  });
});

describe("person reminders", () => {
  const nineteen = 19 * 60;

  it("waits for the reminder time on the due day", () => {
    const due = person({ intervalDays: 1, createdAt: new Date(at(8, 0, 1)).toISOString() });
    expect(personReminders([due], at(18, 59, 2), ZONE, nineteen)).toEqual([]);
    const [reminder] = personReminders([due], at(19, 0, 2), ZONE, nineteen);
    expect(reminder?.title).toBe("Contact Dana");
    expect(reminder?.dedupeKey).toBe(`person:p1:${Date.parse(due.createdAt) + DAY}`);
  });

  it("uses the due rule from people.ts: a person who is not due gets nothing", () => {
    const fresh = person({ tier: 2 });
    expect(personReminders([fresh], at(20, 0, 2), ZONE, nineteen)).toEqual([]);
  });
});

describe("placement reminder", () => {
  it("is null when nothing was placed or left unplaced", () => {
    expect(placementReminder([], [], at(8), ZONE, "run1")).toBeNull();
  });

  it("batches placed sessions and unplaced tasks into one message", () => {
    const reminder = placementReminder(
      [{ taskTitle: "Pay rent", start: at(10) }],
      ["Write report"],
      at(8),
      ZONE,
      "run1",
    );
    expect(reminder?.dedupeKey).toBe("placement:run1");
    expect(reminder?.body.split("\n")).toEqual([
      expect.stringContaining("Placed: Pay rent"),
      "Could not fit by its deadline: Write report.",
    ]);
  });
});

describe("localMinutes", () => {
  it("reads the wall-clock minute in the given zone", () => {
    expect(localMinutes(at(19, 30), "UTC")).toBe(19 * 60 + 30);
    expect(localMinutes(at(19, 30), "Asia/Jerusalem")).toBe(22 * 60 + 30);
  });
});

describe("time of day", () => {
  it("parses HH:MM and rejects anything else", () => {
    expect(parseTimeOfDay("19:00")).toBe(19 * 60);
    expect(parseTimeOfDay("7:05")).toBe(7 * 60 + 5);
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("soon")).toBeNull();
    expect(formatTimeOfDay(19 * 60)).toBe("19:00");
  });
});

describe("delivery attempts", () => {
  it("is sent once any push works", () => {
    expect(afterAttempt(0, true)).toEqual({ state: "sent" });
    expect(afterAttempt(2, true)).toEqual({ state: "sent" });
  });

  it("retries a run that delivered nothing until the third attempt, then fails", () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect(afterAttempt(0, false)).toEqual({ state: "retry", attempts: 1 });
    expect(afterAttempt(1, false)).toEqual({ state: "retry", attempts: 2 });
    expect(afterAttempt(2, false)).toEqual({ state: "failed" });
  });
});

describe("unplaced announcements", () => {
  it("announces only deadline tasks that newly became unplaced", () => {
    expect(
      newlyUnplacedTitles([
        { title: "Taxes", deadline: "2026-10-20T00:00:00Z", wasUnplaced: false },
        { title: "Read book", deadline: null, wasUnplaced: false },
        { title: "Old deadline", deadline: "2026-10-20T00:00:00Z", wasUnplaced: true },
      ]),
    ).toEqual(["Taxes"]);
  });
});

describe("mood reminder", () => {
  it("is off before 22:00", () => {
    expect(moodReminders(at(21, 59), ZONE, false)).toEqual([]);
  });

  it("fires at 22:00 when today's mood is blank, keyed by the local day", () => {
    const [reminder] = moodReminders(at(22, 0, 12), ZONE, false);
    expect(reminder?.dedupeKey).toBe("mood:2026-10-12");
    expect(reminder?.fireAt).toBe(at(22, 0, 12));
  });

  it("does not fire when today's mood is already set", () => {
    expect(moodReminders(at(23, 0), ZONE, true)).toEqual([]);
  });

  it("uses the zone's day, not UTC's", () => {
    // 23:30 UTC on Oct 12 is 02:30 on Oct 13 in Jerusalem (UTC+3 in October).
    const now = Date.UTC(2026, 9, 12, 23, 30);
    expect(localDay(now, "Asia/Jerusalem")).toBe("2026-10-13");
    expect(moodReminders(now, "Asia/Jerusalem", false)).toEqual([]);
  });
});

describe("daily summary", () => {
  const work = { startMin: 9 * 60, endMin: 19 * 60, lunchStartMin: 12 * 60, lunchEndMin: 13 * 60 + 30 };
  // Monday 12 October 2026 (UTC): a work day. Friday 16 October: a day off.
  const s = (title: string, start: number, conditionPlace = "any", type = "short_fixed") => ({ title, start, conditionPlace, type });
  const sessions = [
    s("Reports", at(9), "work", "work_day"),
    s("Call bank", at(10)),
    s("Groceries", at(20)),
    s("Gym", at(19, 30), "home"),
    s("Tomorrow's thing", at(10, 0, 13)),
  ];

  it("sends today's work tasks at work start on a work day", () => {
    const [morning, ...rest] = summaryReminders(at(9), ZONE, work, sessions, ["Dana"]);
    expect(rest).toEqual([]);
    expect(morning?.title).toBe("Work today");
    expect(morning?.body).toBe("Work: Reports, 10:00 Call bank");
    expect(morning?.dedupeKey).toBe("summary:morning:2026-10-12");
  });

  it("lists a home session at lunch in the morning, since the evening summary comes after it", () => {
    const [morning] = summaryReminders(at(9), ZONE, work, [...sessions, s("Pharmacy", at(12, 15))], []);
    expect(morning?.body).toBe("Work: Reports, 10:00 Call bank\nHome: 12:15 Pharmacy");
    const [evening] = summaryReminders(at(18, 30), ZONE, work, [...sessions, s("Pharmacy", at(12, 15))], []);
    expect(evening?.body).not.toContain("Pharmacy");
  });

  it("sends home tasks still ahead and due people at 18:30", () => {
    const [evening] = summaryReminders(at(18, 30), ZONE, work, sessions, ["Dana", "Noa"]);
    expect(evening?.title).toBe("Home today");
    expect(evening?.body).toBe("Home: 19:30 Gym, 20:00 Groceries\nContact: Dana, Noa");
    expect(evening?.dedupeKey).toBe("summary:home:2026-10-12");
    expect(HOME_SUMMARY_MIN).toBe(18 * 60 + 30);
  });

  it("shows the first 3 and counts the rest", () => {
    const many = ["a", "b", "c", "d", "e"].map((t, i) => s(t, at(19, 10 * i), "home"));
    const [evening] = summaryReminders(at(18, 45), ZONE, work, many, []);
    expect(evening?.body).toBe("Home: 19:00 a, 19:10 b, 19:20 c (+2 more)");
  });

  it("sends everything for today in the morning on a day off", () => {
    const friday = [s("Haircut", at(11, 0, 16)), s("Laundry", at(15, 0, 16), "home")];
    const [morning] = summaryReminders(at(9, 5, 16), ZONE, work, friday, ["Dana"]);
    expect(morning?.title).toBe("Today");
    expect(morning?.body).toBe("Tasks: 11:00 Haircut, 15:00 Laundry\nContact: Dana");
  });

  it("sends nothing when the list is empty, before the time, or more than 3 hours late", () => {
    expect(summaryReminders(at(9), ZONE, work, [], [])).toEqual([]);
    expect(summaryReminders(at(8, 59), ZONE, work, sessions, ["Dana"])).toEqual([]);
    expect(summaryReminders(at(12, 0), ZONE, work, sessions, ["Dana"])).toEqual([]);
  });

  it("uses the device's zone for the day, the time and the work week", () => {
    const zone = "Asia/Jerusalem"; // UTC+3 in October
    const [morning] = summaryReminders(at(6), zone, work, [s("Call bank", at(7))], []);
    expect(morning?.body).toBe("Work: 10:00 Call bank");
    expect(isWorkDay(at(22, 0, 15), zone)).toBe(false); // Thursday 22:00 UTC is Friday 01:00 there
    expect(summaryPlace(s("x", at(7)), zone, work)).toBe("work");
    expect(summaryPlace(s("x", at(9, 30)), zone, work)).toBe("home"); // 12:30 there: lunch
  });
});
