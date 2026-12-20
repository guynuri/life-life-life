import { describe, expect, it } from "vitest";
import { DEFAULT_WORK_HOURS, schedule, sessionPlace, type Session } from "./scheduler";
import type { Task } from "./tasks";

// Monday 12 October 2026, device local time. Every test builds times with local constructors so it is time-zone independent.
const MON = 12;
const now = new Date(2026, 9, MON, 8, 0).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const minutes = (start: number, end: number) => (end - start) / 60_000;

function task(overrides: Partial<Task>): Task {
  return {
    id: "t",
    title: "t",
    type: "short_fixed",
    durationMin: 60,
    topic: null,
    deadline: null,
    spreadDays: null,
    conditionPlace: "any",
    held: false,
    done: false,
    unplaced: false,
    ...overrides,
  };
}

const run = (tasks: Task[], sessions: Session[] = []) => schedule(tasks, sessions, now, DEFAULT_WORK_HOURS);

describe("big tasks", () => {
  it("spreads sessions of about 60 minutes over distinct days in the window", () => {
    const placed = run([task({ id: "big", type: "big", durationMin: 300, spreadDays: 5 })]);
    expect(placed).toHaveLength(5);
    expect(placed.every((p) => minutes(p.start, p.end) === 60)).toBe(true);
    const days = new Set(placed.map((p) => new Date(p.start).toDateString()));
    expect(days.size).toBe(5);
    expect(placed.every((p) => p.start >= now && p.end <= at(MON + 5, 8))).toBe(true);
  });

  it("lengthens sessions when the window has fewer days than sessions", () => {
    // Two spread days from Monday 08:00 leave two days inside the 9 AM to 10 PM window, so 5, 4 and 3 sessions cannot each get their own day.
    const placed = run([task({ id: "big", type: "big", durationMin: 300, spreadDays: 2 })]);
    expect(placed).toHaveLength(2);
    expect(placed.every((p) => minutes(p.start, p.end) === 150)).toBe(true);
  });

  it("places nothing when the task cannot fit", () => {
    expect(run([task({ id: "big", type: "big", durationMin: 1500, spreadDays: 1 })])).toEqual([]);
  });

  it("uses the deadline when it is earlier than the spread window", () => {
    const deadline = new Date(2026, 9, 14, 12).toISOString();
    const placed = run([task({ id: "big", type: "big", durationMin: 180, spreadDays: 10, deadline })]);
    expect(placed).toHaveLength(3);
    expect(placed.every((p) => p.end <= Date.parse(deadline))).toBe(true);
  });
});

describe("big tasks with missing time", () => {
  const big = task({ id: "big", type: "big", durationMin: 180, spreadDays: 5 });

  it("places the time of a session that did not happen on the next free day it does not use yet", () => {
    // Two of three sessions remain: yesterday's (done) and Wednesday's. Monday 08:00 now.
    const own: Session[] = [
      { taskId: "big", start: at(MON - 1, 18), end: at(MON - 1, 19) },
      { taskId: "big", start: at(MON + 2, 18), end: at(MON + 2, 19) },
    ];
    const placed = run([big], own);
    expect(placed).toHaveLength(1);
    expect(minutes(placed[0]!.start, placed[0]!.end)).toBe(60);
    expect(new Date(placed[0]!.start).getDate()).toBe(MON);
  });

  it("does nothing when the sessions cover the task, or only a few minutes are missing", () => {
    const full: Session[] = [0, 1, 2].map((d) => ({ taskId: "big", start: at(MON + d, 18), end: at(MON + d, 19) }));
    expect(run([big], full)).toEqual([]);
    const shortened: Session[] = [...full.slice(0, 2), { taskId: "big", start: at(MON + 2, 18), end: at(MON + 2, 18, 50) }];
    expect(run([big], shortened)).toEqual([]);
  });

  it("keeps the missing time before the deadline, and leaves it out when it cannot fit", () => {
    const deadline = new Date(2026, 9, MON, 9, 30).toISOString();
    const own: Session[] = [{ taskId: "big", start: at(MON - 1, 18), end: at(MON - 1, 19) }];
    expect(run([task({ ...big, durationMin: 120, deadline })], own)).toEqual([]);
  });
});

describe("order", () => {
  it("places the earliest deadline first, and tasks with no deadline last", () => {
    const placed = run([
      task({ id: "none", title: "none" }),
      task({ id: "soon", deadline: new Date(2026, 9, MON, 18).toISOString() }),
    ]);
    const start = (id: string) => placed.find((p) => p.taskId === id)?.start;
    expect(start("soon")).toBe(at(MON, 9));
    expect(start("none")).toBe(at(MON, 10));
  });

  it("skips held tasks and tasks that already have sessions", () => {
    const placed = run(
      [task({ id: "held", held: true }), task({ id: "placed" })],
      [{ taskId: "placed", start: at(MON, 9), end: at(MON, 10) }],
    );
    expect(placed).toEqual([]);
  });

  it("works around sessions that are already in place", () => {
    const placed = run(
      [task({ id: "new", conditionPlace: "work" }), task({ id: "other" })],
      [{ taskId: "other", start: at(MON, 9), end: at(MON, 10) }],
    );
    expect(placed).toEqual([{ taskId: "new", start: at(MON, 10), end: at(MON, 11) }]);
  });
});

describe("work and home", () => {
  it("places Work tasks in work hours", () => {
    const placed = run([task({ id: "w", conditionPlace: "work" })]);
    expect(placed[0]?.start).toBe(at(MON, 9));
  });

  it("never lets a Work task straddle lunch", () => {
    const placed = schedule([task({ id: "w", conditionPlace: "work", durationMin: 120 })], [], at(MON, 11), DEFAULT_WORK_HOURS);
    expect(placed[0]?.start).toBe(at(MON, 13, 30));
  });

  it("places Home tasks outside work hours, and never at lunch", () => {
    expect(run([task({ id: "h", conditionPlace: "home" })])[0]?.start).toBe(at(MON, 19));
    const atNoon = schedule([task({ id: "h", conditionPlace: "home" })], [], at(MON, 11, 30), DEFAULT_WORK_HOURS);
    expect(atNoon[0]?.start).toBe(at(MON, 19));
  });

  it("keeps Home tasks out of lunch even when lunch is outside work hours", () => {
    const work = { ...DEFAULT_WORK_HOURS, lunchStartMin: 20 * 60, lunchEndMin: 20 * 60 + 30 };
    const placed = schedule([task({ id: "h", conditionPlace: "home" })], [], at(MON, 19, 30), work);
    expect(placed[0]?.start).toBe(at(MON, 20, 30));
  });

  it("uses the stored lunch window, not a fixed one", () => {
    const work = { ...DEFAULT_WORK_HOURS, lunchStartMin: 9 * 60, lunchEndMin: 10 * 60 };
    const placed = schedule([task({ id: "w", conditionPlace: "work" })], [], at(MON, 8), work);
    expect(placed[0]?.start).toBe(at(MON, 10));
  });

  it("lets Any tasks cross the work and lunch boundary as one session", () => {
    const placed = schedule([task({ id: "a", durationMin: 120 })], [], at(MON, 11), DEFAULT_WORK_HOURS);
    expect(placed).toEqual([{ taskId: "a", start: at(MON, 11), end: at(MON, 13) }]);
  });

  it("does not use Sunday-to-Thursday work hours on Friday or Saturday", () => {
    const friday = new Date(2026, 9, 16, 8).getTime();
    const placed = schedule([task({ id: "w", conditionPlace: "work" })], [], friday, DEFAULT_WORK_HOURS);
    expect(placed[0]?.start).toBe(at(18, 9));
  });
});

describe("work day tasks", () => {
  it("fills a day by duration, then moves to the next work day", () => {
    const placed = run([
      task({ id: "a", type: "work_day", durationMin: 300 }),
      task({ id: "b", type: "work_day", durationMin: 200 }),
    ]);
    expect(placed.find((p) => p.taskId === "a")?.start).toBe(at(MON, 9));
    expect(placed.find((p) => p.taskId === "b")?.start).toBe(at(MON + 1, 9));
  });

  it("lands on today while today's work time is still open, and on the next work day once it is not", () => {
    const tenAm = schedule([task({ id: "a", type: "work_day", durationMin: 60 })], [], at(MON, 10), DEFAULT_WORK_HOURS);
    expect(tenAm[0]?.start).toBe(at(MON, 9));
    const fivePm = schedule([task({ id: "a", type: "work_day", durationMin: 60 })], [], at(MON, 17), DEFAULT_WORK_HOURS);
    expect(fivePm[0]?.start).toBe(at(MON + 1, 9));
  });

  it("moves from Thursday to Sunday, skipping the weekend", () => {
    const friday = new Date(2026, 9, 16, 10).getTime();
    const placed = schedule([task({ id: "a", type: "work_day", durationMin: 60 })], [], friday, DEFAULT_WORK_HOURS);
    expect(placed[0]?.start).toBe(at(18, 9));
  });

  it("keeps the last 2 hours of work time free, so 400 minutes never fits", () => {
    expect(run([task({ id: "a", type: "work_day", durationMin: 400 })])).toEqual([]);
  });

  it("is unplaced when it cannot fit before its deadline", () => {
    const deadline = new Date(2026, 9, MON, 16).toISOString();
    expect(run([task({ id: "a", type: "work_day", durationMin: 60, deadline })])).toEqual([]);
  });
});

describe("external busy time", () => {
  it("keeps placements out of busy time from outside the app", () => {
    // Monday 08:00 to 09:00 is busy in Google Calendar; a 60-minute task then starts at 09:00 or later.
    const external = [{ start: at(MON, 8), end: at(MON, 9) }];
    const [placed] = schedule([task({ durationMin: 60 })], [], now, DEFAULT_WORK_HOURS, external);
    expect(placed?.start).toBeGreaterThanOrEqual(at(MON, 9));
  });
});

describe("timed tasks stay between 9 AM and 10 PM", () => {
  it("never starts a timed task at night, even when placement begins at 00:30", () => {
    const [placed] = schedule([task({ durationMin: 60 })], [], at(MON, 0, 30), DEFAULT_WORK_HOURS);
    expect(placed?.start).toBe(at(MON, 9));
  });

  it("does not let a session run past 10 PM", () => {
    const [placed] = schedule([task({ durationMin: 60 })], [], at(MON, 21, 30), DEFAULT_WORK_HOURS);
    expect(placed?.start).toBe(at(MON + 1, 9));
  });
});

describe("same day sharing", () => {
  it("shares a day only when the deadline leaves no other choice", () => {
    // Work-only, 400 minutes: no single block fits (the longest work block is 330 minutes), so seven sessions must share Monday.
    const deadline = new Date(at(MON, 19)).toISOString();
    const placed = run([task({ id: "big", type: "big", durationMin: 400, spreadDays: 1, conditionPlace: "work", deadline })]);
    expect(placed).toHaveLength(7);
    expect(new Set(placed.map((p) => new Date(p.start).toDateString())).size).toBe(1);
  });
});

describe("done tasks", () => {
  it("are never placed", () => {
    expect(run([task({ id: "d", done: true })])).toEqual([]);
  });
});

describe("session place", () => {
  it("uses the Place condition, Work for Work day tasks, and the session time for Place = Any", () => {
    expect(sessionPlace({ type: "short_fixed", conditionPlace: "home" }, at(MON, 10), DEFAULT_WORK_HOURS)).toBe("home");
    expect(sessionPlace({ type: "work_day", conditionPlace: "work" }, at(MON, 9), DEFAULT_WORK_HOURS)).toBe("work");
    expect(sessionPlace({ type: "short_fixed", conditionPlace: "any" }, at(MON, 10), DEFAULT_WORK_HOURS)).toBe("work");
    expect(sessionPlace({ type: "short_fixed", conditionPlace: "any" }, at(MON, 20), DEFAULT_WORK_HOURS)).toBe("home");
    expect(sessionPlace({ type: "short_fixed", conditionPlace: "any" }, at(17, 10), DEFAULT_WORK_HOURS)).toBe("home"); // Saturday
  });
});
