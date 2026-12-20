import { describe, expect, it } from "vitest";
import { replan } from "./replan";
import type { Task } from "./tasks";

// Monday 12 October 2026, 10:00 device local time.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const now = at(12, 10);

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

const session = (taskId: string, start: number, minutes = 60) => ({ id: `${taskId}@${start}`, taskId, start, end: start + minutes * 60_000 });

describe("rollover", () => {
  it("moves a short task that was not done on an earlier day", () => {
    const result = replan([task({ id: "a" })], [session("a", at(11, 18))], [], now);
    expect(result.rollover).toEqual(["a"]);
  });

  it("moves a Work day task left from Thursday", () => {
    const result = replan([task({ id: "w", type: "work_day" })], [session("w", at(8, 9))], [], now);
    expect(result.rollover).toEqual(["w"]);
  });

  it("keeps a task whose session is earlier today: the day is not over", () => {
    expect(replan([task({ id: "a" })], [session("a", at(12, 8))], [], now).rollover).toEqual([]);
  });

  it("keeps done, held and big tasks", () => {
    const tasks = [task({ id: "d", done: true }), task({ id: "h", held: true }), task({ id: "b", type: "big", spreadDays: 5 })];
    const sessions = [session("d", at(10, 9)), session("h", at(10, 9)), session("b", at(10, 9))];
    expect(replan(tasks, sessions, [], now).rollover).toEqual([]);
  });

  it("ignores tasks with no sessions", () => {
    expect(replan([task({ id: "a" })], [], [], now)).toEqual({ rollover: [], conflict: [], dropSessions: [] });
  });
});

describe("conflicts", () => {
  it("places a task again when another event now overlaps its upcoming session", () => {
    const busy = [{ start: at(12, 14, 30), end: at(12, 15, 30) }];
    expect(replan([task({ id: "a" })], [session("a", at(12, 14))], busy, now).conflict).toEqual(["a"]);
  });

  it("keeps a session that only touches another event", () => {
    const busy = [{ start: at(12, 15), end: at(12, 16) }];
    expect(replan([task({ id: "a" })], [session("a", at(12, 14))], busy, now).conflict).toEqual([]);
  });

  it("does not move a session that has started", () => {
    const busy = [{ start: at(12, 9), end: at(12, 11) }];
    expect(replan([task({ id: "a" })], [session("a", at(12, 9, 30))], busy, now).conflict).toEqual([]);
  });

  it("drops only the clashing session of a big task, done or not, and keeps the rest", () => {
    const busy = [{ start: at(14, 18), end: at(14, 19) }];
    const big = task({ id: "b", type: "big", durationMin: 180, spreadDays: 5 });
    const sessions = [session("b", at(11, 18)), session("b", at(13, 18)), session("b", at(14, 18))];
    const result = replan([big], sessions, busy, now);
    expect(result.dropSessions).toEqual([`b@${at(14, 18)}`]);
    expect(result.conflict).toEqual([]);
  });

  it("leaves a session I placed myself on top of another event", () => {
    const busy = [{ start: at(12, 14, 30), end: at(12, 15, 30) }];
    const mine = session("a", at(12, 14));
    expect(replan([task({ id: "a" })], [mine], busy, now, new Set([mine.id])).conflict).toEqual([]);
  });

  it("never moves Work day tasks for a clash: they have no time slot", () => {
    const busy = [{ start: at(13, 9), end: at(13, 12) }];
    expect(replan([task({ id: "w", type: "work_day" })], [session("w", at(13, 9))], busy, now).conflict).toEqual([]);
  });
});
